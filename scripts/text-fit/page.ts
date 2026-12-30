/* oxlint-disable unicorn/consistent-function-scoping -- the browser gets this one function and nothing around it. */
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

  /** A short word can only break in a place that is less wide than this. */
  const NARROW = 120;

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

  /** For screen readers only: a box of one pixel that takes no place. A text that gave all is a fault. */
  const isForReaders = (element: Element | null): boolean => {
    for (let at = element; at !== null; at = at.parentElement)
      if (at.clientWidth <= 1 && cuts(styleOf(at).overflowX) && styleOf(at).position === "absolute")
        return true;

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

  /** A short word that goes on in the next line, because its place is less wide than it is. */
  const brokenWord = (node: Node) =>
    [...(node.textContent ?? "").slice(0, 2000).matchAll(/[\p{L}\d]+/gu)].find(
      ({ 0: word, index }) => {
        if (word.length < 2 || word.length > 12) return false;

        const range = document.createRange();

        range.setStart(node, index);
        range.setEnd(node, index + word.length);

        return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1;
      },
    )?.[0];

  /** The start of a longer text, which goes away softly at its foot: that says that there is more. */
  const fadesOut = (element: Element) => {
    for (let at: Element | null = element; at !== null; at = at.parentElement)
      if (styleOf(at).maskImage.startsWith("linear-gradient")) return true;

    return false;
  };

  const outOf = (margin: string) => Math.max(0, -Number.parseFloat(margin) || 0);

  /** What leaves a box around it. A part that scrolls ends the way out. */
  const check = (item: Item, from: Element) => {
    let worst = "";
    let most = ENOUGH;
    let hangs = false;

    // How far it may go out: a button with a negative margin has its icon in line with the text.
    let toLeft = outOf(styleOf(item.element).marginLeft);
    let toRight = outOf(styleOf(item.element).marginRight);

    for (let box: Element | null = from; box !== null; box = holderOf(box)) {
      if (isInline(box)) continue;

      const style = styleOf(box);

      if (scrolls(style.overflowX)) break;

      const isEnd = cuts(style.overflowX);
      const rect = box.getBoundingClientRect();

      const by = Math.max(
        item.right - rect.right - (isEnd ? 0 : toRight),
        rect.left - item.left - (isEnd ? 0 : toLeft),
      );

      toLeft += outOf(style.marginLeft);
      toRight += outOf(style.marginRight);

      if (rect.width > 0 && by > most && (isEnd || !hangs)) {
        most = by;
        worst = cuts(style.overflowX)
          ? `is cut ${Math.round(by)} px by ${pathOf(box)}`
          : `${Math.round(by)} px past ${pathOf(box)}`;
      }

      if (isEnd) break;

      // A menu is wider than the button that it hangs on. Only a box that cuts can harm it.
      hangs ||= style.position === "absolute";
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
    const text = (node.textContent ?? "").trim();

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

    // The space at the end of a line hangs out of its box when spaces are kept, and nobody sees it.
    const hangs =
      styleOf(element).whiteSpace === "pre-wrap" ? Number.parseFloat(style.fontSize) / 3 : 0;

    const wide = Math.max(...lines.map(({ right }) => right)) - hangs;
    const ends = style.textOverflow === "ellipsis" && cuts(style.overflowX);
    const clamps = style.webkitLineClamp !== "none" && style.webkitLineClamp !== "";
    const start = Math.min(...lines.map(({ left }) => left));
    // A path is cut at its start.
    const isCut = ends && (wide > place.right + ENOUGH || start < place.left - ENOUGH);

    const item: Item = {
      element,
      text: text.slice(0, 80),
      left: ends ? Math.max(start, place.left) : start,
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

    if (rows > 1 && place.width < NARROW) {
      const broken = brokenWord(node);

      if (broken !== undefined)
        faults.push({ path: pathOf(element), what: `the word “${broken}” breaks` });
    }

    const button = element.closest("button, .button")?.getBoundingClientRect();

    // More lines than a button of one line has place for.
    if (
      button !== undefined &&
      rows > 1 &&
      item.bottom > button.bottom + ENOUGH &&
      !fadesOut(element)
    )
      faults.push({
        path: pathOf(element),
        what: `“${item.text}” ${Math.round(item.bottom - button.bottom)} px below its button`,
      });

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
