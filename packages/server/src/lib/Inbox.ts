import type { AgentEdit } from "@farstep/contract/AgentEdit";
import { isPreviewDeploying, isStillChecked, openChangeOf } from "@farstep/contract/ChangeStatus";
import { type CheckSummary, WAITS_FOR_APPROVAL } from "@farstep/contract/Checks";
import type { ProjectId } from "@farstep/contract/Ids";
import type { InboxChange, InboxPast, InboxUnread } from "@farstep/contract/Inbox";
import { InboxDeed, InboxItem, isForReview, isUnread, LATER_MS } from "@farstep/contract/Inbox";
import { isBroken, type Merges } from "@farstep/contract/Merge";
import type { Review } from "@farstep/contract/ReviewAgent";
import {
  changesOf,
  isAside,
  type McpInputAnswer,
  rivalsOf,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import * as Attempts from "./Attempts.ts";
import { LIMIT_TITLE } from "./Fault.ts";
import { CANCELED } from "./MergeQueue.ts";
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
  /** When the person dismissed it. Missing: it is only away for a day. */
  dismissedAt: Schema.optionalKey(Schema.Number),
  /** The `at` of the item that was dismissed. */
  itemAt: Schema.optionalKey(Schema.Number),
});

export type Later = typeof Later.Type;

/** A dismissed item has no end. This only keeps the store from growing for ever. */
const DISMISS_MS = 365 * 24 * 60 * 60_000;

export const laterFrom = (id: string, version: string, now: number, dismiss = false): Later =>
  dismiss
    ? { id, version, until: now + DISMISS_MS, dismissedAt: now }
    : { id, version, until: now + LATER_MS };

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

/** One of several attempts at a task, while the owner has to choose: they are one item together. */
export const isCompared = (thread: ThreadSummary, threads: ReadonlyArray<ThreadSummary>) =>
  rivalsOf(thread, threads).length > 0;

/** The threads whose checks and reviews say something in the list. */
export const reviewed = (threads: ReadonlyArray<ThreadSummary>, merges: Source["merges"]) =>
  threads.filter((thread) => isForReview(thread, merges.queue) && !isCompared(thread, threads));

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

/** What the person decides about a finished change: `held` is why the merge rule left it to them. */
const changeAsks = (
  { count, ready, status }: InboxChange,
  base: string,
  held: string | null,
  deploying: boolean,
) => {
  const them = count === 1 ? "this change" : `these ${count} changes`;
  // Who said yes already must see first why Farstep asks again.
  const canceled = held?.startsWith(CANCELED) === true ? `${held} ` : "";
  const because = held === null || canceled !== "" ? "" : ` ${held}`;

  if (ready)
    return `${canceled}Merge ${them} into ${base}? ${
      status === "Ready to merge"
        ? "The checks passed."
        : deploying
          ? "Its preview still deploys. If you say yes now, it merges after that."
          : "No checks confirm that it works, so look first."
    }${because}`;

  switch (status) {
    case "Checks failed":
      return `The checks failed. Tell the agent to correct ${them}, or what to do instead.`;
    case "Checks running":
      return "The checks have run for more than an hour. See what holds them up.";
    case WAITS_FOR_APPROVAL:
      return `A deploy of ${them} waits for an approval on GitHub. Approve or reject it there. No other check runs.`;
    case "In review":
      return "A review has run for more than an hour. See what holds it up.";
    default:
      return `A review found ${status.replace("open ", "")}. Tell the agent to correct ${count === 1 ? "it" : "them"}, or what to do instead.`;
  }
};

