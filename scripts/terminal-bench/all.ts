/**
 * Farstep against Claude Code on Terminal-Bench, through Harbor (docs/terminal-bench.md).
 *
 *   EVAL_UPSTREAM=https://api.anthropic.com/v1 EVAL_KEY=… \
 *     bun scripts/terminal-bench/all.ts --suite <tasks> --tools <programs> --harbor <harbor> --limit 25
 *
 * The three sides of a task run at the same time, so each has the same machine. A trial that has a
 * `result.json` is not done again. No task starts when the money is used up.
 */
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import * as Schema from "effect/Schema";
import { revisionOf } from "../offline-eval/revision.ts";
import { CONTROLS, MODEL, SIDES, TASKS } from "./setup.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "/var/tmp/terminal-bench" },
    suite: { type: "string", default: "" },
    tools: { type: "string", default: "" },
    harbor: { type: "string", default: "harbor" },
    /** This machine's address in a container. */
    address: { type: "string", default: "172.17.0.1" },
    tasks: { type: "string", default: TASKS.join(",") },
    sides: { type: "string", default: Object.keys(SIDES).join(",") },
    limit: { type: "string", default: "0" },
    /** The most for one trial, in USD, and in minutes. */
    each: { type: "string", default: "2" },
    minutes: { type: "string", default: "60" },
  },
});

const ROOT = join(import.meta.dirname, "../..");
const socket = `${values.out}/meter.sock`;
const calls = `${values.out}/calls.jsonl`;

mkdirSync(values.out, { recursive: true });

// An earlier run leaves its socket, and the meter cannot listen on it.
rmSync(socket, { force: true });

const meter = spawn("bun", [`${ROOT}/scripts/native-eval/meter.ts`, calls, values.limit, socket], {
  stdio: "inherit",
  env: { ...process.env, EVAL_RUN_LIMIT: values.each },
});

while (!existsSync(socket)) await Bun.sleep(100);

const door = Bun.serve({
  hostname: values.address,
  port: 0,
  idleTimeout: 0,
  fetch: async (request) => {
    const { pathname, search } = new URL(request.url);

    return fetch(`http://meter${pathname}${search}`, {
      unix: socket,
      method: request.method,
      headers: request.headers,
      body: request.method === "POST" ? await request.text() : null,
    });
  },
});

const Spent = Schema.Struct({ spent: Schema.Number });

const spent = async () =>
  Schema.decodeUnknownSync(Spent)(
    await (await fetch(`http://meter/spent`, { unix: socket })).json(),
  ).spent;

/** The parts of Harbor's result that count here. */
const Trial = Schema.Struct({
  verifier_result: Schema.NullOr(
    Schema.Struct({ rewards: Schema.NullOr(Schema.Record(Schema.String, Schema.Number)) }),
  ),
  exception_info: Schema.NullOr(Schema.Struct({ exception_type: Schema.String })),
  agent_execution: Schema.NullOr(
    Schema.Struct({ started_at: Schema.String, finished_at: Schema.NullOr(Schema.String) }),
  ),
});

const Call = Schema.Struct({
  run: Schema.String,
  usd: Schema.Number,
  status: Schema.Number,
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_input_tokens: Schema.optional(Schema.Number),
  cache_creation_input_tokens: Schema.optional(Schema.Number),
});

const trialOf = (folder: string) => {
  const name = existsSync(folder)
    ? readdirSync(folder).find((one) => existsSync(`${folder}/${one}/result.json`))
    : undefined;

  return name === undefined
    ? null
    : Schema.decodeUnknownSync(Schema.fromJsonString(Trial))(
        readFileSync(`${folder}/${name}/result.json`, "utf8"),
      );
};

