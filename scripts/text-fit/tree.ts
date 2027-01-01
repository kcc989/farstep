/**
 * Reads the tree that the Mac app writes of a drawn window (`--tree`), and finds each text and icon
 * that leaves a box around it, is cut with no "…", or lies on another text.
 *
 * Rune has a warning of its own for this (`"warnings"` in the tree). It skips what is inside a menu
 * or a window, such as all settings, so this reads the boxes itself.
 */

type Rect = readonly [left: number, top: number, width: number, height: number];

/** What this reads of one element. */
interface Drawn {
  readonly path: string;
  readonly key?: string;
  readonly role: string;
  readonly rect: Rect;
  readonly caret?: Rect;
  readonly inkBounds?: Rect;
  readonly opacity: number;
  readonly layerOpacity: number;
  readonly text?: string;
  /** The size of the letters, which can be more than `rect` has. */
  readonly textSize?: readonly [width: number, height: number];
  /** It cuts what is outside: also each part that scrolls. */
  readonly clips?: boolean;
  readonly textStyle?: { readonly lineHeight: number };
  /** It ends with "…" when it does not fit. */
  readonly truncate?: boolean;
  /** It does end with "…" now. */
  readonly textCut?: boolean;
  readonly shadows?: ReadonlyArray<unknown>;
  readonly fill: string;
  readonly borderColor?: string;
}

export interface Tree {
  readonly viewport: readonly [width: number, height: number];
  readonly elements: ReadonlyArray<Drawn>;
}

export interface Fault {
  readonly path: string;
  readonly what: string;
  readonly by: number;
}

/** Less than this is a rounded number or the side of a slanted letter. */
const ENOUGH = 1.5;

const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

const right = ([left, , width]: Rect) => left + width;

const bottom = ([, top, , height]: Rect) => top + height;

/** Where its letters are. A place that is wider than its text holds nothing in the rest. */
const inkOf = ({ rect, textSize, truncate }: Drawn): Rect => {
  if (textSize === undefined) return rect;

  const [left, top, width, height] = rect;

  return truncate === true
    ? [left, top, Math.min(width, textSize[0]), height]
    : [left, top, Math.max(width, textSize[0]), Math.max(height, textSize[1])];
};

const isSeen = (item: Drawn) => item.opacity * item.layerOpacity > 0.05 && item.text?.trim() !== "";

/** A time, a count or a state: a longer text beside it must give way first. */
const SHORT = 8;

/** Its place is so narrow that a line holds a letter or a word, or that a short text is cut. */
const isSqueezed = ({ rect, text = "", textCut, textSize, textStyle, truncate }: Drawn) => {
  const [, , width] = rect;

  if (truncate === true) return textCut === true && (text.length <= SHORT || width < 24);

  if (textStyle === undefined || textSize === undefined) return false;

  // Not from `rect`, which can be as high as its row.
  const lines = Math.round(textSize[1] / textStyle.lineHeight);

  // The second one is a short word that breaks.
  return (text.length > SHORT && width < 48 && lines > 3) || (/^\S{2,12}$/.test(text) && lines > 1);
};

const isPainted = (item: Drawn) => !item.fill.endsWith("00") || item.borderColor !== undefined;

/** A menu or a window over the page: it hangs on an element and has no place in it. */
const floats = (item: Drawn, around: Drawn) =>
  (item.shadows?.length ?? 0) > 0 &&
  isPainted(item) &&
  (item.rect[1] >= bottom(around.rect) - 1 ||
    bottom(item.rect) <= around.rect[1] + 1 ||
    item.rect[2] > around.rect[2]);

/** The nearest box that cuts what is outside it. Texts of two of them can pass over each other. */
const viewOf = (item: Drawn, byPath: ReadonlyMap<string, Drawn>) => {
  let inner = item;

  for (let path = parentOf(item.path); path !== ""; path = parentOf(path)) {
    const box = byPath.get(path);

    if (box === undefined) continue;

    if (box.clips === true) return path;

    if (floats(inner, box)) return inner.path;

    inner = box;
  }

  return "";
};

