import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";
import type { Merges } from "./Merge.ts";
import { changesOf, isAside, ThreadAsk, type ThreadSummary } from "./Thread.ts";

/**
 * All that needs the person, of every project that they can open. An item is not a message: it is
 * here for as long as something waits for them, and it goes away when that is over.
 */

export const InboxGroup = Schema.Literals([
  /** Work stands still until the person answers. */
  "waiting",
  /** A finished change to merge or to look at. */
  "review",
  /** An agent proposes a change to how agents work. Nothing waits for it. */
  "suggested",
]);

export type InboxGroup = typeof InboxGroup.Type;

export const InboxKind = Schema.Literals([
  /** `ask` has the question, the call or the form. */
  "ask",
  /** A lost sign-in, one item for all threads that wait for it. `url` is where to sign in. */
  "signin",
  /** A thread stopped with a problem. */
  "stopped",
  /** A merge broke the default branch, and the queue waits. `ref` is the merge record. */
  "broken",
  /** A finished change that a person looks at or merges. */
  "change",
  /** The person asked to be reminded of the thread, and it is time. */
  "reminder",
  /** `ref` is the agent edit. */
  "edit",
]);

export type InboxKind = typeof InboxKind.Type;

export const InboxChange = Schema.Struct({
  /** Its pull request; null for a repository stored in Farstep, and for several changes. */
  url: Schema.NullOr(Schema.String),
  /** The number of a change stored in Farstep; missing for several changes. */
  number: Schema.optionalKey(Schema.Number),
  count: Schema.Number,
  insertions: Schema.Number,
  deletions: Schema.Number,
  /** "Checks failed", "Ready to merge": the same words everywhere. Empty: nothing to say. */
  status: Schema.String,
  tone: Schema.NullOr(Schema.Literals(["danger", "signal"])),
  /** Nothing speaks against a merge now. */
  ready: Schema.Boolean,
});

export type InboxChange = typeof InboxChange.Type;

export const InboxItem = Schema.Struct({
  /** Stays the same for as long as the item is there. */
  id: Schema.String,
  /** What it is about now: "later" ends when this changes. */
  version: Schema.String,
  group: InboxGroup,
  kind: InboxKind,
  projectId: ProjectId,
  /** What a press opens. */
  threadId: Schema.NullOr(ThreadId),
  title: Schema.String,
  /** Why it is here, in one line. */
  text: Schema.NullOr(Schema.String),
  /** What the person decides or does here. It says all that `change.status` does. */
  asks: Schema.optionalKey(Schema.String),
  /** The words of the button that opens it, by what the person finds there. */
  opens: Schema.optionalKey(Schema.String),
  /** "Try again" is an answer here: the last turn of the thread failed. */
  retry: Schema.optionalKey(Schema.Boolean),
  /** The words of the button that merges `change`. */
  merges: Schema.optionalKey(Schema.String),
  /** What a yes changes, for a suggestion that asks. It shows in full beside the button. */
  note: Schema.NullOr(Schema.String),
  ask: Schema.NullOr(ThreadAsk),
  change: Schema.NullOr(InboxChange),
  url: Schema.NullOr(Schema.String),
  ref: Schema.NullOr(Schema.String),
  /** How many threads wait for this one thing. */
  threads: Schema.Number,
  /** The person put it away: it is not counted. Also true for a dismissed item. */
  later: Schema.Boolean,
  /** Nobody has read the answer of its thread yet. Missing: it is read. */
  unread: Schema.optionalKey(Schema.Boolean),
  /** With `unread`: when that answer came, to mark it as read. Missing on an older deployment. */
  unreadAt: Schema.optionalKey(Schema.Number),
  /** The person dismissed it, and it is in the history. What waited for them still waits. */
  dismissed: Schema.optionalKey(
    Schema.Struct({
      at: Schema.Number,
      /** What is still open because nobody answered. */
      says: Schema.String,
    }),
  ),
  at: Schema.Number,
});

