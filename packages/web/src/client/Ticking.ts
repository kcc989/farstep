import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";
import { duration } from "../ui/View.ts";

const show = (element: HTMLSpanElement) => {
  element.textContent = duration(Date.now() - Number(element.dataset["since"]));
};

/** Counts up from the time in `data-since` ("1m 5s"), without a new view each second. */
export const Ticking = Mount.make("Ticking", {}, (element: HTMLSpanElement) =>
  Effect.gen(function* () {
    show(element);

    yield* Effect.acquireRelease(
      Effect.sync(() => globalThis.setInterval(show, 1000, element)),
      (timer) => Effect.sync(() => globalThis.clearInterval(timer)),
    );

    return yield* Effect.never.pipe(Effect.as(Component.noop));
  }),
);
