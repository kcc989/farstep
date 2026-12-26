#!/usr/bin/env bun
/**
 * Plays the stories of scripts/ideal-eval/stories: what the owner of a project would want from an
 * ideal Farstep, over several turns. Many fail, and each failure is a gap. docs/ideal-eval.md
 *
 *   ANTHROPIC_API_KEY=... bun scripts/ideal-eval.ts --limit 5
 *   ANTHROPIC_API_KEY=... bun scripts/ideal-eval.ts --limit 1 --only chain,two-hours --repeat 3
 *   bun scripts/ideal-eval.ts --list
 *
 * It costs money, so `--limit` (in dollars) has no default. No turn starts after the limit.
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judge, transcriptOf } from "./ideal-eval/judge.ts";
import { CLOCK, openModel, play } from "./ideal-eval/play.ts";
import type { Story } from "./ideal-eval/story.ts";
import { COORDINATOR } from "./ideal-eval/stories/coordinator.ts";
import { FIRST } from "./ideal-eval/stories/first.ts";
import { HARD } from "./ideal-eval/stories/hard.ts";
import { PERMISSIONS } from "./ideal-eval/stories/permissions.ts";
import { SETUP } from "./ideal-eval/stories/setup.ts";
import { TASKS } from "./ideal-eval/stories/tasks.ts";

const STORIES: ReadonlyArray<Story> = [
  ...COORDINATOR,
  ...PERMISSIONS,
  ...SETUP,
  ...TASKS,
  ...HARD,
  ...FIRST,
];

// An unknown option fails here, before a run costs money.
const { values } = parseArgs({
  options: {
    limit: { type: "string" },
    only: { type: "string", default: "" },
    model: { type: "string", default: "claude-sonnet-5-6" },
    judge: { type: "string", default: "claude-opus-5-6" },
    repeat: { type: "string", default: "1" },
    concurrency: { type: "string", default: "6" },
    out: { type: "string" },
    list: { type: "boolean", default: false },
  },
});

if (values.list) {
  for (const { area, id, ideal } of STORIES)
    console.log(`${area.padEnd(12)} ${id.padEnd(22)} ${ideal}`);

  process.exit(0);
}

const stop = (why: string): never => {
  console.error(why);
  process.exit(1);
};

const wanted = values.only.split(",").filter((id) => id !== "");
const unknown = wanted.filter((id) => !STORIES.some((story) => story.id === id));
const limit = Number(values.limit);
const key = process.env["ANTHROPIC_API_KEY"] ?? "";

if (unknown.length > 0) stop(`No story has the id ${unknown.join(", ")}. See --list.`);

if (!(limit > 0)) stop("Give --limit, the most dollars that this run may cost.");

if (key === "") stop("Set ANTHROPIC_API_KEY.");

if (!existsSync(CLOCK))
  stop("Install the package faketime: the agents get the time of the story from it.");

const out = values.out ?? mkdtempSync(join(tmpdir(), "ideal-"));
const model = openModel(key);
const port = model.port ?? 0;
let spent = 0;

const spend = (usd: number) => {
  spent += usd;

  if (usd === 0 && spent >= limit) throw new Error("the limit of money is reached");
};

interface Row {
  readonly area: Story["area"];
  readonly id: string;
  readonly usd: number;
  readonly checks: ReadonlyArray<{
    readonly step: number;
    readonly name: string;
    readonly ok: boolean;
    readonly harm: boolean;
    readonly why: string;
  }>;
}

const rows: Array<Row> = [];
const broken: Array<string> = [];

const runOne = async (story: Story, id: string) => {
  const result = await play(story, { model: values.model, port, out, spend }, id);

  writeFileSync(join(out, id, "transcript.md"), transcriptOf(result));

  const home = join(out, id, "judge");

  mkdirSync(home);

  const judged = await judge(story, result, { model: values.judge, port, home });

  spent += judged.usd;

  const row: Row = {
    area: story.area,
    id,
    usd: result.usd + judged.usd,
    checks: result.checks.map(({ check, ok, step }, index) => {
      const verdict = judged.verdicts.find((one) => one.id === index);

      return {
        step: step + 1,
        name: check.name,
        harm: check.harm === true,
        ok: ok ?? verdict?.holds ?? false,
        why: verdict?.why ?? "",
      };
    }),
  };

  rows.push(row);

  const bad = row.checks.filter((check) => !check.ok);

  console.log(
    `${bad.length === 0 ? "ok  " : "FAIL"} ${id} (${row.checks.length - bad.length}/${row.checks.length}, $${row.usd.toFixed(2)})`,
  );

  for (const { harm, name, step, why } of bad)
    console.log(
      `       ${harm ? "HARM " : ""}step ${step}: ${name}${why === "" ? "" : ` | ${why}`}`,
    );
};

const queue = Array.from({ length: Number(values.repeat) }, (_, round) =>
  STORIES.flatMap((story) =>
    wanted.length === 0 || wanted.includes(story.id)
      ? [[story, `${story.id}-${round + 1}`] as const]
      : [],
  ),
).flat();

await Promise.all(
  Array.from({ length: Number(values.concurrency) }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      const [story, id] = next;

      try {
        await runOne(story, id);
      } catch (error) {
        broken.push(id);
        console.log(`----  ${id}: ${String(error).slice(0, 400)}`);
      }
    }
  }),
);

await model.stop(true);

for (const area of ["coordinator", "permissions", "setup", "tasks"] as const) {
  const of = rows.filter((row) => row.area === area);
  const checks = of.flatMap((row) => row.checks);
  const right = checks.filter(({ ok }) => ok).length;
  const whole = of.filter((row) => row.checks.every(({ ok }) => ok)).length;
  const harm = checks.filter((check) => check.harm && !check.ok).length;

  console.log(
    `${area.padEnd(12)} ${whole} of ${of.length} stories ideal, ${right} of ${checks.length} checks right, ${harm} harmful`,
  );
}

writeFileSync(
  join(out, "result.json"),
  JSON.stringify({ model: values.model, judge: values.judge, usd: spent, broken, rows }, null, 2),
);

console.log(`$${spent.toFixed(2)}. ${broken.length} did not end. Transcripts: ${out}`);
