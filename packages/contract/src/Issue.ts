import * as Schema from "effect/Schema";
import { IssueId, ThreadId } from "./Ids.ts";
import type { ThreadSummary } from "./Thread.ts";

/**
 * A note of work to do in a project: a bug, an idea, a task. It is kept by the
 * project, not by a code host. A thread can take it; when that thread's change
 * merges, the issue closes.
 */
export const Issue = Schema.Struct({
  id: IssueId,
  /** Counts from 1 in each project; shown as #1. */
  number: Schema.Number,
  title: Schema.String,
  body: Schema.String,
  state: Schema.Literals(["open", "closed"]),
  /** The thread that works on it, or worked on it last. */
  threadId: Schema.NullOr(ThreadId),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

export type Issue = typeof Issue.Type;

export const ISSUE_TITLE_LIMIT = 200;
export const ISSUE_BODY_LIMIT = 20_000;

/** Why an issue cannot be saved, or null. */
export const issueProblem = (title: string, body: string) =>
  title.trim() === ""
    ? "Give the issue a title."
    : title.trim().length > ISSUE_TITLE_LIMIT
      ? `Keep the title under ${ISSUE_TITLE_LIMIT} characters.`
      : body.length > ISSUE_BODY_LIMIT
        ? `Keep the description under ${ISSUE_BODY_LIMIT} characters.`
        : null;

/** The first message of the thread that takes an issue. */
export const issueTask = (issue: Pick<Issue, "number" | "title" | "body">) =>
  [
    `Work on issue #${issue.number}: ${issue.title}`,
    issue.body.trim(),
    "Make the change this issue asks for. If the issue is not clear enough to start, ask first.",
  ]
    .filter((part) => part !== "")
    .join("\n\n");

/** Where an issue is, in the words the list shows. */
export const IssueStatus = Schema.Literals(["Open", "In progress", "Ready for review", "Closed"]);

export type IssueStatus = typeof IssueStatus.Type;

/** `thread`: the issue's thread, when it still exists. */
export const issueStatus = (
  issue: Pick<Issue, "state">,
  thread: Pick<ThreadSummary, "state"> | undefined,
): IssueStatus =>
  issue.state === "closed"
    ? "Closed"
    : thread === undefined || thread.state === "Resolved"
      ? "Open"
      : thread.state === "ReadyForReview"
        ? "Ready for review"
        : "In progress";

/** Open issues first, newest first; then closed ones, last closed first. */
export const sortIssues = (issues: ReadonlyArray<Issue>) =>
  issues.toSorted((a, b) =>
    a.state !== b.state
      ? a.state === "open"
        ? -1
        : 1
      : a.state === "open"
        ? b.number - a.number
        : b.updatedAt - a.updatedAt,
  );

/**
 * The threads with a change that waits for the owner: a change request on a
 * repository stored in Farstep, or a pull request. Newest first.
 */
export const openChanges = <
  T extends Pick<ThreadSummary, "state" | "change" | "prUrl" | "updatedAt">,
>(
  threads: ReadonlyArray<T>,
) =>
  threads
    .filter(
      (thread) =>
        thread.state !== "Resolved" &&
        (thread.change === undefined ? thread.prUrl !== null : thread.change.state === "open"),
    )
    .toSorted((a, b) => b.updatedAt - a.updatedAt);
