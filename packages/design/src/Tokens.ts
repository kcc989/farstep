/**
 * The Farstep design tokens: the one source of color, type, shape and motion
 * for every client. The web app, the desktop shell and the mobile shell all
 * render the web build, which reads these as CSS custom properties.
 *
 * Design language v2 (accepted by Casey, 2026-12-20): a `side` surface holds the
 * sidebar, lighter than the chat in dark (Casey, 2026-12-22); the sheet sits flush beside it, split by a hairline (Casey,
 * 21:13 UTC: less depth, closer to Claude). Everything is set in Figtree (Casey: no serif
 * anywhere), code in Geist Mono. Change a value here; no other file holds a color.
 *
 * The grays hold a hint of the Forest green (hue 155, OKLCH chroma .0035; Casey, 2026-12-22).
 * Color has four jobs (Casey, 2026-12-22 and 2026-12-28), and all else stays gray:
 * `primary` is the send button and the logo; `signal` and `notice` are
 * notifications and links; a `hue` is a project's icon and the owner's messages in it;
 * `comment` is a comment on a text, a diff or a page, yellow as a marker pen.
 * The count of added lines is green, as on every code host: `diffAddInk` (Casey, 2026-12-25).
 * The bars at the top are apart from what is under them by `barLine`, clearer than `line` (Casey,
 * 2026-12-25).
 */

export const color = {
  light: {
    canvas: "#F3F5F3",
    sheet: "#FFFFFF",
    sheetClear: "rgba(255,255,255,0)",
    raised: "#FFFFFF",
    sunken: "#F7FAF8",
    bubble: "#EFF1EF",
    line: "#E6E8E7",
    barLine: "#DADDDB",
    lineSoft: "#EFF1EF",
    ink: "#171716",
    prose: "#25251F",
    ink2: "#55554F",
    ink3: "#73736E",
    onInk: "#FFFFFF",
    track: "#E1E4E2",
    primary: "#2F8A57",
    onPrimary: "#FFFFFF",
    markRing: "#2F8A57",
    markBase: "#1F6941",
    signal: "#2350E6",
    notice: "#2F62D9",
    onNotice: "#FFFFFF",
    hueGray: "#66665F",
    hueViolet: "#6D4AD8",
    hueBlue: "#1F74B8",
    hueTeal: "#0F7A6B",
    hueGreen: "#3E7D24",
    hueOrange: "#B3560F",
    huePink: "#B93A7E",
    danger: "#C93A27",
    comment: "#FFF7DB",
    commentLine: "#E8CB72",
    commentInk: "#7A5600",
    commentMark: "#FFE38F",
    diffAdd: "rgba(23,23,22,.045)",
    diffAddInk: "#27774A",
    diffDel: "rgba(201,58,39,.07)",
    diffDelInk: "#9E2F20",
    codeKeyword: "#7A3E9D",
    codeString: "#3D6B3A",
    codeNumber: "#8A5A00",
    side: "#F3F5F3",
    sideHover: "#EBEDEC",
    sideSelected: "#E0E3E1",
    sideInk2: "#4F4F4A",
    sideInk3: "#6E6E69",
    sideTrack: "#D6D9D7",
    avatar: "#DEE0DE",
    scrim: "rgba(23,23,22,.32)",
    e1: "0 0 0 1px rgba(23,23,22,.07), 0 1px 3px rgba(23,23,22,.06), 0 12px 32px -12px rgba(23,23,22,.16)",
    e2: "0 0 0 1px rgba(23,23,22,.08), 0 4px 10px rgba(23,23,22,.06), 0 24px 56px -16px rgba(23,23,22,.30)",
    card: "0 0 0 1px rgba(23,23,22,.07), 0 1px 2px rgba(23,23,22,.04), 0 10px 28px -16px rgba(23,23,22,.18)",
    group: "0 0 0 1px rgba(23,23,22,.07), 0 1px 2px rgba(23,23,22,.03)",
    control: "0 0 0 1px rgba(23,23,22,.10), 0 1px 2px rgba(23,23,22,.05)",
    composer:
      "0 0 0 1px rgba(23,23,22,.10), 0 1px 2px rgba(23,23,22,.04), 0 4px 14px -6px rgba(23,23,22,.08)",
    lift: "0 0 0 1px rgba(23,23,22,.05), 0 2px 10px rgba(23,23,22,.12)",
  },
  dark: {
    canvas: "#131413",
    sheet: "#181918",
    sheetClear: "rgba(24,25,24,0)",
    raised: "#222423",
    sunken: "#121312",
    bubble: "#2A2C2A",
    line: "#292B2A",
    barLine: "#363837",
    lineSoft: "#232524",
    ink: "#EDEDEA",
    prose: "#E2E2DD",
    ink2: "#B0B0AA",
    ink3: "#86867F",
    onInk: "#171716",
    track: "#323432",
    primary: "#2F8A57",
    onPrimary: "#FFFFFF",
    markRing: "#5DB681",
    markBase: "#2F8A57",
    signal: "#7C9BFF",
    notice: "#2F62D9",
    onNotice: "#FFFFFF",
    hueGray: "#A5A59E",
    hueViolet: "#A78BFA",
    hueBlue: "#6CB2F5",
    hueTeal: "#4CC9B0",
    hueGreen: "#86CB6C",
    hueOrange: "#F2A065",
    huePink: "#EE8FBE",
    danger: "#F0705E",
    comment: "#332C14",
    commentLine: "#80681F",
    commentInk: "#EBC55C",
    commentMark: "#5C4B17",
    diffAdd: "rgba(255,255,255,.05)",
    diffAddInk: "#5DB681",
    diffDel: "rgba(240,112,94,.10)",
    diffDelInk: "#F0907F",
    codeKeyword: "#C9A3E6",
    codeString: "#A3C99B",
    codeNumber: "#DCB878",
    side: "#232524",
    sideHover: "#2D2F2D",
    sideSelected: "#393B3A",
    sideInk2: "#C4C2BB",
    sideInk3: "#A09D96",
    sideTrack: "#323432",
    avatar: "#444644",
    scrim: "rgba(0,0,0,.55)",
    e1: "inset 0 1px 0 rgba(255,255,255,.07), 0 0 0 1px rgba(255,255,255,.08), 0 8px 24px -12px rgba(0,0,0,.6)",
    e2: "inset 0 1px 0 rgba(255,255,255,.08), 0 0 0 1px rgba(255,255,255,.08), 0 18px 48px -12px rgba(0,0,0,.75)",
    card: "inset 0 1px 0 rgba(255,255,255,.06), 0 0 0 1px rgba(255,255,255,.08), 0 10px 28px -16px rgba(0,0,0,.7)",
    group: "0 0 0 1px rgba(255,255,255,.08)",
    control: "inset 0 1px 0 rgba(255,255,255,.06), 0 0 0 1px rgba(255,255,255,.12)",
    composer: "0 0 0 1px rgba(255,255,255,.10), 0 4px 14px -6px rgba(0,0,0,.45)",
    lift: "0 0 0 1px rgba(255,255,255,.05), 0 2px 10px rgba(0,0,0,.40)",
  },
} as const;

