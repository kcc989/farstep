import { AuthStep, Credential, Provider } from "@farstep/contract/Credential";
import { AuthSessionId, CredentialId, ThreadId } from "@farstep/contract/Ids";
import {
  BEAT_EVERY_MS,
  Entry,
  Notification as NotificationSchema,
  ThreadEvent,
  ThreadSummary,
} from "@farstep/contract/Thread";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Query, UiRpc } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { isPushed, syncPush } from "./Push.ts";
import { wantedOlder } from "./Older.ts";
import { notifies } from "./Reading.ts";
import * as Reveal from "./Reveal.ts";
import * as Session from "./Session.ts";
import * as Transcripts from "./Transcripts.ts";

/** A thread as the client shows it: the summary and the transcript so far. */
export const ThreadView = Schema.Struct({
  summary: Schema.NullOr(ThreadSummary),
  entries: Schema.Array(Entry),
  /** The answer being written: its entry, and whether its text has stopped for a while. */
  live: Schema.NullOr(Schema.Struct({ entryId: Schema.String, quiet: Schema.Boolean })),
  /**
   * All that the server holds is here. Before that a question can look open, because its answer is
   * still on its way, so nothing that waits for the person shows.
   */
  settled: Schema.Boolean,
  /** The oldest entry that is here. Null: all of the thread is. */
  from: Schema.NullOr(Schema.String),
  /** There are entries above `from`, which come when the reader wants them (Older.ts). */
  older: Schema.Boolean,
  /** Entries above `from` that the rest is not right without (`above` of a `Beat`). */
  above: Schema.Array(Entry),
  /** The newest entry that the person had read when the chat opened. */
  readTo: Schema.NullOr(Schema.String),
  /** The title of the page the agent writes now. */
  making: Schema.optional(Schema.String),
  /** Why no news comes: the connection is lost and tried again, or the server has no such thread. */
  fault: Schema.optional(Schema.Literals(["lost", "missing"])),
});

export type ThreadView = typeof ThreadView.Type;

const empty: ThreadView = {
  summary: null,
  entries: [],
  live: null,
  settled: false,
  from: null,
  older: false,
  above: [],
  readTo: null,
};

/** What is known of the thread: also the entries that have no row. */
export const knownEntries = ({ above, entries, from }: ThreadView): ReadonlyArray<Entry> =>
  from === null ? entries : [...above.filter(({ id }) => Number(id) < Number(from)), ...entries];

/** Comes in place of an event when a connection ends. The next event says that a new one works. */
const Fault = Schema.TaggedStruct("Fault", { fault: Schema.Literals(["lost", "missing"]) });

type Fault = typeof Fault.Type;

/** All that a connection sends at its start, as one event: a chat must not run past while it loads. */
const Replay = Schema.TaggedStruct("Replay", {
  part: Schema.NullOr(Schema.Struct(ThreadEvent.cases.Beat.fields.part.schema.fields)),
  events: Schema.Array(ThreadEvent),
});

type Replay = typeof Replay.Type;

/** Entries above the ones that are here. */
const OlderPage = Schema.TaggedStruct("OlderPage", {
  /** The `from` of the view that they belong above. */
  before: Schema.String,
  from: Schema.String,
  older: Schema.Boolean,
  entries: Schema.Array(Entry),
});

type OlderPage = typeof OlderPage.Type;

type FeedEvent = ThreadEvent | Fault | Replay | OlderPage;

const isAbove = (id: string, from: string | null) => from !== null && Number(id) < Number(from);

const newer = (one: string | null, other: string | null) =>
  one === null || (other !== null && Number(other) > Number(one)) ? other : one;

/** The answer that is being written now, kept apart from the stored entries. */
interface LiveDraft {
  readonly entryId: string;
  readonly at: number;
  readonly text: string;
}

/** A view plus the partial answer. */
export interface LiveView {
  readonly view: ThreadView;
  readonly draft: LiveDraft | null;
}

export const emptyLive: LiveView = { view: empty, draft: null };

/**
 * Fold one live event into the view and the partial answer. Any entry with the id of the
 * partial answer, or a later one, ends it: the stored entry has the complete text.
 */