export type InboxItem = typeof InboxItem.Type;

/** An answer that nobody read yet, of a thread that has no item of its own. */
export const InboxUnread = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  title: Schema.String,
  /** What the agent said, in short. */
  text: Schema.NullOr(Schema.String),
  /** When it came: the `unread` of the thread. */
  at: Schema.Number,
});

export type InboxUnread = typeof InboxUnread.Type;

/** A thing that the person themselves did: an answer to a question, or a yes to a change. */
export const InboxDeed = Schema.Struct({
  kind: Schema.Literals(["answered", "approved"]),
  at: Schema.Number,
});

export type InboxDeed = typeof InboxDeed.Type;

export const Inbox = Schema.Struct({
  /** In the order to show them: group by group, the newest first. */
  items: Schema.Array(InboxItem),
  /**
   * Answers to read, the newest first. They ask for nothing, so they are no items and
   * have no history. Missing on an older deployment.
   */
  unread: Schema.optionalKey(Schema.Array(InboxUnread)),
  /** Threads that work now, and in how many projects. */
  working: Schema.Number,
  workingProjects: Schema.Number,
  /**
   * What the person did lately, each question and each change once. It goes back more than a day,
   * because only the app knows when their day began. Missing on an older deployment.
   */
  did: Schema.optionalKey(Schema.Array(InboxDeed)),
});

export type Inbox = typeof Inbox.Type;

/** An item that is over: the person did something about it, or it ended without them. */
export const InboxPast = Schema.Struct({
  id: Schema.String,
  /** The item as it was last. Its answers do nothing now. */
  item: InboxItem,
  /** How it ended: 'You answered "Keep both".' */
  how: Schema.String,
  endedAt: Schema.Number,
});

export type InboxPast = typeof InboxPast.Type;

/** What is over, the newest first. */
export const InboxHistory = Schema.Struct({ items: Schema.Array(InboxPast) });

export type InboxHistory = typeof InboxHistory.Type;

const several = (total: number, what: string) => `${total} ${what}${total === 1 ? "" : "s"}`;

/** "You answered 6 questions and approved 2 changes today." Null: nothing since `midnight`. */
export const didToday = ({ did = [] }: Pick<Inbox, "did">, midnight: number) => {
  const total = (kind: InboxDeed["kind"]) =>
    did.filter((deed) => deed.kind === kind && deed.at >= midnight).length;

  const answered = total("answered");
  const approved = total("approved");

  const parts = [
    ...(answered === 0 ? [] : [`answered ${several(answered, "question")}`]),
    ...(approved === 0 ? [] : [`approved ${several(approved, "change")}`]),
  ];

  return parts.length === 0 ? null : `You ${parts.join(" and ")} today.`;
};

/** How long an item stays away, when nothing about it changes. */
export const LATER_MS = 24 * 60 * 60_000;

/**
 * The number on the Inbox row: what waits for the person and what is there to read, each thing once.
 * Suggestions can wait for ever, so one counts only while its answer is unread.
 */
export const inboxCount = ({ items, unread = [] }: Pick<Inbox, "items" | "unread">) =>
  unread.length +
  items.filter((item) => !item.later && (item.group !== "suggested" || item.unread === true))
    .length;

/** Finished, and a person says what happens to the change: it is not in the merge queue yet. */
export const isForReview = (thread: ThreadSummary, queue: Merges["queue"]) =>
  thread.state === "ReadyForReview" &&
  !isAside(thread) &&
  changesOf(thread).some((change) => change.state === "open") &&
  !queue.some((item) => item.threadId === thread.id);

/**
 * The thread has an answer to read. That says nothing about what else it needs: a change for review
 * is unread too, and so is a thread that closed when its change merged by itself. While the agent
 * works, a newer answer is on its way.
 */
export const isUnread = (thread: ThreadSummary) =>
  thread.unread !== undefined && thread.state !== "Working" && !isAside(thread);