export const font = {
  sans: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  mono: '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace',
  /** Stylesheet that serves both families. */
  href: "https://fonts.googleapis.com/css2?family=Figtree:ital,wght@0,400;0,500;0,600;1,400;1,600&family=Geist+Mono:wght@400;500&display=swap",
} as const;

/**
 * The skies of a weather card, top then bottom. A weather card is a picture of
 * the sky, so it keeps these colors in light and dark, with white text.
 */
export const sky = {
  clear: ["#3F7FDB", "#2A5CB4"],
  partly: ["#4A78C6", "#30589C"],
  cloudy: ["#63748D", "#46566D"],
  fog: ["#7B8595", "#5A6370"],
  rain: ["#4B6585", "#31455E"],
  snow: ["#7289A8", "#506682"],
  storm: ["#414A66", "#282F44"],
  night: ["#222F54", "#151D36"],
} as const;

/** White text on a sky, and the pin of a map. */
export const onSky = "#FFFFFF";

/**
 * Every size of text. A new size needs a reason: a step that is only half a pixel from another
 * one makes the page look uneven, and nobody can say which of the two to use.
 */
export const type = {
  title: "26px",
  titleOverview: "28px",
  /** A figure, or the title of an empty page. */
  cardTitle: "20px",
  /** The title of a window or a panel. */
  heading: "18px",
  prose: "15.5px",
  proseLeading: "1.5",
  ui: "14px",
  uiLeading: "1.5",
  /** Buttons, tabs and small rows. */
  control: "13px",
  meta: "12.5px",
  code: "12.5px",
  /** Counts, keys and badges. */
  micro: "11px",
} as const;

export const corners = {
  small: "6px",
  control: "8px",
  /** Buttons, fields and the rows of the sidebar. */
  button: "9px",
  card: "12px",
  sheet: "14px",
  composer: "18px",
  window: "20px",
  pill: "999px",
} as const;

export const motion = {
  duration: "150ms",
  /** Hover and color changes. */
  easing: "ease",
  /** What enters, or answers a press: fast at the start. */
  easeOut: "cubic-bezier(0.23, 1, 0.32, 1)",
  /** What moves from one place to another on the page. */
  easeInOut: "cubic-bezier(0.77, 0, 0.175, 1)",
  /** Drawers and sheets, which slide in from an edge. */
  easeDrawer: "cubic-bezier(0.32, 0.72, 0, 1)",
} as const;

export const layout = {
  sidebarWidth: "264px",
  /** The bars at the top of the chat and of the panel beside it: one line goes under both. */
  barHeight: "44px",
  readingWidth: "680px",
  composerWidth: "720px",
  railWidth: "320px",
  inset: "8px",
} as const;

type Palette = (typeof color)["light"] | (typeof color)["dark"];