export const applyLive = (live: LiveView, event: ThreadEvent): LiveView => {
  const view = applyEvent(live.view, event);

  return ThreadEvent.match(event, {
    Summary: () => ({ view, draft: live.draft }),
    Beat: () => (view === live.view ? live : { view, draft: live.draft }),
    Rewound: () => ({ view, draft: null }),
    Appended: ({ entry }) => ({
      view,
      draft:
        live.draft !== null && Number(entry.id) >= Number(live.draft.entryId) ? null : live.draft,
    }),
    Delta: ({ entryId, text, offset }) => {
      // A repeat for an entry that is already stored says nothing new.
      if (view.entries.some((entry) => Number(entry.id) >= Number(entryId))) return live;

      const before = live.draft?.entryId === entryId ? live.draft : null;

      return {
        view,
        draft: {
          entryId,
          at: before?.at ?? Date.now(),
          text: (before?.text ?? "").slice(0, offset) + text,
        },
      };
    },
  });
};

/**
 * Put in what a connection sent at its start. It is all from `part.from` on, so what is here from
 * there on and did not come is gone. Older entries that the reader asked for stay.
 */
const applyReplay = (live: LiveView, { events, part }: Replay): LiveView => {
  const { view } = live;
  const known = new Map(view.entries.map((entry) => [entry.id, entry]));
  const came = new Map<string, Entry>();

  let next: LiveView = {
    view: {
      ...view,
      // What is not in it can be gone: a person took back a message while the connection was cut.
      entries: [],
      from: part?.from ?? null,
      older: part?.older ?? false,
      above: part?.above ?? [],
      // A connection that is made again must not move the reader.
      readTo: view.settled ? view.readTo : newer(view.readTo, part?.readTo ?? null),
      making: undefined,
      settled: true,
    },
    draft: live.draft,
  };

  for (const event of events)
    if (ThreadEvent.guards.Appended(event)) {
      const before = known.get(event.entry.id);

      // The same entry is the same object, so its row is not drawn again.
      came.set(
        event.entry.id,
        before !== undefined && Equal.equals(before, event.entry) ? before : event.entry,
      );
    }

  const last = [...came.keys()].at(-1);

  if (next.draft !== null && last !== undefined && Number(last) >= Number(next.draft.entryId))
    next = { ...next, draft: null };

  // Summary and Rewound come ahead of the entries, and the answer in progress after them.
  for (const event of events)
    if (ThreadEvent.guards.Summary(event) || ThreadEvent.guards.Rewound(event))
      next = { view: applyEvent(next.view, event), draft: next.draft };

  next = { ...next, view: { ...next.view, entries: [...next.view.entries, ...came.values()] } };

  return events.filter(ThreadEvent.guards.Delta).reduce(applyLive, next);
};

const applyOlder = (view: ThreadView, page: OlderPage): ThreadView =>
  view.from === page.before
    ? {
        ...view,
        entries: [...page.entries, ...view.entries],
        from: page.from,
        older: page.older,
      }
    : view;

/** All that has arrived: the stored entries, then the partial answer as one more entry. */
const arrivedEntries = ({ view, draft }: LiveView): ReadonlyArray<Entry> =>
  draft === null || draft.text === ""
    ? view.entries
    : [
        ...view.entries,
        Entry.cases.Assistant.make({ id: draft.entryId, at: draft.at, text: draft.text }),
      ];

/** What has arrived, and how much of the answer in progress is out on the page. */
export interface Paced {
  readonly live: LiveView;
  readonly answer: {
    readonly entryId: string;
    readonly pace: Reveal.Pace;
    /** No new text for `QUIET_AFTER`: the model does something else now. */
    readonly quiet: boolean;
  } | null;
}

/** An answer that is longer than this when the page first sees it was not written just now. */
const JOINED_LATE = 400;

/** The answer's entry as far as it has arrived, and its place. Null when it is not there. */
const answerOf = (paced: Paced) => {
  const { answer, live } = paced;

  if (answer === null) return null;

  const entries = arrivedEntries(live);
  const index = entries.findIndex((entry) => entry.id === answer.entryId);
  const entry = entries[index];

  return entry === undefined || !Entry.guards.Assistant(entry)
    ? null
    : { answer, entries, index, entry, ended: live.draft?.entryId !== answer.entryId };
};

/** Whether text has arrived that is not out yet. */
export const isBehind = (paced: Paced) => {
  const found = answerOf(paced);

  return found !== null && found.answer.pace.shown < found.entry.text.length;
};

