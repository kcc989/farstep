import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Mount } from "effect/ui";

/**
 * The place where the person stopped reading a chat. It opens there, with the first new message
 * under a few that they know. The server keeps the place, for their other devices too; this page
 * keeps it here as well, because a chat that they leave at once tells the server too late.
 */
const places = new Map<string, string>();

/** The newest entry that was read on this page, or null. */
export const readToOf = (threadId: string) => places.get(threadId) ?? null;

/** Where the first new message stands when a chat opens, as a part of the height. */
const FROM_TOP = 0.25;

/** How often the place is looked at while the chat moves, and how often the server hears of it. */
const LOOK_EVERY_MS = 200;
const TELL_EVERY_MS = 2000;

/** Where the row is that has the message with this id, or the first one after it. */
interface Row {
  readonly element: Element;
  readonly entry: number;
}

/** The rows in their order. An answered question stands lower than its id says. */
const rowsOf = (box: HTMLElement): ReadonlyArray<Row> => {
  let entry = 0;

  return [...box.querySelectorAll<HTMLElement>("[data-entry]")].map((element) => {
    entry = Math.max(entry, Number(element.dataset["entry"]));

    return { element, entry };
  });
};

/**
 * On the scroll box of a chat: opens it at its place, and says how far the person has read. The box
 * says what it shows: `data-read` (the place), `data-show` (a linked message to go to in its place),
 * `data-last` (its newest entry) and `data-settled` (all is here).
 */
export const ReadingPlace = Mount.makeStream(
  "ReadingPlace",
  { args: { threadId: Schema.String } },
  (box: HTMLElement, { threadId }) =>
    Stream.callback<string>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const stop = new AbortController();
          const transcript = box.querySelector<HTMLElement>(".transcript");
          let opened = false;
          let moved = false;
          let best = 0;
          let told = 0;
          let look: ReturnType<typeof setTimeout> | undefined;
          let tell: ReturnType<typeof setTimeout> | undefined;

          /** False when the row that it wants is not on the page. */
          const open = () => {
            const { read, show } = box.dataset;
            const rows = rowsOf(box);
            const top = box.getBoundingClientRect().top;

            if (show !== undefined) {
              // A link can name a step inside a row. Until its row is here, all rows are below it.
              const row = rows.findLast(({ entry }) => entry <= Number(show));

              row?.element.scrollIntoView({ block: "center" });

              return row !== undefined;
            }

            const next =
              read === undefined ? undefined : rows.find(({ entry }) => entry > Number(read));

            // The box is reversed: 0 is its foot. It stops there when little is new.
            if (next === undefined) box.scrollTop = 0;
            else {
              box.scrollTop +=
                next.element.getBoundingClientRect().top - top - box.clientHeight * FROM_TOP;

              if (box.scrollTop < -2)
                box
                  .closest(".thread-main")
                  ?.querySelector(".jump-latest")
                  ?.setAttribute("data-fresh", "");
            }

            return true;
          };

          const report = () => {
            tell = undefined;
            told = Date.now();
            Queue.offerUnsafe(queue, String(best));
          };

          const read = () => {
            look = undefined;

            const last = Number(box.dataset["last"] ?? 0);

            if (!opened || last === 0) return;

            if (document.visibilityState !== "visible" || !document.hasFocus()) return;

            // Exclude the fade at the foot of the scroll box.
            const foot =
              box.getBoundingClientRect().bottom -
              Number.parseFloat(getComputedStyle(box).paddingBottom);

            const rows = rowsOf(box);

            // A message counts when its end was on show: a long one opens at its start again.
            const at = rows.findLastIndex(
              ({ element }) => element.getBoundingClientRect().bottom <= foot + 8,
            );

            const next = rows[at + 1];

            const to =
              box.scrollTop > -2 || (at >= 0 && next === undefined)
                ? last
                : at < 0 || next === undefined
                  ? 0
                  : Math.min(last, next.entry - 1);

            if (to <= best) return;

            best = to;

            if (to > Number(places.get(threadId) ?? 0)) places.set(threadId, String(to));

            tell ??= setTimeout(report, Math.max(0, told + TELL_EVERY_MS - Date.now()));
          };

          const lookSoon = () => {
            look ??= setTimeout(read, LOOK_EVERY_MS);
          };

          // Runs before the page is painted, so nobody sees another place first.
          const changed = () => {
            if (!opened) {
              const there = moved || open();

              opened = box.dataset["settled"] !== undefined && there;
            }

            lookSoon();
          };

          let height = box.clientHeight;
          let offset = box.scrollTop;

          const sizes = new ResizeObserver(() => {
            const next = box.clientHeight;

            // The reversed list measures from the bottom. Use the offset before the resize:
            // some browsers have already moved the list to keep the same line at the top.
            if (opened && height > 0 && next > 0 && next !== height && offset < -2)
              box.scrollTop = offset + next - height;

            height = next;
            offset = box.scrollTop;
            changed();
          });

          const facts = new MutationObserver(changed);

          sizes.observe(box);

          if (transcript !== null) sizes.observe(transcript);

          facts.observe(box, {
            attributes: true,
            attributeFilter: ["data-read", "data-show", "data-last", "data-settled"],
          });

          const passive = { passive: true, signal: stop.signal };

          for (const kind of ["wheel", "touchmove", "pointerdown", "keydown"])
            box.addEventListener(
              kind,
              () => {
                moved = true;
              },
              passive,
            );

          box.addEventListener(
            "scroll",
            () => {
              if (box.clientHeight === height) offset = box.scrollTop;
              lookSoon();
            },
            passive,
          );
          window.addEventListener("focus", lookSoon, passive);
          changed();

          return () => {
            read();
            clearTimeout(look);
            clearTimeout(tell);
            sizes.disconnect();
            facts.disconnect();
            stop.abort();
          };
        }),
        (release) => Effect.sync(release),
      ),
    ),
);

/** The person sent a message: they want to see it, and the answer. */
export const ScrollToFoot = Command.make(
  "farstep/ScrollToFoot",
  { args: { threadId: Schema.String } },
  ({ threadId }) =>
    Effect.sync(() => {
      globalThis.document
        .querySelector(`.thread[data-thread="${CSS.escape(threadId)}"] .thread-scroll`)
        ?.scrollTo({ top: 0 });
    }),
);
