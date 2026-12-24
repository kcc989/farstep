import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { Mount } from "effect/ui";

/**
 * A long chat opens with its newest rows only: to draw all of them would hold up the page for
 * up to a second at each switch. The rows above them come in steps, as the reader scrolls up.
 */
const STEP = 30;

/** The first row to draw, when the reader asked for `older` more steps. */
export const firstRow = (rows: number, older: number) =>
  Math.max(0, (Math.ceil(rows / STEP) - 2 - older) * STEP);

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