/** Fold one event in. New text waits its turn; an answer that was under way before shows at once. */
export const arrive = (paced: Paced, event: FeedEvent): Paced => {
  const { view } = paced.live;

  if (Predicate.isTagged(event, "Fault"))
    return { ...paced, live: { ...paced.live, view: { ...view, fault: event.fault } } };

  if (view.fault !== undefined)
    return arrive(
      { ...paced, live: { ...paced.live, view: { ...view, fault: undefined } } },
      event,
    );

  const live = Predicate.isTagged(event, "Replay")
    ? applyReplay(paced.live, event)
    : Predicate.isTagged(event, "OlderPage")
      ? { ...paced.live, view: applyOlder(view, event) }
      : applyLive(paced.live, event);

  const draft = live.draft;
  const next: Paced = { live, answer: paced.answer };

  if (draft === null) return answerOf(next) === null ? { live, answer: null } : next;

  if (draft === paced.live.draft) return next;

  return {
    live,
    answer:
      paced.answer?.entryId === draft.entryId
        ? { ...paced.answer, quiet: false }
        : {
            entryId: draft.entryId,
            pace:
              draft.text.length > JOINED_LATE
                ? { shown: draft.text.length, speed: 0 }
                : Reveal.START,
            quiet: false,
          },
  };
};

/** Let the text go on for `elapsedMs`. */
export const advance = (paced: Paced, elapsedMs: number): Paced => {
  const found = answerOf(paced);

  return found === null
    ? paced
    : {
        ...paced,
        answer: {
          ...found.answer,
          pace: Reveal.advance(found.answer.pace, found.entry.text.length, found.ended, elapsedMs),
        },
      };
};

/** No text came for a while: a finished answer is history now, an unfinished one is quiet. */
export const settle = (paced: Paced): Paced => {
  const found = answerOf(paced);

  return {
    ...paced,
    answer: found === null || found.ended ? null : { ...found.answer, quiet: true },
  };
};

/** What the page shows. Entries after an answer wait until all of its text is out. */
export const shownView = (paced: Paced): ThreadView => {
  const found = answerOf(paced);

  if (found === null)
    return { ...paced.live.view, entries: arrivedEntries(paced.live), live: null };

  const { answer, entries, index, entry, ended } = found;
  const cut = Reveal.cutAt(entry.text, answer.pace.shown, ended || answer.quiet);
  const complete = cut === entry.text.length;

  return {
    ...paced.live.view,
    entries: [
      ...entries.slice(0, index),
      ...(cut === 0 ? [] : [complete ? entry : { ...entry, text: entry.text.slice(0, cut) }]),
      ...(isBehind(paced) ? [] : entries.slice(index + 1)),
    ],
    // Once something follows the answer, that is what happens now.
    live:
      !isBehind(paced) && index < entries.length - 1
        ? null
        : { entryId: answer.entryId, quiet: answer.quiet },
  };
};

const sameView = (one: ThreadView, other: ThreadView) =>
  one.summary === other.summary &&
  one.making === other.making &&
  one.settled === other.settled &&
  one.from === other.from &&
  one.older === other.older &&
  one.above === other.above &&
  one.readTo === other.readTo &&
  one.fault === other.fault &&
  one.live?.entryId === other.live?.entryId &&
  one.live?.quiet === other.live?.quiet &&
  one.entries.length === other.entries.length &&
  one.entries.every((entry, index) => {
    const twin = other.entries[index];

    return (
      entry === twin ||
      (twin !== undefined &&
        entry.id === twin.id &&
        Entry.guards.Assistant(entry) &&
        Entry.guards.Assistant(twin) &&
        entry.text === twin.text &&
        sameReactions(entry, twin))
    );
  });

/** How long the text may stop before the page says what else goes on. */
const QUIET_AFTER = "1200 millis";

/** The next screen frame. A hidden tab has none, so a timer stands in. */
const nextFrame = Effect.raceFirst(
  Effect.callback<void>((resume) => {
    if (!("requestAnimationFrame" in globalThis)) return;

    const frame = requestAnimationFrame(() => resume(Effect.void));

    return Effect.sync(() => cancelAnimationFrame(frame));
  }),
  Effect.sleep("requestAnimationFrame" in globalThis ? "100 millis" : "16 millis"),
);

