import type { CheckSummary, CommitRef } from "./Checks.ts";
import { isRunning, openProblems, type Review } from "./ReviewAgent.ts";
import type { InboxChange } from "./Inbox.ts";
import { changesOf, type ThreadSummary } from "./Thread.ts";

/** The reviews of a thread's open changes. */
const reviewsOf = (thread: ThreadSummary, reviews: ReadonlyArray<Review>) => {
  const open = changesOf(thread).filter((change) => change.state === "open");

  return reviews.filter(
    (review) =>
      review.threadId === thread.id &&
      open.some((change) => change.repository === review.repository),
  );
};

/** A review of an open change runs: a merge is best left until it ends. */
export const isInReview = (thread: ThreadSummary, reviews: ReadonlyArray<Review>, now: number) =>
  reviewsOf(thread, reviews).some((review) => isRunning(review, now));

/**
 * What the Threads panel and the inbox say after a thread's open change. The Mac app has the same rules
 * (`status_of` in native/mac/src/changes.rs). "Ready to merge" is a promise: it needs checks that
 * passed. The checks of a pull request come with the change itself, as last read from its Git host.
 */
export const changeStatus = (
  thread: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  now: number,
): { readonly text: string; readonly tone: "danger" | "signal" | null } | null => {
  const open = changesOf(thread).filter((change) => change.state === "open");

  const states = open.map(
    (change) =>
      (change.checks?.sha === change.head ? change.checks?.state : undefined) ??
      checks.find((item) => item.repository === change.repository && item.sha === change.head)
        ?.state,
  );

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

  return {
    text: states.every((state) => state === "success") ? "Ready to merge" : "Ready for review",
    tone: "signal",
  };
};

/** The commits of a thread's open changes stored in Farstep, to ask ListChecks for. */
export const storedCommits = (thread: ThreadSummary): ReadonlyArray<CommitRef> =>
  thread.kind === "worker" && thread.state !== "Resolved"
    ? changesOf(thread).flatMap(({ head, repository, state, url }) =>
        url === null && state === "open" && head !== undefined ? [{ repository, sha: head }] : [],
      )
    : [];

/** What the checks of one change say, for a change stored in Farstep. Null: it has none. */
export const checksWord = (state: CheckSummary["state"] | undefined) =>
  state === undefined || state === "none"
    ? null
    : ({ pending: "Checks running", success: "Checks passed", failure: "Checks failed" } as const)[
        state
      ];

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
    ready: status?.tone === "signal",
  };
};
