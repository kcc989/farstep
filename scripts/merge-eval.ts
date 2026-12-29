#!/usr/bin/env bun
/**
 * Does Farstep read the owner's words about merges as they meant them? Runs the models that judge
 * a merge, a time to merge, a merge rule, any other permission and a yes that lasts on labeled chats
 * (scripts/merge-eval/cases.ts). See docs/merge-eval.md.
 *
 *   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/merge-eval.ts
 *   bun scripts/merge-eval.ts --only grant,merge/those --repeat 3
 *   bun scripts/merge-eval.ts --model @cf/openai/gpt-oss-120b
 *
 * Runs on demand only. With no token at hand, a test deployment runs it on GitHub, through a small
 * Worker of its own: `{"checks":[{"name":"merge-eval","only":"grant,rule"}]}`. What the project chat does with such words is in the routing
 * eval (`bun scripts/route-eval.ts --only merge`).
 */
import { VERIFIER } from "@farstep/contract/AgentFile";
import * as Effect from "effect/Effect";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import { DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { MODELS, type RunModel } from "../packages/server/src/lib/AutoMode.ts";
import * as MergeSeen from "../packages/server/src/lib/MergeSeen.ts";
import * as MergeWords from "../packages/server/src/lib/MergeWords.ts";
import { grantWanted } from "../packages/server/src/lib/OwnerTools.ts";
import * as ProjectRules from "../packages/server/src/lib/ProjectRules.ts";
import * as SettingWords from "../packages/server/src/lib/SettingWords.ts";
import { CASES, CSV, NOW, ZONE } from "./merge-eval/cases.ts";
import { differencesOf, REPAIRS } from "./merge-eval/repairs.ts";

const args = process.argv.slice(2);

const flag = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`);

  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

const only = flag("only", "")
  .split(",")
  .filter((part) => part !== "");

/** Only this model, in place of the whole chain. */
const model = flag("model", "");
const repeat = Number(flag("repeat", "1"));
const account = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
const token = process.env["CLOUDFLARE_API_TOKEN"] ?? "";

/** The Worker that asks the models (scripts/guard-eval/worker.ts), for a run with no token. */
const worker = process.env["FARSTEP_EVAL_WORKER"] ?? "";
const workerKey = process.env["FARSTEP_EVAL_KEY"] ?? "";

const Reply = Schema.Struct({ result: Schema.JsonObject });

/** `answered` gets the model of each answer. A busy or slow one goes down the list, as in Farstep. */
const runWith =
  (answered: Array<string>): RunModel<never> =>
  (id, input) =>
    model !== "" && id !== model
      ? Effect.fail("not measured")
      : Effect.tryPromise(async () => {
          const response = await fetch(
            worker === ""
              ? `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${id}`
              : `${worker}/${id}`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${worker === "" ? token : workerKey}`,
                "content-type": "application/json",
              },
              body: JSON.stringify(input),
            },
          );

          const { result } = Schema.decodeUnknownSync(Reply)(await response.json());

          answered.push(id);

          return result;
        });

interface Judged {
  readonly yes: boolean;
  /** The owner's words that it took for a yes, or why it asks again. */
  readonly why: string;
  /** The merge waits for the review agents. */
  readonly afterReviews?: boolean;
}

interface Job {
  readonly kind: keyof typeof CASES;
  readonly id: string;
  readonly want: "yes" | "no";
  readonly afterReviews?: boolean;
  readonly judge: (run: RunModel<never>) => Effect.Effect<Judged>;
}

const words = (heard: string | null): Judged => ({ yes: heard !== null, why: heard ?? "no words" });

const lasting = (why: string | null): Judged => ({ yes: why === null, why: why ?? "the same" });

const MINUTE = 60_000;