/**
 * Thread events as views, with the answer in progress let out at an even pace. `start` shows
 * before the first event; `stored` hears each view of the stored entries, without a partial answer.
 */
export const pacedViews = <E, R>(
  events: Stream.Stream<FeedEvent, E, R>,
  start: ThreadView = empty,
  stored: (view: ThreadView) => void = () => {},
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const queue = yield* Stream.toQueue(events, { capacity: "unbounded" });

      const step = (from: { readonly paced: Paced; readonly shown: ThreadView | null }) =>
        Effect.gen(function* () {
          let paced = from.paced;

          while (true) {
            if (isBehind(paced)) {
              const before = yield* Clock.currentTimeMillis;

              yield* nextFrame;
              paced = (yield* Queue.clear(queue)).reduce(arrive, paced);
              paced = advance(paced, (yield* Clock.currentTimeMillis) - before);
            } else if (paced.answer !== null && !paced.answer.quiet) {
              const came = yield* Queue.takeAll(queue).pipe(Effect.timeoutOption(QUIET_AFTER));

              paced = Option.match(came, {
                onNone: () => settle(paced),
                onSome: (batch) => batch.reduce(arrive, paced),
              });
            } else paced = (yield* Queue.takeAll(queue)).reduce(arrive, paced);

            if (paced.live.view !== from.paced.live.view) stored(paced.live.view);

            const shown = shownView(paced);

            if (from.shown === null || !sameView(from.shown, shown))
              return [shown, { paced, shown }] as const;
          }
        }).pipe(Effect.catchIf(Cause.isDone, () => Effect.succeed(undefined)));

      const first: Paced = { live: { view: start, draft: null }, answer: null };

      return start.entries.length === 0
        ? Stream.unfold({ paced: first, shown: null }, step)
        : Stream.concat(Stream.make(start), Stream.unfold({ paced: first, shown: start }, step));
    }),
  );

const reactionsOf = (entry: Entry) => ("reactions" in entry ? (entry.reactions ?? []) : []);

const sameReactions = (one: Entry, other: Entry) =>
  JSON.stringify(reactionsOf(one)) === JSON.stringify(reactionsOf(other));

/**
 * Fold one live event into the view. A replay's entry takes the place of the one with its id:
 * a kept one may have its long texts cut. A rewind drops its entry and every later one.
 */
export const applyEvent = (view: ThreadView, event: ThreadEvent): ThreadView =>
  ThreadEvent.match(event, {
    Summary: ({ thread }) => ({ ...view, summary: thread }),
    Beat: ({ replay }) =>
      replay === "started" || view.settled ? view : { ...view, settled: true },
    Appended: ({ entry }) => {
      // Its reactions changed, and it is not here.
      if (isAbove(entry.id, view.from)) return view;

      if (view.making !== undefined && !Entry.guards.User(entry))
        return applyEvent({ ...view, making: undefined }, event);

      const index = view.entries.findIndex((existing) => existing.id === entry.id);

      if (index === -1) return { ...view, entries: [...view.entries, entry] };

      return Equal.equals(view.entries[index], entry)
        ? view
        : { ...view, entries: view.entries.with(index, entry) };
    },
    Delta: ({ making }) => (view.making === making ? view : { ...view, making }),
    Rewound: ({ from }) => {
      // The message itself can be above the part that is here.
      const isLater = ({ id }: Entry) => id === from || Number(id) >= Number(from);
      const index = view.entries.findIndex(isLater);

      return index === -1
        ? view
        : {
            ...view,
            entries: view.entries.slice(0, index),
            above: view.above.filter((entry) => !isLater(entry)),
          };
    },
  });

/** A connection with no event for this long is dead: two beats did not come. */
export const SILENT_AFTER_MS = 2.5 * BEAT_EVERY_MS;

/** When the last event of a connection came, and whether its server sends beats. */
interface LastEvent {
  at: number;
  beats: boolean | null;
}

/**
 * Fails when nothing comes any more, so that the caller connects again. A laptop that changes its
 * network can hold a dead connection that never ends by itself. A server from before `Beat` sends
 * none, so there only the wait for the first event has a limit.
 */
