/**
 * The design corrections that the owner made more than once, as rules (DESIGN.md, "What the check
 * finds"). `bun run stack:check` runs them. Each one reads the source and finds only what is certain.
 */
import { readFileSync } from "node:fs";
import { Glob } from "bun";
import { color, corners, type } from "../packages/design/src/Tokens.ts";

/**
 * What a rule lets through: a part of the line or the selector, and why. One that lets nothing
 * through any more is a problem too, so this list stays true.
 */
const exceptions = [
  // A logo of another company is drawn for white, so its tile is white in dark too.
  { file: "packages/web/src/styles.css", part: ".logo-tile" },
  { file: "native/mac/src/ui/flat.rs", part: "Color::srgb(0x" },
  { file: "native/mac/src/ui/models.rs", part: "Color::srgb(0x" },
  // The drawings of the two themes in the settings: each shows its theme in both.
  { file: "packages/web/src/styles.css", part: ".theme-light" },
  { file: "packages/web/src/styles.css", part: ".theme-dark" },
  { file: "native/mac/src/ui/app_general.rs", part: "const LIGHT" },
  { file: "native/mac/src/ui/app_general.rs", part: "const DARK" },
  // The shadow of a knob, a pointer and a weather card are black on every ground.
  { file: "packages/web/src/styles.css", part: ".switch-knob" },
  { file: "native/mac/src/ui/controls.rs", part: "Shadow {" },
  { file: "packages/site/src/app/app.css", part: ".tour-pointer" },
  { file: "packages/web/src/styles.css", part: "var(--sky-bottom) 70%, black" },
  // This page shows when the app and its styles cannot load.
  { file: "packages/web/src/worker.ts", part: "background:#181918" },
  { file: "packages/web/src/worker.ts", part: "color:#b0b0aa" },
  { file: "packages/web/src/worker.ts", part: "background:#ededea" },
  // The temperature on a weather card.
  { file: "packages/web/src/styles.css", part: "font-size: 44px" },
  { file: "native/mac/src/ui/cards.rs", part: "sans(44.0" },
  // The line that joins a thread to the reply that started it is a drawing.
  { file: "packages/web/src/styles.css", part: ".thread-curve" },
  // The row that a link points to lights up once, in place.
  { file: "packages/web/src/components/ThreadPage.ts", part: 'background: "var(--sunken)"' },
  // The arrow to the newest message: the person stays in the same chat.
  { file: "packages/web/src/client/Glide.ts", part: 'behavior: "smooth"' },
];

const used = new Set<(typeof exceptions)[number]>();

const isAllowed = (file: string, text: string) => {
  const found = exceptions.filter((entry) => entry.file === file && text.includes(entry.part));

  for (const entry of found) used.add(entry);

  return found.length > 0;
};

/**
 * All that may move, slide, fade in or change its size in the web app. A page, a thread, a tab or a
 * panel is never in this list: the owner wants another place to show at once.
 */
const moves = new Set([
  // Menus and windows.
  ".menu",
  ".msg-menu",
  ".model-menu-panel",
  ".model-submenu",
  ".tools-popover",
  ".dropdown-panel",
  ".scrim",
  ".sheet-scrim",
  ".auth-sheet",
  ".file-preview-sheet",
  ".ps-window",
  // The sidebar of a phone is a drawer.
  ".sidebar",
  // Signs of work, and text that an agent writes.
  ".spinner",
  ".working-dots",
  ".working-dots > span",
  ".thread-dots",
  ".thread-dots > span",
  ".loading-line",
  ".shimmer",
  ".word",
  ".game-dot",
  // Small parts that answer a press, or a change in the place where they are.
  ".jump-latest",
  ".dock-status:has(> .pr-chips):not(:has(> .tasks))",
  ".segmented:has(> .segment.selected)::before",
  ".task",
  ".task-mark",
  ".st-sample-answer",
  // The setup flow is seen once.
  ".welcome-panel-head",
  ".welcome-embed",
  ".welcome-nav",
]);

/** An icon can turn or pop in its place. */
const isIcon = (selector: string) => /(?:\bsvg|\.icon(?:-\w+)?)$/.test(selector);

const still = new Set([
  "none",
  "opacity",
  "color",
  "background",
  "background-color",
  "border-color",
  "box-shadow",
  "visibility",
  "scale",
  "rotate",
]);

const edges = new Set(["line", "line-soft", "bar-line", "track", "curve"]);

const LONGEST_MS = 300;

interface Declaration {
  /** The selectors and at-rules around it, from the outside in. */
  readonly around: ReadonlyArray<string>;
  readonly name: string;
  readonly value: string;
  readonly line: number;
}

