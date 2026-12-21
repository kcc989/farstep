import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";

/** How fast a glide ends: the time in which two thirds of the way is done. */
const EASE_MS = 110;

/** A change taller than this is not a line of text (a thread that loads, a diff): it does not glide. */
const TALLEST = 180;

/**
 * Keeps a transcript that is pinned to its foot steady while it grows. The scroll box puts the
 * newest line at the foot, so each new line would throw all the text above it up by one line at
 * once. Here the text starts from where it was and glides to its new place. For a reader who
 * has scrolled up, nothing moves: what they read stays where it is.
 */
export const GlideOnGrowth = Mount.make("GlideOnGrowth", {}, (transcript: HTMLElement) =>
  Effect.gen(function* () {
    const box = transcript.parentElement;

    if (box === null) return Component.noop;

    const anchors = CSS.supports("overflow-anchor", "auto");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    let height = transcript.offsetHeight;
    let width = transcript.offsetWidth;
    let left = 0;
    let last = 0;
    let frame = 0;

    const place = () => {
      transcript.style.transform = left === 0 ? "" : `translateY(${left}px)`;
    };

    const glide = (now: number) => {
      left *= Math.exp(-Math.max(0, now - last) / EASE_MS);
      last = now;

      if (Math.abs(left) < 0.3) left = 0;

      place();
      frame = left === 0 ? 0 : requestAnimationFrame(glide);
    };

    // Runs after layout and before paint, so the jump itself is never seen.
    const sizes = new ResizeObserver(() => {
      const grown = transcript.offsetHeight - height;
      const sameWidth = transcript.offsetWidth === width;

      height = transcript.offsetHeight;
      width = transcript.offsetWidth;

      if (grown === 0 || !sameWidth) return;

      // The box is reversed: 0 is its foot, and up is negative.
      if (box.scrollTop < -2) {
        // Safari does not hold the place of a reader who has scrolled up; the others do.
        if (!anchors) box.scrollTop -= grown;

        return;
      }

      if (still.matches) return;

      if (box.scrollHeight <= box.clientHeight || Math.abs(grown) > TALLEST) return;

      left = Math.max(-TALLEST, Math.min(TALLEST, left + grown));
      place();

      if (frame === 0) {
        last = performance.now();
        frame = requestAnimationFrame(glide);
      }
    });

    yield* Effect.acquireRelease(
      Effect.sync(() => sizes.observe(transcript)),
      () =>
        Effect.sync(() => {
          sizes.disconnect();
          cancelAnimationFrame(frame);
          transcript.style.transform = "";
        }),
    );

    return yield* Effect.never;
  }),
);
