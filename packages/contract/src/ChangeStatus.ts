import {
  type CheckSummary,
  type CommitRef,
  onlyPreviewLeft,
  WAITS_FOR_APPROVAL,
} from "./Checks.ts";
import { isRunning, openProblems, type Review } from "./ReviewAgent.ts";
import type { InboxChange } from "./Inbox.ts";
import type { QueuedMerge } from "./Merge.ts";
import { changesOf, type ThreadChange, type ThreadSummary } from "./Thread.ts";

/** The reviews of a thread's open changes. */
const reviewsOf = (thread: ThreadSummary, reviews: ReadonlyArray<Review>) => {
  const open = changesOf(thread).filter((change) => change.state === "open");

  return reviews.filter(
    (review) =>
      review.threadId === thread.id &&
      open.some((change) => change.repository === review.repository),
  );
};

/**
 * How the checks of a change stand. "deploying": only its preview is left, which tests nothing.
 * "waiting": nothing runs, and a person has to approve the rest on the Git host.
 */
const stateOf = (change: ThreadChange, checks: ReadonlyArray<CheckSummary>) => {
  if (change.checks !== undefined && change.checks.sha === change.head)
    return change.checks.state === "pending" && change.checks.waits === true
      ? "waiting"
      : change.checks.state;

  const found = checks.find(
    (item) => item.repository === change.repository && item.sha === change.head,
  );

  return found !== undefined && onlyPreviewLeft(found) ? "deploying" : found?.state;
};

/** The preview of an open change still deploys, and no check of it runs. */
export const isPreviewDeploying = (thread: ThreadSummary, checks: ReadonlyArray<CheckSummary>) =>
  changesOf(thread).some(
    (change) => change.state === "open" && stateOf(change, checks) === "deploying",
  );

/** A review of an open change runs: a merge is best left until it ends. */
export const isInReview = (thread: ThreadSummary, reviews: ReadonlyArray<Review>, now: number) =>
  reviewsOf(thread, reviews).some((review) => isRunning(review, now));

/**
 * What the Threads panel and the inbox say after a thread's open change. The Mac app has the same rules
 * (`status_of` in native/mac/src/changes.rs). "Ready to merge" is a promise: it needs checks that
 * passed. The checks of a pull request come with the change itself, as last read from its Git host.
 * While only the preview of a change deploys, the change is the person's to look at.
 */
export const changeStatus = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  now: number,
): { readonly text: string; readonly tone: "danger" | "signal" | null } | null => {
  const open = changesOf(thread).filter((change) => change.state === "open");

  const states = open.map((change) => stateOf(change, checks));

  if (states.includes("failure")) return { text: "Checks failed", tone: "danger" };

  if (states.includes("pending")) return { text: "Checks running", tone: null };

  if (thread.state === "Landing") return { text: "Merging", tone: null };

  if (thread.state !== "ReadyForReview") return null;

  const problems = reviewsOf(thread, reviews).reduce(
    (total, review) => total + openProblems(review),
    0,
  );

  if (problems > 0)
    return { text: `${problems} open problem${problems === 1 ? "" : "s"}`, tone: "danger" };

  if (isInReview(thread, reviews, now)) return { text: "In review", tone: null };

  if (states.includes("waiting")) return { text: WAITS_FOR_APPROVAL, tone: "signal" };

  return {
    text: states.every((state) => state === "success") ? "Ready to merge" : "Ready for review",
    tone: "signal",
  };
};

/** How long a finished change waits for its checks and reviews before it is the person's anyway. */
const CHECK_MS = 60 * 60_000;

/** Nothing to decide yet: the change comes to the person when its checks and reviews end. */
export const isStillChecked = (
  thread: Pick<ThreadSummary, "updatedAt">,
  change: Pick<InboxChange, "status"> | null,
  now: number,
) =>
  (change?.status === "Checks running" || change?.status === "In review") &&
  now - thread.updatedAt < CHECK_MS;

const MERGE_WORDS: Readonly<Record<QueuedMerge["state"], string>> = {
  waiting: "Waiting to merge",
  merging: "Merging",
  fixing: "Fixing before merge",
};

/**
 * The one status of a thread's open change over the message box: how its merge goes, else a problem
 * or what still runs. Null: nothing to say, because the Merge button beside it says that it is ready.
 * The rest is on the tab Pull requests. The Mac app has the same rules (`chip_status`).
 */
export const chipStatus = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  queue: ReadonlyArray<QueuedMerge>,
  now: number,
): { readonly text: string; readonly danger: boolean; readonly note: string | null } | null => {
  const queued = queue.find((item) => item.threadId === thread.id);

  if (queued !== undefined)
    return { text: MERGE_WORDS[queued.state], danger: false, note: queued.note };

  if (thread.state === "Landing") return { text: "Merging", danger: false, note: null };

  // A problem counts also while the thread works on it or waits for a person.
  const status = changeStatus({ ...thread, state: "ReadyForReview" }, checks, reviews, now);

  return status === null || (status.tone === "signal" && status.text !== WAITS_FOR_APPROVAL)
    ? null
    : { text: status.text, danger: status.tone === "danger", note: null };
};

/** Where a thread's changes stand: "ready" when only a person's yes is missing. */
export interface Standing {
  readonly text: string;
  readonly tone: "danger" | "ready" | null;
}

/**
 * The headline at the top of the tab Pull requests: `chipStatus`, and words also when nothing is in
 * the way. The Mac app has the same rules (`standing`).
 */
export const standing = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  queue: ReadonlyArray<QueuedMerge>,
  now: number,
): Standing => {
  const status = chipStatus(thread, checks, reviews, queue, now);

  if (status !== null) return { text: status.text, tone: status.danger ? "danger" : null };

  if (thread.state === "Working") return { text: "The agent works on it", tone: null };

  if (thread.state === "WaitingOnYou") return { text: "Waits for you", tone: null };

  // Only a thread that is ready has the Merge button that these words promise.
  return thread.state === "ReadyForReview"
    ? { text: changeStatus(thread, checks, reviews, now)?.text ?? "Open", tone: "ready" }
    : { text: "Open", tone: null };
};

/** The commits of a thread's open changes stored in Farstep, to ask ListChecks for. */
export const storedCommits = (thread: ThreadSummary): ReadonlyArray<CommitRef> =>
  thread.kind === "worker" && thread.state !== "Resolved"
    ? changesOf(thread).flatMap(({ head, repository, state, url }) =>
        url === null && state === "open" && head !== undefined ? [{ repository, sha: head }] : [],
      )
    : [];

/** The open changes of a thread in one line, or null when it has none. */
export const openChangeOf = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  now: number,
): InboxChange | null => {
  const open = changesOf(thread).filter((change) => change.state === "open");
  const [first] = open;

  if (first === undefined) return null;

  const status = changeStatus(thread, checks, reviews, now);

  const sum = (field: "insertions" | "deletions") =>
    open.reduce((total, change) => total + change[field], 0);

  return {
    url: open.length === 1 ? first.url : null,
    ...(open.length === 1 && first.number !== undefined ? { number: first.number } : undefined),
    count: open.length,
    insertions: sum("insertions"),
    deletions: sum("deletions"),
    status: status?.text ?? "",
    tone: status?.tone ?? null,
    // The merge would wait for that approval too, so it comes first.
    ready: status?.tone === "signal" && status.text !== WAITS_FOR_APPROVAL,
  };
};