/** Every declaration of a stylesheet. Comments become spaces, so the lines stay right. */
const declarationsOf = (css: string) => {
  const text = css.replaceAll(/\/\*[\s\S]*?\*\//g, (comment) => comment.replaceAll(/[^\n]/g, " "));
  const found: Array<Declaration> = [];
  const around: Array<string> = [];

  let start = 0;
  let depth = 0;
  let quote = "";

  const take = (end: number) => {
    const raw = text.slice(start, end);
    const words = raw.trim().replaceAll(/\s+/g, " ");
    const line = text.slice(0, start + (raw.length - raw.trimStart().length)).split("\n").length;

    start = end + 1;

    return { words, line };
  };

  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);

    if (quote !== "") {
      if (char === "\\") at += 1;
      else if (char === quote) quote = "";
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (depth === 0 && char === "{") around.push(take(at).words);
    else if (depth === 0 && (char === ";" || char === "}")) {
      const { words, line } = take(at);
      const colon = words.indexOf(":");

      if (colon > 0 && !words.startsWith("@"))
        found.push({
          around: [...around],
          name: words.slice(0, colon).trim(),
          value: words.slice(colon + 1).trim(),
          line,
        });

      if (char === "}") around.pop();
    }
  }

  return found;
};

/** Splits at the commas that are not inside brackets. */
const parts = (value: string) => value.split(/,(?![^(]*\))/).map((part) => part.trim());

const selectorsOf = (around: ReadonlyArray<string>) =>
  parts(around.findLast((rule) => !rule.startsWith("@")) ?? "");

const LITERAL_COLOR =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;

const NAMED_COLOR =
  /(?<![\w-])(?:white|black|red|green|blue|yellow|orange|purple|pink|violet|teal|gray|grey|gold|brown|cyan|magenta)(?![\w-])/i;

const COLORED = /^(?:color|background|border|outline|fill|stroke|box-shadow|caret|accent|--)/;

const px = (value: string) => Number.parseFloat(value);

const textSizes = new Set(
  Object.values(type)
    .filter((size) => size.endsWith("px"))
    .map(px),
);

const radii = new Set(Object.values(corners).map(px));

/** A shape under this is a drawing and keeps its own corner (DESIGN.md, "Shapes"). */
const DRAWING = 5;

const colorWords = "a color that is no token: use one from packages/design/src/Tokens.ts";
const weightWords = "text heavier than 600";
const edgeWords = "a colored line on one side: use a gray hairline, or none";

const placeWords =
  "motion on something that is no menu, window or sign of work: another place shows at once";

/** What moves in one declaration, or null when all is well. */
const motionProblem = ({ around, name, value }: Declaration) => {
  if (around.some((rule) => rule.includes("prefers-reduced-motion"))) return null;

  const mayMove = selectorsOf(around).every((selector) => moves.has(selector) || isIcon(selector));

  if (name.startsWith("view-transition") && value !== "none") return placeWords;

  if (name === "scroll-behavior" && value === "smooth") return placeWords;

  if (around.at(-1)?.startsWith("@starting-style")) return mayMove ? null : placeWords;

  if (name === "animation" || name === "animation-name")
    return mayMove || value === "none" ? null : placeWords;

  if (name !== "transition" && name !== "transition-property") return null;

  const changed = parts(value).map((part) => part.split(" ")[0] ?? "");

  if (!mayMove && changed.some((property) => !still.has(property))) return placeWords;

  const times = [...value.matchAll(/(?<![\w.])([\d.]+)(ms|s)\b/g)].map(
    ([, number, unit]) => Number(number) * (unit === "s" ? 1000 : 1),
  );

  return times.some((time) => time > LONGEST_MS) ? `motion longer than ${LONGEST_MS} ms` : null;
};

const styleProblems = (declaration: Declaration, isApp: boolean) => {
  const { name, value } = declaration;
  const found: Array<string> = [];
  const isFont = name === "font" || name === "font-family";

  if (
    !name.includes("mask") &&
    (LITERAL_COLOR.test(value) || (COLORED.test(name) && NAMED_COLOR.test(value)))
  )
    found.push(colorWords);

  if (
    /^font(?:-weight)?$/.test(name) &&
    /(?<![\w.-])(?:[789]00|bold|bolder)(?![\w.%-])/.test(value)
  )
    found.push(weightWords);

  if (isFont && /(?<!sans-|ui-sans-)\bserif\b|Georgia|Times/i.test(value))
    found.push("a serif font: all text is Figtree or Geist Mono");

  const edge = /^border-(?:left|right|inline-start|inline-end)(?:-color)?$/.test(name);
  const edgeColor = /var\(--([\w-]+)\)/.exec(value)?.[1];

  if (
    (edge && edgeColor !== undefined && !edges.has(edgeColor)) ||
    (edge && /currentcolor/i.test(value)) ||
    (name === "box-shadow" && /inset -?[1-9][\d.]*px 0(?:px)? /.test(value))
  )
    found.push(edgeWords);

  if (!isApp) return found;

  const size =
    name === "font-size" || name === "font" ? /(?<![\w.]|\/ ?)([\d.]+)px/.exec(value) : null;

  if (size?.[1] !== undefined && !textSizes.has(px(size[1])))
    found.push(`a text size of ${size[1]}px, which is no token`);

  for (const [, radius = ""] of /^border(?:-\w+)*-radius$/.test(name)
    ? value.matchAll(/([\d.]+)px/g)
    : []) {
    if (px(radius) >= DRAWING && !radii.has(px(radius)))
      found.push(`a corner of ${radius}px, which is no token`);
  }

  const motion = motionProblem(declaration);

  if (motion !== null) found.push(motion);

  return found;
};

