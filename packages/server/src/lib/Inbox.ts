import type { AgentEdit } from "@farstep/contract/AgentEdit";
import { openChangeOf } from "@farstep/contract/ChangeStatus";
import type { CheckSummary } from "@farstep/contract/Checks";
import type { ProjectId } from "@farstep/contract/Ids";
import type { InboxChange, InboxItem } from "@farstep/contract/Inbox";
import { isForReview, LATER_MS } from "@farstep/contract/Inbox";
import { isBroken, type Merges } from "@farstep/contract/Merge";
import type { Review } from "@farstep/contract/ReviewAgent";
import { changesOf, isAside, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { LIMIT_TITLE } from "./Fault.ts";
import { waitingReasonOf } from "./Report.ts";

/** What needs the person: one list from all the places where something can wait for them. */

/** What one project knows. */
export interface Source {
  readonly projectId: ProjectId;
  /** The name of the chat, for the project's own chat, which has no title of its own. */
  readonly name: string;
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly merges: Pick<Merges, "held" | "queue" | "records">;
  readonly edits: ReadonlyArray<AgentEdit>;
  readonly reviews: ReadonlyArray<Review>;
  readonly checks: ReadonlyArray<CheckSummary>;
}

/** An item that a person put away. */
export const Later = Schema.Struct({
  id: Schema.String,
  version: Schema.String,
  until: Schema.Number,
});

export type Later = typeof Later.Type;

export const laterFrom = (id: string, version: string, now: number): Later => ({
  id,
  version,
  until: now + LATER_MS,
});

const TEXT_LIMIT = 300;

const NOTHING = {
  text: null,
  note: null,
  ask: null,
  change: null,
  url: null,
  ref: null,
  threads: 1,
  later: false,
};

/** The threads whose checks and reviews say something in the list. */
export const reviewed = (threads: ReadonlyArray<ThreadSummary>, merges: Source["merges"]) =>
  threads.filter((thread) => isForReview(thread, merges.queue));

const OPEN_THREAD = "Open the thread";

/** What the person does about a stopped thread, and the button that takes them to it. */
const stoppedWords = ({ report, retry, waitingReason }: ThreadSummary) => {
  if (waitingReason?.startsWith(LIMIT_TITLE) === true)
    return {
      asks: "Choose another model to go on now, or wait until the limit resets.",
      opens: "Choose another model",
    };

  const opens = "Reply in the thread";

  if (retry === true)
    return { asks: "The agent stopped on an error. Try again, or tell it what to do.", opens };

  if (report === null || waitingReason === null || waitingReasonOf(report) !== waitingReason)
    return { asks: "This thread stopped. Tell the agent what to do next.", opens };

  if (report.missing === true)
    return {
      asks: "The agent stopped and did not say if it is done. Ask it, or tell it to go on.",
      opens,
    };

  return {
    asks:
      report.outcome === "blocked"
        ? "The agent needs something from you before it can go on."
        : "The agent could not finish this. Tell it what to do next.",
    opens,
  };
};

/** How long a finished change waits for its checks and reviews before the person hears of it. */
const CHECK_MS = 60 * 60_000;

/** Nothing to decide yet: the change comes to the person when its checks and reviews end. */
const isChecked = (thread: ThreadSummary, change: InboxChange | null, now: number) =>
  (change?.status !== "Checks running" && change?.status !== "In review") ||
  now - thread.updatedAt >= CHECK_MS;

/** What the person decides about a finished change: `held` is why the merge rule left it to them. */
const changeAsks = ({ count, ready, status }: InboxChange, base: string, held: string | null) => {
  const them = count === 1 ? "this change" : `these ${count} changes`;
  const because = held === null ? "" : ` ${held}`;

  if (ready)
    return `Merge ${them} into ${base}? ${
      status === "Ready to merge"
        ? "The checks passed."
        : "No checks confirm that it works, so look first."
    }${because}`;

  switch (status) {
    case "Checks failed":
      return `The checks failed. Tell the agent to correct ${them}, or what to do instead.`;
    case "Checks running":
      return "The checks have run for more than an hour. See what holds them up.";
    case "In review":
      return "A review has run for more than an hour. See what holds it up.";
    default:
      return `A review found ${status.replace("open ", "")}. Tell the agent to correct ${count === 1 ? "it" : "them"}, or what to do instead.`;
  }
};

const changeWords = (thread: ThreadSummary, change: InboxChange, held: string | null) => {
  const bases = new Set(
    changesOf(thread).flatMap(({ base, state }) => (state === "open" ? [base] : [])),
  );

  const [only = "main"] = bases;
  const base = bases.size > 1 ? "their branches" : only;

  return {
    asks: changeAsks(change, base, held),
    opens: "See the changes",
    merges: change.count === 1 ? `Merge into ${base}` : `Merge ${change.count} changes`,
  };
};

const waitingItem = (thread: ThreadSummary, source: Source): InboxItem => {
  const base = {
    ...NOTHING,
    id: `thread:${thread.id}`,
    group: "waiting" as const,
    projectId: source.projectId,
    threadId: thread.id,
    title: thread.kind === "worker" ? thread.title : source.name,
    at: thread.updatedAt,
  };

  const { ask } = thread;

  if (ask !== undefined) {
    const item: InboxItem = { ...base, version: ask.id, kind: "ask", text: ask.text, ask };

    return ask.opens === undefined ? item : { ...item, opens: ask.opens };
  }

  const why = thread.waitingReason ?? thread.report?.summary ?? null;

  // `asks` says the rest of that reason already.
  const text =
    thread.report?.missing === true && waitingReasonOf(thread.report) === why
      ? thread.report.summary || null
      : why;

  const item: InboxItem = {
    ...base,
    ...stoppedWords(thread),
    version: why ?? "",
    kind: "stopped",
    text: text === null ? null : text.slice(0, TEXT_LIMIT),
  };

  return thread.retry === true ? { ...item, retry: true } : item;
};

const ofProject = (source: Source, now: number): ReadonlyArray<InboxItem> => [
  ...source.threads
    .filter(
      (thread) => thread.state === "WaitingOnYou" && thread.reauthUrl === null && !isAside(thread),
    )
    .map((thread) => waitingItem(thread, source)),
  // A thread that needs the person for another reason too is there with that.
  ...source.threads
    .filter(
      (thread) =>
        thread.reminder?.due === true &&
        thread.state !== "WaitingOnYou" &&
        !isForReview(thread, source.merges.queue),
    )
    .map((thread): InboxItem => ({
      ...NOTHING,
      id: `thread:${thread.id}`,
      version: `reminder ${thread.reminder?.at}`,
      group: "waiting",
      kind: "reminder",
      projectId: source.projectId,
      threadId: thread.id,
      title: thread.title,
      asks: "You asked for a reminder of this thread.",
      text: thread.report?.summary.slice(0, TEXT_LIMIT) ?? null,
      opens: OPEN_THREAD,
      at: thread.reminder?.at ?? thread.updatedAt,
    })),
  ...source.merges.records
    .filter((record) => isBroken(record) && record.revertThreadId === null)
    .map((record): InboxItem => ({
      ...NOTHING,
      id: `merge:${record.id}`,
      version: record.id,
      group: "waiting",
      kind: "broken",
      projectId: source.projectId,
      threadId: record.threadId,
      title: record.title,
      asks: "Revert this merge? Until you answer, other changes wait.",
      text: `The checks or the deploy of ${record.repository} failed after it.`,
      ref: record.id,
      at: record.at,
    })),
  ...reviewed(source.threads, source.merges).flatMap((thread): ReadonlyArray<InboxItem> => {
    const change = openChangeOf(thread, source.checks, source.reviews, now);

    if (!isChecked(thread, change, now)) return [];

    const held = source.merges.held.find((item) => item.threadId === thread.id);
    const text = thread.report?.summary ?? null;

    const item: InboxItem = {
      ...NOTHING,
      id: `thread:${thread.id}`,
      version: [
        change?.status ?? "",
        ...changesOf(thread).map((part) => part.head ?? part.branch),
      ].join(" "),
      group: "review",
      kind: "change",
      projectId: source.projectId,
      threadId: thread.id,
      title: thread.title,
      text: text === null ? null : text.slice(0, TEXT_LIMIT),
      change,
      url: change?.url ?? null,
      at: thread.updatedAt,
    };

    return [
      change === null ? item : { ...item, ...changeWords(thread, change, held?.reason ?? null) },
    ];
  }),
  ...source.edits
    .filter((edit) => edit.state === "proposed")
    .map((edit): InboxItem => ({
      ...NOTHING,
      id: `edit:${edit.id}`,
      version: edit.id,
      group: "suggested",
      kind: "edit",
      projectId: source.projectId,
      threadId: source.threads.find((thread) => thread.id === edit.threadId)?.id ?? null,
      title: edit.title,
      text: edit.reason.slice(0, TEXT_LIMIT),
      note: edit.asks,
      ref: edit.id,
      at: edit.at,
    })),
];

/** One sign-in stops every thread that uses it: one item, and one place to go. */
const signIns = (
  sources: ReadonlyArray<Source>,
  names: ReadonlyMap<string, string>,
): ReadonlyArray<InboxItem> => {
  const waiting = Map.groupBy(
    sources.flatMap(({ projectId, threads }) =>
      threads.flatMap((thread) =>
        thread.state === "WaitingOnYou" && thread.reauthUrl !== null && !isAside(thread)
          ? [{ projectId, thread, url: thread.reauthUrl }]
          : [],
      ),
    ),
    ({ url }) => url,
  );

  return [...waiting].flatMap(([url, list]): ReadonlyArray<InboxItem> => {
    const [newest] = list.toSorted((a, b) => b.thread.updatedAt - a.thread.updatedAt);

    if (newest === undefined) return [];

    const name = names.get(url);

    return [
      {
        ...NOTHING,
        id: `signin:${url}`,
        version: url,
        group: "waiting",
        kind: "signin",
        projectId: newest.projectId,
        threadId: newest.thread.id,
        title: name === undefined ? "Sign in again" : `Sign in to ${name} again`,
        text:
          list.length === 1
            ? `"${newest.thread.title}" waits for it.`
            : `${list.length} threads wait for it.`,
        url,
        threads: list.length,
        at: newest.thread.updatedAt,
      },
    ];
  });
};

const ORDER = { waiting: 0, review: 1, suggested: 2 };

export const itemsOf = (
  sources: ReadonlyArray<Source>,
  /** What each lost sign-in is for, by its address. */
  names: ReadonlyMap<string, string>,
  put: ReadonlyArray<Later>,
  now: number,
): ReadonlyArray<InboxItem> => {
  const away = new Map(put.map((item) => [item.id, item]));

  return [...signIns(sources, names), ...sources.flatMap((source) => ofProject(source, now))]
    .map((item) => {
      const later = away.get(item.id);

      return later !== undefined && later.version === item.version && now < later.until
        ? { ...item, later: true }
        : item;
    })
    .toSorted((a, b) => ORDER[a.group] - ORDER[b.group] || b.at - a.at);
};

/** Threads that work now, also those whose change merges. */
export const isWorking = (thread: ThreadSummary) =>
  thread.state === "Working" || thread.state === "Landing";
