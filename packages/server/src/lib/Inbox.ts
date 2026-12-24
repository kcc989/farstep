import type { AgentEdit } from "@farstep/contract/AgentEdit";
import { changeStatus } from "@farstep/contract/ChangeStatus";
import type { CheckSummary } from "@farstep/contract/Checks";
import type { ProjectId } from "@farstep/contract/Ids";
import type { InboxChange, InboxItem } from "@farstep/contract/Inbox";
import { LATER_MS } from "@farstep/contract/Inbox";
import { isBroken, type Merges } from "@farstep/contract/Merge";
import type { Review } from "@farstep/contract/ReviewAgent";
import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";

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
  ask: null,
  change: null,
  url: null,
  ref: null,
  threads: 1,
  later: false,
};

const isOpen = (change: { readonly state: string }) => change.state === "open";

/** Finished, and a person says what happens to the change: it is not in the merge queue yet. */
const forReview = (thread: ThreadSummary, merges: Source["merges"]) =>
  thread.state === "ReadyForReview" &&
  changesOf(thread).some(isOpen) &&
  !merges.queue.some((item) => item.threadId === thread.id);

/** The threads whose checks and reviews say something in the list. */
export const reviewed = (threads: ReadonlyArray<ThreadSummary>, merges: Source["merges"]) =>
  threads.filter((thread) => forReview(thread, merges));

const changeOf = (thread: ThreadSummary, source: Source, now: number): InboxChange => {
  const open = changesOf(thread).filter(isOpen);
  const status = changeStatus(thread, source.checks, source.reviews, now);

  const sum = (field: "insertions" | "deletions") =>
    open.reduce((total, change) => total + change[field], 0);

  return {
    url: open.length === 1 ? (open[0]?.url ?? null) : null,
    count: open.length,
    insertions: sum("insertions"),
    deletions: sum("deletions"),
    status: status?.text ?? "Ready for review",
    tone: status?.tone ?? null,
    ready: status?.tone === "signal",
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

  if (thread.ask !== undefined)
    return {
      ...base,
      version: thread.ask.id,
      kind: "ask",
      text: thread.ask.text,
      ask: thread.ask,
    };

  const text = thread.waitingReason ?? thread.report?.summary ?? null;

  return {
    ...base,
    version: text ?? "",
    kind: "stopped",
    text: text === null ? null : text.slice(0, TEXT_LIMIT),
  };
};

const ofProject = (source: Source, now: number): ReadonlyArray<InboxItem> => [
  ...source.threads
    .filter((thread) => thread.state === "WaitingOnYou" && thread.reauthUrl === null)
    .map((thread) => waitingItem(thread, source)),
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
      text: `${record.repository} failed after this merged. The queue waits.`,
      ref: record.id,
      at: record.at,
    })),
  ...reviewed(source.threads, source.merges).map((thread): InboxItem => {
    const change = changeOf(thread, source, now);
    const held = source.merges.held.find((item) => item.threadId === thread.id);
    const text = held?.reason ?? thread.report?.summary ?? null;

    return {
      ...NOTHING,
      id: `thread:${thread.id}`,
      version: [change.status, ...changesOf(thread).map((item) => item.head ?? item.branch)].join(
        " ",
      ),
      group: "review",
      kind: "change",
      projectId: source.projectId,
      threadId: thread.id,
      title: thread.title,
      text: text === null ? null : text.slice(0, TEXT_LIMIT),
      change,
      url: change.url,
      at: thread.updatedAt,
    };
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
        thread.state === "WaitingOnYou" && thread.reauthUrl !== null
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