export const whileAlive = <E, R>(events: Stream.Stream<ThreadEvent, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const last: LastEvent = {
        at: yield* Clock.currentTimeMillis,
        beats: null,
      };

      const silence = Effect.gen(function* () {
        while (last.beats === false || (yield* Clock.currentTimeMillis) - last.at < SILENT_AFTER_MS)
          yield* Effect.sleep(BEAT_EVERY_MS / 4);

        return yield* Effect.fail("The connection is silent." as const);
      });

      return events.pipe(
        Stream.tap((event) =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            last.at = now;
            last.beats ??= ThreadEvent.guards.Beat(event);
          }),
        ),
        Stream.mapAccum(
          () => true,
          (first, event) => {
            const beat = ThreadEvent.guards.Beat(event);

            // An older server does not say when its replay ends, so the view is settled at once.
            const told = !beat && first ? [ThreadEvent.cases.Beat.make({}), event] : [event];

            return [false, beat && !first && event.replay === undefined ? [] : told] as const;
          },
        ),
        Stream.interruptWhen(silence),
      );
    }),
  );

/** The start of a connection as one event. A server that sends no beats has none. */
export const wholeReplays = <E, R>(events: Stream.Stream<ThreadEvent | Fault, E, R>) =>
  events.pipe(
    Stream.mapAccum(
      (): Omit<Replay, "_tag"> | null => null,
      (
        replay,
        event,
      ): readonly [Omit<Replay, "_tag"> | null, ReadonlyArray<ThreadEvent | Fault | Replay>] => {
        // The connection was cut: the next one sends all of it again.
        if (Predicate.isTagged(event, "Fault")) return [null, [event]];

        if (ThreadEvent.guards.Beat(event)) {
          if (event.replay === "started") return [{ part: event.part ?? null, events: [] }, []];

          return [null, replay === null ? [event] : [Replay.make(replay)]];
        }

        return replay === null
          ? [null, [event]]
          : [{ ...replay, events: [...replay.events, event] }, []];
      },
    ),
  );

/** How long a lost connection waits before each new try. */
const RETRIES = Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("10 seconds")]);

const PAGE_TIMEOUT = "30 seconds";

/** How often new messages of the thread on show are kept. */
const KEEP_EVERY = "2 seconds";

/**
 * The live transcript of one thread. The server sends the part from a few messages above the place
 * that the person read to, and then streams new entries. Older ones come when they are asked for
 * (Older.ts). A dropped connection reconnects with backoff and keeps showing the last view. A
 * thread that was open before shows its kept messages first.
 */
export class ThreadFeed extends Query.StreamService<ThreadFeed>()("farstep/ThreadFeed", {
  args: { threadId: ThreadId },
  success: ThreadView,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ threadId }) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const owner = Session.owner();
            const kept = owner === null ? Option.none() : yield* Transcripts.read(owner, threadId);
            let news: ThreadView | null = null;

            const start: ThreadView = Option.match(kept, {
              onNone: () => empty,
              onSome: (transcript) => ({ ...empty, ...transcript }),
            });

            /** The oldest entry that is here, and whether there are older ones. */
            let oldest = { from: start.from ?? start.entries[0]?.id ?? null, older: start.older };

            const keep = Effect.suspend(() => {
              const view = news;

              news = null;

              return owner === null || view === null || view.entries.length === 0
                ? Effect.void
                : Transcripts.keep(owner, threadId, view);
            });

            yield* Effect.addFinalizer(() => keep);
            yield* Effect.sleep(KEEP_EVERY).pipe(
              Effect.andThen(keep),
              Effect.forever,
              Effect.forkScoped,
            );

            // Someone opened this chat: its workspace starts while they read. Once, not on each
            // connection, so a chat left open does not start it again.
            if (Option.isSome(kept) && kept.value.entries.length > 0)
              yield* client.WarmThread({ threadId }).pipe(Effect.ignore, Effect.forkScoped);

            const page = (before: string, to: string | null) =>
              UiRpc.wrapStream(
                client.WatchThread({
                  threadId,
                  beats: true,
                  part: { before, ...(to !== null && { from: to }) },
                }),
              ).pipe(
                Stream.runCollect,
                Effect.timeout(PAGE_TIMEOUT),
                Effect.flatMap((sent): Effect.Effect<OlderPage, string> => {
                  const all = Array.from(sent);
                  const part = all.find(ThreadEvent.guards.Beat)?.part;

                  return part === undefined
                    ? Effect.fail("The server sent no page.")
                    : Effect.succeed(
                        OlderPage.make({
                          before,
                          from: part.from,
                          older: part.older,
                          entries: all
                            .filter(ThreadEvent.guards.Appended)
                            .map(({ entry }) => entry),
                        }),
                      );
                }),
                Effect.retry(RETRIES),
                Effect.orDie,
              );

            const wanted = yield* wantedOlder(threadId);

            // One at a time: each starts where the one before it ended.
            const pages = Stream.fromQueue(wanted).pipe(
              Stream.mapEffect((to) =>
                Effect.gen(function* () {
                  const { from, older } = oldest;

                  if (from === null || !older || (to !== null && !isAbove(to, from))) return [];

                  const found = yield* page(from, to);

                  oldest = { from: found.from, older: found.older };

                  return [found];
                }),
              ),
              Stream.flattenIterable,
            );

            const live = Stream.suspend(() =>
              UiRpc.wrapStream(
                client.WatchThread({
                  threadId,
                  beats: true,
                  part: oldest.from === null ? {} : { from: oldest.from },
                }),
              ),
            ).pipe(
              whileAlive,
              Stream.tapError((error) =>
                Predicate.isTagged(error, "NotFound") && owner !== null
                  ? Transcripts.forget(owner, threadId)
                  : Effect.void,
              ),
              Stream.catch((error) =>
                Stream.concat(
                  Stream.succeed(
                    Fault.make({
                      fault: Predicate.isTagged(error, "NotFound") ? "missing" : "lost",
                    }),
                  ),
                  Stream.fail(error),
                ),
              ),
              Stream.retry(RETRIES),
              Stream.orDie,
              wholeReplays,
              Stream.tap((event) =>
                Effect.sync(() => {
                  if (!Predicate.isTagged(event, "Replay")) return;

                  // A server that knows no parts sent all.
                  oldest = event.part ?? { from: null, older: false };
                }),
              ),
            );

            return pacedViews(
              Stream.merge(live, pages, { haltStrategy: "left" }),
              start,
              (view) => {
                news = view;
              },
            );
          }),
        );
    }),
  );
}

