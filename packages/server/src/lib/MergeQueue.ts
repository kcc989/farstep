import { ThreadId } from "@farstep/contract/Ids";
import {
  allowedLabel,
  DEFAULT_MERGE_RULES,
  forceProblem,
  grantHolds,
  HeldMerge,
  isBroken,
  MergeAllowed,
  MergeGrant,
  MergeRecord,
  type MergeRule,
  mergeRuleOf,
  MergeRules,
  type Merges,
  QueuedMerge,
} from "@farstep/contract/Merge";
import type { Pipeline } from "@farstep/contract/Checks";
import type { DiffFile } from "@farstep/contract/Review";
import {
  Author,
  changeKey,
  changesOf,
  rivalsOf,
  sameRepo,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Checks from "./Checks.ts";
import type * as Kv from "./Kv.ts";
import * as Rule from "./MergeRule.ts";
import * as MergeSeen from "./MergeSeen.ts";

/**
 * The merge queue of one project. It decides which finished change may merge. Of those that only
 * the rule allows, one merges at a time in each repository. The thread of the change does the
 * merge itself: it gets a ticket, brings the change up to date (not for a person's yes or grant,
 * which is `direct`), waits for the checks, asks here once more (`mayMerge`) and says how it ended
 * (`ended`). A durable job runs `advance`, and nothing
 * else starts a merge, so two never start at once.
 */

/** An open change of a thread. */
export interface OpenChange {
  readonly repository: string;
  readonly head: string;
  /** Names what it adds, whatever commit it is on; null when not known. */
  readonly patch: string | null;
  /** Added and removed lines; null when not known. */
  readonly lines: number | null;
}

/** The change that a card asks to merge, at the commit that the person sees. */
export const MergeAsked = Schema.Struct({
  threadId: ThreadId,
  repository: Schema.String,
  head: Schema.String,
  patch: Schema.NullOr(Schema.String),
  /** Its title on the card. */
  title: Schema.optionalKey(Schema.String),
});

export type MergeAsked = typeof MergeAsked.Type;

/** What a thread needs to merge one change. */
export const Ticket = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  /** The commit that may merge, with nothing but newer work of the base added. */
  head: Schema.String,
  needsChecks: Schema.Boolean,
  /** A person knows what is wrong with it and wants it in: no update and no wait for checks. */
  asIs: Schema.optionalKey(Schema.Boolean),
  /** A yes or a grant of a person: this commit merges when its checks pass, also behind its base. */
  direct: Schema.optionalKey(Schema.Boolean),
  /** Who or what allowed it, for the record on the change. */
  by: Schema.optionalKey(Schema.String),
});

export type Ticket = typeof Ticket.Type;

/** How a thread's try to merge one change ended. */
export const MergeResult = Schema.TaggedUnion({
  Merged: { commit: Schema.NullOr(Schema.String) },
  /** It does not go into the base cleanly. */
  Conflict: { base: Schema.String },
  ChecksFailed: { text: Schema.String },
  NoChecks: {},
  /** The branch has other commits than the ticket's. */
  Moved: {},
  /** A turn came between. */
  Busy: {},
  /** It was taken back, by `mayMerge` or by the thread's end. */
  Stopped: {},
  /** The thread shows the reason. */
  Refused: { reason: Schema.String },
});

export type MergeResult = typeof MergeResult.Type;

