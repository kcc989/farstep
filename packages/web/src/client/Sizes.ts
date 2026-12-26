import * as Effect from "effect/Effect";
import { Mount } from "effect/ui";

/**
 * The widths a person gave the side panels on this device. Each is a CSS variable on the root
 * that the styles read; with none set, the styles use their own width.
 */
const PARTS = {
  sidebar: {
    saved: "farstep.width.sidebar",
    variable: "--sidebar-width",
    of: ".sidebar",
    within: ".shell",
    least: 200,
    most: 420,
    /** The part is left of its handle, so it grows to the right. */
    grows: 1,
  },
  panel: {
    saved: "farstep.width.panel",
    variable: "--panel-size",
    of: ".panel-head",
    within: ".thread",
    least: 360,
    most: Infinity,
    grows: -1,
  },
  /** A thread in the place of the panel: the two have one width. */
  beside: {
    saved: "farstep.width.panel",
    variable: "--panel-size",
    of: ".beside",
    within: ".sheet",
    least: 360,
    most: Infinity,
    grows: -1,
  },
} as const;

/** What stays for the chat, however wide the parts beside it are. */
const CHAT_LEAST = 360;

/** One press of an arrow key. */
const STEP = 16;

type Part = keyof typeof PARTS;

const isPart = (name: string | undefined): name is Part => name !== undefined && name in PARTS;

const show = (part: Part, width: number | null) => {
  const { style } = document.documentElement;

  if (width === null) style.removeProperty(PARTS[part].variable);
  else style.setProperty(PARTS[part].variable, `${width}px`);
};

const save = (part: Part, width: number | null) => {
  if (width === null) globalThis.localStorage.removeItem(PARTS[part].saved);
  else globalThis.localStorage.setItem(PARTS[part].saved, String(width));
};

/** Puts the saved widths in use, before the first paint. */
export const applySizes = () => {
  for (const part of Object.keys(PARTS)) {
    if (!isPart(part)) continue;

    const width = Number(globalThis.localStorage.getItem(PARTS[part].saved));

    if (width >= PARTS[part].least) show(part, width);
  }
};

/**
 * The line between two parts of the page. Drag it, or use the arrow keys, to change the width of
 * the part named in `data-part`; a double click gives the part its own width back.
 */
export const Resizes = Mount.make("Resizes", {}, (handle: HTMLElement) =>
  Effect.gen(function* () {
    const part = handle.dataset["part"];

    if (!isPart(part)) return yield* Effect.never;

    const { of, within, least, most, grows } = PARTS[part];
    const stop = new AbortController();
    let from: { readonly x: number; readonly width: number } | null = null;

    const around = () => handle.closest<HTMLElement>(within);

    const widthNow = () => around()?.querySelector<HTMLElement>(of)?.offsetWidth ?? least;

    const fit = (width: number) => {
      const room = (around()?.clientWidth ?? Infinity) - CHAT_LEAST;

      return Math.round(Math.max(least, Math.min(width, most, room)));
    };

    const end = () => {
      from = null;
      delete document.documentElement.dataset["resizing"];
    };

    const listen = <K extends keyof HTMLElementEventMap>(
      name: K,
      run: (event: HTMLElementEventMap[K]) => void,
    ) => handle.addEventListener(name, run, { signal: stop.signal });

    listen("pointerdown", (event) => {
      if (event.button !== 0) return;

      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      from = { x: event.clientX, width: widthNow() };
      document.documentElement.dataset["resizing"] = "";
    });

    listen("pointermove", (event) => {
      if (from !== null) show(part, fit(from.width + (event.clientX - from.x) * grows));
    });

    listen("pointerup", (event) => {
      if (from !== null && event.clientX !== from.x) save(part, widthNow());

      end();
    });

    listen("pointercancel", () => {
      if (from !== null) show(part, from.width);

      end();
    });

    listen("dblclick", () => {
      show(part, null);
      save(part, null);
    });

    listen("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;

      const way = event.key === "ArrowRight" ? 1 : -1;

      event.preventDefault();

      const width = fit(widthNow() + way * grows * STEP);

      show(part, width);
      save(part, width);
    });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stop.abort();

        if (from !== null) end();
      }),
    );

    return yield* Effect.never;
  }),
);
