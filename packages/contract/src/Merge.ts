import * as Schema from "effect/Schema";
import { ThreadId } from "./Ids.ts";
import { PRINCIPLES_FILES } from "./Principles.ts";
import {
  Author,
  changeKey,
  changesOf,
  earlierOf,
  sameRepo,
  type ThreadChange,
  type ThreadSummary,
  withChanges,
} from "./Thread.ts";

/**
 * How finished changes get into the default branch. A project has a merge rule: ask a
 * person each time, or merge by itself when conditions hold. A person can also give a
 * grant, which ends by itself. Changes that may merge go through a queue: what a yes or
 * a grant allows when its checks pass, the others one at a time for each repository. Only a person changes a rule or gives a grant: when an
 * agent asks for one, it is a question to the person, each time.
 */

export const MergeRule = Schema.Struct({
  /** ask: a person says yes to each merge. auto: Farstep merges what meets the conditions. */
  mode: Schema.Literals(["ask", "auto"]),
  /** A change with no checks at all asks. Checks that failed or still run always stop a merge. */
  needsChecks: Schema.Boolean,
  /** A change asks until the verifier ran the commit that its thread finished, and all passed. */
  needsProof: Schema.Boolean,
  /** Added and removed lines together. Null: any size. */
  maxLines: Schema.NullOr(Schema.Number),
  /** A change with a file that fits one of these patterns asks. */
  askPaths: Schema.Array(Schema.String),
});

export type MergeRule = typeof MergeRule.Type;

/** Where a mistake costs most, or could change the rules by which the next change is judged. */
export const DEFAULT_ASK_PATHS: ReadonlyArray<string> = [
  "**/migrations/**",
  "**/auth/**",
  ".github/**",
  ".gitlab-ci.yml",
  ".farstep/**",
  "REVIEW.md",
  ...PRINCIPLES_FILES,
];

export const DEFAULT_MERGE_RULE: MergeRule = {
  mode: "ask",
  needsChecks: true,
  needsProof: false,
  maxLines: 1000,
  askPaths: DEFAULT_ASK_PATHS,
};

const MAX_ASK_PATHS = 50;
const ASK_PATH_LIMIT = 200;

/** Why a rule cannot be saved, or null. */
export const mergeRuleProblem = (rule: MergeRule): string | null => {
  if (rule.maxLines !== null && (!Number.isSafeInteger(rule.maxLines) || rule.maxLines < 1))
    return "The size limit must be a whole number of lines, 1 or more.";

  if (rule.askPaths.length > MAX_ASK_PATHS) return `Keep to ${MAX_ASK_PATHS} paths.`;

  return rule.askPaths.some((path) => path.length > ASK_PATH_LIMIT)
    ? `Keep each path under ${ASK_PATH_LIMIT} characters.`
    : null;
};

/** The rule of the project, and of the repositories that have their own (by slug). */
export const MergeRules = Schema.Struct({
  project: MergeRule,
  repositories: Schema.Record(Schema.String, MergeRule),
});

export type MergeRules = typeof MergeRules.Type;

export const DEFAULT_MERGE_RULES: MergeRules = { project: DEFAULT_MERGE_RULE, repositories: {} };

export const mergeRuleOf = (rules: MergeRules, repository: string): MergeRule =>
  rules.repositories[repository] ?? rules.project;

/** The files in a sentence; the rest of a long list as a number. */
const filesOf = (paths: ReadonlyArray<string>, most: number) => {
  const more = paths.length - most;

  return more > 0 ? `${paths.slice(0, most).join(", ")} and ${more} more` : paths.join(", ");
};

/**
 * What a rule does, in the words that the apps and the cards show. `most`: files to name.
 * `toAgent`: an agent reads it, for whom "you" is not the owner.
 */
export const mergeRuleText = (rule: MergeRule, most = 3, toAgent = false): string => {
  if (rule.mode === "ask") return `${toAgent ? "The owner says" : "You say"} yes to each merge.`;

  const asks = [
    ...(rule.needsChecks ? ["has no checks"] : []),
    ...(rule.needsProof ? ["is not proved to work by the Verifier"] : []),
    ...(rule.maxLines === null ? [] : [`changes more than ${rule.maxLines} lines`]),
    ...(rule.askPaths.length === 0 ? [] : [`changes ${filesOf(rule.askPaths, most)}`]),
  ];

  const does =
    "A change merges by itself when its thread is done, its checks passed and no review has an open high finding.";

  return asks.length === 0
    ? does
    : `${does} It still asks ${toAgent ? "the owner" : "you"} when it ${asks.join(", or ")}.`;
};

