import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { Command, Mount } from "effect/ui";

/**
 * A long chat opens with a part of its rows only: to draw all of them would hold up the page for
 * up to a second at each switch. The rows above them come in steps, as the reader scrolls up, and
 * when there are no more, the server is asked for older ones (Feeds.ts).
 */
const STEP = 30;

/** How many rows there are at least above the one where the reader stopped. */
const ABOVE = 10;

/** The first row to draw, when the reader asked for `older` more steps. `place`: where they stopped. */
export const firstRow = (rows: number, older: number, place: number) =>
  Math.max(
    0,
    Math.min(Math.ceil(rows / STEP) - 2, Math.floor((place - ABOVE) / STEP)) * STEP - older * STEP,
  );

/** Who gives the older messages of a thread that is on show. Two views can show the same one. */
const givers = new Map<string, Set<Queue.Queue<string | null>>>();

/** What the page asks for, while the feed of the thread runs: up to an entry, or a page (null). */
export const wantedOlder = (threadId: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<string | null>();
      const all = givers.get(threadId) ?? new Set();

      givers.set(threadId, all.add(queue));

      return queue;
    }),
    (queue) => Effect.sync(() => givers.get(threadId)?.delete(queue)),
  );

/** Get older messages from the server: one page, or all down from the entry `to`. */
export const LoadOlder = Command.make(
  "farstep/LoadOlder",
  { args: { threadId: Schema.String, to: Schema.NullOr(Schema.String) } },
  ({ threadId, to }) =>
    Effect.sync(() => {
      for (const queue of givers.get(threadId) ?? []) Queue.offerUnsafe(queue, to);
    }),
);

/** The id of the oldest entry that a thread can have. */
export const OLDEST = "1";

/** How far above the visible part older rows are asked for, so that a reader does not wait. */
const AHEAD = "1600px 0px 0px 0px";

/**
 * Says when the reader comes near the oldest row on the page (false), and when they search the
 * page (true): the browser finds only what is on it.
 */
export const NearOldest = Mount.makeStream("NearOldest", {}, (mark: HTMLElement) =>
  Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new IntersectionObserver(
          (seen) => {
            if (seen.some(({ isIntersecting }) => isIntersecting)) Queue.offerUnsafe(queue, false);
          },
          { root: mark.closest(".thread-scroll"), rootMargin: AHEAD },
        );

        const stop = new AbortController();

        observer.observe(mark);

        window.addEventListener(
          "keydown",
          ({ key, metaKey, ctrlKey }) => {
            if (key.toLowerCase() === "f" && (metaKey || ctrlKey)) Queue.offerUnsafe(queue, true);
          },
          { signal: stop.signal },
        );

        return () => {
          observer.disconnect();
          stop.abort();
        };
      }),
      (release) => Effect.sync(release),
    ),
  ),
);
