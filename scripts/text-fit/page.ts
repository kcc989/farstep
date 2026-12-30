/**
 * Reads the page that is open in a browser, and finds each text and icon that leaves a box around it,
 * is cut with no "…", or lies on another text. The web side of `tree.ts`.
 *
 * It runs in the page, so it holds all that it needs.
 */

export interface PageFault {
  /** The classes from the outside in, which are the same for each row of a list. */
  readonly path: string;
  readonly what: string;
}

export const faultsInPage = (): ReadonlyArray<PageFault> => {
  /** Less than this is a rounded number or the side of a slanted letter. */
  const ENOUGH = 1.5;
  /** A time, a count or a state: a longer text beside it must give way first. */
  const SHORT = 8;

  const styles = new Map<Element, CSSStyleDeclaration>();

  const styleOf = (element: Element) => {
    const known = styles.get(element) ?? getComputedStyle(element);

    styles.set(element, known);

    return known;
  };

  const nameOf = (element: Element) => {
    const classes = [...element.classList].slice(0, 2).join(".");

    return classes === "" ? element.tagName.toLowerCase() : `.${classes}`;
  };

  const pathOf = (element: Element) => {
    const names: Array<string> = [];

    for (let at: Element | null = element; at !== null && names.length < 4; at = at.parentElement)
      names.unshift(nameOf(at));

    return names.join(" ");
  };

  const isInline = (element: Element) => /^(?:inline|contents)$/.test(styleOf(element).display);

  const scrolls = (value: string) => value === "auto" || value === "scroll";

  const cuts = (value: string) => value === "hidden" || value === "clip";

  const isSeen = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    element.closest("[aria-hidden=true][inert], iframe") === null;

  /** For screen readers only: a box of one pixel. */
  const isForReaders = (element: Element | null): boolean => {
    for (let at = element; at !== null; at = at.parentElement)
      if (at.clientWidth <= 1 && cuts(styleOf(at).overflowX) && !isInline(at)) return true;

    return false;
  };

  const boxAround = (element: Element) => {
    let at: Element | null = element;

    while (at !== null && isInline(at)) at = at.parentElement;

    return at ?? document.body;
  };

  /** The box that holds an element, which is not its parent when it hangs somewhere else. */
  const holderOf = (element: Element): Element | null => {
    const { position } = styleOf(element);

    if (position === "fixed") return null;

    if (position === "absolute")
      return element instanceof HTMLElement ? element.offsetParent : element.parentElement;

    return element.parentElement;
  };

  const faults: Array<PageFault> = [];

  interface Item {
    readonly element: Element;
    readonly text: string;
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
  }

  /** What leaves a box around it. A part that scrolls ends the way out. */
  const check = (item: Item, from: Element) => {
    let worst = "";
    let most = ENOUGH;

    for (let box: Element | null = from; box !== null; box = holderOf(box)) {
      if (isInline(box)) continue;

      const style = styleOf(box);

      if (scrolls(style.overflowX)) break;

      const rect = box.getBoundingClientRect();
      const by = Math.max(item.right - rect.right, rect.left - item.left);

      if (rect.width > 0 && by > most) {
        most = by;
        worst = cuts(style.overflowX)
          ? `is cut ${Math.round(by)} px by ${pathOf(box)}`
          : `${Math.round(by)} px past ${pathOf(box)}`;
      }

      if (cuts(style.overflowX)) break;
    }

    if (worst !== "") faults.push({ path: pathOf(item.element), what: `“${item.text}” ${worst}` });
  };

  const texts: Array<Item & { readonly view: Element | null }> = [];

  const viewOf = (element: Element) => {
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
      const { overflowX, overflowY, position } = styleOf(at);

      if (position !== "static" && position !== "relative") return at;

      if (scrolls(overflowX) || scrolls(overflowY) || cuts(overflowX) || cuts(overflowY)) return at;
    }

    return null;
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node.parentElement;
    const text = node.textContent.trim();

    if (element === null || text === "" || element.closest("svg, script, style, noscript") !== null)
      continue;

    if (!isSeen(element) || isForReaders(element)) continue;

    const range = document.createRange();

    range.selectNodeContents(node);

    const lines = [...range.getClientRects()].filter(({ width }) => width > 0);

    if (lines.length === 0) continue;

    const block = boxAround(element);
    const style = styleOf(block);
    const place = block.getBoundingClientRect();
    const wide = Math.max(...lines.map(({ right }) => right));
    const ends = style.textOverflow === "ellipsis" && cuts(style.overflowX);
    const clamps = style.webkitLineClamp !== "none" && style.webkitLineClamp !== "";
    const isCut = ends && wide > place.right + ENOUGH;

    const item: Item = {
      element,
      text: text.slice(0, 80),
      left: Math.min(...lines.map(({ left }) => left)),
      right: ends ? Math.min(wide, place.right) : wide,
      top: Math.min(...lines.map(({ top }) => top)),
      bottom: clamps ? place.bottom : Math.max(...lines.map(({ bottom }) => bottom)),
    };

    const rows = new Set(lines.map(({ top }) => Math.round(top))).size;

    if (
      (isCut && (text.length <= SHORT || place.width < 24)) ||
      (!ends && rows > 3 && text.length > SHORT && place.width < 48)
    )
      faults.push({ path: pathOf(element), what: `“${item.text}” has too narrow a place` });

    check(item, block);

    texts.push({ ...item, view: viewOf(element) });
  }

  for (const element of document.querySelectorAll("svg, button, input, textarea, img")) {
    if (element.parentElement?.closest("svg") !== null || !isSeen(element) || isForReaders(element))
      continue;

    const { bottom, left, right, top, width } = element.getBoundingClientRect();
    const holder = holderOf(element);

    if (width === 0 || holder === null || styleOf(element).position === "absolute") continue;

    check({ element, text: nameOf(element), left, right, top, bottom }, holder);
  }

  for (const [index, one] of texts.entries())
    for (const other of texts.slice(index + 1)) {
      if (other.view !== one.view || one.element.contains(other.element)) continue;

      const across = Math.min(one.right, other.right) - Math.max(one.left, other.left);
      const down = Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top);
      const tall = Math.min(one.bottom - one.top, other.bottom - other.top);

      // Two parts of one paragraph have lines of their own.
      if (across > ENOUGH && down > tall / 3 && boxAround(one.element) !== boxAround(other.element))
        faults.push({
          path: pathOf(other.element),
          what: `“${one.text}” lies on “${other.text}”`,
        });
    }

  return faults;
};
