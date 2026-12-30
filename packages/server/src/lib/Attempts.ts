import {
  ATTEMPT_LIMIT,
  type Attempt,
  attemptsWith,
  changesOf,
  isTrying,
  rivalsOf,
  taskTitle,
  type ThreadSummary,
} from "@farstep/contract/Thread";

/**
 * Several attempts at one task: threads that do the same work alone, so that the owner can compare
 * the results and keep one. Each costs as much as the task, so only a person starts them. Nothing
 * of them merges by itself before the owner chose. See docs/attempts.md.
 */

/** Why this many attempts are not possible, or null. */
export const countProblem = (total: number) =>
  Number.isInteger(total) && total >= 2 && total <= ATTEMPT_LIMIT
    ? null
    : `Choose 2 to ${ATTEMPT_LIMIT} attempts.`;

/** The task as a new attempt gets it: the first message, and what people asked after it. */
export const taskOf = (first: string, later: string | null) =>
  later === null
    ? first
    : `${first}\n\nWhat people asked for later, oldest first. A newer request wins over an older one:\n\n${later}`;

/** What an attempt's agent knows of the others. Empty once the owner chose. */
export const guide = (attempt: Attempt | undefined) =>
  attempt === undefined || attempt.kept !== undefined
    ? ""
    : `# Attempts
You are attempt ${attempt.number} at this task. The owner lets several threads do the same task alone, to compare the results and keep one. The others have your title with another number.
- Do the whole task in your own way, and report as always.
- Do not read, message or wait for the other attempts, use their branches or leave work to them.
- Do not merge and do not ask for a merge: the owner first keeps one attempt. The others are closed then.`;

/** Who still has to end before there is something to compare. */
export const stillTry = (thread: ThreadSummary, threads: ReadonlyArray<ThreadSummary>) =>
  rivalsOf(thread, threads).filter(isTrying);

/** The attempts that lost to `kept` and are not closed yet. */
export const toClose = (kept: ThreadSummary, threads: ReadonlyArray<ThreadSummary>) =>
  attemptsWith(kept, threads).filter(
    (thread) =>
      thread.id !== kept.id &&
      (thread.attempt?.kept !== false ||
        thread.state !== "Resolved" ||
        changesOf(thread).some(({ state }) => state === "open")),
  );

/** The tool of the project chat that keeps one attempt. */
export const KEEP_TOOL = "attempt_keep";

/** What the project chat does when all attempts of these tasks ended. */
export const COMPARE = `Some of these threads are attempts at one task, and all of them ended. Compare them for the owner: read each report, and the diffs with \`change_diff\` where they decide. Write in two to four sentences which one you would keep and why, and what the others do better, then ask which one to keep. When the owner asked you to choose, or answers, call \`${KEEP_TOOL}\` with that thread: it stops the others and closes their changes. This is a case that needs the owner, so do not end the turn with \`stay_quiet\`.`;

/** The same end of attempts for the notification and the inbox. */
export const compareWords = (thread: ThreadSummary, threads: ReadonlyArray<ThreadSummary>) => ({
  title: taskTitle(thread),
  asks: `All ${rivalsOf(thread, threads).length + 1} attempts ended. Compare them and keep one.`,
});
