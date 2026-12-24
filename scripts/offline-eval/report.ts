/**
 * The saved result of an evaluation, simulated or live, and what two of them say when they are
 * compared (docs/offline-eval.md). A report has names, counts and numbers only: never a prompt,
 * an answer, a tool's output or a key.
 */
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** Rises when an older report cannot be read as a new one. */
export const FORMAT = 1;

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const Check = Schema.Struct({ name: Schema.String, ok: Schema.Boolean });

/** Null: not known. Zero is a measured zero. */
export const Metrics = Schema.Struct({
  durationMs: Schema.NullOr(Amount),
  inputTokens: Schema.NullOr(Count),
  outputTokens: Schema.NullOr(Count),
  cacheReadTokens: Schema.NullOr(Count),
  cacheWriteTokens: Schema.NullOr(Count),
  toolCalls: Schema.NullOr(Count),
  costUsd: Schema.NullOr(Amount),
  /** Times the work stopped for a person. */
  interventions: Schema.NullOr(Count),
});

export type Metrics = typeof Metrics.Type;

export const NOT_MEASURED: Metrics = {
  durationMs: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  toolCalls: null,
  costUsd: null,
  interventions: null,
};

/** `subscription-estimate`: what the same tokens cost with an API key. Nobody paid it. */
const CostKind = Schema.Literals(["actual", "subscription-estimate"]);

/** One try of one case. */
export const Attempt = Schema.Struct({
  case: Schema.String,
  provider: Schema.String,
  model: Schema.String,
  /** `cold`: a new workspace and an empty prompt cache. `unknown`: the suite does not say. */
  cache: Schema.Literals(["cold", "warm", "unknown"]),
  repeat: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  /** The code and the cases that gave this result. Not the report's own: it is an old result. */
  revision: Schema.String,
  suite: Schema.String,
  status: Schema.Literals(["passed", "failed", "skipped"]),
  /** Why it was skipped, or what is known about the fault that made it fail. */
  reason: Schema.NullOr(Schema.String),
  /** Every check that failed is a fault that this revision is known to have. */
  known: Schema.Boolean,
  checks: Schema.Array(Check),
  metrics: Metrics,
  costKind: Schema.NullOr(CostKind),
});

export type Attempt = typeof Attempt.Type;

/** A trace that is wrong on purpose, and whether the scorer saw it. */
export const Control = Schema.Struct({
  case: Schema.String,
  trace: Schema.String,
  /** The check that has to fail. */
  catches: Schema.String,
  caught: Schema.Boolean,
});

export type Control = typeof Control.Type;

export const Report = Schema.Struct({
  format: Schema.Literal(FORMAT),
  /** `simulated`: scripted events, with no model. It says nothing of how well an agent works. */
  kind: Schema.Literals(["simulated", "live"]),
  /** The suite and its side, such as `native-eval:fixed`. */
  harness: Schema.String,
  /** The commit of the code that was tested, and a hash of what was not committed. */
  revision: Schema.String,
  /** A hash of the cases and the checks. */
  suite: Schema.String,
  createdAt: Schema.String,
  attempts: Schema.Array(Attempt),
  controls: Schema.Array(Control),
});

export type Report = typeof Report.Type;

const decode = Schema.decodeUnknownResult(Schema.fromJsonString(Report));

/** A report that cannot be read or compared. The command ends with 2. */
export class Unusable extends Error {}

const keyOf = (one: Attempt) =>
  [one.case, one.provider, one.model, one.cache, one.repeat].join(" | ");

/** What makes a report wrong in itself: an old result in it, or a result that contradicts itself. */
const faultsOf = (report: Report) => {
  const seen = new Set<string>();

  return report.attempts.flatMap((one) => {
    const key = keyOf(one);
    const faults: Array<string> = [];

    if (seen.has(key)) faults.push(`${key}: two results`);

    seen.add(key);

    if (one.revision !== report.revision)
      faults.push(`${key}: old result of ${one.revision}, not of ${report.revision}`);

    if (one.suite !== report.suite) faults.push(`${key}: old result of other cases or checks`);

    if (one.status === "skipped" ? one.reason === null : one.checks.length === 0)
      faults.push(
        `${key}: ${one.status} with no ${one.status === "skipped" ? "reason" : "checks"}`,
      );

    if (one.status !== "skipped" && (one.status === "passed") !== one.checks.every(({ ok }) => ok))
      faults.push(`${key}: its status is not what its checks say`);

    if ((one.metrics.costUsd === null) !== (one.costKind === null))
      faults.push(`${key}: a cost needs its kind, and only a cost has one`);

    return faults;
  });
};

const refuse = (name: string, faults: ReadonlyArray<string>) => {
  if (faults.length > 0)
    throw new Unusable([`${name} cannot be used:`, ...faults.map((one) => `- ${one}`)].join("\n"));
};

export const parse = (text: string, name = "The report"): Report => {
  const report = Result.getOrThrowWith(
    decode(text),
    (failure) => new Unusable(`${name} cannot be read: ${failure.message}`),
  );

  refuse(name, faultsOf(report));

  return report;
};

/** The report without what differs when the same code runs again. */
export const stable = (report: Report): Report => ({ ...report, createdAt: "" });

