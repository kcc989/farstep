#!/usr/bin/env bun
/**
 * Verifier eval: how many planted faults does the verifier find on a given model, and how many
 * right changes does it refuse? It has the verifier's own prompt, checkout, result rules and
 * browser, on small apps in scripts/verify-eval/.
 *
 *   sudo bun scripts/verify-eval.ts                     # the cases that the prompt never saw
 *   bun scripts/verify-eval.ts --set tuned --only csv   # those it was written with, by name
 *   bun scripts/verify-eval.ts --model @cf/zai-org/glm-5.3 --repeat 2 --usd 1
 *   bun scripts/verify-eval.ts --plan                   # a check plan first, then the wide run
 *
 * It needs Linux and root: each case runs in namespaces of its own, with no network. The model is
 * the one of scripts/play/model.ts: OPENROUTER_API_KEY, or CLOUDFLARE_API_TOKEN for Workers AI.
 * Runs on demand only: never in CI on push. Transcripts are in test-results/verify-eval/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, type Case } from "./verify-eval/cases.ts";
import { run, type Outcome } from "./verify-eval/run.ts";
import { spent } from "./verify-eval/model.ts";

const args = process.argv.slice(2);

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));

const flag = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`);

  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

const set = flag("set", "unseen");
const only = flag("only", "").split(",");
const repeat = Number(flag("repeat", "1"));
const width = Number(flag("width", "4"));
const most = Number(flag("usd", "2"));
const withPlan = args.includes("--plan");

const wanted = CASES.filter(
  (item) =>
    (set === "all" || item.tuned === (set === "tuned")) &&
    only.some((word) => item.id.includes(word)),
);

const queue = Array.from({ length: repeat }, () => wanted).flat();

/** What the run says about the change. */
const verdictOf = (item: Case, outcome: Outcome) => {
  const failed = (outcome.proof ?? []).filter((one) => one.result === "failed");

  if (outcome.proof === null) return "no result";

  if (failed.length === 0)
    return outcome.proof.some((one) => one.result === "blocked")
      ? "not run"
      : item.fault === null
        ? "right"
        : "MISSED";

  if (item.fault === null) return "WRONG REFUSAL";

  return failed.some((one) =>
    item.signs?.test(`${one.title}\n${one.text}\n${one.notes}\n${one.output}`),
  )
    ? "found"
    : "OTHER FAULT";
};

const OUT = join(import.meta.dirname, "../test-results/verify-eval");

mkdirSync(OUT, { recursive: true });

const rows: Array<{ readonly item: Case; readonly verdict: string; readonly outcome: Outcome }> =
  [];

const worker = async () => {
  for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
    if (spent.usd >= most) return;

    const outcome = await run(item, flag("model", ""), withPlan);
    const verdict = verdictOf(item, outcome);

    rows.push({ item, verdict, outcome });
    writeFileSync(
      join(OUT, `${item.id}-${rows.length}.md`),
      `# ${item.id}: ${verdict}\n\nPlanted: ${item.fault ?? "nothing"}\n\n${outcome.transcript}`,
    );
    console.log(
      `${verdict.padEnd(14)} ${item.id.padEnd(22)} ${String(outcome.steps).padStart(3)} steps ${String(Math.round(outcome.seconds)).padStart(4)} s  $${outcome.usd.toFixed(4)}`,
    );

    for (const one of outcome.proof ?? [])
      if (one.result !== "passed")
        console.log(`    ${one.result}: ${one.title}\n      ${one.notes.replaceAll("\n", " ")}`);
  }
};

await Promise.all(Array.from({ length: width }, worker));

const count = (planted: boolean, verdict: string) =>
  rows.filter((row) => (row.item.fault !== null) === planted && row.verdict === verdict).length;

const planted = rows.filter(({ item }) => item.fault !== null).length;

/** Changes in which a claim of the check plan failed. */
const refusedByPlan = (isPlanted: boolean) =>
  rows.filter(
    ({ item, outcome }) =>
      (item.fault !== null) === isPlanted &&
      outcome.plan.results.some((one) => one.result === "failed"),
  ).length;

if (withPlan)
  console.log(`
Plans that were played:  ${rows.filter(({ outcome }) => outcome.plan.playedAt !== null).length} of ${rows.length}
Faults that a plan saw:  ${refusedByPlan(true)} of ${planted}
Right changes refused:   ${refusedByPlan(false)} of ${rows.length - planted}`);

console.log(`
Faults found:            ${count(true, "found")} of ${planted}
Right changes refused:   ${count(false, "WRONG REFUSAL")} of ${rows.length - planted}
With no clear result:    ${rows.filter(({ verdict }) => verdict === "no result" || verdict === "not run").length}
Cost:                    $${spent.usd.toFixed(3)}, $${(spent.usd / Math.max(1, rows.length)).toFixed(4)} for each change`);
