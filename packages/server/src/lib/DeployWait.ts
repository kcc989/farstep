import type { CheckSummary, Pipeline } from "@farstep/contract/Checks";
import type { MergeRecord } from "@farstep/contract/Merge";
import { sameRepo } from "@farstep/contract/Thread";
import { decides } from "./Checks.ts";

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

/**
 * The run that brings the commit of a merge live: its own, or the one that took its place. A run that
 * still waits when a newer merge comes is cancelled, and the newer one has its commit too.
 */
export const runFor = (runs: ReadonlyArray<Pipeline>, commit: string) => {
  const deploys = runs
    .filter((run) => run.preview !== true && decides(run))
    .toSorted((a, b) => b.createdAt - a.createdAt);

  const own = deploys.find((run) => run.sha === commit);

  if (own?.state !== "cancelled") return own ?? null;

  return (
    deploys.findLast(
      (run) =>
        run.branch === own.branch && run.createdAt >= own.createdAt && run.state !== "cancelled",
    ) ?? own
  );
};

/** GitHub cancels a run that waits in line when a newer one comes: that is no failed deploy. */
export const isReplaced = (ci: {
  readonly checks: ReadonlyArray<{ readonly state: string; readonly result: string }>;
}) => {
  const failed = ci.checks.filter((check) => check.state === "failure");

  return failed.length > 0 && failed.every((check) => check.result === "cancelled");
};

/** The commits that merged after this one, the oldest first: the deploy of each has it too. */
export const newer = (
  records: ReadonlyArray<MergeRecord>,
  record: MergeRecord | undefined,
): ReadonlyArray<string> =>
  record === undefined
    ? []
    : records
        .filter((item) => sameRepo(item.repository, record.repository) && item.at > record.at)
        .toSorted((a, b) => a.at - b.at)
        .flatMap(({ commit }) => (commit === null ? [] : [commit]));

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

  // The pipeline can be gone, or not known: the record says how it ended.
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