const vars = (palette: Palette) =>
  [
    `--canvas: ${palette.canvas};`,
    `--sheet: ${palette.sheet};`,
    `--sheet-clear: ${palette.sheetClear};`,
    `--raised: ${palette.raised};`,
    `--sunken: ${palette.sunken};`,
    `--bubble: ${palette.bubble};`,
    `--line: ${palette.line};`,
    `--bar-line: ${palette.barLine};`,
    `--line-soft: ${palette.lineSoft};`,
    `--ink: ${palette.ink};`,
    `--prose: ${palette.prose};`,
    `--ink-2: ${palette.ink2};`,
    `--ink-3: ${palette.ink3};`,
    `--on-ink: ${palette.onInk};`,
    `--track: ${palette.track};`,
    `--primary: ${palette.primary};`,
    `--on-primary: ${palette.onPrimary};`,
    `--mark-ring: ${palette.markRing};`,
    `--mark-base: ${palette.markBase};`,
    `--signal: ${palette.signal};`,
    `--notice: ${palette.notice};`,
    `--on-notice: ${palette.onNotice};`,
    `--hue-gray: ${palette.hueGray};`,
    `--hue-violet: ${palette.hueViolet};`,
    `--hue-blue: ${palette.hueBlue};`,
    `--hue-teal: ${palette.hueTeal};`,
    `--hue-green: ${palette.hueGreen};`,
    `--hue-orange: ${palette.hueOrange};`,
    `--hue-pink: ${palette.huePink};`,
    `--danger: ${palette.danger};`,
    `--comment: ${palette.comment};`,
    `--comment-line: ${palette.commentLine};`,
    `--comment-ink: ${palette.commentInk};`,
    `--comment-mark: ${palette.commentMark};`,
    `--diff-add: ${palette.diffAdd};`,
    `--diff-add-ink: ${palette.diffAddInk};`,
    `--diff-del: ${palette.diffDel};`,
    `--diff-del-ink: ${palette.diffDelInk};`,
    `--code-keyword: ${palette.codeKeyword};`,
    `--code-string: ${palette.codeString};`,
    `--code-number: ${palette.codeNumber};`,
    `--side: ${palette.side};`,
    `--side-hover: ${palette.sideHover};`,
    `--side-selected: ${palette.sideSelected};`,
    `--side-ink-2: ${palette.sideInk2};`,
    `--side-ink-3: ${palette.sideInk3};`,
    `--side-track: ${palette.sideTrack};`,
    `--avatar: ${palette.avatar};`,
    `--scrim: ${palette.scrim};`,
    `--e1: ${palette.e1};`,
    `--e2: ${palette.e2};`,
    `--shadow-card: ${palette.card};`,
    `--shadow-group: ${palette.group};`,
    `--shadow-control: ${palette.control};`,
    `--shadow-composer: ${palette.composer};`,
    `--shadow-lift: ${palette.lift};`,
  ].join(" ");

/**
 * The tokens as CSS custom properties. Light by default, dark by system
 * preference, and `data-theme` on the root element overrides both.
 */
export const cssVariables = () =>
  [
    `:root { color-scheme: light dark; ${vars(color.light)}`,
    `--font-sans: ${font.sans}; --font-mono: ${font.mono};`,
    `--text-title: ${type.title}; --text-title-overview: ${type.titleOverview}; --text-card-title: ${type.cardTitle}; --text-heading: ${type.heading};`,
    `--text-prose: ${type.prose}; --leading-prose: ${type.proseLeading}; --text-ui: ${type.ui}; --leading-ui: ${type.uiLeading};`,
    `--text-control: ${type.control}; --text-meta: ${type.meta}; --text-code: ${type.code}; --text-micro: ${type.micro};`,
    `--radius-small: ${corners.small}; --radius-control: ${corners.control}; --radius-button: ${corners.button}; --radius-card: ${corners.card};`,
    `--radius-sheet: ${corners.sheet}; --radius-composer: ${corners.composer}; --radius-window: ${corners.window}; --pill: ${corners.pill};`,
    `--duration: ${motion.duration}; --easing: ${motion.easing};`,
    `--ease-out: ${motion.easeOut}; --ease-in-out: ${motion.easeInOut}; --ease-drawer: ${motion.easeDrawer};`,
    `--sidebar-width: ${layout.sidebarWidth}; --reading-width: ${layout.readingWidth}; --composer-width: ${layout.composerWidth};`,
    `--rail-width: ${layout.railWidth}; --bar-height: ${layout.barHeight}; --inset: ${layout.inset};`,
    `${Object.entries(sky)
      .map(([name, [top, bottom]]) => `--sky-${name}-top: ${top}; --sky-${name}-bottom: ${bottom};`)
      .join(" ")} --on-sky: ${onSky}; }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark; ${vars(color.dark)} } }`,
    `:root[data-theme="light"] { color-scheme: light; ${vars(color.light)} }`,
    `:root[data-theme="dark"] { color-scheme: dark; ${vars(color.dark)} }`,
  ].join("\n");

/** Browser chrome colors (theme-color) for each mode. */
export const chrome = { light: color.light.canvas, dark: color.dark.canvas } as const;
