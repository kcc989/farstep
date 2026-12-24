import type { CheckSummary } from "./Checks.ts";
import { isRunning, openProblems, type Review } from "./ReviewAgent.ts";
import type { InboxChange } from "./Inbox.ts";
import { changesOf, type ThreadSummary } from "./Thread.ts";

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

  const own = reviews.filter(
    (review) =>
      review.threadId === thread.id &&
      open.some((change) => change.repository === review.repository),
  );

  const problems = own.reduce((total, review) => total + openProblems(review), 0);

  if (problems > 0)
    return { text: `${problems} open problem${problems === 1 ? "" : "s"}`, tone: "danger" };

  if (own.some((review) => isRunning(review, now))) return { text: "In review", tone: null };

  return {
    text: states.every((state) => state === "success") ? "Ready to merge" : "Ready for review",
    tone: "signal",
  };
};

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
    count: open.length,
    insertions: sum("insertions"),
    deletions: sum("deletions"),
    status: status?.text ?? "",
    tone: status?.tone ?? null,
    ready: status?.tone === "signal",
  };
};
