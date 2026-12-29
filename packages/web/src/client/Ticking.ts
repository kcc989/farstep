import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";
import { leftText } from "@farstep/contract/Thread";
import { duration } from "../ui/View.ts";

const show = (element: HTMLSpanElement) => {
  const { since, usual = "" } = element.dataset;
  const now = Date.now();
  const time = duration(now - Number(since));

  const left =
    usual === "" ? null : leftText({ startedAt: Number(since), usualMs: Number(usual) }, now);

  element.textContent = left === null ? time : `${time} · ${left}`;
};

/** Counts up from the time in `data-since` ("1m 5s"), and down to its usual end, without a new view each second. */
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
