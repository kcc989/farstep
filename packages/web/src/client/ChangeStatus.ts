import type { CheckSummary } from "@farstep/contract/Checks";
import { isRunning, openProblems, type Review } from "@farstep/contract/ReviewAgent";
import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";

/**
 * What the Threads panel says after a thread's open change. The Mac app has the same rules
 * (`status_of` in native/mac/src/changes.rs). "Ready to merge" is a promise: it needs checks that
 * passed. The checks of a pull request are on its Git host, and this list does not ask for them.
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