interface LineRule {
  readonly finds: (line: string) => boolean;
  readonly words: string;
  /** Only in the files that this fits. */
  readonly files?: RegExp;
}

/** The words in quotes on a line, which a person can see. Names in code are not among them. */
const quoted = (line: string) =>
  [...line.matchAll(/"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].flatMap(([, double, back]) => {
    const words = double ?? back ?? "";

    return /\s/.test(words) ? [words] : [];
  });

const wordRules: ReadonlyArray<LineRule> = [
  {
    finds: (line) =>
      quoted(line).some((words) =>
        /(?:\d|\}|\btwo|\bthree|\bfour|\bfive|\bseveral) (?:repairs|rounds)\b/i.test(words),
      ),
    words: 'a count of "repairs" or "rounds": write "3 attempts at repairing it"',
  },
  {
    files: /\/(?:Artifact|ArtifactBridge)\.ts$|\/ui\/page\.rs$/,
    finds: (line) =>
      !/\.class\(|\.key\(/.test(line) &&
      quoted(line).some((words) => /\b(?:this|the|a|your) pages?\b/i.test(words)),
    words: 'an artifact that is called a page: write "artifact"',
  },
];

const iconRule: LineRule = {
  finds: (line) => /sparkle|wrench/i.test(line),
  words: "a sparkle or a wrench icon",
};

const webRules: ReadonlyArray<LineRule> = [
  iconRule,
  {
    // "#577" is the number of a change.
    finds: (line) =>
      !/href|&#/.test(line) &&
      /["'`:\s(](?:#(?:[0-9a-f]{8}|[0-9a-f]{6}|(?!\d{3}\b)[0-9a-f]{3}))(?=["'`;\s),}])/i.test(line),
    words: colorWords,
  },
  {
    files: /^packages\/web\//,
    finds: (line) =>
      /\.animate\(\s*[[{]|\bstartViewTransition\b|\bbehavior: ["']smooth["']/.test(line),
    words: placeWords,
  },
];

const macRules: ReadonlyArray<LineRule> = [
  iconRule,
  { files: /\/ui\//, finds: (line) => /\b0x[0-9a-f]{6}\b/i.test(line), words: colorWords },
  {
    finds: (line) =>
      /\b(?:Spring|Anim|Easing|Transition)::|\.(?:motion|\w+_motion|motion_curve|animated_\w+|child_exit\w*|match_geometry\w*|glide|fold_glide|smooth|smooth_with|scroll_to_with\w*)\(/.test(
        line,
      ),
    words: placeWords,
  },
  {
    finds: (line) =>
      /\b(?:sans|mono)\([^,]+, [^,]+, (?:[789]\d\d|6[1-9]\d|60[1-9])\.0\)/.test(line),
    words: weightWords,
  },
  {
    finds: (line) =>
      [...line.matchAll(/\b(?:sans|mono)\(([\d.]+),/g)].some(
        ([, size = ""]) => !textSizes.has(px(size)),
      ),
    words: "a text size that is no token",
  },
  {
    finds: (line) =>
      [...line.matchAll(/\.radius\(([\d.]+)\)/g)].some(
        ([, radius = ""]) => px(radius) >= DRAWING && !radii.has(px(radius)),
      ),
    words: "a corner that is no token",
  },
  {
    finds: (line) => {
      const edge = /\.border_sides\([^\]]*\], p\.(\w+)\.c\(/.exec(line)?.[1];

      return edge !== undefined && !edges.has(edge.replaceAll("_", "-"));
    },
    words: edgeWords,
  },
  {
    // `parts.rs` has the right way. The tables and code of `prose.rs` scroll sideways.
    finds: (line) => /\.wrap(?:_anywhere)?\(\)/.test(line),
    files: /\/(?!parts\.rs$|prose\.rs$)[^/]+$/,
    words: "text that can leave its box: write `.wraps()` (ui/parts.rs)",
  },
];

const isComment = (line: string) => /^\s*(?:\/\/|\/?\*|<!--)/.test(line);

const blank = (text: string) => text.replaceAll(/[^\n]/g, " ");

/** The styles in an Astro file, with all else blank, so the lines stay right. */
const stylesIn = (text: string) => {
  let styles = "";
  let end = 0;

  for (const block of text.matchAll(/(<style[^>/]*>)([\s\S]*?)<\/style>/g)) {
    const [, open = "", css = ""] = block;
    const start = block.index + open.length;

    styles += blank(text.slice(end, start)) + css;
    end = start + css.length;
  }

  return styles;
};

const sources = (pattern: string) =>
  [...new Glob(pattern).scanSync()]
    .filter((path) => !/node_modules\/|\/dist\/|\/generated\/|\.test\./.test(path))
    .toSorted();

/** All that breaks a design rule, with its file and line. */
/** The lines of windows and menus that do not take the keyboard. A side list is part of its menu. */
const withoutFocus = (code: string) => {
  const lines = code.split("\n");

  return lines.flatMap((line, index) => {
    const isLayer = /\.attr\("(?:role", "(?:menu|dialog)|aria-modal", "true)"\)/.test(line);
    const around = lines.slice(Math.max(0, index - 4), index).join("\n");

    return isLayer && !/LayerFocus\(\)|"model-submenu/.test(around) ? [index + 1] : [];
  });
};

export const designProblems = (): ReadonlyArray<string> => {
  const problems: Array<string> = [];

  const report = (path: string, line: number, words: string) =>
    problems.push(`${path}:${line}: ${words} (DESIGN.md)`);

  const readLines = (path: string, text: string, rules: ReadonlyArray<LineRule>) => {
    const here = rules.filter((rule) => rule.files === undefined || rule.files.test(path));

    text.split("\n").forEach((full, index) => {
      if (isComment(full)) return;

      const line = full.replace(/\s\/\/ .*$/, "");

      for (const rule of here) {
        if (rule.finds(line) && !isAllowed(path, line)) report(path, index + 1, rule.words);
      }
    });
  };

  for (const path of sources("packages/{web,site,docs}/src/**/*.{css,astro}")) {
    const text = readFileSync(path, "utf8");
    const css = path.endsWith(".astro") ? stylesIn(text) : text;

    for (const declaration of declarationsOf(css)) {
      const rule = `${declaration.around.join(" ")} { ${declaration.name}: ${declaration.value} }`;

      for (const words of styleProblems(declaration, path.startsWith("packages/web/"))) {
        if (!isAllowed(path, rule)) report(path, declaration.line, words);
      }
    }
  }

  for (const path of sources("packages/{web,site,docs}/src/**/*.{ts,astro}")) {
    const text = readFileSync(path, "utf8");

    // The styles of an Astro file are read above.
    const code = path.endsWith(".astro")
      ? text.replaceAll(/<style[^>/]*>[\s\S]*?<\/style>/g, blank)
      : text;

    readLines(path, code, [...webRules, ...wordRules]);

    for (const line of path.startsWith("packages/web/") ? withoutFocus(code) : [])
      report(path, line, "a window or menu with no LayerFocus, which gives it the keyboard");
  }

  for (const path of sources("native/mac/src/**/*.rs"))
    readLines(path, readFileSync(path, "utf8"), [...macRules, ...wordRules]);

  // The owner reads the words of the server too: they are on cards and in the Inbox.
  for (const path of sources("packages/server/src/**/*.ts"))
    readLines(path, readFileSync(path, "utf8"), wordRules);

  // Rune moves and fades what two places have different, unless each frame goes through `arrive`.
  if (!readFileSync("native/mac/src/app.rs", "utf8").includes("crate::beside::arrive(s, tx);"))
    problems.push(
      "native/mac/src/app.rs does not call beside::arrive: another place would slide in",
    );

  // The owner wants no color that the product does not use yet, so a new one must be in the open.
  const design = readFileSync("DESIGN.md", "utf8").toLowerCase();

  for (const [mode, palette] of Object.entries(color)) {
    for (const [name, value] of Object.entries(palette)) {
      if (/^#\w+$/.test(value) && !design.includes(value.toLowerCase()))
        problems.push(
          `Tokens.ts has a new color, ${name} (${mode}, ${value}): use one that the product has. If the owner asked for it, add it to DESIGN.md`,
        );
    }
  }

  for (const entry of exceptions) {
    if (!used.has(entry))
      problems.push(
        `scripts/design-rules.ts: nothing needs the exception "${entry.part}" in ${entry.file} now`,
      );
  }

  return problems;
};