/** Until `until`, finished changes merge without a question. */
export const MergeGrant = Schema.Struct({
  /** Unix milliseconds. */
  until: Schema.Number,
  /** Also changes that touch the paths that always ask. */
  allPaths: Schema.Boolean,
  /** Who gave it; null outside shared projects. */
  by: Schema.NullOr(Author),
  at: Schema.Number,
});

export type MergeGrant = typeof MergeGrant.Type;

export const MAX_GRANT_MS = 24 * 60 * 60_000;

/** Why a grant cannot be given, or null. */
export const grantProblem = (until: number, now: number): string | null =>
  !Number.isFinite(until) || until <= now
    ? "The end time is in the past."
    : until - now > MAX_GRANT_MS
      ? "A grant can last 24 hours at most. For longer, change the merge rule."
      : null;

export const grantHolds = (grant: MergeGrant | null, now: number): grant is MergeGrant =>
  grant !== null && now < grant.until;

/** What an agent asks for with its `merge_grant` tool, as the question to the person holds it. */
export const GrantRequest = Schema.Struct({ until: Schema.String, allPaths: Schema.Boolean });

export type GrantRequest = typeof GrantRequest.Type;

export const GRANT_TOOL = "merge_grant";

/** Who or what allowed a merge. */
export const MergeAllowed = Schema.TaggedUnion({
  /** A person pressed Merge. */
  Person: { by: Schema.NullOr(Author) },
  /** An agent asked, and a person said yes to exactly this content. */
  Approval: {
    head: Schema.String,
    patch: Schema.NullOr(Schema.String),
    /** Who pressed yes on the card; null outside shared projects. Missing: they said it in words. */
    by: Schema.optionalKey(Schema.NullOr(Author)),
  },
  Rule: {},
  Grant: { by: Schema.NullOr(Author), until: Schema.Number },
});

export type MergeAllowed = typeof MergeAllowed.Type;

/** What allowed it, in the words that the app shows. */
export const allowedLabel = (allowed: MergeAllowed) =>
  MergeAllowed.match(allowed, {
    Person: ({ by }) => (by === null ? "Merged by the owner" : `Merged by ${by.name}`),
    Approval: ({ by }) =>
      by === undefined
        ? "Approved in the chat"
        : by === null
          ? "Approved by the owner"
          : `Approved by ${by.name}`,
    Rule: () => "Allowed by the merge rule",
    Grant: ({ by }) =>
      by === null ? "Allowed by a time grant" : `Allowed by the time grant of ${by.name}`,
  });

export const QueuedMerge = Schema.Struct({
  /** The thread and the repository of the change. */
  id: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  repository: Schema.String,
  /**
   * waiting: for its place, or for a review. merging: it is brought up to date, its checks run
   * again, and it merges. fixing: its thread repairs a conflict or failed checks.
   */
  state: Schema.Literals(["waiting", "merging", "fixing"]),
  /** What it does or waits for, in one line. */
  note: Schema.String,
  allowed: MergeAllowed,
  at: Schema.Number,
});

export type QueuedMerge = typeof QueuedMerge.Type;

/** A finished change that the rule or the grant did not let through: a person decides. */
export const HeldMerge = Schema.Struct({
  threadId: ThreadId,
  repository: Schema.String,
  head: Schema.String,
  reason: Schema.String,
  /** A review or the verifier can answer this: the change is looked at again when one ends. */
  forReview: Schema.Boolean,
});

export type HeldMerge = typeof HeldMerge.Type;

export const MergeRecord = Schema.Struct({
  id: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  repository: Schema.String,
  /** Which change of the thread it was (`changeKey`). Missing in older records. */
  change: Schema.optionalKey(Schema.String),
  /** The commit on the default branch; null when the host did not say. */
  commit: Schema.NullOr(Schema.String),
  allowed: MergeAllowed,
  at: Schema.Number,
  /** The checks and the deploy of the default branch after it. unknown: none, or not seen. */
  after: Schema.Literals(["pending", "passed", "failed", "unknown"]),
  /** When they passed. Missing in older records. */
  endedAt: Schema.optionalKey(Schema.Number),
  /** For "pending": nothing runs, and a person has to approve the rest on the Git host. */
  waits: Schema.optionalKey(Schema.Boolean),
  /** What failed, for "failed". */
  problem: Schema.NullOr(Schema.String),
  /** The thread that reverts it, once there is one. */
  revertThreadId: Schema.NullOr(ThreadId),
  /** A person saw the failure and lets the queue go on. */
  dismissed: Schema.Boolean,
});

