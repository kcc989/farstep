/**
 * Saved results of the live suites as reports of the same form. It takes names, checks and
 * numbers, and leaves out what the model wrote.
 */
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type Attempt, FORMAT, NOT_MEASURED, type Report, Unusable } from "./report.ts";

const Check = Schema.Struct({ name: Schema.String, ok: Schema.Boolean });

/** `result.json` of `scripts/native-eval/all.ts`. */
const NativeResult = Schema.Struct({
  run: Schema.String,
  side: Schema.String,
  task: Schema.String,
  seconds: Schema.Array(Schema.Finite),
  calls: Schema.Array(Schema.Int),
  checks: Schema.Array(Check),
  revision: Schema.String,
  suite: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  startedAt: Schema.Number,
});

/** One model call in `usage.jsonl` (`meter.ts`). */
const Call = Schema.Struct({
  run: Schema.String,
  at: Schema.Number,
  usd: Schema.Finite,
  input_tokens: Schema.optional(Schema.Int),
  output_tokens: Schema.optional(Schema.Int),
  cache_read_input_tokens: Schema.optional(Schema.Int),
  cache_creation_input_tokens: Schema.optional(Schema.Int),
});

/** What `scripts/route-eval.ts --out` writes. */
const RouteResults = Schema.Struct({
  backend: Schema.String,
  model: Schema.String,
  revision: Schema.String,
  suite: Schema.String,
  runs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      attempt: Schema.Int,
      ms: Schema.Finite,
      verdict: Schema.NullOr(Schema.Struct({ routeOk: Schema.Boolean, handoffOk: Schema.Boolean })),
    }),
  ),
});

const read = <A>(schema: Schema.Codec<A, string>, text: string, file: string): A =>
  Result.getOrThrowWith(
    Schema.decodeUnknownResult(schema)(text),
    ({ message }) =>
      new Unusable(
        `${file} cannot be used, so run it again. A result from before reports has no revision.\n${message}`,
      ),
  );

const reportOf = (harness: string, attempts: ReadonlyArray<Attempt>): Report => {
  const [first] = attempts;

  if (first === undefined) throw new Unusable(`No results of ${harness}`);

  const old = attempts.find((one) => one.revision !== first.revision || one.suite !== first.suite);

  if (old !== undefined)
    throw new Unusable(
      `${harness} has results of ${first.revision} and of ${old.revision}, or of other cases. Remove the old ones and run them again.`,
    );

  return {
    format: FORMAT,
    kind: "live",
    harness,
    revision: first.revision,
    suite: first.suite,
    createdAt: new Date().toISOString(),
    attempts,
    controls: [],
  };
};

export const fromNative = (folder: string, side: string): Report => {
  const log = join(folder, "usage.jsonl");

  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .flatMap((line) => (line === "" ? [] : [read(Schema.fromJsonString(Call), line, log)]))
    : [];

  const attempts = globSync("*/result.json", { cwd: folder })
    .toSorted()
    .flatMap((file): ReadonlyArray<Attempt> => {
      if (!file.startsWith(`${side}-`)) return [];

      const result = read(
        Schema.fromJsonString(NativeResult),
        readFileSync(join(folder, file), "utf8"),
        file,
      );

      const repeat = Number(result.run.split("-").at(-1));

      // An earlier try with the same name can have calls in the log too.
      const own = calls.filter((call) => call.run === result.run && call.at >= result.startedAt);

      const total = (value: (call: typeof Call.Type) => number | undefined) =>
        own.length === 0 ? null : own.reduce((sum, call) => sum + (value(call) ?? 0), 0);

      const costUsd = total((call) => call.usd);

      return [
        {
          case: result.task,
          provider: result.provider,
          model: result.model,
          // The first run fills the provider's cache (docs/native-eval.md).
          cache: repeat === 1 ? "cold" : "warm",
          repeat,
          revision: result.revision,
          suite: result.suite,
          status: result.checks.every((check) => check.ok) ? "passed" : "failed",
          reason: null,
          known: false,
          checks: result.checks.map(({ name, ok }) => ({ name, ok })),
          metrics: {
            durationMs: Math.round(result.seconds.reduce((sum, one) => sum + one, 0) * 1000),
            inputTokens: total((call) => call.input_tokens),
            outputTokens: total((call) => call.output_tokens),
            cacheReadTokens: total((call) => call.cache_read_input_tokens),
            cacheWriteTokens: total((call) => call.cache_creation_input_tokens),
            toolCalls: result.calls.reduce((sum, one) => sum + one, 0),
            costUsd,
            interventions: null,
          },
          costKind: costUsd === null ? null : "actual",
        },
      ];
    });

  return reportOf(`native-eval:${side}`, attempts);
};

export const fromRoute = (file: string): Report => {
  const { backend, model, revision, runs, suite } = read(
    Schema.fromJsonString(RouteResults),
    readFileSync(file, "utf8"),
    file,
  );

  return reportOf(
    "route-eval",
    runs
      .toSorted((a, b) => a.id.localeCompare(b.id) || a.attempt - b.attempt)
      .map(({ attempt, id, ms, verdict }) => ({
        case: id,
        provider: backend,
        model,
        cache: "unknown",
        repeat: attempt + 1,
        revision,
        suite,
        status: verdict?.handoffOk === true ? "passed" : "failed",
        reason: verdict === null ? "The provider gave no answer." : null,
        known: false,
        checks: [
          { name: "the routes are right", ok: verdict?.routeOk === true },
          { name: "the handoff is right", ok: verdict?.handoffOk === true },
        ],
        metrics: { ...NOT_MEASURED, durationMs: ms },
        costKind: null,
      })),
  );
};