const changeWords = (
  thread: ThreadSummary,
  change: InboxChange,
  held: string | null,
  deploying: boolean,
) => {
  const bases = new Set(
    changesOf(thread).flatMap(({ base, state }) => (state === "open" ? [base] : [])),
  );

  const [only = "main"] = bases;
  const base = bases.size > 1 ? "their branches" : only;

  return {
    asks: changeAsks(change, base, held, deploying),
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

/** The tasks whose attempts all ended. An attempt that waits for an answer has its own item too. */
const compareItems = ({ projectId, threads }: Source): ReadonlyArray<InboxItem> => {
  const groups = Map.groupBy(
    threads.filter((thread) => isCompared(thread, threads)),
    ({ attempt }) => attempt?.group,
  );

  return [...groups.values()].flatMap((group): ReadonlyArray<InboxItem> => {
    const first = group.find(({ state }) => state !== "WaitingOnYou");

    if (first === undefined || Attempts.stillTry(first, group).length > 0) return [];

    if (isAside(first)) return [];

    return [
      {
        ...NOTHING,
        ...Attempts.compareWords(first, group),
        id: `thread:${first.id}`,
        version: group
          .flatMap((thread) => changesOf(thread).map((part) => part.head ?? part.branch))
          .join(" "),
        group: "review",
        kind: "change",
        projectId,
        threadId: first.id,
        opens: "Compare the attempts",
        threads: group.length,
        at: Math.max(...group.map(({ updatedAt }) => updatedAt)),
      },
    ];
  });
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
        !isForReview(thread, source.merges.queue) &&
        !compareItems(source).some(({ threadId }) => threadId === thread.id),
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
  ...compareItems(source),
  ...reviewed(source.threads, source.merges).flatMap((thread): ReadonlyArray<InboxItem> => {
    const change = openChangeOf(thread, source.checks, source.reviews, now);

    if (isStillChecked(thread, change, now)) return [];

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
      change === null
        ? item
        : {
            ...item,
            ...changeWords(
              thread,
              change,
              held?.reason ?? null,
              isPreviewDeploying(thread, source.checks),
            ),
          },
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

/** The item is still what the person put away. */
const isAway = (item: InboxItem, later: Later, now: number) => {
  if (now >= later.until) return false;

  if (later.dismissedAt === undefined) return later.version === item.version;

  // A dismissed change stays away until it has a new commit, whatever its checks say.
  if (item.kind === "change")
    return later.version.endsWith(item.version.slice(item.change?.status.length ?? 0));

  // A thread can stop again for the same reason, and that is new.
  if (item.kind === "stopped" && later.itemAt !== undefined && item.at > later.itemAt) return false;

  return later.version === item.version;
};

/** What a dismissal leaves open. */
const stillOpen = ({ ask, kind }: InboxItem) => {
  switch (kind) {
    case "ask":
      return ask?.kind === "approval"
        ? "The agent did not get a yes or a no, and still waits."
        : "The agent did not get an answer, and still waits.";
    case "signin":
      return "The threads still wait for the sign-in.";
    case "stopped":
      return "The thread is still stopped.";
    case "broken":
      return "Other changes still wait.";
    case "change":
      return "The change is still open.";
    case "reminder":
      return "The reminder is still on the thread.";
    case "edit":
      return "The suggestion is still open.";
  }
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

  const unread = new Map<string, number | undefined>(
    sources.flatMap(({ threads }) =>
      threads.filter(isUnread).map((thread) => [`thread:${thread.id}`, thread.unread] as const),
    ),
  );

  return [...signIns(sources, names), ...sources.flatMap((source) => ofProject(source, now))]
    .map((item): InboxItem => {
      const unreadAt = unread.get(item.id);

      return unreadAt === undefined ? item : { ...item, unread: true, unreadAt };
    })
    .map((item) => {
      const later = away.get(item.id);

      if (later === undefined || !isAway(item, later, now)) return item;

      return later.dismissedAt === undefined
        ? { ...item, later: true }
        : { ...item, later: true, dismissed: { at: later.dismissedAt, says: stillOpen(item) } };
    })
    .toSorted((a, b) => ORDER[a.group] - ORDER[b.group] || b.at - a.at);
};

/**
 * The answers that nobody read yet, the newest first. One of a thread with an item is not here: the
 * item says that it is unread. A lost sign-in is one item for many threads.
 */
export const unreadOf = (
  sources: ReadonlyArray<Source>,
  items: ReadonlyArray<InboxItem>,
): ReadonlyArray<InboxUnread> => {
  const listed = new Set(items.map((item) => item.id));

  return sources
    .flatMap(({ name, projectId, threads }) =>
      threads
        .filter(
          (thread) =>
            isUnread(thread) &&
            !isCompared(thread, threads) &&
            thread.state !== "WaitingOnYou" &&
            !listed.has(`thread:${thread.id}`),
        )
        .map((thread) => ({
          projectId,
          threadId: thread.id,
          title: thread.kind === "worker" ? thread.title : name,
          text: thread.report?.summary.slice(0, TEXT_LIMIT) || null,
          at: thread.unread ?? thread.updatedAt,
        })),
    )
    .toSorted((a, b) => b.at - a.at);
};

/** Threads that work now, also those whose change merges. */
export const isWorking = (thread: ThreadSummary) =>
  thread.state === "Working" || thread.state === "Landing";

/* History. An item is not stored while it is there, so the last list a person got is kept, and what
 * is missing in the next one is over. */

/** An item of the last list, and what the person did about it. */
export const Seen = Schema.Struct({ item: InboxItem, how: Schema.NullOr(Schema.String) });

export type Seen = typeof Seen.Type;

/** An item that is over. `how` is null when the person did nothing about it here. */
export const Ended = Schema.Struct({
  item: InboxItem,
  how: Schema.NullOr(Schema.String),
  endedAt: Schema.Number,
});

export type Ended = typeof Ended.Type;

/** How many ended items a person keeps. */
const KEEP_ENDED = 200;

/** Two lists can cross, and an answer can come after the list that misses its item. */
const CROSSED_MS = 60_000;

/** A new question of a thread is a new item. A new commit of a change is not. */
const isSame = (a: InboxItem, b: InboxItem) =>
  a.id === b.id && a.kind === b.kind && (a.kind !== "ask" || a.version === b.version);

/** The item is back, and what ended was not the end. */
const isBack = ({ endedAt, how, item }: Ended, now: InboxItem, at: number) =>
  isSame(item, now) &&
  (how === null || (item.version === now.version && at - endedAt < CROSSED_MS));

interface Kept {
  readonly seen: ReadonlyArray<Seen>;
  readonly ended: ReadonlyArray<Ended>;
}

/** The last list and the history, after a new list. */
export const follow = (
  seen: ReadonlyArray<Seen>,
  ended: ReadonlyArray<Ended>,
  items: ReadonlyArray<InboxItem>,
  now: number,
): Kept => ({
  seen: items.map((item) => {
    const before =
      seen.find((one) => isSame(one.item, item)) ?? ended.find((one) => isBack(one, item, now));

    return { item, how: before?.item.version === item.version ? before.how : null };
  }),
  ended: [
    ...seen.flatMap(({ how, item }) =>
      items.some((other) => isSame(item, other)) ? [] : [{ item, how, endedAt: now }],
    ),
    ...ended.filter((one) => !items.some((item) => isBack(one, item, now))),
  ].slice(0, KEEP_ENDED),
});

/** A dismissal of one of these ends with the item: the next one has the same id and version. */
export const endsDismissal = ({ kind }: InboxItem) => kind === "stopped" || kind === "signin";

/** An answer or a yes of the person. `about` is the question or the change, which counts once. */
export const Deed = Schema.Struct({ ...InboxDeed.fields, about: Schema.String });

export type Deed = typeof Deed.Type;

/** Longer than the longest day, in every time zone. */
export const KEEP_DEEDS_MS = 26 * 60 * 60_000;

/** The changes that a yes to a merge of this thread is about. */
export const approvedOf = (thread: ThreadSummary) =>
  changesOf(thread).flatMap(({ branch, repository, state, url }) =>
    state === "open" ? [url ?? `${repository} ${branch}`] : [],
  );

type Decision = "once" | "always" | "deny";

/** What the person did, for the item with this id. */
export interface Act {
  readonly id: string;
  /** The question or the call: a thread can have more than one open. */
  readonly askId?: string;
  readonly how: string;
  /** Why a yes to a merge does not count. */
  readonly lost?: string | null;
  /** The button of a card about a call: its own words say more than `how`. */
  readonly decision?: Decision;
  /** Their own words, which show for a question of an agent, not for a form of a server. */
  readonly answer?: string;
  /** The person answered `askId` themselves: nothing else closed it before them. */
  readonly answered?: boolean;
  /** The changes that they said yes to. */
  readonly approved?: ReadonlyArray<string>;
}

/** What counts of an act. */
export const deedsOf = (
  { answered = false, approved = [], askId }: Act,
  at: number,
): ReadonlyArray<Deed> => [
  ...(answered && askId !== undefined ? [{ kind: "answered" as const, about: askId, at }] : []),
  ...approved.map((about) => ({ kind: "approved" as const, about, at })),
];

export const approvalAct = (
  threadId: string,
  askId: string,
  decision: Decision,
  lost: string | null = null,
  answered = true,
): Act => ({
  lost,
  answered,
  id: `thread:${threadId}`,
  askId,
  decision,
  how: {
    once: "You allowed it.",
    always: "You allowed it, and all like it.",
    deny: "You did not allow it.",
  }[decision],
});

export const editAct = (editId: string, action: "apply" | "dismiss"): Act => ({
  id: `edit:${editId}`,
  how: action === "apply" ? "You applied the change." : "You dismissed the suggestion.",
});

export const inputAct = (
  threadId: string,
  askId: string,
  answers: Readonly<Record<string, McpInputAnswer>>,
  /** False: the words can be a key, so the history does not get them. */
  isKept: boolean,
): Act => {
  const given = Object.values(answers);
  const answer = answers["answer"]?.content?.["answer"];

  const accepted = given.some(({ action }) => action === "accept");

  const act = {
    id: `thread:${threadId}`,
    askId,
    how: accepted ? "You answered it." : "You declined it.",
    // Words that are not kept can also be for a card that was closed before they came.
    answered: accepted && isKept,
  };

  return answer === undefined || !isKept ? act : { ...act, answer: String(answer) };
};

const ANSWER_LIMIT = 200;

/** `how` for this item, or null when the act was about something else. */
export const howOf = ({ ask }: InboxItem, { answer, askId, decision, how, lost = null }: Act) => {
  if (askId !== undefined && ask?.id !== askId) return null;

  const choice = decision === undefined ? undefined : ask?.card?.[decision];

  if (choice !== undefined && choice !== null)
    return `You chose "${choice.said ?? choice.label}".${lost === null ? "" : ` It did not count: ${lost}`}`;

  return answer === undefined || ask?.kind !== "question"
    ? how
    : `You answered "${answer.length > ANSWER_LIMIT ? `${answer.slice(0, ANSWER_LIMIT)}…` : answer}".`;
};

/** An act that came after the list that already misses its item. */
export const justEnded = (ended: ReadonlyArray<Ended>, act: Act, now: number) =>
  ended.find(
    (one) =>
      one.item.id === act.id &&
      one.how === null &&
      now - one.endedAt < CROSSED_MS &&
      howOf(one.item, act) !== null,
  );

/** How it ended, when the person did nothing about it in Farstep. */
const endedAlone = (item: InboxItem, thread: ThreadSummary | undefined) => {
  switch (item.kind) {
    case "ask":
      return "It closed without your answer.";
    case "signin":
      return "Nothing waits for this sign-in now.";
    case "stopped":
      return thread?.state === "Resolved" ? "The thread was resolved." : "The thread went on.";
    case "broken":
      return "It was reverted, or someone went on without a revert.";
    case "reminder":
      return "The reminder is over.";
    case "edit":
      return "The suggestion is not open now.";
    case "change": {
      const states = new Set(
        thread === undefined ? [] : changesOf(thread).map(({ state }) => state),
      );

      if (states.has("open")) return "The thread went on with it.";

      return states.has("merged") ? "It was merged." : "It was closed without a merge.";
    }
  }
};

/** The history as the person reads it. An item whose thread is deleted has nothing to open. */
export const historyOf = (
  ended: ReadonlyArray<Ended>,
  /** The projects that the person can open now, with all their threads. */
  projects: ReadonlyMap<string, ReadonlyArray<ThreadSummary>>,
): ReadonlyArray<InboxPast> =>
  ended.flatMap(({ endedAt, how, item }): ReadonlyArray<InboxPast> => {
    const threads = projects.get(item.projectId);
    const thread = threads?.find(({ id }) => id === item.threadId);

    if (threads === undefined || (item.threadId !== null && thread === undefined)) return [];

    const alone = endedAlone(item, thread);

    return [
      {
        id: `${endedAt}:${item.id}`,
        item,
        how: how ?? (item.dismissed === undefined ? alone : `You dismissed it. ${alone}`),
        endedAt,
      },
    ];
  });
