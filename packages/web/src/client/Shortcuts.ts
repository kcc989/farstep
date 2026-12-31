import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { SIDE_CHAT } from "./SideChat.ts";

/** What a key does on the page. Each one presses the control that does it with a click. */
export const Pressed = Schema.Literals([
  "close",
  "chats",
  "model",
  "review",
  "previous",
  "next",
  "new",
]);

type Pressed = typeof Pressed.Type;

const isMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? "");

/** ⌘ on a Mac, Ctrl elsewhere. */
export const MOD = isMac ? "⌘" : "Ctrl ";

const ALT = isMac ? "⌥" : "Alt ";

const SHIFT = isMac ? "⇧" : "Shift ";

export const NEW_KEYS = `${SHIFT}${MOD}O`;

export const KEYS_KEYS = `${MOD}/`;

/** The keys, as the list in the app shows them. */
export const KEY_GROUPS: ReadonlyArray<{
  readonly title: string;
  readonly keys: ReadonlyArray<{ readonly keys: string; readonly does: string }>;
}> = [
  {
    title: "Anywhere",
    keys: [
      { keys: `${MOD}K`, does: "Search" },
      // The browser does this. The chat only loads its older messages for it (`Older.ts`).
      { keys: `${MOD}F`, does: "Find text on the screen" },
      { keys: NEW_KEYS, does: "New chat" },
      { keys: `${ALT}↑  ${ALT}↓`, does: "Previous or next chat or project" },
      { keys: KEYS_KEYS, does: "This list" },
      { keys: "Esc", does: "Close what is on top, or stop the agent" },
    ],
  },
  {
    title: "Chat",
    keys: [
      { keys: "Enter", does: "Send. An agent at work reads it after its current step" },
      { keys: `${SHIFT}Enter`, does: "New line" },
      { keys: "↑", does: "Edit the last message, in an empty box" },
      { keys: "/", does: "Skills and commands" },
      { keys: "!", does: "Run a command in the thread's workspace" },
      { keys: "@", does: "Files, threads and connections" },
      { keys: `${MOD}.`, does: "Model" },
      { keys: `${MOD}\\`, does: "Review changes" },
      ...(SIDE_CHAT
        ? [{ keys: `${MOD};`, does: "Side chat: ask about the work, and add nothing to it" }]
        : []),
      { keys: `${MOD}'`, does: "More or less detail of the agent's work" },
      { keys: "Tab", does: "Use the suggested message, in an empty box" },
      { keys: "1  2  3", does: "Pick an answer on a card that asks you" },
    ],
  },
];

/** With two threads side by side, a key works on the one the person types in. */
const click = (selector: string) => {
  const { activeElement } = globalThis.document;
  const here = activeElement?.closest(".thread")?.querySelector<HTMLElement>(selector);

  (here ?? globalThis.document.querySelector<HTMLElement>(selector))?.click();
};

const isTyping = () =>
  globalThis.document.activeElement?.closest("input, textarea, select, [contenteditable]") !== null;

/** Shows the chats again when an artifact is in their place. False: none was. */
export const showChats = () => {
  const shrink = globalThis.document.querySelector<HTMLElement>(".artifact-full-on");

  shrink?.click();

  return shrink !== null;
};

/** Every layer has a scrim behind it that closes it. The last one on the page is on top. */
const closeTop = () => {
  const scrims = globalThis.document.querySelectorAll<HTMLElement>(
    ".menu-scrim, .model-menu-scrim, .sheet-scrim",
  );

  const top = scrims.item(scrims.length - 1);

  if (top !== null) {
    // A field that saves when the person leaves it saves now, as with a press on the close button.
    if (top.matches(".sheet-scrim") && isTyping()) {
      const { activeElement } = globalThis.document;

      if (activeElement instanceof HTMLElement) activeElement.blur();
    }

    top.click();
  } else if (!showChats() && !isTyping()) click(".stop-button");
};

const step = (by: number) => {
  const rows = [...globalThis.document.querySelectorAll<HTMLElement>(".side-scroll a.side-row")];
  const at = rows.findIndex((row) => row.hasAttribute("aria-current"));

  // From a page that is not a chat, either key opens the first one.
  rows[at === -1 ? 0 : at + by]?.click();
};

const actions: Record<Pressed, () => void> = {
  close: closeTop,
  chats: showChats,
  model: () => click(".composer-foot .model-picker"),
  review: () => click(".review [aria-label='Close'], [data-review]"),
  previous: () => step(-1),
  next: () => step(1),
  new: () => click("[data-new]"),
};

export const Press = Command.make("farstep/Press", { args: { what: Pressed } }, ({ what }) =>
  Effect.sync(actions[what]),
);