export type MergeRecord = typeof MergeRecord.Type;

/** A merge that broke the default branch, and nothing fixed it yet: merges with no person wait. */
export const isBroken = (record: Pick<MergeRecord, "after" | "dismissed">) =>
  record.after === "failed" && !record.dismissed;

/** The merge of one change of a thread, while Farstep still has its record. */
export const recordOf = (
  records: ReadonlyArray<MergeRecord>,
  thread: ThreadSummary,
  change: ThreadChange,
) => {
  if (change.state !== "merged") return undefined;

  // An older record does not name its change, so it counts only when there is one to choose from.
  const alone =
    [...changesOf(thread), ...earlierOf(thread)].filter(
      (one) => one.state === "merged" && sameRepo(one.repository, change.repository),
    ).length === 1;

  return records.find(
    (record) =>
      record.threadId === thread.id &&
      sameRepo(record.repository, change.repository) &&
      (record.change === undefined ? alone : record.change === changeKey(change)),
  );
};

/**
 * The threads with each change marked as merged that has a record of its merge. The apps read the
 * threads and the merges at different times: without this, a change that left the queue because it
 * merged is ready to merge again until the next read of the threads. The Mac app has the same rule
 * (`mark_merged`).
 */
export const withMerged = (
  threads: ReadonlyArray<ThreadSummary>,
  records: ReadonlyArray<MergeRecord>,
): ReadonlyArray<ThreadSummary> =>
  threads.map((thread) => {
    const own = records.filter((record) => record.threadId === thread.id);

    const isIn = (change: ThreadChange) =>
      change.state === "open" &&
      changeKey(change) !== "" &&
      own.some(
        (record) =>
          record.change === changeKey(change) && sameRepo(record.repository, change.repository),
      );

    const changes = changesOf(thread);

    return own.length > 0 && changes.some(isIn)
      ? withChanges(
          thread,
          changes.map((change) => (isIn(change) ? { ...change, state: "merged" } : change)),
        )
      : thread;
  });

/**
 * Why a person cannot force the merge of a thread's changes now, or null. A forced merge waits for
 * no checks and no reviews. It is only for changes stored in Farstep: a Git host has its own rules
 * and its own way past them.
 */
export const forceProblem = (thread: ThreadSummary): string | null => {
  const open = changesOf(thread).filter((change) => change.state === "open");

  if (open.length === 0 || thread.state === "Resolved") return "That thread has nothing to merge.";

  if (open.some((change) => change.url !== null))
    return "Farstep can force only the merge of a change that it stores. Force this one on its Git host.";

  // Nobody saw the end of work that still goes on.
  return thread.state === "Working"
    ? "The agent works on this change. Stop it first, or wait until it is done."
    : null;
};

const AFTER: Record<MergeRecord["after"], string> = {
  pending: ", checks run",
  passed: ", checks passed",
  failed: ", checks failed",
  unknown: "",
};

/** Who or what allowed a merge, and what the checks of the default branch said after it. */
export const recordLabel = ({
  after,
  allowed,
  waits,
}: Pick<MergeRecord, "after" | "allowed" | "waits">) =>
  `${allowedLabel(allowed)}${after === "pending" && waits === true ? ", waits for approval" : AFTER[after]}`;

export const Merges = Schema.Struct({
  rules: MergeRules,
  /** Null when there is none, or when it ended. */
  grant: Schema.NullOr(MergeGrant),
  queue: Schema.Array(QueuedMerge),
  held: Schema.Array(HeldMerge),
  /** The last merges, newest first. */
  records: Schema.Array(MergeRecord),
  /**
   * A merge can wait for the reviews (`QueueMerge`). Missing on an older deployment, which only the
   * Mac app can meet.
   */
  canWait: Schema.optionalKey(Schema.Boolean),
  /** `LandThread` knows `force`. Missing on an older deployment, which would wait for the checks. */
  canForce: Schema.optionalKey(Schema.Boolean),
});

export type Merges = typeof Merges.Type;

export const EMPTY_MERGES: Merges = {
  rules: DEFAULT_MERGE_RULES,
  grant: null,
  queue: [],
  held: [],
  records: [],
};
