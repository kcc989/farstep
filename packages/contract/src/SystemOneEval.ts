import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ShadowRecord } from "./SystemOne.ts";

/**
 * Scoring for the System One adoption rule (docs/system-one.md). Pure, so the
 * eval script, the CLI and any client score labeled examples the same way.
 */

const Scalar = Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number])));

/** Fields that decide whether an answer is right. Free text (summary, cause) is not scored. */
const ExtractScored = Schema.Struct({
  outcome: Scalar,
  prUrl: Scalar,
  branch: Scalar,
  testsPassed: Scalar,
  testsFailed: Scalar,
});

const DecideScored = Schema.Struct({ action: Scalar, threadId: Scalar });

export interface ScoredField {
  readonly field: string;
  readonly value: string | number | null;
}

const decodeExtract = Schema.decodeUnknownOption(ExtractScored);
const decodeDecide = Schema.decodeUnknownOption(DecideScored);

/** The scored fields of an answer or label, in a fixed order; None when it is not an answer. */
export const scoredFields = (
  kind: ShadowRecord["kind"],
  value: Schema.Json,
): Option.Option<ReadonlyArray<ScoredField>> =>
  value === null
    ? Option.none()
    : Match.value(kind).pipe(
        Match.when("extract", () =>
          Option.map(decodeExtract(value), (fields) => [
            { field: "outcome", value: fields.outcome ?? null },
            { field: "prUrl", value: fields.prUrl ?? null },
            { field: "branch", value: fields.branch ?? null },
            { field: "testsPassed", value: fields.testsPassed ?? null },
            { field: "testsFailed", value: fields.testsFailed ?? null },
          ]),
        ),
        Match.when("decide", () =>
          Option.map(decodeDecide(value), (fields) => [
            { field: "action", value: fields.action ?? null },
            { field: "threadId", value: fields.threadId ?? null },
          ]),
        ),
        Match.exhaustive,
      );

/** The adoption rule needs at least this many labeled real examples per call site. */
export const MIN_LABELED = 200;

/** Scored fields where the answer differs from the label; every field when there is no answer. */
export const differences = (
  kind: ShadowRecord["kind"],
  answer: Schema.Json,
  label: Schema.Json,
): ReadonlyArray<string> => {
  const expected = Option.getOrElse(scoredFields(kind, label), () => []);

  return Option.match(scoredFields(kind, answer), {
    onNone: () => expected.map(({ field }) => field),
    onSome: (fields) =>
      expected.flatMap(({ field, value }, index) =>
        fields[index]?.value === value ? [] : [field],
      ),
  });
};

/** True when every scored field of the answer equals the label's. */
export const matches = (kind: ShadowRecord["kind"], answer: Schema.Json, label: Schema.Json) =>
  differences(kind, answer, label).length === 0;

export interface EvalSummary {
  readonly kind: ShadowRecord["kind"];
  readonly total: number;
  readonly labeled: number;
  readonly baselineAccuracy: number | null;
  readonly systemOneAccuracy: number | null;
  readonly systemOneErrors: number;
  readonly systemOneMedianMs: number | null;
  readonly systemOneP95Ms: number | null;
  /** Fields where System One most often differs from the label, most first. */
  readonly systemOneMisses: ReadonlyArray<{ readonly field: string; readonly count: number }>;
  readonly meetsAccuracy: boolean;
  readonly enoughExamples: boolean;
}

const percentile = (sorted: ReadonlyArray<number>, p: number) =>
  sorted.length === 0
    ? null
    : (sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? null);

/**
 * Accuracy of both paths on the labeled records of one kind. Latency is
 * System One's only: the baseline is written inside the agent's own turn.
 */
export const summarize = (
  kind: ShadowRecord["kind"],
  records: ReadonlyArray<ShadowRecord>,
): EvalSummary => {
  const ofKind = records.filter((record) => record.kind === kind);
  const labeled = ofKind.filter((record) => record.label !== null);

  const accuracy = (pick: (record: ShadowRecord) => Schema.Json) =>
    labeled.length === 0
      ? null
      : labeled.filter((record) => matches(kind, pick(record), record.label)).length /
        labeled.length;

  const baselineAccuracy = accuracy((record) => record.baseline);
  const systemOneAccuracy = accuracy((record) => record.systemOne);

  const latencies = ofKind
    .flatMap((record) => (record.systemOneError === null ? [record.systemOneMs] : []))
    .toSorted((left, right) => left - right);

  const missCounts = new Map<string, number>();

  for (const record of labeled)
    for (const field of differences(kind, record.systemOne, record.label))
      missCounts.set(field, (missCounts.get(field) ?? 0) + 1);

  const misses = [...missCounts]
    .map(([field, count]) => ({ field, count }))
    .toSorted((left, right) => right.count - left.count);

  return {
    kind,
    total: ofKind.length,
    labeled: labeled.length,
    baselineAccuracy,
    systemOneAccuracy,
    systemOneErrors: ofKind.filter((record) => record.systemOneError !== null).length,
    systemOneMedianMs: percentile(latencies, 0.5),
    systemOneP95Ms: percentile(latencies, 0.95),
    systemOneMisses: misses,
    meetsAccuracy:
      baselineAccuracy !== null &&
      systemOneAccuracy !== null &&
      systemOneAccuracy >= baselineAccuracy,
    enoughExamples: labeled.length >= MIN_LABELED,
  };
};