const play = async (task: string, side: keyof typeof SIDES) => {
  const id = `${task}-${side}`;
  const box = `${values.out}/boxes/${id}`;

  if (trialOf(`${values.out}/jobs/${id}`) !== null) return;

  // Farstep's container scripts, at the paths that they have in its own workspace.
  mkdirSync(`${box}/var`, { recursive: true });

  for (const part of ["bin", "browser"])
    cpSync(`${ROOT}/packages/server/workspace/${part}`, `${box}/opt/${part}`, { recursive: true });

  const url = `http://${values.address}:${door.port}/r/${id}`;

  const mounts = [
    { type: "bind", source: values.tools, target: "/opt/tb", read_only: true },
    ...(side === "native"
      ? []
      : [
          { type: "bind", source: `${box}/opt`, target: "/opt/farstep" },
          { type: "bind", source: `${box}/var`, target: "/var/farstep" },
        ]),
  ];

  const args = [
    "run",
    "--path",
    `${values.suite}/${task}`,
    "--job-name",
    id,
    "--jobs-dir",
    `${values.out}/jobs`,
    "--agent-import-path",
    `agents:${SIDES[side]}`,
    "--model",
    `anthropic/${MODEL}`,
    "--mounts",
    JSON.stringify(mounts),
    "--n-concurrent",
    "1",
    "--max-retries",
    "0",
    "--yes",
    // The tasks give 8 hours.
    "--agent-timeout-multiplier",
    String(Number(values.minutes) / 480),
    ...(side === "native"
      ? [
          "--ak",
          `reasoning_effort=${CONTROLS.effort}`,
          "--ak",
          "disable_web_search=true",
          "--ae",
          "ENABLE_TOOL_SEARCH=true",
          "--ae",
          "DISABLE_AUTOUPDATER=1",
        ]
      : []),
  ];

  const child = Bun.spawn([values.harbor, ...args], {
    env: {
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      PYTHONPATH: import.meta.dirname,
      PYTHONDONTWRITEBYTECODE: "1",
      // Else each start waits a minute for a price list. The meter counts the cost.
      LITELLM_LOCAL_MODEL_COST_MAP: "True",
      ANTHROPIC_BASE_URL: url,
      // Not "x": Harbor hides this text wherever it stands in its results.
      ANTHROPIC_API_KEY: "no-key-the-meter-has-it",
      TB_ADDRESS: values.address,
      TB_METER: url,
      TB_BOX: box,
      TB_COMMIT: revisionOf(ROOT),
    },
    stdin: "ignore",
    stdout: Bun.file(`${values.out}/${id}.log`),
    stderr: Bun.file(`${values.out}/${id}.err`),
  });

  await child.exited;
};

const sides = Object.keys(SIDES)
  .filter((side): side is keyof typeof SIDES => side in SIDES)
  .filter((side) => values.sides.split(",").includes(side));

const rowOf = (task: string, side: string) => {
  const id = `${task}-${side}`;
  const trial = trialOf(`${values.out}/jobs/${id}`);

  const used = readFileSync(calls, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => Schema.decodeUnknownSync(Schema.fromJsonString(Call))(line))
    .filter((call) => call.run === id);

  const sum = (of: (call: typeof Call.Type) => number | undefined) =>
    used.reduce((total, call) => total + (of(call) ?? 0), 0);

  const time = trial?.agent_execution;

  return {
    task,
    side,
    reward: trial?.verifier_result?.rewards?.["reward"] ?? null,
    error: trial === null ? "no result" : (trial.exception_info?.exception_type ?? null),
    minutes:
      time?.finished_at == null
        ? null
        : Math.round((Date.parse(time.finished_at) - Date.parse(time.started_at)) / 6000) / 10,
    requests: used.length,
    refused: used.filter((call) => call.status !== 200).length,
    fresh: sum((call) => (call.input_tokens ?? 0) + (call.cache_creation_input_tokens ?? 0)),
    cached: sum((call) => call.cache_read_input_tokens),
    written: sum((call) => call.output_tokens),
    usd: Math.round(sum((call) => call.usd) * 1000) / 1000,
  };
};

const rows = [];

for (const task of values.tasks.split(",")) {
  if (Number(values.limit) > 0 && (await spent()) >= Number(values.limit)) {
    console.log(`${task}: not started, the money is used up`);
    break;
  }

  await Promise.all(sides.map((side) => play(task, side)));

  if (!existsSync(calls)) writeFileSync(calls, "");

  const now = sides.map((side) => rowOf(task, side));

  rows.push(...now);
  console.table(now);
  console.log(`used: ${(await spent()).toFixed(2)} USD`);
  writeFileSync(`${values.out}/results.json`, JSON.stringify(rows, null, 2));
}

meter.kill();

process.exit(0);
