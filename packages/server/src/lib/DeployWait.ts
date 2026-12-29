import type { CheckSummary } from "@farstep/contract/Checks";
import type { MergeRecord } from "@farstep/contract/Merge";
import { sameRepo } from "@farstep/contract/Thread";

/**
 * The deploy of the default branch that a merged change is in, for a thread that waits for it. It is
 * what runs on the commit of the merge: the checks of the Git host, and Farstep's own pipeline.
 */

type State = "none" | "pending" | "success" | "failure";

export interface Deploy {
  readonly state: State;
  /** For "pending": nothing runs, and a person has to approve the rest on the Git host. */
  readonly waits: boolean;
  /** When the merge was. Null: not known. */
  readonly startedAt: number | null;
  /** How long it took after earlier merges. Null: there was none to measure. */
  readonly usualMs: number | null;
}

/** Of the last merges, only so many say how long a deploy takes: the code around it changes. */
const SAMPLES = 5;

/** The middle of the values: one that hung says nothing about the next one. */
export const middle = (values: ReadonlyArray<number>) =>
  values.length === 0
    ? null
    : (values.toSorted((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? null);

/** How long the default branch of a repository took to pass after its last merges. */
export const usual = (records: ReadonlyArray<MergeRecord>, repository: string) =>
  middle(
    records
      .filter((record) => sameRepo(record.repository, repository) && record.after === "passed")
      .toSorted((a, b) => b.at - a.at)
      .flatMap(({ at, endedAt }) => (endedAt === undefined ? [] : [endedAt - at]))
      .slice(0, SAMPLES),
  );

/** All that runs on one commit: one failure fails it, and it passed only when nothing runs. */
export const together = (states: ReadonlyArray<State>): State =>
  (["failure", "pending", "success"] as const).find((state) => states.includes(state)) ?? "none";

export const of = (from: {
  readonly repository: string;
  /** The checks of the merge's commit on its Git host. Null: the code is stored in Farstep. */
  readonly host: { readonly state: State; readonly waits?: boolean | undefined } | null;
  readonly pipeline: Pick<CheckSummary, "state"> | null;
  readonly record: MergeRecord | undefined;
  readonly records: ReadonlyArray<MergeRecord>;
}): Deploy => {
  const { host, pipeline, record } = from;
  const ran = together([host?.state ?? "none", pipeline?.state ?? "none"]);

  // A newer merge can take the place of a pipeline. Its end then counts for this one too.
  const state =
    ran === "none" && record !== undefined
      ? record.after === "passed"
        ? "success"
        : record.after === "failed"
          ? "failure"
          : "none"
      : ran;

  return {
    state,
    waits: state === "pending" && host?.waits === true && pipeline?.state !== "pending",
    startedAt: record?.at ?? null,
    usualMs: usual(from.records, from.repository),
  };
};
