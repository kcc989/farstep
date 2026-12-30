import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Kv from "./Kv.ts";

/**
 * How many threads of a project work at the same time. A thread takes a place before its turn and
 * gives it back when it has no more turns to run, so one that waits for another thread, for checks
 * or for a person holds none, and the line always moves. With no free place it stands in the line,
 * and the project offers it the next one. See docs/places.md.
 *
 * Only workers take places. The project chat must always answer, and a reviewer ends work that is
 * there already.
 */

/** With a line, how often the project looks for places that nobody gave back. */
export const LOOK_MS = 60_000;

const Taken = Schema.Struct({
  threadId: Schema.String,
  /** When it took the place, or was last seen at work. */
  at: Schema.Number,
});

const Waiting = Schema.Struct({
  threadId: Schema.String,
  /** It did work before. It goes ahead of the new ones, so that begun work ends first. */
  begun: Schema.Boolean,
});

export const State = Schema.Struct({
  taken: Schema.Array(Taken),
  /** In the order of their arrival. */
  line: Schema.Array(Waiting),
});

export type State = typeof State.Type;

const KEY = "places";

const NOBODY: State = { taken: [], line: [] };

export interface Deps {
  readonly kv: Pick<Effect.Success<typeof Kv.make>, "get" | "put">;
  readonly now: () => number;
  /** Null: no limit. */
  readonly limit: Effect.Effect<number | null, never, RuntimeContext>;
  /** Tell a thread that it may start. False: it wants to no more. Null: it did not answer. */
  readonly offer: (threadId: string) => Effect.Effect<boolean | null, never, RuntimeContext>;
  /** Whether a thread that has a place still has a turn to run. */
  readonly works: (threadId: string) => Effect.Effect<boolean, never, RuntimeContext>;
  /** Run `look` after `LOOK_MS`. */
  readonly later: Effect.Effect<void, never, RuntimeContext>;
}

const without = <A extends { readonly threadId: string }>(all: ReadonlyArray<A>, id: string) =>
  all.filter(({ threadId }) => threadId !== id);

export const make = (deps: Deps) =>
  Effect.gen(function* () {
    const { kv, now } = deps;
    const lock = yield* Semaphore.make(1);
    const state = kv.get(State, KEY).pipe(Effect.map(Option.getOrElse(() => NOBODY)));
    const save = (next: State) => kv.put(State, KEY, next);

    /** The first of the line, which has a place from now on. Null: nobody waits, or all is taken. */
    const next = Effect.gen(function* () {
      const { line, taken } = yield* state;
      const limit = yield* deps.limit;
      const first = line.find(({ begun }) => begun) ?? line[0];

      if (first === undefined || (limit !== null && taken.length >= limit)) return null;

      yield* save({
        taken: [...taken, { threadId: first.threadId, at: now() }],
        line: without(line, first.threadId),
      });

      return first;
    }).pipe(Semaphore.withPermit(lock));

    const giveBack = (threadId: string) =>
      Effect.gen(function* () {
        const { line, taken } = yield* state;

        yield* save({ taken: without(taken, threadId), line: without(line, threadId) });
      }).pipe(Semaphore.withPermit(lock));

    /** Give the free places to those who wait. */
    const settle = Effect.gen(function* () {
      for (;;) {
        const first = yield* next;

        if (first === null) return;

        const wants = yield* deps.offer(first.threadId);

        if (wants === true) continue;

        if (wants === false) {
          yield* giveBack(first.threadId);
          continue;
        }

        // It can be in the middle of an update of Farstep. The next look offers it again.
        yield* Effect.gen(function* () {
          const { line, taken } = yield* state;

          yield* save({ taken: without(taken, first.threadId), line: [...line, first] });
        }).pipe(Semaphore.withPermit(lock));

        return yield* deps.later;
      }
    });

    return {
      settle,

      /** After a restore: no thread works or waits. */
      reset: save(NOBODY),

      /**
       * A thread wants to start a turn. Null: it may. A number is the limit that holds it, and then
       * it is in the line. `atOnce`: a person wrote to it, and nobody lets a person wait.
       */
      take: (threadId: string, atOnce: boolean, begun: boolean) =>
        Effect.gen(function* () {
          const { line, taken } = yield* state;
          const limit = yield* deps.limit;
          const has = taken.some((item) => item.threadId === threadId);

          if (has || atOnce || limit === null || taken.length < limit) {
            yield* save({
              taken: [...without(taken, threadId), { threadId, at: now() }],
              line: without(line, threadId),
            });

            return null;
          }

          if (!line.some((item) => item.threadId === threadId))
            yield* save({ taken, line: [...line, { threadId, begun }] });

          yield* deps.later;

          return limit;
        }).pipe(Semaphore.withPermit(lock)),

      /** The thread has no more turns to run, or it is gone. */
      leave: (threadId: string) => Effect.andThen(giveBack(threadId), settle),

      /** Take back the places of threads that stopped without a word, such as after a crash. */
      look: Effect.gen(function* () {
        for (const { at, threadId } of (yield* state).taken) {
          if (now() - at < LOOK_MS || (yield* deps.works(threadId))) continue;

          yield* Effect.gen(function* () {
            const { line, taken } = yield* state;
            const same = taken.find((item) => item.threadId === threadId);

            // It took the place anew while this asked.
            if (same?.at === at) yield* save({ taken: without(taken, threadId), line });
          }).pipe(Semaphore.withPermit(lock));
        }

        yield* settle;

        if ((yield* state).line.length > 0) yield* deps.later;
      }),
    };
  });

/** What a thread that waits says. */
export const waitTitle = (limit: number) =>
  `Waiting for a place (at most ${limit === 1 ? "1 thread" : `${limit} threads`} at once)`;

/** Messages that a person stopped before the agent got them, ahead of the next one. */
export const missedBlock = (texts: ReadonlyArray<string>) =>
  texts.length === 0
    ? ""
    : `<messages-not-read>\nThese messages came while this thread waited for its turn to work. A person stopped it before you got them, so you did none of this work. The message after this block says what to do now.\n\n${texts.join("\n\n")}\n</messages-not-read>\n\n`;
