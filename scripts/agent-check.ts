#!/usr/bin/env bun
/**
 * Plays the same checks on each sign-in, with a stand-in for the model (docs/agent-check.md).
 * No sign-in, no key and no cost.
 *
 *   bun scripts/agent-check.ts [--agents claude,chatgpt] [--check stop-command]
 *
 * Needs root on Linux: each agent has its own mounts and network.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as Schema from "effect/Schema";
import { MCP_HOST } from "../packages/server/src/lib/Box.ts";
import { AGENTS, type AgentName } from "./agent-check/agents.ts";
import { CHECKS } from "./agent-check/checks.ts";

const { values } = parseArgs({
  options: {
    agents: { type: "string", default: AGENTS.join(",") },
    check: { type: "string", default: "" },
    /** Where the CLIs stay for the next run. */
    clis: { type: "string", default: "/var/tmp/farstep-clis" },
  },
});

const ROOT = join(import.meta.dirname, "..");
const agents = AGENTS.filter((name) => values.agents.split(",").includes(name));
const out = mkdtempSync(join(tmpdir(), "agent-check-"));

const sh = (command: string, env: Readonly<Record<string, string>> = {}) =>
  execFileSync("sh", ["-ec", command], {
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

/** The CLIs as the workspace image has them, in a folder of their own. Gives the folder. */
const cliOf = (agent: AgentName) => {
  if (agent === "claude") {
    const image = readFileSync(join(ROOT, "packages/server/workspace/image/Dockerfile"), "utf8");
    const version = /^ARG CLAUDE_CODE_VERSION=(\S+)$/m.exec(image)?.[1] ?? "";
    const dir = join(values.clis, `claude-${version}`);

    if (!existsSync(join(dir, "node_modules/.bin/claude")))
      sh(`npm install --silent --prefix "${dir}" "@anthropic-ai/claude-code@${version}"`);

    return join(dir, "node_modules/.bin");
  }

  if (agent === "antigravity") {
    // The image has the newest one of its day, so this is the newest of today.
    const dir = join(values.clis, `antigravity-${new Date().toISOString().slice(0, 10)}`);

    if (!existsSync(join(dir, "agy"))) {
      mkdirSync(join(dir, "home"), { recursive: true });
      // Its installer writes to the shell files of its home.
      sh(`curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "${dir}"`, {
        HOME: join(dir, "home"),
      });
    }

    return dir;
  }

  // Farstep's own agent has no CLI.
  return "/usr/bin";
};

/** Fixed paths of the container, empty and only for this agent. */
const PLACE = `for d in /workspace /opt/farstep /var/farstep /root/.claude /root/.gemini; do
  mkdir -p "$d" "$OUT$d"; mount --bind "$OUT$d" "$d"
done
cp -r "$ROOT/packages/server/workspace/bin" /opt/farstep/bin && chmod +x /opt/farstep/bin/*
echo "127.0.0.1 localhost ${MCP_HOST}" > "$OUT/hosts" && mount --bind "$OUT/hosts" /etc/hosts
python3 -c 'import fcntl, socket, struct
fcntl.ioctl(socket.socket(), 0x8914, struct.pack("16sH14x", b"lo", 1))'`;

const Results = Schema.fromJsonString(Schema.Record(Schema.String, Schema.NullOr(Schema.String)));

const play = (agent: AgentName) =>
  new Promise<(typeof Results)["Type"]>((done, fail) => {
    const cli = cliOf(agent);
    const place = join(out, agent);
    const file = join(place, "results.json");

    mkdirSync(place);

    const child = spawn(
      "unshare",
      [
        "-mnpf",
        "--mount-proc",
        "sh",
        "-ec",
        `${PLACE}\nexec "$BUN" "$ROOT/scripts/agent-check/one.ts" ${agent} "${cli}" "${file}" "${values.check}"`,
      ],
      // No key of this machine: the agents under test can read their environment.
      {
        env: { PATH: process.env["PATH"], HOME: "/root", OUT: place, ROOT, BUN: process.execPath },
        stdio: ["ignore", "inherit", "inherit"],
      },
    );

    child.on("error", fail);
    child.on("exit", (code) =>
      existsSync(file)
        ? done(Schema.decodeUnknownSync(Results)(readFileSync(file, "utf8")))
        : fail(new Error(`${agent} ended with ${code}`)),
    );
  });

const results = new Map(
  await Promise.all(agents.map(async (agent) => [agent, await play(agent)] as const)),
);

let differs = 0;

const cell = (agent: AgentName, { id, not = [] }: (typeof CHECKS)[number]) => {
  const fault = results.get(agent)?.[id];

  if (fault === undefined) return "-";

  if ((fault === null) === !not.includes(agent)) return fault === null ? "yes" : "no, as it says";

  differs += 1;

  return fault === null ? "**yes, but Farstep says no**" : `**no: ${fault}**`;
};

const rows = CHECKS.map((check) => [
  check.feature,
  check.title,
  ...agents.map((agent) => cell(agent, check)),
]);

const page = [["", "Check", ...agents], ["", "", ...agents].map(() => "---"), ...rows]
  .map((row) => `| ${row.join(" | ")} |`)
  .join("\n");

writeFileSync(join(out, "page.md"), page);

console.log(
  `\n${page}\n\n${differs === 0 ? "All as Farstep says." : `${differs} differ from what Farstep says.`}`,
);

process.exit(differs === 0 ? 0 : 1);