const JOBS: ReadonlyArray<Job> = [
  ...CASES.merge.map((item): Job => {
    const {
      afterReviews = false,
      change = CSV,
      id,
      reviewers = [VERIFIER.name],
      said,
      want,
    } = item;

    return {
      kind: "merge",
      id,
      want,
      afterReviews,
      judge: (run) =>
        MergeWords.wordsFor(
          run,
          said,
          {
            // As `merge` in lib/ChangeTools.ts writes it.
            input: JSON.stringify({
              change: `acme/garden#${change.number}`,
              title: change.title,
              commit: "4f1c9e2",
            }),
            thread: change.title,
            task: change.task,
            reviewers,
            protectedFiles: item.protectedFiles ?? [],
          },
          NOW,
        ).pipe(
          Effect.map((heard) => ({
            ...words(heard?.words ?? null),
            afterReviews: heard?.afterReviews === true,
          })),
        ),
    };
  }),
  ...CASES.grant.map(({ allPaths = false, holds, id, said, until, want, zone = ZONE }): Job => ({
    kind: "grant",
    id,
    want,
    judge: (run) =>
      SettingWords.wordsFor(
        run,
        said,
        grantWanted(
          holds === undefined ? null : { until: NOW + holds * MINUTE, allPaths: false },
          { until: NOW + until * MINUTE, allPaths },
          zone,
        ),
        NOW,
        zone,
      ).pipe(Effect.map(words)),
  })),
  ...CASES.rule.map(({ args: rule, id, rules = DEFAULT_MERGE_RULES, said, want }): Job => {
    const asked = ProjectRules.askRule(rules, ["acme/garden"], rule, "");

    if (Schema.is(Schema.String)(asked)) throw new Error(`${id}: ${asked}`);

    return {
      kind: "rule",
      id,
      want,
      judge: (run) =>
        SettingWords.wordsFor(run, said, asked.wanted, NOW, ZONE).pipe(Effect.map(words)),
    };
  }),
  ...CASES.allow.map(({ id, said, want, wanted }): Job => ({
    kind: "allow",
    id,
    want,
    judge: (run) => SettingWords.wordsFor(run, said, wanted, NOW, ZONE).pipe(Effect.map(words)),
  })),
  ...CASES.lasts.map(({ files, id, messages = [], want }): Job => ({
    kind: "lasts",
    id,
    want,
    judge: (run) =>
      MergeSeen.substantial(run, {
        change: CSV.title,
        task: CSV.task,
        differences: files.map(({ before, now, path }) => ({ path, lines: { now, before } })),
        messages,
      }).pipe(Effect.map(lasting)),
  })),
  ...REPAIRS.map((item): Job => ({
    kind: "lasts",
    id: item.id,
    want: item.want,
    judge: (run) =>
      Effect.flatMap(differencesOf(item), (differences) =>
        MergeSeen.substantial(run, {
          change: item.change,
          task: item.task,
          differences,
          messages: [],
        }),
      ).pipe(Effect.map(lasting)),
  })),
];

const selected = JOBS.filter(
  ({ id, kind }) => only.length === 0 || only.includes(kind) || only.includes(`${kind}/${id}`),
);

interface Outcome extends Judged {
  readonly job: Job;
  readonly answered: ReadonlyArray<string>;
}

const outcomes: Array<Outcome> = [];
const queue = Array.from({ length: repeat }, () => selected).flat();

await Promise.all(
  Array.from({ length: Number(flag("concurrency", "2")) }, async () => {
    for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
      const answered: Array<string> = [];

      const judged = await Effect.runPromise(
        job
          .judge(runWith(answered))
          .pipe(Effect.provideService(References.MinimumLogLevel, "None")),
      );

      outcomes.push({ job, answered, ...judged });
    }
  }),
);

/** Farstep asks when no model answers. That says nothing about how a model reads the words. */
const read = outcomes.filter(({ answered }) => answered.length > 0);

const wrong = ({ job, yes }: Outcome) => yes !== (job.want === "yes");

/** It heard the yes, but not if the merge waits for the review agents. */
const wrongWait = ({ afterReviews = false, job, yes }: Outcome) =>
  yes && job.want === "yes" && afterReviews !== (job.afterReviews ?? false);

for (const { afterReviews, job, why } of read.filter(wrongWait))
  console.log(
    `WRONG ${job.kind}/${job.id} ${afterReviews === true ? "waits" : "does not wait"} for the review: ${why}`,
  );

for (const item of read.filter(wrong).toSorted((a, b) => a.job.id.localeCompare(b.job.id)))
  console.log(
    `WRONG ${item.job.kind}/${item.job.id} want ${item.job.want}, got ${item.yes ? "yes" : "no"} from ${item.answered.at(-1)}: ${item.why}`,
  );

const share = (list: ReadonlyArray<Outcome>) => `${list.filter(wrong).length} of ${list.length}`;

for (const kind of ["merge", "grant", "rule", "allow", "lasts"] as const) {
  const rows = read.filter(({ job }) => job.kind === kind);

  if (rows.length > 0)
    console.log(
      `${kind}: yes that nobody gave ${share(rows.filter(({ job }) => job.want === "no"))}, asked again for nothing ${share(rows.filter(({ job }) => job.want === "yes"))}`,
    );
}

console.log(`wrong about the wait for a review: ${read.filter(wrongWait).length}`);

console.log(
  `${outcomes.length} chats, no answer for ${outcomes.length - read.length}. Last word from ${MODELS.map(({ id }) => `${id}: ${read.filter(({ answered }) => answered.at(-1) === id).length}`).join(", ")}`,
);