/** The checks of a commit on the default branch. Null: they come by themselves (`mainEnded`). */
export interface After {
  readonly state: "none" | "pending" | "success" | "failure";
  /** For "pending": nothing runs, and the rest waits for a person. */
  readonly waits?: boolean;
  readonly text: string;
}

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly now: () => number;
  readonly newId: () => string;
  readonly thread: (id: ThreadId) => Effect.Effect<ThreadSummary | null, never, RuntimeContext>;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  readonly changesOf: (thread: ThreadSummary) => ReadonlyArray<OpenChange>;
  readonly filesOf: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<ReadonlyArray<string> | null, never, RuntimeContext>;
  /**
   * What the review agents say: still at work, a reason not to merge, and if it is proved.
   * `finding` is a serious problem that one of them saw in this commit, also while others work.
   */
  readonly reviews: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<
    {
      readonly running: boolean;
      readonly problem: string | null;
      readonly finding: string | null;
      readonly proved: boolean;
    },
    never,
    RuntimeContext
  >;
  /** Every file of a change with its lines. Null: not all could be read. */
  readonly diffOf: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<ReadonlyArray<DiffFile> | null, never, RuntimeContext>;
  /** What people wrote to the thread since this time. */
  readonly saidSince: (
    thread: ThreadId,
    since: number,
  ) => Effect.Effect<ReadonlyArray<string>, never, RuntimeContext>;
  /** What is substantially different since the yes, in words for the person, or null. */
  readonly substantial: (
    thread: ThreadId,
    compared: Omit<MergeSeen.Compared, "task">,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Whether the checks of the newest commit on the default branch of this merge pass now. */
  readonly tipPasses: (record: MergeRecord) => Effect.Effect<boolean, never, RuntimeContext>;
  /** A merge that a person said yes to stopped, and only a person or a new yes moves it. */
  readonly stopped: (thread: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  /** Give a thread the ticket. False: a turn runs in it. */
  readonly start: (
    thread: ThreadId,
    ticket: Ticket,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  /** Make the thread look at its ticket now: it may be gone. */
  readonly look: (thread: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
  readonly ask: (
    thread: ThreadId,
    requestId: string,
    text: string,
    notice: string,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly waitForOwner: (
    thread: ThreadId,
    reason: string,
    /** What can end the wait, but for a merge. */
    by: "checks" | "host",
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** The checks of a commit of a change. Null: they could not be read. */
  readonly checks: (
    thread: ThreadId,
    repository: string,
    commit: string,
  ) => Effect.Effect<After | null, never, RuntimeContext>;
  readonly checksAfter: (record: MergeRecord) => Effect.Effect<After | null, never, RuntimeContext>;
  /** Start a thread with this task. The same `requestId` is the same thread. */
  readonly startThread: (
    title: string,
    task: string,
    requestId: string,
  ) => Effect.Effect<ThreadId, never, RuntimeContext>;
  /** A line in the project chat. */
  readonly note: (text: string, requestId: string) => Effect.Effect<void, never, RuntimeContext>;
  /** Run `advance` after this time. A sooner run that is planned already may move. */
  readonly later: (afterMs: number) => Effect.Effect<void, never, RuntimeContext>;
}

/** A person's yes to a change. It lasts until the change is merged, or is another change. */
const Yes = Schema.Struct({
  /** The commit that they said yes to. */
  head: Schema.String,
  patch: Schema.NullOr(Schema.String),
  at: Schema.Number,
  /** The newest commit, and when it came. */
  latest: Schema.String,
  movedAt: Schema.Number,
  /** The last commit that was compared, and why it needs a new yes; null when it does not. */
  compared: Schema.NullOr(
    Schema.Struct({ head: Schema.String, reason: Schema.NullOr(Schema.String) }),
  ),
});

/** The change that has to merge before another one of the same yes. */
const Before = Schema.Struct({
  threadId: ThreadId,
  repository: Schema.String,
  title: Schema.String,
  /** When the yes came: a merge from before it was of other work. */
  at: Schema.Number,
});

type Before = typeof Before.Type;

const Item = Schema.Struct({
  ...QueuedMerge.fields,
  /** The ticket its thread holds while it merges. */
  ticket: Schema.NullOr(Schema.String),
  startedAt: Schema.Number,
  /** Times the thread was asked to repair it. */
  rounds: Schema.Number,
  asIs: Schema.optionalKey(Schema.Boolean),
  /** Whether the ticket is `asIs`: a person can have forced the merge after it began. */
  ticketAsIs: Schema.optionalKey(Schema.Boolean),
  /** A person said yes for when its reviews pass, so it waits for them too. */
  afterReviews: Schema.optionalKey(Schema.Boolean),
  /** It waits until this one merged. */
  after: Schema.optionalKey(Before),
});

type Item = typeof Item.Type;

const Held = Schema.Struct({
  ...HeldMerge.fields,
  /** The try to merge failed, and its thread says why. */
  refused: Schema.optionalKey(Schema.Boolean),
  at: Schema.optionalKey(Schema.Number),
});

const RULES = "merge-rules";
const GRANT = "merge-grant";

/** The open changes of a thread, as the queue sees them. */
export const openChanges = (thread: ThreadSummary): ReadonlyArray<OpenChange> =>
  changesOf(thread).flatMap((change) =>
    change.state !== "open" || change.head === undefined
      ? []
      : [
          {
            repository: change.repository,
            head: change.head,
            patch: change.patch ?? null,
            // A pull request from before these numbers were kept has none: its size is not known.
            lines: change.commits === 0 ? null : change.insertions + change.deletions,
          },
        ],
  );

const itemKey = (id: string) => `merge:${id}`;
const heldKey = (id: string) => `merge-held:${id}`;
const yesKey = (id: string) => `merge-yes:${id}`;

/** What the change was at the yes. It is large, so it is not in the list of the yeses. */
const seenKey = (id: string) => `merge-seen:${id}`;

/** The lines of the changes that this one waited for and that merged. */
const baseKey = (id: string) => `merge-base:${id}`;

const SeenFiles = Schema.Array(MergeSeen.SeenFile);

/**
 * The last yes to a ticket (`mayMerge`). Its merge is on its way then, also when the change leaves
 * the queue before the end is told.
 */
const Sent = Schema.Struct({ ticket: Schema.String, allowed: MergeAllowed });

const sentKey = (id: string) => `merge-sent:${id}`;

/** What failed on the default branch after a merge: its checks on the Git host. */
const HOST = "checks";

/** Or its pipeline here, when no action of it says more. */
const PIPELINE = "pipeline";

/** Or one action of its pipeline. */
const actionPart = (name: string) => `action:${name}`;

const partsOf = (pipeline: Pipeline): ReadonlyArray<string> => {
  const actions = Checks.failedActions(pipeline);

  return actions.length === 0 ? [PIPELINE] : actions.map(actionPart);
};

const FailedParts = Schema.Array(Schema.String);

const failedKey = (recordId: string) => `merge-failed:${recordId}`;

const recordKey = (id: string) => `merge-record:${id}`;
const idOf = (thread: string, repository: string) => `${thread}:${repository}`;

/** Times a thread repairs its change before a person has to look. */
export const MAX_FIX_ROUNDS = 3;

const RECORDS_KEPT = 30;

const TAKEN_OUT = "You took it out of the merge queue.";

const CALLED_OFF = "Your agent took it out of the merge queue, because you asked to wait.";

/** A person wanted it out. Only they put it back, no rule and no grant. */
const isOut = (reason: string) => reason === TAKEN_OUT || reason === CALLED_OFF;

/** Why a yes ended by itself. The inbox puts these words first. */
export const CANCELED = "A new commit canceled your yes:";

const NOT_HERE = "It is not in the merge queue now.";

const AFTER_REVIEWS = "Merges when its review passes";

const LOOK_MS = 60_000;

/** The thread itself gives up after two hours: a ticket this old was lost. */
const LOST_MS = 150 * 60_000;

/** How long the checks of the default branch may take to start, and to end. */
const NO_CHECKS_MS = 10 * 60_000;
const WATCH_MS = 60 * 60_000;

/** Why nothing but a person's yes merges one of several attempts at a task. */
export const ATTEMPTS = "It is one of several attempts at one task: the owner keeps one first.";

const byItself = (allowed: MergeAllowed) =>
  MergeAllowed.guards.Rule(allowed) || MergeAllowed.guards.Grant(allowed);

/** Whether a yes to one commit holds for the change as it is now. */
const covers = (yes: { readonly head: string; readonly patch: string | null }, now: OpenChange) =>
  yes.head === now.head || (yes.patch !== null && yes.patch === now.patch);

const isDone = (thread: ThreadSummary) =>
  thread.state === "ReadyForReview" &&
  thread.report?.outcome === "done" &&
  thread.report.missing !== true;

const publicOf = ({
  ticket: _ticket,
  startedAt: _startedAt,
  rounds: _rounds,
  asIs: _asIs,
  ticketAsIs: _ticketAsIs,
  afterReviews: _afterReviews,
  after: _after,
  ...item
}: Item): QueuedMerge => item;

export const make = (deps: Deps) => {
  const { kv } = deps;

  /** How often each thread was taken out, for a yes that waits for another object meanwhile. */
  const outs = new Map<string, number>();
  const outsOf = (threadId: ThreadId) => outs.get(threadId) ?? 0;

  const rules = kv
    .get(MergeRules, RULES)
    .pipe(Effect.map(Option.getOrElse(() => DEFAULT_MERGE_RULES)));

  const grant = kv
    .get(MergeGrant, GRANT)
    .pipe(
      Effect.map((found) =>
        Option.isSome(found) && grantHolds(found.value, deps.now()) ? found.value : null,
      ),
    );

  const items = kv
    .list(Item, "merge:")
    .pipe(Effect.map((rows) => rows.map(([, item]) => item).toSorted((a, b) => a.at - b.at)));

  const itemAt = (id: string) => kv.get(Item, itemKey(id)).pipe(Effect.map(Option.getOrNull));
  const save = (item: Item) => kv.put(Item, itemKey(item.id), item);
  const held = kv.list(Held, "merge-held:").pipe(Effect.map((rows) => rows.map(([, h]) => h)));

  const records = kv
    .list(MergeRecord, "merge-record:")
    .pipe(Effect.map((rows) => rows.map(([, record]) => record).toSorted((a, b) => b.at - a.at)));

  const saveRecord = (record: MergeRecord) => kv.put(MergeRecord, recordKey(record.id), record);

  const changeOf = (thread: ThreadSummary | null, repository: string) =>
    thread === null || thread.state === "Resolved"
      ? undefined
      : deps.changesOf(thread).find((change) => change.repository === repository);

  /** Whether the owner still has to choose between this attempt and others. */
  const isOneOfSeveral = (thread: ThreadSummary) =>
    thread.attempt === undefined
      ? Effect.succeed(false)
      : Effect.map(deps.threads, (all) => rivalsOf(thread, all).length > 0);

  /** Leave a change to a person, and say why. `known`: they hear of it in another way. */
  const hold = (
    item: Pick<Item, "id" | "threadId" | "repository" | "allowed">,
    head: string,
    reason: string,
    { forReview = false, refused = false, known = false } = {},
  ) =>
    Effect.gen(function* () {
      yield* kv.remove(itemKey(item.id));
      yield* kv.put(Held, heldKey(item.id), {
        threadId: item.threadId,
        repository: item.repository,
        head,
        reason,
        forReview,
        refused,
        at: deps.now(),
      });

      if (!byItself(item.allowed) && !known) yield* deps.stopped(item.threadId);
    });

  const yesAt = (id: string) => kv.get(Yes, yesKey(id)).pipe(Effect.map(Option.getOrNull));

  const dropYes = (id: string) =>
    Effect.forEach([yesKey(id), seenKey(id), baseKey(id)], (key) => kv.remove(key), {
      discard: true,
    });

  const filesAt = (key: string) =>
    kv.get(SeenFiles, key).pipe(Effect.map(Option.getOrElse((): typeof SeenFiles.Type => [])));

  /** This change merged: its lines are no new work in the ones that waited for it. */
  const mergedFirst = (id: string) =>
    Effect.gen(function* () {
      const lines = [...(yield* filesAt(baseKey(id))), ...(yield* filesAt(seenKey(id)))];

      for (const item of yield* items)
        if (item.after !== undefined && idOf(item.after.threadId, item.after.repository) === id)
          yield* kv.put(SeenFiles, baseKey(item.id), lines);
    });

  const seenNow = (threadId: ThreadId, repository: string, head: string) =>
    Effect.gen(function* () {
      const files = yield* deps.diffOf(threadId, repository);
      const change = changeOf(yield* deps.thread(threadId), repository);

      // A push came between: these files are not known to be the ones of this commit.
      return files === null || change?.head !== head ? null : yield* MergeSeen.seenFiles(files);
    });

  /** Keep what a person said yes to. */
  const keepYes = (threadId: ThreadId, change: OpenChange) =>
    Effect.gen(function* () {
      const id = idOf(threadId, change.repository);
      const at = deps.now();

      yield* kv.remove(seenKey(id));
      yield* kv.remove(baseKey(id));
      yield* kv.put(Yes, yesKey(id), {
        head: change.head,
        patch: change.patch,
        at,
        latest: change.head,
        movedAt: at,
        compared: null,
      });

      const files = yield* seenNow(threadId, change.repository, change.head);
      const now = yield* yesAt(id);

      if (files !== null && now?.head === change.head && now.at === at)
        yield* kv.put(Schema.Array(MergeSeen.SeenFile), seenKey(id), files);
    });

  /** Why the change is no longer what a person said yes to; null when it is. */
  const differs = (threadId: ThreadId, change: OpenChange, yes: typeof Yes.Type) =>
    Effect.gen(function* () {
      const id = idOf(threadId, change.repository);

      const before = Option.getOrNull(yield* kv.get(Schema.Array(MergeSeen.SeenFile), seenKey(id)));

      const now = yield* seenNow(threadId, change.repository, change.head);

      if (before === null || now === null) return "Farstep could not compare the new commits.";

      const base = yield* filesAt(baseKey(id));

      const differences =
        base.length === 0
          ? MergeSeen.differences(before, now)
          : MergeSeen.differences(
              MergeSeen.leaving(before, base),
              MergeSeen.leaving(now, base),
            ).filter((file) => !MergeSeen.isSame(file));

      const rule = mergeRuleOf(yield* rules, change.repository);

      const [asking] =
        Rule.askingFiles(
          rule,
          differences.map((file) => file.path),
        ) ?? [];

      if (asking !== undefined) return `${asking} is different, and it always asks.`;

      return yield* deps.substantial(threadId, {
        change: (yield* deps.thread(threadId))?.title ?? "",
        differences,
        messages: yield* deps.saidSince(threadId, yes.at),
      });
    });

  /**
   * Why a person must say yes again to the change as it is now, or null. `since`: words from
   * before that time are not about the new work.
   */
  const newQuestion = (threadId: ThreadId, change: OpenChange) =>
    Effect.gen(function* () {
      const id = idOf(threadId, change.repository);
      const yes = yield* yesAt(id);

      if (yes === null || covers(yes, change)) return null;

      if (yes.compared?.head === change.head)
        return yes.compared.reason === null
          ? null
          : { reason: yes.compared.reason, since: yes.movedAt };

      const reason = yield* differs(threadId, change, yes);
      const now = yield* yesAt(id);

      // The comparison took a call: a person can have said yes to the new work, or taken it back.
      if (now?.at === yes.at)
        yield* kv.put(Yes, yesKey(id), { ...now, compared: { head: change.head, reason } });

      return reason === null ? null : { reason, since: now?.movedAt ?? yes.movedAt };
    });

  /**
   * `renews`: a person said yes to exactly this commit, also when an older yes still stands.
   * `force`: a ticket that waits for checks ends, and the thread has to look (true).
   */
  const add = (
    thread: ThreadSummary,
    change: OpenChange,
    allowed: MergeAllowed,
    {
      asIs = false,
      renews = false,
      afterReviews = false,
      force = false,
      after,
    }: {
      readonly asIs?: boolean;
      readonly renews?: boolean;
      readonly afterReviews?: boolean;
      readonly force?: boolean;
      /** Null: it waits for none, also when it did. */
      readonly after?: Before | null | undefined;
    } = {},
  ) =>
    Effect.gen(function* () {
      const id = idOf(thread.id, change.repository);
      const before = yield* itemAt(id);

      // An agent asks again for what is in the queue. What allowed it stays: the last question
      // before the merge (`mayMerge`) reads that, and a grant is no rule.
      if (
        before !== null &&
        MergeAllowed.guards.Rule(allowed) &&
        (byItself(before.allowed) || before.ticket !== null || before.asIs === true)
      )
        return false;

      const yes = yield* yesAt(id);

      // The same commit was forced already: a plain yes to it does not make it wait again.
      const isForced =
        before?.asIs === true && !afterReviews && yes !== null && covers(yes, change);

      // In the same step as the yes: the old try can end while the diff is read below.
      const isReplaced =
        force &&
        before !== null &&
        before.state !== "waiting" &&
        (before.ticket === null || before.ticketAsIs !== true);

      // "Merge now" ends the wait for the reviews, so its words go too.
      const note = before?.note === AFTER_REVIEWS ? undefined : before?.note;

      // Who presses Merge on this change alone wants it now, and not after another one.
      const kept = MergeAllowed.guards.Person(allowed) ? undefined : before?.after;
      const first = after === undefined ? kept : (after ?? undefined);

      const item: Item = {
        id,
        threadId: thread.id,
        title: thread.title,
        repository: change.repository,
        state: isReplaced ? "waiting" : (before?.state ?? "waiting"),
        note: isReplaced
          ? "Merges it now"
          : (note ?? (afterReviews ? AFTER_REVIEWS : "Waits for its place")),
        allowed,
        at: before?.at ?? deps.now(),
        ticket: isReplaced ? null : (before?.ticket ?? null),
        startedAt: before?.startedAt ?? 0,
        rounds: before?.rounds ?? 0,
        asIs: asIs || isForced,
        ticketAsIs: !isReplaced && before?.ticketAsIs === true,
        afterReviews,
        ...(first === undefined ? undefined : { after: first }),
      };

      yield* kv.remove(heldKey(id));
      yield* save(item);

      if (byItself(allowed)) return false;

      // The old yes stays the measure while it holds. Else many small steps make a large one.
      if (yes !== null && (yes.compared?.reason ?? null) === null && !renews) return isReplaced;

      // Nobody saw the end of work that still goes on: what goes to the merge first counts.
      if (MergeAllowed.guards.Person(allowed) && thread.state === "Working") yield* dropYes(id);
      else yield* keepYes(thread.id, change);

      return isReplaced;
    });

  /** Put the finished changes of a thread in the queue, when a rule or a grant may allow them. */
  const consider = (thread: ThreadSummary) =>
    Effect.gen(function* () {
      if (thread.kind !== "worker" || !isDone(thread) || (yield* isOneOfSeveral(thread))) return;

      const all = yield* rules;
      const given = yield* grant;
      const now = deps.now();

      for (const change of deps.changesOf(thread)) {
        if (!Rule.open(mergeRuleOf(all, change.repository), given, now)) continue;

        const id = idOf(thread.id, change.repository);

        if ((yield* itemAt(id)) !== null) continue;

        const kept = yield* kv.get(HeldMerge, heldKey(id));

        // A person decides about this commit already. One that was not done is done now.
        if (
          Option.isSome(kept) &&
          kept.value.head === change.head &&
          kept.value.reason !== Rule.NOT_DONE
        )
          continue;

        yield* add(thread, change, MergeAllowed.cases.Rule.make({}));
      }
    });

  /**
   * The rule or the grant changed: look at every finished change again. What a person took out of
   * the queue stays out.
   */
  const again = Effect.gen(function* () {
    for (const { threadId, repository, reason } of yield* held)
      if (!isOut(reason)) yield* kv.remove(heldKey(idOf(threadId, repository)));

    for (const { id } of yield* items) {
      // The look at the one before took a call: a person can have taken this one out.
      const item = yield* itemAt(id);

      if (item === null || !byItself(item.allowed) || item.state !== "merging") continue;

      yield* save({ ...item, state: "waiting", note: "Waits for its place", ticket: null });
      yield* deps.look(item.threadId);
    }

    yield* Effect.forEach(yield* deps.threads, consider, { discard: true });
    yield* deps.later(0);
  });

  /** Whether an item is still as it was before a call. */
  const unchanged = (item: Item) =>
    Effect.map(
      itemAt(item.id),
      (now) =>
        now !== null &&
        now.ticket === item.ticket &&
        now.state === item.state &&
        now.asIs === item.asIs &&
        now.afterReviews === item.afterReviews &&
        JSON.stringify(now.allowed) === JSON.stringify(item.allowed),
    );

  /**
   * What the first change of a new order still waits for: the one from before, but not when that one
   * waits for a change of the new order. Else they wait for each other for ever.
   */
  const keptBefore = (id: string, order: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const kept = (yield* itemAt(id))?.after;
      const seen = new Set<string>();

      for (let next = kept; next !== undefined;) {
        const at = idOf(next.threadId, next.repository);

        if (order.has(at) || seen.has(at)) return null;

        seen.add(at);
        next = (yield* itemAt(at))?.after;
      }

      return kept ?? null;
    });

  /** Whether the change that this one waits for merged. A string is why it never will. */
  const beforeOf = (before: Before) =>
    Effect.gen(function* () {
      const { at, repository, threadId, title } = before;
      const id = idOf(threadId, repository);

      if ((yield* itemAt(id)) !== null) return false;

      const isIn = (yield* records).some(
        (record) =>
          record.threadId === threadId &&
          sameRepo(record.repository, repository) &&
          record.at >= at,
      );

      if (isIn) return true;

      const thread = yield* deps.thread(threadId);

      const state =
        thread === null
          ? undefined
          : changesOf(thread).find((change) => sameRepo(change.repository, repository))?.state;

      if (state === "merged") return true;

      const kept = Option.getOrNull(yield* kv.get(HeldMerge, heldKey(id)));

      // A person decides about it, and this one goes on after that.
      return state === "open" &&
        thread?.state !== "Resolved" &&
        (kept === null || !isOut(kept.reason))
        ? false
        : `“${title}” did not merge, and this change comes after it.`;
    });

  /** A review found a problem and its agent gets it now: the yes waits for that repair. */
  const forFinding = (item: Item) =>
    Effect.gen(function* () {
      const note = "Its thread fixes what a review found";

      if (item.state !== "waiting" || item.note !== note)
        yield* save({ ...item, state: "waiting", note, ticket: null });

      return false;
    });

  /**
   * Look at the first change of one repository that can go on. `item` is as it is now. After each
   * call to another object it can be old: look (`unchanged`) before the next save.
   */
  const next = (item: Item, broken: MergeRecord | undefined, isBusy: boolean) =>
    Effect.gen(function* () {
      const note = (text: string) =>
        text === item.note
          ? Effect.succeed(false)
          : Effect.as(save({ ...item, note: text }), false);

      const thread = yield* deps.thread(item.threadId);
      const change = changeOf(thread, item.repository);

      if (thread === null || change === undefined) {
        yield* kv.remove(itemKey(item.id));

        return false;
      }

      // It comes back when the owner keeps it (`consider`).
      if (byItself(item.allowed) && (yield* isOneOfSeveral(thread))) {
        if (yield* unchanged(item)) yield* kv.remove(itemKey(item.id));

        return false;
      }

      const rests =
        thread.state === "ReadyForReview" ||
        thread.state === "Idle" ||
        // A person said yes: the last reason to wait for one is answered.
        (!byItself(item.allowed) && thread.state === "WaitingOnYou");

      if (!rests) return yield* note("Waits for its thread");

      if (item.after !== undefined) {
        const isIn = yield* beforeOf(item.after);

        // The look took a call: a person can have taken it out.
        if (!(yield* unchanged(item))) return false;

        if (isIn === false) return yield* note(`Merges after “${item.after.title}”`);

        if (isIn !== true) {
          yield* hold(item, change.head, isIn);

          return false;
        }
      }

      if (!byItself(item.allowed)) {
        const yes = yield* yesAt(item.id);

        // From before Farstep kept what a person said yes to.
        const isUnknown =
          yes === null &&
          MergeAllowed.guards.Approval(item.allowed) &&
          !covers(item.allowed, change);

        const question = isUnknown
          ? { reason: "It has new commits." }
          : yield* newQuestion(thread.id, change);

        // The comparison took a call: a person can have taken it out, or said yes again.
        if (!(yield* unchanged(item))) return false;

        if (question !== null) {
          // A grant allows the finished change as it is now, so there is nothing to ask.
          if (isDone(thread) && (yield* grant) !== null) {
            yield* dropYes(item.id);
            yield* save({
              ...item,
              allowed: MergeAllowed.cases.Rule.make({}),
              asIs: false,
              afterReviews: false,
            });

            return false;
          }

          yield* hold(item, change.head, `${CANCELED} ${question.reason}`);
          yield* deps.note(
            `A new commit canceled your yes to merge “${thread.title}”: ${question.reason} It does not merge until you say yes again.`,
            `canceled:${item.id}:${change.head}`,
          );

          return false;
        }

        if (yes === null) {
          yield* keepYes(thread.id, change);

          // The diff took a call too.
          if (!(yield* unchanged(item))) return false;
        }
      }

      if (byItself(item.allowed) && !isDone(thread)) {
        yield* hold(item, change.head, Rule.NOT_DONE);

        return false;
      }

      if (byItself(item.allowed) && broken !== undefined && broken.revertThreadId !== thread.id)
        return yield* note(`Waits: "${broken.title}" broke the default branch`);

      const said = yield* deps.reviews(item.threadId, item.repository);

      // The reviews took a call: a person can have taken it out, or pressed Merge.
      if (!(yield* unchanged(item))) return false;

      const waitsForReviews = byItself(item.allowed) || item.afterReviews === true;

      if (item.asIs !== true && waitsForReviews) {
        if (said.running) {
          if (byItself(item.allowed)) return yield* note("Waits for its review");

          return yield* said.finding === null ? note(AFTER_REVIEWS) : forFinding(item);
        }

        if (said.problem !== null) {
          yield* hold(item, change.head, said.problem, { forReview: true });

          return false;
        }
      } else if (item.asIs !== true && said.finding !== null) {
        // A person said yes. That does not wait for a review, but what one found still counts.
        if (said.running) return yield* forFinding(item);

        yield* hold(item, change.head, said.finding, { forReview: true });

        return false;
      }

      let { allowed } = item;

      if (byItself(allowed)) {
        const files = yield* deps.filesOf(item.threadId, item.repository);

        // The files took a call: a person can have taken it out, or pressed Merge.
        if (!(yield* unchanged(item))) return false;

        const verdict = Rule.decide(
          mergeRuleOf(yield* rules, item.repository),
          yield* grant,
          { files, lines: change.lines, proved: said.proved },
          deps.now(),
        );

        if (verdict.allowed === null) {
          yield* hold(item, change.head, verdict.reason, {
            forReview: verdict.reason === Rule.NO_PROOF,
          });

          return false;
        }

        allowed = verdict.allowed;

        if (isBusy && MergeAllowed.guards.Rule(allowed)) return yield* note("Waits for its place");
      }

      const latest = changeOf(yield* deps.thread(item.threadId), item.repository);

      if (latest?.head !== change.head) return false;

      const ticket: Ticket = {
        id: deps.newId(),
        repository: item.repository,
        head: change.head,
        needsChecks:
          MergeAllowed.guards.Rule(allowed) &&
          mergeRuleOf(yield* rules, item.repository).needsChecks,
        asIs: item.asIs === true,
        // Also for a grant: its person said yes, and the reviews are about this commit.
        direct: !MergeAllowed.guards.Rule(allowed),
        by: allowedLabel(allowed),
      };

      const started: Item = {
        ...item,
        allowed,
        state: "merging",
        note:
          item.asIs === true
            ? "Merges it now"
            : MergeAllowed.guards.Rule(allowed)
              ? "Brings it up to date and runs its checks"
              : "Merges when its checks pass",
        ticket: ticket.id,
        ticketAsIs: item.asIs === true,
        startedAt: deps.now(),
      };

      yield* save(started);

      if (yield* deps.start(item.threadId, ticket)) return true;

      const now = yield* itemAt(item.id);

      // Only the ticket goes back: a person can have said yes in the meantime.
      if (now?.ticket === ticket.id)
        yield* save({ ...now, state: "waiting", note: "Waits for its thread", ticket: null });

      return false;
    });

  /** Start a thread that takes a merge back. */
  const revert = (record: MergeRecord) =>
    Effect.gen(function* () {
      const threadId = yield* deps.startThread(
        `Revert "${record.title}"`.slice(0, 200),
        [
          `The change "${record.title}" merged into the default branch of ${record.repository}${record.commit === null ? "" : ` as commit ${record.commit}`}. Then this failed:`,
          record.problem ?? "The checks of the default branch.",
          "First find out if that change is the cause: read the failure, and see if the default branch failed in the same way before it. If it is not the cause, or if a later commit fixed it already, change nothing and report that as blocked.",
          "If it is the cause, revert that commit with `git revert` and nothing else (for a merge commit, with `-m 1`). Resolve conflicts so that later work stays. Run the checks that failed, and report. Do not fix the change forward and do not merge.",
        ].join("\n\n"),
        `revert:${record.id}`,
      );

      // The start took a call: another answer can have come.
      const now = yield* kv.get(MergeRecord, recordKey(record.id));

      if (Option.isSome(now)) yield* saveRecord({ ...now.value, revertThreadId: threadId });
    });

  /** The default branch failed after a merge. True: a thread takes it back now. */
  const broke = (record: MergeRecord, problem: string, parts: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      yield* kv.put(FailedParts, failedKey(record.id), parts);

      const failed: MergeRecord = { ...record, after: "failed", problem: problem.slice(0, 4000) };

      yield* saveRecord(failed);

      const isRevert = (yield* records).some((item) => item.revertThreadId === record.threadId);
      const rule = mergeRuleOf(yield* rules, record.repository);

      // Nobody looked at this merge, and nobody has to look at its revert.
      const alone =
        byItself(record.allowed) && !isRevert && Rule.open(rule, yield* grant, deps.now());

      if (alone) yield* revert(failed);

      yield* deps.note(
        `The default branch of ${record.repository} failed after "${record.title}" merged. ${
          alone
            ? "A thread checks the cause and reverts it."
            : "You can revert it from the Threads panel."
        } Merges without a question wait until it is fixed.`,
        `broken:${record.id}`,
      );

      return alone;
    });

  /** The default branch passed at this merge: older failures of the repository are fixed. */
  const passed = (record: MergeRecord) =>
    Effect.gen(function* () {
      yield* saveRecord({ ...record, after: "passed", endedAt: deps.now(), problem: null });

      for (const older of yield* records)
        if (older.repository === record.repository && older.at < record.at && isBroken(older))
          yield* saveRecord({ ...older, dismissed: true });
    });

  /** These parts of the default branch pass now, for newer work or in a new run. */
  const fixed = (record: MergeRecord, passes: (part: string) => boolean) =>
    Effect.gen(function* () {
      const parts = Option.getOrNull(yield* kv.get(FailedParts, failedKey(record.id)));
      // Farstep did not always keep what failed.
      const left = parts === null ? [] : parts.filter((part) => !passes(part));

      yield* left.length > 0
        ? kv.put(FailedParts, failedKey(record.id), left)
        : passed(record).pipe(Effect.andThen(kv.remove(failedKey(record.id))));
    });

  const watch = (record: MergeRecord) =>
    Effect.gen(function* () {
      const waited = deps.now() - record.at;
      const after = yield* deps.checksAfter(record);
      const now = yield* kv.get(MergeRecord, recordKey(record.id));

      if (Option.isNone(now) || now.value.after !== "pending") return;

      if (after?.state === "success") return yield* passed(now.value);

      if (after?.state === "failure")
        return yield* Effect.asVoid(broke(now.value, after.text, [HOST]));

      if (waited > WATCH_MS || (after?.state === "none" && waited > NO_CHECKS_MS))
        return yield* saveRecord({ ...now.value, after: "unknown" });

      const waits = after?.waits === true;

      if (after !== null && waits !== (now.value.waits === true))
        yield* saveRecord({ ...now.value, waits });
    });

  const repair = (item: Item, head: string, kind: "conflict" | "checks", text: string) =>
    Effect.gen(function* () {
      if (item.rounds >= MAX_FIX_ROUNDS) {
        const reason = `It could not merge after ${MAX_FIX_ROUNDS} attempts at repairing it. Look at it, then tell your agent what to do.`;

        yield* hold(item, head, reason, { known: true });
        yield* deps.waitForOwner(item.threadId, reason, kind === "checks" ? "checks" : "host");

        return;
      }

      yield* save({
        ...item,
        state: "fixing",
        note: kind === "conflict" ? "Its thread fixes conflicts" : "Its thread fixes the checks",
        ticket: null,
        rounds: item.rounds + 1,
        // Nobody saw the repaired change yet: that one has to pass.
        asIs: false,
      });

      yield* deps.ask(
        item.threadId,
        `merge:${kind}:${item.id}:${item.ticket ?? ""}`,
        text,
        `${kind === "conflict" ? "The change conflicts with newer work." : "The checks failed on top of newer work."} Your agent fixes it now, and it then goes back in the merge queue.`,
      );
    });

  return {
    state: Effect.gen(function* () {
      const merges: Merges = {
        rules: yield* rules,
        grant: yield* grant,
        queue: (yield* items).map(publicOf),
        held: yield* held,
        records: (yield* records).slice(0, RECORDS_KEPT),
        canWait: true,
        canForce: true,
      };

      return merges;
    }),

    /** What allows a merge now, whatever the change. */
    policy: Effect.all({ rules, grant }),

    ruleOf: (repository: string) => Effect.map(rules, (all) => mergeRuleOf(all, repository)),

    saveRule: (repository: string | null, rule: MergeRule | null) =>
      Effect.gen(function* () {
        const all = yield* rules;

        if (repository === null) {
          if (rule !== null) yield* kv.put(MergeRules, RULES, { ...all, project: rule });
        } else {
          const { [repository]: _old, ...others } = all.repositories;

          yield* kv.put(MergeRules, RULES, {
            ...all,
            repositories: rule === null ? others : { ...others, [repository]: rule },
          });
        }

        yield* again;
      }),

    /** Null ends the grant. */
    giveGrant: (given: MergeGrant | null) =>
      Effect.gen(function* () {
        yield* given === null ? kv.remove(GRANT) : kv.put(MergeGrant, GRANT, given);
        yield* again;
      }),

    /** Why neither the rule nor a grant lets this change in now; null when one does. */
    problemOf: (threadId: ThreadId, repository: string, hasChecks: boolean) =>
      Effect.gen(function* () {
        const thread = yield* deps.thread(threadId);
        const change = changeOf(thread, repository);

        if (thread === null || change === undefined) return "That thread has nothing to merge.";

        if (yield* isOneOfSeveral(thread)) return ATTEMPTS;

        const kept = Option.getOrNull(
          yield* kv.get(HeldMerge, heldKey(idOf(threadId, repository))),
        );

        if (kept?.head === change.head && isOut(kept.reason)) return kept.reason;

        const files = yield* deps.filesOf(threadId, repository);
        const { proved } = yield* deps.reviews(threadId, repository);
        const rule = mergeRuleOf(yield* rules, repository);

        const verdict = Rule.decide(
          rule,
          yield* grant,
          { files, lines: change.lines, proved },
          deps.now(),
        );

        if (verdict.allowed === null) return verdict.reason;

        if (MergeAllowed.guards.Rule(verdict.allowed) && rule.needsChecks && !hasChecks)
          return "It has no checks, and the merge rule needs checks that pass.";

        return isDone(thread) || thread.state === "Landing" ? null : Rule.NOT_DONE;
      }),

    /** Where the changes of a thread are: in the queue, or left to a person and why. */
    standing: (threadId: ThreadId) =>
      Effect.gen(function* () {
        const kept = (yield* held).find((item) => item.threadId === threadId);

        return {
          queued: (yield* items).some((item) => item.threadId === threadId),
          held: kept?.reason ?? null,
        };
      }),

    /**
     * What the words for this merge must cover: its files that always ask, or null for these when
     * not all are known. Null in place of it all: a person took the change out, so only a card counts.
     */
    askingFiles: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const change = changeOf(yield* deps.thread(threadId), repository);

        if (change === undefined) return null;

        const kept = Option.getOrNull(
          yield* kv.get(HeldMerge, heldKey(idOf(threadId, repository))),
        );

        if (kept?.head === change.head && kept.reason === TAKEN_OUT) return null;

        const rule = mergeRuleOf(yield* rules, repository);
        const files = yield* deps.filesOf(threadId, repository);

        return { files: Rule.askingFiles(rule, files) };
      }),

    /**
     * Put a thread's open changes in the queue. With `afterReviews` they also wait for the reviews
     * that run. `heardAt`: when the words that allow it were read. A string is why not.
     */
    queue: (
      threadId: ThreadId,
      repository: string | null,
      allowed: MergeAllowed,
      afterReviews = false,
      heardAt?: number,
    ) =>
      Effect.gen(function* () {
        const before = outsOf(threadId);
        const thread = yield* deps.thread(threadId);

        if (thread === null || thread.state === "Resolved")
          return "That thread has nothing to merge.";

        const changes = deps
          .changesOf(thread)
          .filter((change) => repository === null || change.repository === repository);

        if (changes.length === 0) return "That thread has nothing to merge.";

        for (const change of changes) {
          const kept = yield* kv.get(Held, heldKey(idOf(threadId, change.repository)));

          const isKeptOut = Option.exists(
            kept,
            (out) =>
              out.head === change.head &&
              isOut(out.reason) &&
              // A card puts it back. A rule never does, nor words that were read before it.
              (byItself(allowed) || (heardAt !== undefined && (out.at ?? 0) >= heardAt)),
          );

          if (isKeptOut || outsOf(threadId) !== before)
            return yield* Effect.as(deps.later(0), TAKEN_OUT);

          yield* add(thread, change, allowed, {
            renews: MergeAllowed.guards.Person(allowed),
            afterReviews,
          });
        }

        yield* deps.later(0);

        return null;
      }),

    /**
     * A person said yes to these commits: put them in the queue, to merge in this order. All or
     * none go in. A string is why not, such as newer work that they did not see. `by`: who pressed
     * yes on the card. `ruled`: the rule or a grant allows them, and no person said yes. `heardAt`: when
     * the words that allow them were read.
     */
    approve: (
      asked: ReadonlyArray<MergeAsked>,
      {
        afterReviews = false,
        by,
        heardAt,
        ruled = false,
      }: {
        readonly afterReviews?: boolean;
        readonly by?: Author | null | undefined;
        readonly heardAt?: number | undefined;
        readonly ruled?: boolean;
      } = {},
    ) =>
      Effect.gen(function* () {
        const at = deps.now();
        const before = asked.map(({ threadId }) => outsOf(threadId));
        const ready: Array<{ readonly thread: ThreadSummary; readonly change: OpenChange }> = [];

        for (const { head, patch, repository, threadId, title } of asked) {
          const thread = yield* deps.thread(threadId);
          const change = changeOf(thread, repository);
          const name = `“${title ?? thread?.title ?? repository}”`;

          if (thread === null || change === undefined) {
            const isIn =
              thread !== null &&
              changesOf(thread).some(
                (one) => sameRepo(one.repository, repository) && one.state === "merged",
              );

            // One of the group is in already, so the others can go on.
            if (isIn && asked.length > 1) continue;

            return `${name} has nothing to merge.`;
          }

          if (!covers({ head, patch }, change)) return `${name} has a new commit since the card.`;

          const kept = yield* kv.get(Held, heldKey(idOf(threadId, change.repository)));

          // As in `queue`: a card puts it back. A rule never does, nor words from before it.
          if (
            Option.exists(
              kept,
              (out) =>
                out.head === change.head &&
                isOut(out.reason) &&
                (ruled || (heardAt !== undefined && (out.at ?? 0) >= heardAt)),
            )
          )
            return TAKEN_OUT;

          ready.push({ thread, change });
        }

        // The changes took some calls: what the person did last counts.
        if (asked.some(({ threadId }, index) => outsOf(threadId) !== before[index]))
          return TAKEN_OUT;

        const order = new Set(
          ready.map(({ change, thread }) => idOf(thread.id, change.repository)),
        );

        for (const [index, { thread, change }] of ready.entries()) {
          const first = ready[index - 1];

          const allowed = ruled
            ? MergeAllowed.cases.Rule.make({})
            : MergeAllowed.cases.Approval.make({
                head: change.head,
                patch: change.patch,
                ...(by === undefined ? undefined : { by }),
              });

          yield* add(thread, change, allowed, {
            renews: !ruled,
            afterReviews,
            after:
              first === undefined
                ? yield* keptBefore(idOf(thread.id, change.repository), order)
                : {
                    threadId: first.thread.id,
                    repository: first.change.repository,
                    title: first.thread.title,
                    at,
                  },
          });
        }

        yield* deps.later(0);

        return null;
      }),

    /** The changes that are in the queue because a person said yes to them. */
    wanted: items.pipe(
      Effect.map((all) =>
        all.flatMap(({ allowed, repository, threadId }) =>
          byItself(allowed) ? [] : [{ threadId, repository }],
        ),
      ),
    ),

    /** A line in the project chat. */
    tell: deps.note,

    /** Whether a person's yes put this change in the queue already, as it is now. */
    allowed: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const item = yield* itemAt(idOf(threadId, repository));
        const change = changeOf(yield* deps.thread(threadId), repository);

        if (item === null || change === undefined || byItself(item.allowed)) return false;

        // While it merges, newer work of the base moves its commit.
        return item.state === "merging" || (yield* newQuestion(threadId, change)) === null;
      }),

    /**
     * When a person said yes to this change for when its reviews pass. Null: it does not wait for
     * them. Later words can still ask for the merge at once.
     */
    afterReviewsSince: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const id = idOf(threadId, repository);
        const item = yield* itemAt(id);

        if (item?.afterReviews !== true || item.state === "merging") return null;

        return (yield* yesAt(id))?.at ?? item.at;
      }),

    /**
     * What is substantially different since a person's yes, or null when there was none or it
     * still holds. Words from before `since` are not about the new work.
     */
    changedSince: (threadId: ThreadId, repository: string) =>
      Effect.gen(function* () {
        const change = changeOf(yield* deps.thread(threadId), repository);

        return change === undefined ? null : yield* newQuestion(threadId, change);
      }),

    /**
     * A person takes a thread out of the queue, or their agent does when they ask it to wait. A
     * rule does not put these commits back. Gives how many changes were in the queue, and if the
     * merge of one is on its way: nothing can take that back.
     */
    leave: (threadId: ThreadId, byAgent = false) =>
      Effect.gen(function* () {
        outs.set(threadId, outsOf(threadId) + 1);

        const thread = yield* deps.thread(threadId);
        const mine = (yield* items).filter((item) => item.threadId === threadId);
        // Also one whose ticket a newer yes replaced: the host has that merge all the same.
        const sent = (yield* kv.list(Sent, sentKey(`${threadId}:`))).length > 0;

        for (const item of mine) {
          yield* hold(
            item,
            changeOf(thread, item.repository)?.head ?? "",
            byAgent ? CALLED_OFF : TAKEN_OUT,
            { known: true },
          );
        }

        // Also for one that is not in the queue now: the yes was taken back.
        if (thread !== null)
          for (const { repository } of deps.changesOf(thread))
            yield* dropYes(idOf(threadId, repository));

        if (mine.some((item) => item.ticket !== null)) yield* deps.look(threadId);

        yield* deps.later(0);

        return { count: mine.length, sent };
      }),

    /**
     * A person pressed Merge where they see the change's checks and reviews. What is wrong with it
     * by then does not stop the merge: failed checks, an open finding, or a host that refused.
     * Else it waits like all others. With `force` nothing that the person sees stops it: also not
     * checks and reviews that still run. A string is why it does not merge.
     */
    press: (threadId: ThreadId, by: Author | null, force = false) =>
      Effect.gen(function* () {
        const taken = outsOf(threadId);
        const thread = yield* deps.thread(threadId);
        const refusal = force && thread !== null ? forceProblem(thread) : null;

        if (refusal !== null) return refusal;

        const changes =
          thread === null || thread.state === "Resolved" ? [] : deps.changesOf(thread);

        if (thread === null || changes.length === 0) return "That thread has nothing to merge.";

        for (const change of changes) {
          const { repository, head } = change;

          // The change before it took a call.
          if (outsOf(threadId) !== taken) return yield* Effect.as(deps.later(0), TAKEN_OUT);

          if (force) {
            const isReplaced = yield* add(thread, change, MergeAllowed.cases.Person.make({ by }), {
              asIs: true,
              renews: true,
              force,
            });

            // Its thread can hold a ticket that waits for checks: that one ends, and a new one starts.
            if (isReplaced) yield* deps.look(threadId);

            continue;
          }

          const kept = yield* kv.get(Held, heldKey(idOf(threadId, repository)));

          const said = yield* deps.reviews(threadId, repository);

          const isKnownBad =
            (Option.isSome(kept) && kept.value.head === head && kept.value.refused === true) ||
            (said.problem ?? said.finding) !== null ||
            (yield* deps.checks(threadId, repository, head))?.state === "failure";

          // Work that still goes on is not what the person saw.
          const asIs = isKnownBad && thread.state !== "Working";

          // The reviews and the checks took a call: what the person did last counts.
          if (outsOf(threadId) !== taken) return yield* Effect.as(deps.later(0), TAKEN_OUT);

          yield* add(thread, change, MergeAllowed.cases.Person.make({ by }), {
            asIs,
            renews: true,
          });
        }

        yield* deps.later(0);

        return null;
      }),

    /**
     * Whether the merge may go on. A string is why not. `last`: after a yes the thread sends the
     * merge to the host.
     */
    mayMerge: (threadId: ThreadId, repository: string, ticket: string, last: boolean) =>
      Effect.gen(function* () {
        const id = idOf(threadId, repository);
        let item = yield* itemAt(id);

        // The thread looks again, so what it sent before did not merge.
        if (!last) yield* kv.remove(sentKey(id));

        if (item === null || item.ticket !== ticket) return NOT_HERE;

        if (byItself(item.allowed)) {
          const summary = yield* deps.thread(threadId);

          // Other attempts at the task started while it was on its way.
          if (summary !== null && (yield* isOneOfSeveral(summary))) {
            if (yield* unchanged(item)) yield* kv.remove(itemKey(id));

            return ATTEMPTS;
          }

          const rule = mergeRuleOf(yield* rules, repository);
          const given = yield* grant;

          const stands = MergeAllowed.guards.Grant(item.allowed)
            ? given !== null
            : rule.mode === "auto";

          if (!stands) {
            const thread = yield* deps.thread(threadId);

            if (!(yield* unchanged(item))) return NOT_HERE;

            yield* hold(
              item,
              changeOf(thread, repository)?.head ?? "",
              MergeAllowed.guards.Rule(item.allowed)
                ? "The merge rule asks you each time."
                : "The time to merge without a question ended before it was ready.",
            );

            return "Nothing allows this merge any more.";
          }
        }

        // A person can start a review while the change merges, so this is also for a rule.
        if (item.asIs !== true) {
          const { finding } = yield* deps.reviews(threadId, repository);

          // The reviews took a call: a person can have taken it out, or merged it as it is.
          item = yield* itemAt(id);

          if (item === null || item.ticket !== ticket) return NOT_HERE;

          if (finding !== null && item.asIs !== true) {
            yield* forFinding(item);
            yield* deps.later(0);

            return "A review found a problem in it.";
          }
        }

        if (last) yield* kv.put(Sent, sentKey(id), { ticket, allowed: item.allowed });

        return null;
      }),

    /** A try to merge ended. */
    ended: (
      threadId: ThreadId,
      repository: string,
      ticket: string,
      /** The commit at the tip of the change now. */
      head: string,
      result: MergeResult,
    ) =>
      Effect.gen(function* () {
        const id = idOf(threadId, repository);
        const found = yield* itemAt(id);
        const item = found?.ticket === ticket ? found : null;
        const last = Option.getOrNull(yield* kv.get(Sent, sentKey(id)));

        yield* kv.remove(sentKey(id));

        if (MergeResult.guards.Merged(result)) {
          // The same end can be told twice.
          const recordId = `${id}:${result.commit ?? ticket}`;

          if (Option.isNone(yield* kv.get(MergeRecord, recordKey(recordId)))) {
            const thread = yield* deps.thread(threadId);

            const change =
              thread === null
                ? undefined
                : changesOf(thread).find((one) => sameRepo(one.repository, repository));

            yield* saveRecord({
              id: recordId,
              threadId,
              title: thread?.title ?? item?.title ?? repository,
              repository,
              ...(change !== undefined && { change: changeKey(change) }),
              commit: result.commit,
              // It can have left the queue while the host merged it.
              allowed:
                item?.allowed ??
                (last?.ticket === ticket
                  ? last.allowed
                  : MergeAllowed.cases.Person.make({ by: null })),
              at: deps.now(),
              after: result.commit === null ? "unknown" : "pending",
              problem: null,
              revertThreadId: null,
              dismissed: false,
            });

            for (const old of (yield* records).slice(RECORDS_KEPT))
              yield* Effect.andThen(kv.remove(recordKey(old.id)), kv.remove(failedKey(old.id)));
          }

          yield* mergedFirst(id);
          yield* kv.remove(itemKey(id));
          yield* kv.remove(heldKey(id));
          yield* dropYes(id);
          yield* deps.later(0);

          return;
        }

        if (item === null) return;

        yield* MergeResult.match(result, {
          Merged: () => Effect.void,
          Conflict: ({ base }) =>
            repair(
              item,
              head,
              "conflict",
              `Your change in ${repository} cannot merge: it conflicts with newer work on ${base}. Fetch the newest ${base} (from the remote \`base\` when the checkout has one, else from \`origin\`), merge it into your branch, and fix the conflicts so that both changes keep their purpose. Run the checks, commit and report. Do not merge the change yourself.`,
            ),
          ChecksFailed: ({ text }) =>
            repair(
              item,
              head,
              "checks",
              `Your change in ${repository} is up to date with its base, and its checks failed:\n\n${text}\n\nFind the cause and fix it (ci_log shows a check's log). Never skip, disable or weaken a test to make the checks pass. Commit and report. Do not merge the change yourself.`,
            ),
          NoChecks: () =>
            hold(item, head, "It has no checks, and the merge rule needs checks that pass."),
          Moved: () =>
            save({ ...item, state: "waiting", note: "Waits for its place", ticket: null }),
          Busy: () =>
            save({ ...item, state: "waiting", note: "Waits for its thread", ticket: null }),
          // What a person allowed goes on, unless its thread ended (`next`).
          Stopped: () =>
            byItself(item.allowed)
              ? kv.remove(itemKey(id))
              : save({ ...item, state: "waiting", note: "Waits for its place", ticket: null }),
          Refused: ({ reason }) => hold(item, head, reason, { refused: true }),
        });
        yield* deps.later(0);
      }),

    /**
     * A pipeline of a default branch passed or failed. True: its failure is dealt with here.
     * Checks that somebody started by hand say nothing about a merge. A deploy by hand that ran one
     * action repairs only what failed in that one.
     */
    mainEnded: (pipeline: Pipeline, problem: string) =>
      Effect.gen(function* () {
        if (!Checks.decides(pipeline)) return false;

        const { repository, sha: commit } = pipeline;
        const ok = pipeline.state === "success";
        const byHand = pipeline.trigger === "manual";
        const one = byHand && Checks.ranOneAction(pipeline);

        // One that started before the merge says nothing about it. By hand, a deploy can be left out.
        if (ok && (!byHand || Checks.deployed(pipeline) === true))
          for (const item of yield* records)
            if (item.repository === repository && isBroken(item) && item.at < pipeline.createdAt)
              yield* fixed(item, (part) =>
                one ? part === actionPart(pipeline.action ?? "") : part !== HOST,
              );

        // The checks of the merge can still fail: its own pipeline says how it went.
        if (ok && byHand) {
          yield* deps.later(0);

          return false;
        }

        const record = (yield* records).find(
          (item) => item.repository === repository && item.commit === commit,
        );

        // Two failures of one commit (its checks on GitHub, then the deploy) are one.
        if (record === undefined || record.after === "failed") {
          if (record !== undefined && !ok) {
            const parts = Option.getOrElse(
              yield* kv.get(FailedParts, failedKey(record.id)),
              (): ReadonlyArray<string> => [],
            );

            yield* kv.put(FailedParts, failedKey(record.id), [
              ...new Set([...parts, ...partsOf(pipeline)]),
            ]);
          }

          yield* deps.later(0);

          return record?.revertThreadId != null;
        }

        // On GitHub its other checks can still fail: their end decides.
        const dealt = ok
          ? yield* Effect.as(passed(record), false)
          : yield* broke(record, problem, partsOf(pipeline));

        yield* deps.later(0);

        return dealt;
      }),

    /** A new run or newer work can have fixed a default branch that a merge broke. */
    recheck: Effect.gen(function* () {
      for (const record of yield* records) {
        if (!isBroken(record)) continue;

        const parts = Option.getOrNull(yield* kv.get(FailedParts, failedKey(record.id)));

        if (parts !== null && !parts.includes(HOST)) continue;

        if (!(yield* deps.tipPasses(record))) continue;

        const now = Option.getOrNull(yield* kv.get(MergeRecord, recordKey(record.id)));

        // The read took a call: a person can have answered.
        if (now === null || !isBroken(now)) continue;

        yield* fixed(now, (part) => part === HOST);
        yield* deps.later(0);
      }
    }),

    answerBroken: (recordId: string, answer: "revert" | "dismiss") =>
      Effect.gen(function* () {
        const found = yield* kv.get(MergeRecord, recordKey(recordId));

        if (Option.isNone(found)) return "That merge is not in the list any more.";

        if (answer === "dismiss") yield* saveRecord({ ...found.value, dismissed: true });
        else if (found.value.revertThreadId === null) yield* revert(found.value);

        yield* deps.later(0);

        return null;
      }),

    /** A thread changed: finished work goes in, and a repaired change goes on. */
    threadChanged: (thread: ThreadSummary) =>
      Effect.gen(function* () {
        if (thread.kind !== "worker") return;

        const mine = (yield* items).filter((item) => item.threadId === thread.id);

        for (const item of mine) {
          // While it merges, its thread says how that ends (`ended`), and what allowed it is kept.
          if (item.ticket !== null) continue;

          if (changeOf(thread, item.repository) === undefined) yield* kv.remove(itemKey(item.id));
          else if (item.state === "fixing" && thread.state === "ReadyForReview")
            yield* save({ ...item, state: "waiting", note: "Waits for its place" });
        }

        for (const item of yield* held)
          if (item.threadId === thread.id) {
            const change = changeOf(thread, item.repository);

            // A new commit is a new question.
            if (change === undefined || (item.head !== change.head && item.head !== ""))
              yield* kv.remove(heldKey(idOf(item.threadId, item.repository)));
          }

        for (const [key, yes] of yield* kv.list(Yes, yesKey(`${thread.id}:`))) {
          const id = key.slice(yesKey("").length);
          const change = changeOf(thread, id.slice(thread.id.length + 1));

          if (change === undefined) yield* dropYes(id);
          else if (change.head !== yes.latest) {
            yield* kv.put(Yes, key, { ...yes, latest: change.head, movedAt: deps.now() });

            const item = yield* itemAt(id);

            // Nobody saw this work when they merged it as it was: it has to pass.
            if (item?.asIs === true && !covers(yes, change)) yield* save({ ...item, asIs: false });
          }
        }

        yield* consider(thread);

        if (mine.length > 0 || (yield* items).some((item) => item.threadId === thread.id))
          yield* deps.later(0);
      }),

    /** What kept a thread's finished change out of the queue is over: look at it again. */
    look: (threadId: ThreadId) =>
      Effect.gen(function* () {
        const thread = yield* deps.thread(threadId);

        if (thread !== null) yield* consider(thread);

        yield* deps.later(0);
      }),

    /** A review of a thread's change ended: what waited for it goes on. */
    reviewEnded: (threadId: ThreadId) =>
      Effect.gen(function* () {
        const waiting = (yield* held).filter(
          (item) => item.threadId === threadId && item.forReview,
        );

        if ((yield* items).some((item) => item.threadId === threadId)) yield* deps.later(0);

        const thread = yield* deps.thread(threadId);

        if (thread === null || waiting.length === 0) return;

        for (const item of waiting) yield* kv.remove(heldKey(idOf(threadId, item.repository)));

        yield* consider(thread);
        yield* deps.later(0);
      }),

    /** A deleted thread leaves nothing in the queue. Its merges stay in the list. */
    forget: (threadId: ThreadId) =>
      Effect.gen(function* () {
        for (const item of yield* items)
          if (item.threadId === threadId) yield* kv.remove(itemKey(item.id));

        for (const item of yield* held)
          if (item.threadId === threadId)
            yield* kv.remove(heldKey(idOf(item.threadId, item.repository)));

        for (const [key] of yield* kv.list(Yes, yesKey(`${threadId}:`)))
          yield* dropYes(key.slice(yesKey("").length));

        for (const [key] of yield* kv.list(Sent, sentKey(`${threadId}:`))) yield* kv.remove(key);

        yield* deps.later(0);
      }),

    /** After a restore: the checks after an old merge are not followed, so they start no repair. */
    reset: Effect.gen(function* () {
      for (const record of yield* records)
        if (record.after === "pending") yield* saveRecord({ ...record, after: "unknown" });
    }),

    /** Start what can start, and look at what the last merges did. */
    advance: Effect.gen(function* () {
      for (const record of yield* records) if (record.after === "pending") yield* watch(record);

      const all = yield* items;

      // Each of these loops waits for other objects, so it reads the next item when it gets there.
      for (const { id } of all) {
        const item = yield* itemAt(id);

        if (item?.state === "merging" && deps.now() - item.startedAt > LOST_MS)
          yield* Effect.andThen(
            kv.remove(sentKey(id)),
            hold(item, "", "Its merge did not end. Look at its thread, then merge it."),
          );
      }

      for (const repository of new Set(all.map((item) => item.repository))) {
        const here = (yield* items).filter((item) => item.repository === repository);

        let isBusy = here.some((item) => item.state === "merging");

        const broken = (yield* records).find(
          (record) => record.repository === repository && isBroken(record),
        );

        // One that cannot start now holds nobody up, and what a yes or a grant of a person allows
        // waits for no other.
        for (const { id } of here) {
          const item = yield* itemAt(id);

          if (item?.state !== "waiting") continue;

          if (isBusy && byItself(item.allowed) && (yield* grant) === null) continue;

          if (yield* next(item, broken, isBusy)) isBusy = true;
        }
      }

      const more =
        (yield* items).some((item) => item.state !== "fixing") ||
        (yield* records).some((record) => record.after === "pending");

      if (more) yield* deps.later(LOOK_MS);
    }),
  };
};
