import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";

/** How fast a glide ends: the time in which two thirds of the way is done. */
const EASE_MS = 110;

/** A change taller than this is not a line of text (a thread that loads, a diff): it does not glide. */
const TALLEST = 180;

/** What opens a tool call. The reader asked for all of it, so it does not glide. */
const TOOL_CALL = ".steps summary, .ask-input summary";

/** The mark over the first row on the page (`Older.ts`). Each step of older rows has its own. */
const oldestOf = (transcript: HTMLElement) =>
  transcript.querySelector(":scope > .transcript-older");

/**
 * Keeps a transcript that is pinned to its foot steady while it grows. The scroll box puts the
 * newest line at the foot, so each new line would throw all the text above it up by one line at
 * once. Here the text starts from where it was and glides to its new place. For a reader who
 * has scrolled up, nothing moves: what they read stays where it is. A tool call that the reader
 * opens or closes is in its new place at once.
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
    let oldest = oldestOf(transcript);
    let toggled = false;

    // A key press on the row is a click too. The new height is there in the next frame.
    const toggle = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || event.target.closest(TOOL_CALL) === null) return;

      toggled = true;
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          toggled = false;
        }),
      );
    };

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

      // Older rows came or went at the top: the foot, and what the reader sees, stay in place.
      const above = oldestOf(transcript) !== oldest;

      oldest = oldestOf(transcript);

      if (grown === 0 || !sameWidth || above) return;

      // The box is reversed: 0 is its foot, and up is negative.
      if (box.scrollTop < -2) {
        // Safari does not hold the place of a reader who has scrolled up; the others do.
        if (!anchors) box.scrollTop -= grown;

        return;
      }

      if (still.matches || toggled) return;

      if (box.scrollHeight <= box.clientHeight || Math.abs(grown) > TALLEST) return;

      left = Math.max(-TALLEST, Math.min(TALLEST, left + grown));
      place();

      if (frame === 0) {
        last = performance.now();
        frame = requestAnimationFrame(glide);
      }
    });

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        transcript.addEventListener("click", toggle);
        sizes.observe(transcript);
      }),
      () =>
        Effect.sync(() => {
          transcript.removeEventListener("click", toggle);
          sizes.disconnect();
          cancelAnimationFrame(frame);
          transcript.style.transform = "";
        }),
    );

    return yield* Effect.never;
  }),
);

/** Farther up than this, the reader has left the newest text. */
const AWAY = 240;

/**
 * The round arrow over the message box: it shows while the reader is far up, and gets a dot
 * when new text arrives there. Lives inside `.thread-main`, beside the scroll box.
 */
export const JumpToLatest = Mount.make("JumpToLatest", {}, (button: HTMLButtonElement) =>
  Effect.gen(function* () {
    const box = button.closest(".thread-main")?.querySelector<HTMLElement>(".thread-scroll");
    const transcript = box?.querySelector<HTMLElement>(".transcript");

    if (box === undefined || box === null || transcript === undefined || transcript === null)
      return Component.noop;

    let height = transcript.offsetHeight;
    let oldest = oldestOf(transcript);

    const place = () => {
      const away = box.scrollTop < -AWAY;

      button.toggleAttribute("data-shown", away);

      if (!away) button.removeAttribute("data-fresh");
    };

    const sizes = new ResizeObserver(() => {
      const above = oldestOf(transcript) !== oldest;

      if (!above && transcript.offsetHeight > height + 4 && box.scrollTop < -AWAY)
        button.setAttribute("data-fresh", "");

      oldest = oldestOf(transcript);
      height = transcript.offsetHeight;
      place();
    });

    const jump = () => box.scrollTo({ top: 0, behavior: "smooth" });

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        box.addEventListener("scroll", place, { passive: true });
        button.addEventListener("click", jump);
        sizes.observe(transcript);
      }),
      () =>
        Effect.sync(() => {
          box.removeEventListener("scroll", place);
          button.removeEventListener("click", jump);
          sizes.disconnect();
        }),
    );

    return yield* Effect.never;
  }),
);