/** Something with a fill, such as a window, stands between the two texts. */
const isCovered = (below: Drawn, above: Drawn, byPath: ReadonlyMap<string, Drawn>) => {
  for (let path = parentOf(above.path); path !== ""; path = parentOf(path)) {
    if (below.path.startsWith(`${path}/`)) return false;

    if (byPath.get(path)?.fill.endsWith("ff") === true) return true;
  }

  return false;
};

/** Texts that lie on each other. */
const overlapsOf = (elements: ReadonlyArray<Drawn>, byPath: ReadonlyMap<string, Drawn>) => {
  const views = new Map<string, Array<Drawn>>();

  for (const item of elements) {
    if (item.role !== "text" || !isSeen(item)) continue;

    const view = viewOf(item, byPath);

    views.set(view, [...(views.get(view) ?? []), item]);
  }

  return [...views.values()].flatMap((texts) =>
    texts.flatMap((one, index) =>
      texts.slice(index + 1).flatMap((other): ReadonlyArray<Fault> => {
        const [a, b] = [inkOf(one), inkOf(other)];
        const across = Math.min(right(a), right(b)) - Math.max(a[0], b[0]);
        const down = Math.min(bottom(a), bottom(b)) - Math.max(a[1], b[1]);

        return across > ENOUGH && down > Math.min(a[3], b[3]) / 3 && !isCovered(one, other, byPath)
          ? [{ path: other.path, by: across, what: `“${one.text}” lies on “${other.text}”` }]
          : [];
      }),
    ),
  );
};

export const faultsOf = ({ elements }: Tree): ReadonlyArray<Fault> => {
  const byPath = new Map(elements.map((item) => [item.path, item]));
  const faults: Array<Fault> = [];

  for (const item of elements) {
    // A field can scroll. Measure the visible ink, not the width of the whole value.
    if (item.role === "textbox") {
      for (const part of ["inkBounds", "caret"] as const) {
        const bounds = item[part];

        if (bounds === undefined) continue;

        const by = Math.max(right(bounds) - right(item.rect), item.rect[0] - bounds[0]);

        if (by > ENOUGH) faults.push({ path: item.path, by, what: `${part} outside ${item.path}` });
      }
    }

    if (item.role !== "text" && item.role !== "icon") continue;

    if (!isSeen(item)) continue;

    if (isSqueezed(item))
      faults.push({ path: item.path, by: 0, what: `“${item.text}” has too narrow a place` });

    const ink = inkOf(item);

    if (ink[2] < 1) continue;

    let inner = item;
    let worst: Fault | null = null;

    for (let path = item.path; path !== ""; path = parentOf(path)) {
      const box = byPath.get(path);

      if (box === undefined) continue;

      if (box !== item && floats(inner, box)) break;

      const by = Math.max(right(ink) - right(box.rect), box.rect[0] - ink[0]);

      // Its content is wider and nothing left it: it scrolls sideways, such as code.
      if (box.clips === true && worst === null && inner.rect[2] > box.rect[2] + 1) break;

      const below = box.role === "button" ? bottom(ink) - bottom(box.rect) : 0;

      // More lines than a button of one line has place for.
      if (below > ENOUGH && item.role === "text")
        faults.push({
          path: item.path,
          by: below,
          what: `“${item.text}” ${Math.round(below)} px below ${path}`,
        });

      if (box.rect[2] > 0 && by > ENOUGH && by > (worst?.by ?? 0))
        worst = {
          path: item.path,
          by,
          what: `“${item.text ?? item.role}” ${Math.round(by)} px past ${path}`,
        };

      inner = box;
    }

    if (worst !== null) faults.push(worst);
  }

  return [...faults, ...overlapsOf(elements, byPath)];
};
