/**
 * Farstep against native Claude Code on the same tasks, model and machine (docs/native-eval.md).
 *
 *   bun scripts/native-eval/all.ts --out /tmp/eval --main <tree before the fixes> --repeat 3 --limit 30
 *
 * Needs root on Linux, for a mount namespace and a control group for each run.
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BASE, type Task, TASKS } from "./tasks.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "/tmp/native-eval" },
    main: { type: "string", default: "" },
    repeat: { type: "string", default: "3" },
    limit: { type: "string", default: "0" },
    sides: { type: "string", default: "" },
    tasks: { type: "string", default: "" },
    parallel: { type: "string", default: "3" },
  },
});

const ROOT = join(import.meta.dirname, "../..");

/** From native to Farstep as it is used, so that each step names what it adds. */
const SIDES = [
  { name: "native", kind: "native", tree: ROOT, small: false },
  // Farstep's prompt, tools and turn scripts. The owner writes to the thread.
  { name: "thread", kind: "worker", tree: values.main, small: false },
  // Also the project chat between the owner and the thread, and the default workspace.
  { name: "today", kind: "flow", tree: values.main, small: true },
  { name: "fixed", kind: "flow", tree: ROOT, small: false },
].filter((side) => values.sides === "" || values.sides.split(",").includes(side.name));

const tasks = TASKS.filter(
  (task) => values.tasks === "" || values.tasks.split(",").includes(task.id),
);

/** The default workspace: half a processor and 4 GB. Only the agent's commands go in (`stand-ins.ts`). */
const SMALL = `for c in cpu memory; do mkdir -p /sys/fs/cgroup/$c/$RUN; done
echo 100000 > /sys/fs/cgroup/cpu/$RUN/cpu.cfs_period_us
echo 50000 > /sys/fs/cgroup/cpu/$RUN/cpu.cfs_quota_us
echo 4G > /sys/fs/cgroup/memory/$RUN/memory.limit_in_bytes
export EVAL_BOX=$RUN`;

/** Its own /workspace, /opt/farstep, /var/farstep and home, on the disk of the results. */
const ALONE = `for d in /workspace /opt/farstep /var/farstep /root/eval-home; do
  mkdir -p "$d" "$OUT/box$d"; mount --bind "$OUT/box$d" "$d"
done`;

const sh = (cwd: string, command: string) =>
  execFileSync("sh", ["-ec", command], { cwd, stdio: ["ignore", "ignore", "inherit"] });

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

const meter = spawn(
  "bun",
  [join(import.meta.dirname, "meter.ts"), join(values.out, "usage.jsonl"), values.limit],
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

    prepare(task, join(out, "box/workspace"));

    const child = spawn(
      "unshare",
      [
        "-m",
        "sh",
        "-ec",
        `${ALONE}\n${side.small ? SMALL : ""}\nexec timeout 2400 bun ${join(import.meta.dirname, "run.ts")} ${side.kind} ${task.id} ${out} ${side.tree} > ${out}/log.txt 2>&1`,
      ],
      { env: { ...process.env, RUN: run, OUT: out }, stdio: "inherit" },
    );

    child.on("exit", (code) => {
      const file = join(out, "result.json");
      const result = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

      if (result !== null)
        writeFileSync(file, JSON.stringify({ ...result, side: side.name }, null, 2));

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
