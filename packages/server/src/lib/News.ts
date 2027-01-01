import { ThreadId } from "@farstep/contract/Ids";
import type { MessageSource, RunOutcome } from "@farstep/contract/Run";
import {
  type Attachment,
  type Author,
  changesOf,
  rivalsOf,
  type ThreadSummary,
  type WorkerReport,
} from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Attempts from "./Attempts.ts";
import type * as Kv from "./Kv.ts";
import type { After } from "./MergeQueue.ts";
import { NO_CHECKS_MS } from "./MergeTicket.ts";
import { forCoordinator, waitsWithReport } from "./Report.ts";

/**
 * How the project chat hears of its threads. When a thread finishes, stops or needs something,
 * the chat's agent gets a turn: it takes the next step that the owner asked for already, and
 * tells the owner what needs them. A finished change is news only when its checks and reviews
 * ended, because the owner can do nothing with it before. See docs/project-news.md.
 *
 * The chat shows the thread's report at the same moment, and only when it says something new.
 *
 * News can lead to work and work to news, so the turns are limited, and a message from a
 * person sets the count back.
 */

const MINUTE_MS = 60_000;

/** Threads that end together make one turn. */
const GATHER_MS = 10_000;

/** A failed check wakes the thread itself. It is news only when nobody repairs it. */
const REPAIR_MS = 5 * MINUTE_MS;

/** Checks and reviews that still run by then are told as they are. */
const PATIENCE_MS = 45 * MINUTE_MS;

const HOUR_MS = 60 * MINUTE_MS;

export const HOUR_LIMIT = 12;

/** Turns with no word from a person. */
export const ALONE_LIMIT = 40;

const TEXT_LIMIT = 1500;

const Pending = Schema.Struct({
  threadId: ThreadId,
  /**
   * ended: the thread's turn ended. merged: its change merged. stopped: the queue left a change to
   * a person who said yes to it already. found: a review found a problem after its change merged.
   */
  kind: Schema.Literals(["ended", "merged", "stopped", "found"]),
  /** Unix milliseconds. */
  since: Schema.Number,
  /** When its checks were first seen as failed. */
  failedAt: Schema.NullOr(Schema.Number),
});

type Pending = typeof Pending.Type;

const Turns = Schema.Struct({
  /** When each turn of the last hour was. */
  at: Schema.Array(Schema.Number),
  /** Turns since a person wrote. */
  alone: Schema.Number,
});

const NO_TURNS: typeof Turns.Type = { at: [], alone: 0 };