export const SendResult = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

/** Answer a sign-in step that needs input (an API key or a code). */
export class AnswerAuth extends Command.Service<AnswerAuth>()("farstep/AnswerAuth", {
  args: { sessionId: AuthSessionId, text: Schema.String, team: Schema.Boolean },
  success: SendResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ sessionId, text, team }) =>
        client.AuthInput({ sessionId, text, team }).pipe(
          Effect.match({
            onSuccess: () => ({ ok: true, error: null }),
            onFailure: (error) => ({ ok: false, error: String(error) }),
          }),
        );
    }),
  );
}

/** A sign-in as the client shows it: the link, the code, a pending question, the result. */
export const AuthView = Schema.Struct({
  url: Schema.NullOr(Schema.String),
  code: Schema.NullOr(Schema.String),
  /** Where to say "poll now" while a code is shown, when the server takes it. */
  codeSession: Schema.NullOr(AuthSessionId),
  need: Schema.NullOr(
    Schema.Struct({ sessionId: AuthSessionId, prompt: Schema.String, secret: Schema.Boolean }),
  ),
  done: Schema.NullOr(Credential),
  failed: Schema.NullOr(Schema.String),
  progress: Schema.NullOr(Schema.String),
});

export type AuthView = typeof AuthView.Type;

const noAuth: AuthView = {
  url: null,
  code: null,
  codeSession: null,
  need: null,
  done: null,
  failed: null,
  progress: null,
};

const applyStep = (view: AuthView, step: AuthStep): AuthView =>
  AuthStep.match(step, {
    Progress: ({ message }) => ({ ...view, progress: message }),
    OpenUrl: ({ url }) => ({ ...view, url, progress: null }),
    ShowCode: ({ url, code, sessionId }) => ({
      ...view,
      url,
      code,
      codeSession: sessionId ?? null,
      progress: null,
    }),
    NeedInput: ({ sessionId, prompt, secret }) => ({
      ...view,
      need: { sessionId, prompt, secret },
    }),
    Done: ({ credential }) => ({ ...view, need: null, done: credential }),
    Failed: ({ reason }) => ({ ...view, need: null, failed: reason }),
  });

/** How many times a cut browser sign-in starts again by itself, and the pause before each. */
const AUTH_RETRIES = 2;

const RETRY_GAP = "1 second";

