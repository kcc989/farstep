import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Component, Mount } from "effect/ui";
import { duration } from "../ui/View.ts";

const pad = (value: number) => String(value).padStart(2, "0");

const clock = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);

  return minutes < 60
    ? `${minutes}:${pad(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`;
};

const show = (element: HTMLSpanElement, words: boolean) => {
  const ms = Date.now() - Number(element.dataset["since"]);

  element.textContent = words ? duration(ms) : clock(ms);
};

/**
 * Counts up from the time in `data-since`, without a new view each second:
 * "1:05", or "1m 5s" in words.
 */
export const Ticking = Mount.make(
  "Ticking",
  { args: { words: Schema.Boolean } },
  (element: HTMLSpanElement, { words }) =>
    Effect.gen(function* () {
      show(element, words);

      yield* Effect.acquireRelease(
        Effect.sync(() => globalThis.setInterval(show, 1000, element, words)),
        (timer) => Effect.sync(() => globalThis.clearInterval(timer)),
      );

      return yield* Effect.never.pipe(Effect.as(Component.noop));
    }),
);
