import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";
import { lastPressed, usesKeys } from "../client/InputKind.ts";

/** The open windows and menus, the newest last. */
const layers: Array<HTMLElement> = [];

/** What opened each one, also after it closed: a window can come from an item of a closed menu. */
const openers = new WeakMap<Element, HTMLElement>();

const STOPS =
  "a[href], button, input, textarea, iframe, summary, audio[controls], video[controls], [tabindex], [contenteditable]";

const ITEMS = "[role^=menuitem], input[type=file]";

const isShown = (element: HTMLElement) =>
  !element.matches(":disabled") && element.checkVisibility({ visibilityProperty: true });

const stopsOf = (layer: HTMLElement) =>
  [...layer.querySelectorAll<HTMLElement>(STOPS)].filter(
    (element) => element.tabIndex >= 0 && isShown(element),
  );

/** The items of a menu, without those of a menu inside it. */
const itemsOf = (menu: Element) =>
  [...menu.querySelectorAll<HTMLElement>(ITEMS)].filter(
    (item) => item.closest("[role=menu]") === menu && isShown(item),
  );

const focusedNow = () => {
  const at = document.activeElement;

  return at instanceof HTMLElement && at !== document.body ? at : null;
};

const isTop = (layer: HTMLElement) => layers.findLast(({ isConnected }) => isConnected) === layer;

const openerNow = () => {
  const from = lastPressed() ?? focusedNow();
  const menu = from?.closest("[role=menu]");

  return (menu ? openers.get(menu) : undefined) ?? from;
};

const quietly = (element: HTMLElement) => element.focus({ preventScroll: true });

const enterMenu = (menu: Element) => {
  const items = itemsOf(menu);

  (items.find((item) => item.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
};

/**
 * A key starts on the first item of a menu. Else the layer itself has the focus: that shows no ring
 * and opens no keyboard on a phone, and Tab goes on to the first control.
 */
const enter = (layer: HTMLElement) => {
  if (usesKeys() && layer.matches("[role=menu]")) enterMenu(layer);

  if (!layer.contains(focusedNow())) quietly(layer);
};

const onTab = (layer: HTMLElement, event: KeyboardEvent) => {
  const stops = stopsOf(layer);
  const at = focusedNow();
  const first = stops[0] ?? layer;
  const last = stops.at(-1) ?? layer;
  const inside = at !== null && layer.contains(at);
  const start = !inside || at === layer;

  const to = event.shiftKey
    ? start || at === first
      ? last
      : null
    : !inside || at === last
      ? first
      : null;

  if (to === null) return;

  event.preventDefault();
  to.focus();
};

const onMenuKey = (root: HTMLElement, event: KeyboardEvent) => {
  const at = focusedNow();
  const menu = at?.closest("[role=menu]");

  if (at === null || !menu || !root.contains(menu)) return;

  const items = itemsOf(menu);
  const index = items.indexOf(at);
  const row = menu.getAttribute("aria-orientation") === "horizontal";
  const opens = at.matches("[aria-haspopup=menu]");

  // The menu with the colors and icons of a project has buttons in place of items.
  if (items.length === 0) return;

  const press = () => {
    switch (event.key) {
      case row ? "ArrowRight" : "ArrowDown":
        return items[(index + 1) % items.length]?.focus();
      case row ? "ArrowLeft" : "ArrowUp":
        return items.at(index <= 0 ? -1 : index - 1)?.focus();
      case "Home":
        return items[0]?.focus();
      case "End":
        return items.at(-1)?.focus();
      case "ArrowRight":
        // The list that opens takes the focus itself.
        return opens && at.getAttribute("aria-expanded") !== "true" ? at.click() : undefined;
      case "ArrowLeft": {
        const parent = menu.parentElement?.querySelector<HTMLElement>("[aria-haspopup=menu]");

        if (menu === root || !parent) return undefined;

        parent.focus();

        return parent.getAttribute("aria-expanded") === "true" ? parent.click() : undefined;
      }

      case "Enter":
        // Not each browser opens the choice of files with Enter.
        return at.matches("input[type=file]") ? at.click() : null;
      default:
        return null;
    }
  };

  if (press() !== null) event.preventDefault();
};

const watch = (layer: HTMLElement) => {
  const keydown = (event: KeyboardEvent) => {
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey;

    if (event.defaultPrevented || !plain || !isTop(layer)) return;

    if (event.key === "Tab") onTab(layer, event);
    else if (!event.shiftKey) onMenuKey(layer, event);
  };

  // What is behind can ask for the focus when it loads, such as the message box of a chat.
  const focusin = ({ target }: FocusEvent) => {
    const at = target instanceof Element ? target : null;

    // The preview of a file is a modal of the browser, which holds the focus by itself.
    if (isTop(layer) && !layer.contains(at) && !at?.closest("dialog[open]")) enter(layer);
  };

  const changes = new MutationObserver((records) => {
    if (!isTop(layer)) return;

    // What had the focus is gone, such as "Delete" when the menu asks if it is sure.
    if (focusedNow() === null) enter(layer);

    const opened = records.find(
      ({ target }) =>
        target === focusedNow() &&
        target instanceof HTMLElement &&
        target.matches("[role=menu] [aria-haspopup=menu][aria-expanded=true]"),
    );

    const menu =
      opened?.target instanceof HTMLElement
        ? opened.target.parentElement?.querySelector("[role=menu]")
        : null;

    if (menu && usesKeys()) enterMenu(menu);
  });

  document.addEventListener("keydown", keydown);
  document.addEventListener("focusin", focusin);
  changes.observe(layer, { childList: true, subtree: true, attributeFilter: ["aria-expanded"] });

  return () => {
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("focusin", focusin);
    changes.disconnect();
  };
};

const open = (layer: HTMLElement) => {
  const opener = openerNow();

  if (opener !== null) openers.set(layer, opener);

  layer.tabIndex = -1;
  layers.push(layer);
  enter(layer);

  const stop = watch(layer);

  return () => {
    stop();
    layers.splice(layers.indexOf(layer), 1);

    const at = focusedNow();

    // What came in its place can have the focus already, such as the field of "Rename".
    if (at === null || layer.contains(at)) {
      const back = openers.get(layer);

      if (back !== undefined) quietly(back);
    }
  };
};

/**
 * The keyboard in a window, a menu or a popover: the focus goes in when it opens, Tab stays inside,
 * the arrows, Home and End walk through a menu, and closing gives the focus back to what opened it.
 * Each element with `aria-modal`, or with the role `menu` or `dialog`, has it. Escape is in
 * `Shortcuts.ts`.
 */
export const LayerFocus = Mount.make(
  "LayerFocus",
  // Before a field inside takes the focus, so that the opener still has it.
  { beforeCommit: true },
  (layer: HTMLElement) =>
    Effect.acquireUseRelease(
      Effect.sync(() => open(layer)),
      () => Effect.as(Effect.never, Component.noop),
      (close) => Effect.sync(close),
    ),
);
