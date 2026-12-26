"""The three sides as agents of Harbor. `all.ts` starts them, one job for each task and side."""

import asyncio
import os
import shlex
from pathlib import Path

from harbor.agents.base import BaseAgent
from harbor.agents.installed.claude_code import ClaudeCode
from harbor.environments.docker.docker import _sanitize_docker_compose_project_name

HERE = Path(__file__).parent

# The same programs in each container: Claude Code of Farstep's image, Node and ripgrep.
PREPARE = (
    "mkdir -p ~/.local/bin && ln -sf /opt/tb/bin/claude ~/.local/bin/claude && "
    "for f in /opt/tb/lib/*; do ldconfig -p | grep -q \"$(basename $f)\" || cp $f /usr/lib/x86_64-linux-gnu/; done; "
    # On the PATH of all sides: Harbor installs Node for Claude Code too. The image's own ones stay.
    "for f in node rg; do command -v $f > /dev/null || ln -s /opt/tb/bin/$f /usr/local/bin/$f; done; "
    "ldconfig; claude=$(~/.local/bin/claude --version) && echo $claude"
)


async def prepare(environment):
    result = await environment.exec(PREPARE)
    if result.return_code != 0:
        raise RuntimeError(f"prepare: {result.stdout} {result.stderr}")


class Native(ClaudeCode):
    """Harbor's own Claude Code agent. Only the download is replaced, by the mounted program."""

    async def install(self, environment):
        await prepare(environment)


class Farstep(BaseAgent):
    kind = ""

    @classmethod
    def name(cls):
        return f"farstep-{cls.kind}"

    def version(self):
        return os.environ.get("TB_COMMIT", "unknown")

    async def setup(self, environment):
        await prepare(environment)

    async def run(self, instruction, environment, context):
        project = _sanitize_docker_compose_project_name(environment.session_id)
        container = await self._read(
            "docker", "ps", "-q",
            "--filter", f"label=com.docker.compose.project={project}",
            "--filter", "label=com.docker.compose.service=main",
        )
        folder = (await self._read("docker", "exec", container, "pwd")) or "/"
        out = self.logs_dir.resolve()
        out.mkdir(parents=True, exist_ok=True)
        (out / "task.md").write_text(instruction)
        box = os.environ["TB_BOX"]
        command = (
            "mkdir -p /opt/farstep /var/farstep && "
            f"mount --bind {shlex.quote(box)}/opt /opt/farstep && "
            f"mount --bind {shlex.quote(box)}/var /var/farstep && "
            f"exec bun {HERE}/farstep.ts {self.kind} {container} {shlex.quote(folder)} "
            f"{shlex.quote(str(out))} {shlex.quote(str(out / 'task.md'))}"
        )
        with open(out / "farstep.log", "wb") as log:
            process = await asyncio.create_subprocess_exec(
                "unshare", "-m", "--propagation", "private", "sh", "-c", command,
                stdout=log, stderr=log, cwd=HERE.parent.parent,
            )
            try:
                code = await process.wait()
            finally:
                if process.returncode is None:
                    process.kill()
        if code != 0:
            raise RuntimeError(f"farstep ended with {code}: {out}/farstep.log")

    async def _read(self, *command):
        process = await asyncio.create_subprocess_exec(*command, stdout=asyncio.subprocess.PIPE)
        text, _ = await process.communicate()
        return text.decode().strip()


class FarstepClaude(Farstep):
    kind = "claude"


class FarstepOwn(Farstep):
    kind = "own"
