/**
 * Farstep against native Claude Code on the same tasks, model and machine (docs/native-eval.md).
 *
 *   bun scripts/native-eval/all.ts --out /var/tmp/eval --main <tree before the fixes> --repeat 3 --limit 30
 *
 * Needs root on Linux, for a mount namespace and a control group for each run.
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { revisionOf, suiteOf } from "../offline-eval/revision.ts";
import { BASE, type Task, TASKS } from "./tasks.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "/var/tmp/native-eval" },
    main: { type: "string", default: "" },
    repeat: { type: "string", default: "3" },
    limit: { type: "string", default: "0" },
    sides: { type: "string", default: "" },
    tasks: { type: "string", default: "" },
    parallel: { type: "string", default: "3" },
  },
});

for (const path of [values.out, values.main])
  if (path.startsWith("/tmp/")) throw new Error(`${path}: each run has its own /tmp, so not there`);

const ROOT = join(import.meta.dirname, "../..");

/** From native to Farstep as it is used, so that each step names what it adds. */
const SIDES = [
  { name: "native", kind: "native", tree: ROOT, small: false },
  // The same on the default workspace: what the machine alone costs.
  { name: "box", kind: "native", tree: ROOT, small: true },
  // Farstep's prompt, tools and turn scripts. The owner writes to the thread.
  { name: "thread", kind: "worker", tree: values.main, small: false },
  // Also the project chat between the owner and the thread, and the default workspace.
  { name: "today", kind: "flow", tree: values.main, small: true },
  { name: "fixed", kind: "flow", tree: ROOT, small: false },
].filter((side) => values.sides === "" || values.sides.split(",").includes(side.name));

/** What was tested, for a comparison of saved results (docs/offline-eval.md). */
const suite = suiteOf("native");

const revisions = new Map(
  SIDES.map(({ tree }) => [tree, existsSync(join(tree, ".git")) ? revisionOf(tree) : "unknown"]),
);

const upstream = process.env["EVAL_UPSTREAM"] ?? "fake";

const tested = {
  suite,
  provider: URL.canParse(upstream) ? new URL(upstream).hostname : upstream,
  model: process.env["EVAL_MODEL"] ?? "claude-sonnet-5-6",
};

const tasks = TASKS.filter(
  (task) => values.tasks === "" || values.tasks.split(",").includes(task.id),
);

/** The default workspace: half a processor and 4 GB. Only the agent's commands go in (`stand-ins.ts`). */
const SMALL = `for c in cpu memory; do mkdir -p /sys/fs/cgroup/$c/$RUN; done
echo 100000 > /sys/fs/cgroup/cpu/$RUN/cpu.cfs_period_us
echo 50000 > /sys/fs/cgroup/cpu/$RUN/cpu.cfs_quota_us
echo 4G > /sys/fs/cgroup/memory/$RUN/memory.limit_in_bytes
export EVAL_BOX=$RUN`;

/** A new network has its loopback off. */
const LOOPBACK = `python3 -c 'import fcntl, socket, struct
fcntl.ioctl(socket.socket(), 0x8914, struct.pack("16sH14x", b"lo", 1))'`;

/** Its own /workspace, /opt/farstep, /var/farstep, home and /tmp, on the disk of the results. */
const ALONE = `for d in /workspace /opt/farstep /var/farstep /root/eval-home /tmp; do
  mkdir -p "$d" "$OUT/box$d"; mount --bind "$OUT/box$d" "$d"
done`;

const DATE = "2026-12-01T12:00:00Z";

const sh = (cwd: string, command: string) =>
  execFileSync("sh", ["-ec", command], {
    cwd,
    // One date, so that all copies of the start commit are the same commit.
    env: { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE },
    stdio: ["ignore", "ignore", "inherit"],
  });

/** The code of a task, at its start. Before the mounts: a link cannot go from one to another. */
const prepare = (task: Task, workspace: string) => {
  const dir = join(workspace, task.code === "app" ? "splitly" : "farstep");

  mkdirSync(dir, { recursive: true });

  if (task.code === "app") {
    cpSync(join(ROOT, "scripts/agent-work/app"), dir, { recursive: true });
    sh(dir, "git init -q -b main . && git add -A && git commit -qm Splitly");
  } else
    // Only the start commit, so that a later fix cannot be read, and this checkout's packages.
    sh(
      dir,
      `git init -q -b main . && git fetch -q --depth 1 "file://${ROOT}" ${BASE} && git reset -q --hard FETCH_HEAD && rm -f .git/FETCH_HEAD
      for d in $(cd "${ROOT}" && ls -d node_modules packages/*/node_modules); do cp -al "${ROOT}/$d" "$d"; done`,
    );

  sh(dir, "git tag start && git checkout -q -b work");
};

mkdirSync(values.out, { recursive: true });

const SOCKET = join(values.out, "meter.sock");

// A test that was stopped leaves its socket.
rmSync(SOCKET, { force: true });

const meter = spawn(
  "bun",
  [join(import.meta.dirname, "meter.ts"), join(values.out, "usage.jsonl"), values.limit, SOCKET],
  {
    stdio: "inherit",
  },
);

await Bun.sleep(1000);

const jobs = Array.from({ length: Number(values.repeat) }, (_, repeat) =>
  tasks.flatMap((task) =>
    SIDES.map((side) => ({ side, task, run: `${side.name}-${task.id}-${repeat + 1}` })),
  ),
)
  .flat()
  .filter(({ run }) => !existsSync(join(values.out, run, "result.json")));

const one = ({ side, task, run }: (typeof jobs)[number]) =>
  new Promise<void>((done) => {
    const out = join(values.out, run);
    const startedAt = Date.now();

    prepare(task, join(out, "box/workspace"));

    // Each thread starts from a copy of this one.
    if (side.kind === "flow") {
      prepare(task, join(out, "copy"));
      sh(out, "mv copy/* start && rmdir copy");
    }

    const child = spawn(
      "unshare",
      [
        // Its own mounts, processes and ports, so that no run meets the test server of another.
        "-mnpf",
        "--mount-proc",
        "sh",
        "-ec",
        `${ALONE}\n${LOOPBACK}\n${side.small ? SMALL : ""}\nexec timeout 2400 bun ${join(import.meta.dirname, "run.ts")} ${side.kind} ${task.id} ${out} ${side.tree} > ${out}/log.txt 2>&1`,
      ],
      {
        // Only the meter gets the key: the agents that are tested can read their environment.
        env: {
          ...process.env,
          EVAL_KEY: undefined,
          FARSTEP_TEST_ANTHROPIC_KEY: undefined,
          RUN: run,
          OUT: out,
          EVAL_METER: SOCKET,
          EVAL_ALONE: "1",
        },
        stdio: "inherit",
      },
    );

    child.on("exit", (code) => {
      const file = join(out, "result.json");
      const result = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

      if (result !== null)
        writeFileSync(
          file,
          JSON.stringify(
            {
              ...result,
              ...tested,
              side: side.name,
              revision: revisions.get(side.tree),
              startedAt,
            },
            null,
            2,
          ),
        );

      console.log(
        run,
        result === null
          ? `failed (${code}): see ${out}/log.txt`
          : `${result.passed}/${result.of} in ${result.seconds.join(" + ")} s, ${result.calls.join(" + ")} calls`,
      );
      done();
    });
  });

await Promise.all(
  Array.from({ length: Number(values.parallel) }, async () => {
    for (let next = jobs.shift(); next !== undefined; next = jobs.shift()) await one(next);
  }),
);

meter.kill();