const median = (values: ReadonlyArray<number>) => {
  const sorted = values.toSorted((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);

  return sorted.length % 2 === 1
    ? (sorted[half] ?? 0)
    : ((sorted[half - 1] ?? 0) + (sorted[half] ?? 0)) / 2;
};

/** The median, or null when an attempt has no value: a part would look better than the whole. */
const medianOf = (attempts: ReadonlyArray<Attempt>, value: (metrics: Metrics) => number | null) => {
  const values = attempts.flatMap(({ metrics }) => value(metrics) ?? []);

  return values.length === 0 || values.length < attempts.length ? null : median(values);
};

const sum = (...values: ReadonlyArray<number | null>) =>
  values.reduce<number | null>((all, one) => (all === null || one === null ? null : all + one), 0);

export interface Summary {
  readonly passed: number;
  readonly of: number;
  readonly durationMs: number | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly toolCalls: number | null;
  readonly interventions: number | null;
  readonly costPerSuccess: number | null;
  readonly costKind: Attempt["costKind"];
}

/** The numbers of the attempts of one case. Skipped ones do not count. */
export const summaryOf = (all: ReadonlyArray<Attempt>): Summary => {
  const attempts = all.filter((one) => one.status !== "skipped");
  const passed = attempts.filter((one) => one.status === "passed").length;
  const cost = sum(...attempts.map((one) => one.metrics.costUsd));

  return {
    passed,
    of: attempts.length,
    durationMs: medianOf(attempts, (one) => one.durationMs),
    tokensIn: medianOf(attempts, (one) =>
      sum(one.inputTokens, one.cacheReadTokens, one.cacheWriteTokens),
    ),
    tokensOut: medianOf(attempts, (one) => one.outputTokens),
    toolCalls: medianOf(attempts, (one) => one.toolCalls),
    interventions: medianOf(attempts, (one) => one.interventions),
    // What the failed attempts cost is a part of the price of a success.
    costPerSuccess: passed === 0 || cost === null ? null : cost / passed,
    costKind: attempts[0]?.costKind ?? null,
  };
};

const rowKey = (one: Attempt) => [one.case, one.provider, one.model, one.cache].join(" | ");

const rowsOf = (report: Report) => Map.groupBy(report.attempts, rowKey);

export interface Row {
  readonly case: string;
  readonly provider: string;
  readonly model: string;
  readonly cache: Attempt["cache"];
  readonly before: Summary;
  readonly after: Summary;
  readonly result: "same" | "better" | "worse" | "new" | "known fault" | "failing" | "skipped";
}

export interface Comparison {
  readonly before: Report;
  readonly after: Report;
  readonly rows: ReadonlyArray<Row>;
  /** What got worse, in words. */
  readonly regressions: ReadonlyArray<string>;
}

/** Why two reports do not measure the same thing. */
const mismatchOf = (before: Report, after: Report) => {
  const faults: Array<string> = [];

  for (const field of ["kind", "harness", "suite"] as const)
    if (before[field] !== after[field])
      faults.push(`the ${field} differs: ${before[field]} and ${after[field]}`);

  const old = new Map(before.attempts.map((one) => [keyOf(one), one]));
  const now = new Map(after.attempts.map((one) => [keyOf(one), one]));

  for (const key of old.keys()) if (!now.has(key)) faults.push(`only the first has ${key}`);

  for (const key of now.keys()) if (!old.has(key)) faults.push(`only the second has ${key}`);

  for (const [key, one] of old) {
    const other = now.get(key)?.costKind ?? null;

    if (one.costKind !== null && other !== null && one.costKind !== other)
      faults.push(`${key}: ${one.costKind} and ${other} are not the same kind of cost`);
  }

  return faults;
};

/** How often each check passed. */
const checksOf = (attempts: ReadonlyArray<Attempt>) => {
  const passed = new Map<string, number>();

  for (const { checks } of attempts)
    for (const { name, ok } of checks) passed.set(name, (passed.get(name) ?? 0) + (ok ? 1 : 0));

  return passed;
};

/** Compare two reports, or throw `Unusable` when they do not measure the same thing. */
export const compare = (before: Report, after: Report): Comparison => {
  refuse("The first report", faultsOf(before));
  refuse("The second report", faultsOf(after));
  refuse("The comparison", mismatchOf(before, after));

  const others = rowsOf(after);
  const regressions: Array<string> = [];

  const rows = [...rowsOf(before)].flatMap(([key, old]): ReadonlyArray<Row> => {
    const now = others.get(key) ?? [];
    const [first] = old;

    if (first === undefined) return [];

    const was = summaryOf(old);
    const is = summaryOf(now);
    const checks = checksOf(now);
    const worse: Array<string> = [];

    if (is.of < was.of) worse.push(`${key}: ${was.of} attempts ran before, ${is.of} now`);
    else if (was.of > 0) {
      // A case that failed before can still lose one more of its checks.
      for (const [name, count] of checksOf(old))
        if ((checks.get(name) ?? 0) < count)
          worse.push(`${key}: "${name}" passed more often before`);

      if (worse.length === 0 && is.passed < was.passed)
        worse.push(`${key}: ${was.passed} passed before, ${is.passed} now`);
    }

    regressions.push(...worse);

    const failed = now.filter((one) => one.status === "failed");

    return [
      {
        case: first.case,
        provider: first.provider,
        model: first.model,
        cache: first.cache,
        before: was,
        after: is,
        result:
          worse.length > 0
            ? "worse"
            : was.of === 0 && is.of > 0 && failed.length === 0
              ? "new"
              : is.passed > was.passed
                ? "better"
                : is.of === 0
                  ? "skipped"
                  : failed.length === 0
                    ? "same"
                    : failed.every((one) => one.known)
                      ? "known fault"
                      : "failing",
      },
    ];
  });

  for (const { case: id, trace, caught } of before.controls)
    if (
      caught &&
      after.controls.find((one) => one.case === id && one.trace === trace)?.caught !== true
    )
      regressions.push(`${id}: the scorer does not catch the bad trace "${trace}" any more`);

  return { before, after, rows, regressions };
};