/** The last report of a thread that the chat showed. */
const Shown = Schema.Struct({
  text: Schema.String,
  handoff: Schema.optionalKey(Schema.String),
  /** The answer that stood in place of these words. */
  reply: Schema.optionalKey(Schema.String),
  /** The thread's changes by then. */
  changes: Schema.Array(Schema.String),
  /** The paths of its files. */
  files: Schema.Array(Schema.String),
});

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put" | "list" | "remove">;
  readonly now: () => number;
  readonly thread: (id: ThreadId) => Effect.Effect<ThreadSummary | null, never, RuntimeContext>;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  readonly checks: (
    thread: ThreadId,
    repository: string,
    commit: string,
  ) => Effect.Effect<After | null, never, RuntimeContext>;
  readonly reviews: (
    thread: ThreadId,
    repository: string,
  ) => Effect.Effect<
    { readonly running: boolean; readonly problem: string | null },
    never,
    RuntimeContext
  >;
  /** What reviews found in the thread's changes that are merged; null for nothing. */
  readonly foundInMerged: (thread: ThreadId) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Where a thread's change is on its way into the default branch. */
  readonly merging: (
    thread: ThreadId,
  ) => Effect.Effect<
    { readonly queued: boolean; readonly held: string | null },
    never,
    RuntimeContext
  >;
  /** Whose work the thread does, in a shared project. */
  readonly authorOf: (thread: ThreadId) => Effect.Effect<Author | undefined, never, RuntimeContext>;
  /** Show a thread's report in the project chat, with these files. */
  readonly show: (
    thread: ThreadId,
    report: WorkerReport,
    files: ReadonlyArray<Attachment>,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Give the project chat a turn. */
  readonly wake: (
    requestId: string,
    text: string,
    author: Author | undefined,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** Run `look` after this time. A sooner run that is planned already may move. */
  readonly later: (afterMs: number) => Effect.Effect<void, never, RuntimeContext>;
}

const pendingKey = (kind: Pending["kind"], id: string) => `news:${kind}:${id}`;
const toldKey = (id: string) => `news-told:${id}`;
const mergeKey = (id: string, merge: string) => `news-merge:${id}:${merge}`;
const attendedKey = (id: string) => `news-attended:${id}`;
const shownKey = (id: string) => `news-shown:${id}`;

/** The thread's last turn came from the project chat, so its answer belongs there. */
const askedKey = (id: string) => `news-asked:${id}`;

const TURNS = "news-turns";

/** The question of a thread shows in the project chat with its answers. */
export const ON_CARD =
  "The owner can answer on its card, which stands at the end of this chat. So do not ask it again on a card or in words: say in one sentence what they need to know for the answer that the card does not say, else `stay_quiet`.";

const cut = (text: string) => {
  const trimmed = text.trim();

  return trimmed.length <= TEXT_LIMIT ? trimmed : `${trimmed.slice(0, TEXT_LIMIT)} […]`;
};

const openChanges = (thread: ThreadSummary) =>
  changesOf(thread).filter((change) => change.state === "open");

/** Whether the thread's turn ended and left something to know. */
const rests = (thread: ThreadSummary) =>
  thread.state === "WaitingOnYou" ||
  thread.state === "ReadyForReview" ||
  (thread.state === "Idle" && thread.report !== null);

/** Keep the field order stable across storage and exclude the public summary and reply. */
const handoffKey = (report: WorkerReport | null) => {
  if (report?.handoff === undefined) return undefined;

  const { result, decisions, openQuestions, files } = report.handoff;

  return JSON.stringify([result, decisions, openQuestions, files]);
};

const reportText = (report: WorkerReport | null) =>
  cut(report?.handoff === undefined ? (report?.summary ?? "") : forCoordinator(report));

/** What the thread left. The same again is no news. */
const markOf = (thread: ThreadSummary) => {
  const open = openChanges(thread);

  return JSON.stringify([
    thread.state,
    thread.waitingReason,
    thread.report?.outcome ?? null,
    // A turn that only confirms its last report writes it in other words.
    open.length > 0 && thread.state !== "WaitingOnYou" ? null : (thread.report?.summary ?? null),
    open.map((change) => [change.repository, change.head ?? thread.prHead ?? null]),
    ...(thread.report?.handoff === undefined ? [] : [handoffKey(thread.report)]),
  ]);
};

/** Whether two rests of a thread come from the same end of a turn. */
const sameEnd = (a: ThreadSummary, b: ThreadSummary) =>
  handoffKey(a.report) === handoffKey(b.report) &&
  (b.state === "Idle" ||
    (a.state === b.state &&
      a.waitingReason === b.waitingReason &&
      a.report?.outcome === b.report?.outcome &&
      a.report?.summary === b.report?.summary));

/** Whether the checks of an open change were read as ended now, and not before. */
const checksEnded = (previous: ThreadSummary, next: ThreadSummary) =>
  openChanges(next).some(({ checks, repository }) => {
    if (checks?.state !== "success" && checks?.state !== "failure") return false;

    const before = changesOf(previous).find((change) => change.repository === repository)?.checks;

    return before?.sha !== checks.sha || before.state === "pending" || before.state === "none";
  });

/** What the chat hears of one thread, or that it is too soon. */
type Look =
  | { readonly kind: "drop" }
  | { readonly kind: "wait"; readonly failedAt?: number }
  | { readonly kind: "tell"; readonly text: string };

const about = (thread: ThreadSummary, lines: ReadonlyArray<string>): Look => ({
  kind: "tell",
  text: [`Thread "${thread.title}" (${thread.id})`, ...lines.map((line) => `- ${line}`)].join("\n"),
});

/** The turn that the project chat gets. */
export const newsText = (items: ReadonlyArray<string>, compares = false) =>
  [
    "News of your threads. Farstep wrote this message, not the owner, and the owner does not see it. They do see the thread's report in this chat, just ahead of what you write.",
    ...items,
    ...(compares ? [Attempts.COMPARE] : []),
    "First take the next step that the owner's words in this chat ask for already, such as a merge or the second part, and start nothing else. Answer a thread that waits for something they said. No message of theirs goes with these calls, so `note` is the whole message. For a finished change ready for the owner's merge decision, use `change_merge` for its approval card, never a text question. Do not do this if they declined, asked to wait or already have a card. Write only when something else needs the owner or they asked to hear of it, in one or two sentences. Do not tell the report again in other words: add only what it does not say, such as a failed check, what a review found, or that you advise something else. Else end the turn with `stay_quiet` and no words. That a change merged, or that nothing needs them, is no news to them.",
  ].join("\n\n");

export const make = (deps: Deps) => {
  const { kv } = deps;

  const pending = kv
    .list(Pending, "news:")
    .pipe(Effect.map((rows) => rows.map(([, item]) => item).toSorted((a, b) => a.since - b.since)));

  const save = (item: Pending) => kv.put(Pending, pendingKey(item.kind, item.threadId), item);
  const drop = (item: Pending) => kv.remove(pendingKey(item.kind, item.threadId));

  /** Something happened since the look that runs now began. It can have read the state from before. */
  let heard = false;

  const lookSoon = Effect.suspend(() => {
    heard = true;

    return deps.later(GATHER_MS);
  });

  /** Look soon at a finished change that waits for its checks and reviews. */
  const settled = (threadId: ThreadId) =>
    Effect.gen(function* () {
      if (Option.isSome(yield* kv.get(Pending, pendingKey("ended", threadId)))) yield* lookSoon;
    });

  const turns = kv.get(Turns, TURNS).pipe(Effect.map(Option.getOrElse(() => NO_TURNS)));

  /** Show the thread's report with its news, unless the owner has it already. */
  const showReport = (item: Pending) =>
    Effect.gen(function* () {
      if (item.kind !== "ended" && item.kind !== "merged") return;

      const thread = yield* deps.thread(item.threadId);
      const report = thread?.report ?? null;

      if (thread === null || report === null) return;

      // A card or an error holds it: its report is from before that.
      if (thread.state === "WaitingOnYou" && !waitsWithReport(thread)) return;

      const last = Option.getOrNull(yield* kv.get(Shown, shownKey(thread.id)));
      const text = report.failureCause ?? report.summary;

      const asked = Option.isSome(yield* kv.get(Schema.Boolean, askedKey(thread.id)));
      const reply = asked && report.reply !== last?.reply ? report.reply : undefined;

      const files = (report.files ?? []).filter(
        // An answer brings its picture, also one that the chat showed before.
        ({ path }) => reply !== undefined || last?.files.includes(path) !== true,
      );

      yield* kv.remove(askedKey(thread.id));

      const handoff = handoffKey(report);

      if (last?.text === text && last.handoff === handoff && files.length === 0) return;

      const changes = changesOf(thread).map(
        (change) => change.url ?? `${change.repository}#${change.number ?? change.branch}`,
      );

      if (item.kind === "merged") {
        // The person talks with this thread itself, and read it there.
        if (Option.isSome(yield* kv.get(Schema.Boolean, attendedKey(thread.id)))) return;

        // A repair on the way to the merge only says the same work in other words.
        if (last !== null && changes.every((change) => last.changes.includes(change))) return;
      }

      const seen = {
        text,
        ...(handoff === undefined ? undefined : { handoff }),
        changes,
        files: [...(last?.files ?? []), ...files.map(({ path }) => path)].slice(-50),
      };

      yield* deps.show(
        thread.id,
        reply === undefined ? report : { ...report, summary: reply, failureCause: null },
        files,
      );
      yield* kv.put(Shown, shownKey(thread.id), reply === undefined ? seen : { ...seen, reply });
    });

  const lookAtChange = (thread: ThreadSummary, item: Pending) =>
    Effect.gen(function* () {
      const waited = deps.now() - item.since;
      const merging = yield* deps.merging(thread.id);

      // It merges by itself, and that is news of its own. Else a person hears of the reason.
      if (merging.queued) return { kind: "wait" } satisfies Look;

      const lines: Array<string> = [];
      let running = false;
      let failed = false;

      for (const change of openChanges(thread)) {
        const name =
          change.url ??
          (change.number === undefined
            ? `the change to ${change.repository}`
            : `change #${change.number} to ${change.repository}`);

        const head = change.head ?? thread.prHead ?? "";
        const checks = head === "" ? null : yield* deps.checks(thread.id, change.repository, head);
        const review = yield* deps.reviews(thread.id, change.repository);

        const soon = checks?.state === "none" && waited < NO_CHECKS_MS;

        const waits = checks?.state === "pending" && checks.waits === true;

        running ||= (checks?.state === "pending" && !waits) || soon || review.running;
        failed ||= checks?.state === "failure";

        lines.push(
          `${name} is open. ${
            checks === null
              ? "Its checks could not be read."
              : {
                  none: "It has no checks.",
                  pending: waits
                    ? "None of its checks runs: a deploy waits for an approval on GitHub, which only a person gives."
                    : "Its checks still run.",
                  success: "Its checks passed.",
                  failure: `Checks failed:\n${cut(checks.text)}`,
                }[checks.state]
          }${review.running ? " A review still runs." : ""}${review.problem === null ? "" : ` From the review: ${cut(review.problem)}`}`,
        );
      }

      if (failed) {
        const failedAt = item.failedAt ?? deps.now();

        if (deps.now() - failedAt < REPAIR_MS) return { kind: "wait", failedAt } satisfies Look;
      } else if (running && waited < PATIENCE_MS) return { kind: "wait" } satisfies Look;

      return about(thread, [
        `It is done: ${reportText(thread.report)}`,
        ...lines,
        ...(merging.held === null ? [] : [`It did not merge by itself: ${merging.held}`]),
      ]);
    });

  /**
   * The group of an attempt that ended while the owner still has to choose. `works`: another one is
   * not at its end. An attempt that waits for the owner is news at once.
   */
  const attemptsOf = (item: Pending) =>
    Effect.gen(function* () {
      if (item.kind !== "ended") return null;

      const thread = yield* deps.thread(item.threadId);

      if (thread?.attempt === undefined || thread.state === "WaitingOnYou") return null;

      const all = yield* deps.threads;

      return rivalsOf(thread, all).length === 0
        ? null
        : { group: thread.attempt.group, works: Attempts.stillTry(thread, all).length > 0 };
    });

  const lookAt = (item: Pending): Effect.Effect<Look, never, RuntimeContext> =>
    Effect.gen(function* () {
      const thread = yield* deps.thread(item.threadId);

      // A chat that does the work itself has its own change, and needs no news of it.
      if (thread === null || thread.kind !== "worker") return { kind: "drop" };

      if (item.kind === "merged") return about(thread, ["Its change merged."]);

      if (item.kind === "found") {
        const found = yield* deps.foundInMerged(thread.id);

        return found === null
          ? { kind: "drop" }
          : about(thread, [
              `Its change is merged already, and then its review found this:\n${cut(found)}`,
              "The owner does not know it yet. Tell them what is wrong in plain words, and offer to start a thread that fixes it.",
            ]);
      }

      if (item.kind === "stopped") {
        const { held, queued } = yield* deps.merging(thread.id);

        // The agent goes on with it already, or it merged.
        if (held === null || queued) return { kind: "drop" };

        return about(thread, [
          `The owner said yes to its merge, and it did not merge: ${cut(held)}`,
          "If the owner's words still allow it as it is now, call change_merge again. Else have the thread fix it, or tell the owner what stops it.",
        ]);
      }

      if (!rests(thread)) return { kind: "drop" };

      const finished = thread.state === "ReadyForReview" && openChanges(thread).length > 0;

      const mark = markOf(thread);
      const told = Option.getOrNull(yield* kv.get(Schema.String, toldKey(thread.id)));

      if (told === mark) {
        // Nothing new to do, but the owner asked in the project chat and waits for the answer there.
        if (Option.isSome(yield* kv.get(Schema.Boolean, askedKey(thread.id))))
          yield* showReport(item);

        return { kind: "drop" };
      }

      if (finished) return yield* lookAtChange(thread, item);

      // The person talks with this thread itself, and sees its answer there.
      if (Option.isSome(yield* kv.get(Schema.Boolean, attendedKey(thread.id)))) {
        // A later turn that only answers a question ends with this same report.
        yield* kv.put(Schema.String, toldKey(thread.id), mark);

        return { kind: "drop" };
      }

      const { report } = thread;

      if (thread.state === "WaitingOnYou")
        return about(thread, [
          `It waits for the owner: ${cut(thread.waitingReason ?? "no reason given")}`,
          ...(thread.ask === undefined ? [] : [ON_CARD]),
          ...(report === null ||
          (report.summary === thread.waitingReason && report.handoff === undefined)
            ? []
            : [`Its last report (${report.outcome}): ${reportText(report)}`]),
        ]);

      return about(thread, [`It is done, with no open change: ${reportText(report)}`]);
    });

  return {
    /** A thread's summary changed. */
    threadChanged: (previous: ThreadSummary | null, next: ThreadSummary) =>
      Effect.gen(function* () {
        if (next.kind !== "worker") return;

        const key = pendingKey("ended", next.id);

        if (!rests(next)) {
          if (previous === null || rests(previous)) yield* kv.remove(key);

          return;
        }

        // A change that a person closed, or a branch brought up to date, is no end of a turn.
        if (previous !== null && rests(previous) && sameEnd(previous, next)) {
          // The checks of a pull request run on its Git host, and the thread reads them there.
          if (checksEnded(previous, next)) yield* settled(next.id);

          return;
        }

        yield* save({ threadId: next.id, kind: "ended", since: deps.now(), failedAt: null });
        yield* lookSoon;
      }),

    /**
     * A change merged: by the queue, or by a person on its Git host, because the owner can have
     * asked for something that comes after it. The same merge can be told again (`merge` names it).
     */
    merged: (threadId: ThreadId, merge: string) =>
      Effect.gen(function* () {
        const key = mergeKey(threadId, merge);

        if (Option.isSome(yield* kv.get(Schema.Boolean, key))) return;

        yield* save({ threadId, kind: "merged", since: deps.now(), failedAt: null });
        yield* kv.put(Schema.Boolean, key, true);
        yield* lookSoon;
      }),

    /** The merge queue stopped with a change that a person said yes to. */
    stopped: (threadId: ThreadId) =>
      Effect.gen(function* () {
        yield* save({ threadId, kind: "stopped", since: deps.now(), failedAt: null });
        yield* lookSoon;
      }),

    /** Checks or a review of a thread's change ended. The look each minute is for what this missed. */
    settled,

    /** A review ended with a problem in a change that is merged. */
    found: (threadId: ThreadId) =>
      Effect.gen(function* () {
        yield* save({ threadId, kind: "found", since: deps.now(), failedAt: null });
        yield* lookSoon;
      }),

    /** A turn of a thread or of the project chat ended. */
    runEnded: (run: {
      readonly threadId: ThreadId;
      readonly source?: MessageSource;
      readonly outcome: RunOutcome;
    }) =>
      Effect.gen(function* () {
        const byPerson = run.source === "person";

        if (byPerson) yield* kv.put(Turns, TURNS, { ...(yield* turns), alone: 0 });

        // A person who stops a thread knows that it stopped.
        if (byPerson || run.outcome === "stopped")
          yield* kv.put(Schema.Boolean, attendedKey(run.threadId), true);
        else yield* kv.remove(attendedKey(run.threadId));

        if (run.source === "route" && run.outcome !== "stopped")
          yield* kv.put(Schema.Boolean, askedKey(run.threadId), true);
        else if (byPerson) yield* kv.remove(askedKey(run.threadId));
      }),

    /** Tell the project chat what is ready to tell. */
    look: Effect.gen(function* () {
      heard = false;

      const items = yield* pending;

      let ready: Array<{
        readonly item: Pending;
        readonly text: string;
        /** The attempts at one task that this thread belongs to, while the owner has to choose. */
        readonly attempts: string | null;
      }> = [];

      /** Attempts whose news waits, because one of them still works or is still checked. */
      const early = new Set<string>();
      let waits = false;

      for (const item of items) {
        const found = yield* lookAt(item);
        const attempts = yield* attemptsOf(item);

        if (found.kind === "drop") yield* drop(item);
        else if (found.kind === "tell") {
          ready.push({ item, text: found.text, attempts: attempts?.group ?? null });

          if (attempts?.works === true) early.add(attempts.group);
        } else {
          waits = true;

          if (attempts !== null) early.add(attempts.group);

          const failedAt = found.failedAt ?? null;

          if (failedAt !== item.failedAt) yield* save({ ...item, failedAt });
        }
      }

      // Attempts at one task are one piece of news, which comes when there is something to compare.
      const together = ready.filter(({ attempts }) => attempts === null || !early.has(attempts));

      waits ||= together.length < ready.length;
      ready = together;

      // Also when the turn has to wait for the limit below: the report asks nothing of the agent.
      yield* Effect.forEach(ready, ({ item }) => showReport(item), { discard: true });

      // One turn for each person: it runs with their access.
      const groups = new Map<string, { author: Author | undefined; news: typeof ready }>();

      for (const entry of ready) {
        const author = yield* deps.authorOf(entry.item.threadId);
        const group = groups.get(author?.userId ?? "") ?? { author, news: [] };

        group.news.push(entry);
        groups.set(author?.userId ?? "", group);
      }

      for (const { author, news } of groups.values()) {
        const now = deps.now();
        const { at, alone } = yield* turns;
        const lately = at.filter((time) => now - time < HOUR_MS);

        if (alone < ALONE_LIMIT && lately.length >= HOUR_LIMIT) {
          waits = true;
          continue;
        }

        // Over this limit the report in the chat and the notification are all there is.
        if (alone < ALONE_LIMIT) {
          yield* kv.put(Turns, TURNS, { at: [...lately, now], alone: alone + 1 });
          yield* deps.wake(
            `news:${news.map(({ item }) => `${item.kind}:${item.threadId}:${item.since}`).join()}`,
            newsText(
              news.map(({ text }) => text),
              news.some(({ attempts }) => attempts !== null),
            ),
            author,
          );
        }

        for (const { item } of news) {
          const thread = yield* deps.thread(item.threadId);

          if (item.kind === "ended" && thread !== null)
            yield* kv.put(Schema.String, toldKey(item.threadId), markOf(thread));

          yield* drop(item);
        }
      }

      // One job holds the next look, so a later time here would undo a sooner one.
      if (waits) yield* deps.later(heard ? GATHER_MS : MINUTE_MS);
    }),

    /** A thread is deleted. */
    threadGone: (id: ThreadId) =>
      Effect.gen(function* () {
        const merges = yield* kv.list(Schema.Boolean, mergeKey(id, ""));

        yield* Effect.forEach(
          [
            ...merges.map(([key]) => key),
            pendingKey("ended", id),
            pendingKey("merged", id),
            pendingKey("stopped", id),
            pendingKey("found", id),
            toldKey(id),
            attendedKey(id),
            shownKey(id),
            askedKey(id),
          ],
          (key) => kv.remove(key),
          { discard: true },
        );
      }),
  };
};