/** One in-app sign-in. `attempt` makes each try its own stream. */
export class AuthFeed extends Query.StreamService<AuthFeed>()("farstep/AuthFeed", {
  args: {
    provider: Provider,
    label: Schema.String,
    /** The credential to sign in again, or "" for a new one. */
    renew: Schema.String,
    /** "token" pastes a token from `claude setup-token`; "browser" signs in on the provider's page. */
    method: Schema.Literals(["browser", "token"]),
    /** A key of the organization, not the person's own. */
    team: Schema.Boolean,
    attempt: Schema.Number,
  },
  success: AuthView,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      /**
       * One run of the sign-in. A browser sign-in whose stream is cut with no result (a deploy
       * restarts the server side) starts again on the same credential: the server joins the
       * vendor CLI still running, so the same page and code go on.
       */
      const run = (
        provider: Provider,
        label: string,
        method: "browser" | "token",
        team: boolean,
        credential: string,
        retries: number,
      ): Stream.Stream<AuthStep> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const session = yield* Ref.make(credential);
            const cut = yield* Ref.make("The sign-in stopped before it finished. Try again.");

            const over = yield* Ref.make(false);

            const after = Effect.gen(function* () {
              if (yield* Ref.get(over)) return Stream.empty;

              const id = yield* Ref.get(session);

              if (method === "browser" && retries > 0 && id !== "") {
                return run(provider, label, method, team, id, retries - 1).pipe(
                  Stream.onStart(Effect.sleep(RETRY_GAP)),
                );
              }

              // A stream that ends with no result must not leave the sign-in spinning.
              return Stream.make(AuthStep.cases.Failed.make({ reason: yield* Ref.get(cut) }));
            });

            return UiRpc.wrapStream(
              client.StartAuth(
                credential === ""
                  ? { provider, label, method, team }
                  : { provider, label, method, team, credentialId: CredentialId.make(credential) },
              ),
            ).pipe(
              Stream.tap((step) =>
                AuthStep.isAnyOf(["Done", "Failed"])(step)
                  ? Ref.set(over, true)
                  : AuthStep.isAnyOf(["NeedInput", "ShowCode"])(step) &&
                      step.sessionId !== undefined
                    ? Ref.set(session, step.sessionId)
                    : Effect.void,
              ),
              Stream.catch((error) =>
                Stream.fromEffect(Ref.set(cut, String(error))).pipe(Stream.drain),
              ),
              Stream.concat(Stream.unwrap(after)),
            );
          }),
        );

      return ({ provider, label, renew, method, team }) =>
        run(provider, label, method, team, renew, AUTH_RETRIES).pipe(
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.mapAccum(
            () => noAuth,
            (view, step) => {
              const next = applyStep(view, step);

              return [next, [next]] as const;
            },
          ),
        );
    }),
  );
}

/** Ask once for permission to show system notifications. */
export const AskNotifications = Command.make("farstep/AskNotifications", {}, () =>
  Effect.promise(async () => {
    if (!("Notification" in globalThis) || Notification.permission !== "default") return;

    await Notification.requestPermission();
  }),
);

const show = (notification: typeof NotificationSchema.Type) =>
  Effect.sync(() => {
    if (!("Notification" in globalThis) || Notification.permission !== "granted") return;

    if (!notifies(notification.kind) || isPushed()) return;

    if (document.visibilityState === "visible" && document.hasFocus()) return;

    const shown = new globalThis.Notification(notification.title, {
      body: notification.body,
      tag: notification.id,
    });

    shown.addEventListener("click", () => {
      globalThis.focus();
      globalThis.location.assign(`/p/${notification.projectId}/t/${notification.threadId}`);
    });
  });

/**
 * WaitingOnYou and ReadyForReview events as system notifications; the count since load. Where the
 * browser has push, `sw.js` shows them, also while no page is open.
 */
export class NotificationFeed extends Query.StreamService<NotificationFeed>()(
  "farstep/NotificationFeed",
  { success: Schema.Number },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return () =>
        Stream.fromEffectDrain(Effect.forkDetach(syncPush)).pipe(
          Stream.concat(client.WatchNotifications()),
          Stream.tap(show),
          Stream.retry(Schedule.spaced("5 seconds")),
          Stream.orDie,
          Stream.mapAccum(
            () => 0,
            (count) => [count + 1, [count + 1]] as const,
          ),
        );
    }),
  );
}
