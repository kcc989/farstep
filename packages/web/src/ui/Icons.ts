import type { ThreadState } from "@farstep/contract/Thread";
import type { Html } from "effect/ui/html";

/** A circle as path data, so every icon is a list of paths. */
const ring = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;

/** A rounded square as path data. */
const tile = (x: number, y: number, size: number, r: number) =>
  `M${x + r} ${y}h${size - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${size - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(size - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(size - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

/** Line icons on a 24px grid, stroked with the current color. The native Mac app is generated from this. */
export const iconPaths = {
  pen: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"],
  globe: [
    ring(12, 12, 9),
    "M3 12h18",
    "M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z",
  ],
  reload: ["M20 12a8 8 0 1 1-2.3-5.7", "M20 4v5h-5"],
  search: [ring(11, 11, 7), "m20 20-3.5-3.5"],
  overview: [tile(3, 3, 7, 1.5), tile(14, 3, 7, 1.5), tile(3, 14, 7, 1.5), tile(14, 14, 7, 1.5)],
  /** A triangle, a square and a circle: the Projects page. */
  projects: ["M12 3.2 16.6 10.500H7.4z", tile(3.5, 14, 7, 2), ring(17, 17.5, 3.6)],
  /** A speech bubble with lines of text: the Threads tab. */
  threads: [
    "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
    "M8 8.7h8M8 12.3h5",
  ],
  chat: ["M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 4V7a2 2 0 0 1 1-2z"],
  /** A ring with its right half full: a thread waits on the person. */
  waiting: [ring(12, 12, 9), "M12 8.2a3.8 3.8 0 0 1 0 7.6z", "M13.5 10.5v3"],
  /** A ring of dots: a thread at rest. */
  idle: ["M12 3.5h.01M18 6h.01M20.5 12h.01M18 18h.01M12 20.5h.01M6 18h.01M3.5 12h.01M6 6h.01"],
  bell: ["M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9", "M10.3 21a1.9 1.9 0 0 0 3.4 0"],
  sliders: ["M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"],
  /** Two sliders: the General page of Settings. */
  tuning: ["M4 7h9M17 7h3M4 17h3M11 17h9", ring(15, 7, 2), ring(9, 17, 2)],
  /** A stack: models. Never a sparkle. */
  layers: [
    "M12 4l8.5 4.5L12 13 3.5 8.5z",
    "M3.5 12.5 12 17l8.500-4.500",
    "M3.5 16.2 12 20.700l8.500-4.500",
  ],
  /** Three blocks and a ring: the Tools page of Settings. */
  blocks: [
    "M5.5 4h3a1.500 1.500 0 0 1 1.500 1.500v3a1.500 1.500 0 0 1-1.500 1.500h-3a1.500 1.500 0 0 1-1.500-1.500v-3a1.500 1.500 0 0 1 1.500-1.500z",
    "M5.5 14h3a1.500 1.500 0 0 1 1.500 1.500v3a1.500 1.500 0 0 1-1.500 1.500h-3a1.500 1.500 0 0 1-1.500-1.500v-3a1.500 1.500 0 0 1 1.500-1.500z",
    "M15.5 14h3a1.500 1.500 0 0 1 1.500 1.500v3a1.500 1.500 0 0 1-1.500 1.500h-3a1.500 1.500 0 0 1-1.500-1.500v-3a1.500 1.500 0 0 1 1.500-1.500z",
    ring(17, 7, 3.3),
  ],
  laptop: ["M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1z", "M2 19.5h20"],
  gear: [
    ring(12, 12, 3),
    "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-2.8 1.2V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.9l.1-.1A1.7 1.7 0 0 0 3.1 14H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1A2 2 0 1 1 7 4.2l.1.1A1.7 1.7 0 0 0 10 3.1V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1A2 2 0 1 1 19.8 7l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.1a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  ],
  person: [ring(12, 8, 4), "M4 21a8 8 0 0 1 16 0"],
  people: [
    ring(9, 8, 3.6),
    "M2.500 20a6.500 6.500 0 0 1 13 0",
    "M15.500 4.700a3.600 3.600 0 0 1 0 6.600",
    "M18 14.300a6.500 6.500 0 0 1 3.500 5.700",
  ],
  device: [
    "M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z",
    "M8 20h8M12 16v4",
  ],
  logOut: ["M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4", "M9 12h11M16 8l4 4-4 4"],
  back: ["m15 18-6-6 6-6"],
  forward: ["m9 6 6 6-6 6"],
  chevronDown: ["m6 9 6 6 6-6"],
  chevronUp: ["m6 15 6-6 6 6"],
  chevronRight: ["m9 6 6 6-6 6"],
  info: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", "M12 11v5", "M12 7.8v.01"],
  updown: ["m7 15 5 5 5-5M7 9l5-5 5 5"],
  panel: ["M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z", "M9 4v16"],
  panelRight: [
    "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z",
    "M15 4v16",
  ],
  columns: ["M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z", "M12 4v16"],
  more: [],
  plus: ["M12 5v14M5 12h14"],
  arrowDown: ["M12 5v14M5 12l7 7 7-7"],
  arrowUp: ["M12 19V5M5 12l7-7 7 7"],
  mic: ["M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z", "M5 11a7 7 0 0 0 14 0", "M12 18v3"],
  /** Two arrows, there and back: messages between projects. */
  swap: ["M4 8h16M16 4l4 4-4 4", "M20 16H4M8 12l-4 4 4 4"],
  arrowRight: ["M5 12h11M12 6l6 6-6 6"],
  check: ["m5 12 5 5 9-10"],
  ready: [ring(12, 12, 9), "m8 12 3 3 5-6"],
  failed: [ring(12, 12, 9), "M12 7v6M12 16.5v.5"],
  merge: [ring(6, 6, 2.5), ring(6, 18, 2.5), ring(18, 12, 2.5), "M6 8.5v7M8.5 6c5 0 7 2 7 3.5"],
  pullRequest: [
    ring(6, 6, 2.5),
    ring(6, 18, 2.5),
    ring(18, 18, 2.5),
    "M6 8.5v7M18 15.5V10a3 3 0 0 0-3-3h-4",
  ],
  report: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M14 3v6h6M8 13h8M8 17h5"],
  file: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M14 3v6h6"],
  folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  /* Icons an owner can give a project (`ProjectIcon`), with folder, globe, book and star. */
  terminal: [tile(3, 3, 18, 3), "m7.5 9 3 3-3 3M13 15h3.5"],
  keyboard: [
    "M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
    "M7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8",
  ],
  database: [
    "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z",
    "M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6",
    "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  ],
  chart: ["M4 20h16", "M7 16v-4M12 16V5M17 16V9"],
  briefcase: [
    "M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z",
    "M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18",
  ],
  cart: [ring(9.5, 19.5, 1.2), ring(17, 19.5, 1.2), "M3 4h2.5l2.2 11h10l2-8H6.2"],
  home: ["M4 11l8-7 8 7v8a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z", "M10 20.5V14h4v6.5"],
  heart: [
    "M12 20s-8-4.8-8-10.6A4.4 4.4 0 0 1 8.4 5c1.5 0 2.8.8 3.6 2 .8-1.2 2.1-2 3.6-2A4.4 4.4 0 0 1 20 9.4C20 15.2 12 20 12 20z",
  ],
  flask: ["M9 3h6M10 3v6.5L4.8 18a2 2 0 0 0 1.7 3h11a2 2 0 0 0 1.7-3L14 9.5V3", "M7.5 15h9"],
  rocket: [
    "M12 3c3 2 4.5 5 4.5 8.5L15 16H9l-1.5-4.5C7.5 8 9 5 12 3z",
    "M7.7 11.5 5 14.500v3.500l4-2M16.3 11.5 19 14.500v3.500l-4-2M12 18.500V21",
    ring(12, 9.5, 1.3),
  ],
  camera: [
    "M5 7h2.500L9 4.500h6L16.5 7H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z",
    ring(12, 13, 3.5),
  ],
  music: [ring(6.5, 17.5, 2.5), ring(17.5, 15.5, 2.5), "M9 17.500V6l11-2v11.5"],
  star: ["M12 3.5l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"],
  pin: ["M9 4h6l-1 6 3 3v1H7v-1l3-3z", "M12 14v6"],
  download: ["M12 4v11M7 10l5 5 5-5", "M5 20h14"],
  eye: ["M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z", ring(12, 12, 2.8)],
  eyeOff: [
    "M9.8 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.7 3.5",
    "M6.2 7.5A16.5 16.5 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9 9 0 0 0 4.5-1.2",
    "M10 10.1a2.8 2.8 0 0 0 3.9 3.9",
    "M4 4l16 16",
  ],
  trash: ["M4 7h16M9 7V4h6v3", "M6 7l1 13h10l1-13"],
  grip: [
    ring(9, 6, 0.6),
    ring(15, 6, 0.6),
    ring(9, 12, 0.6),
    ring(15, 12, 0.6),
    ring(9, 18, 0.6),
    ring(15, 18, 0.6),
  ],
  sort: ["M4 7h16M7 12h10M10 17h4"],
  book: ["M5 4h11a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z", "M5 18a2 2 0 0 1 2-2h11"],
  lock: [
    "M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z",
    "M8 11V8a4 4 0 0 1 8 0v3",
  ],
  close: ["M6 6l12 12M18 6 6 18"],
  fork: [
    ring(6, 5, 2),
    ring(18, 5, 2),
    ring(12, 19, 2),
    "M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5",
  ],
  rewind: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v5h5"],
  share: ["M12 15V3M7 8l5-5 5 5", "M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"],
  menu: ["M4 7h16M4 12h16M4 17h10"],
  /** A tray: what needs the person. */
  inbox: [
    "M4 13.5 6.4 6a2 2 0 0 1 1.9-1.4h7.4a2 2 0 0 1 1.9 1.4L20 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z",
    "M4 13.5h4.5l1.2 2.5h4.6l1.2-2.5H20",
  ],
  key: [ring(8, 15, 4), "m11 12 9-9M17 6l3 3"],
  clock: [ring(12, 12, 9), "M12 7v5l3 2"],
  /** Work that starts by itself. */
  bolt: ["M13 3 5 14h6l-1 7 8-11h-6z"],
  smile: [ring(12, 12, 9), "M8.5 14.5a4.5 4.5 0 0 0 7 0", "M9 9.5v.5M15 9.5v.5"],
  reply: ["m9 14-5-5 5-5", "M4 9h10a6 6 0 0 1 6 6v4"],
  copy: [tile(9, 9, 12, 2), "M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"],
  /** A round speech bubble: the mark of a thread in the project chat. */
  thread: ["M12 3a9 9 0 0 1 0 18 9 9 0 0 1-4.3-1.1L3 21l1.1-4.7A9 9 0 0 1 12 3z"],
  artifact: [tile(3, 4, 18, 2.5), "M9.5 9.5 7 12l2.5 2.5M14.5 9.5 17 12l-2.5 2.5"],
  external: ["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"],
  expand: ["M14 4h6v6M20 4l-7 7", "M10 20H4v-6M4 20l7-7"],
  shrink: ["M20 10h-6V4M14 10l7-7", "M4 14h6v6M10 14l-7 7"],
  filter: ["M4 7h16M7 12h10M10 17h4"],
  plug: ["M9 3v5M15 3v5", "M6 8h12v3a6 6 0 0 1-12 0z", "M12 17v4"],
  /* The bar of a document. */
  italic: ["M10 4h8M6 20h8M15 4 9 20"],
  strike: [
    "M4 12h16",
    "M16.5 7.5C16 5.5 14.2 4.5 12 4.5c-2.6 0-4.5 1.3-4.5 3.5 0 1.5.9 2.7 2.8 3.5",
    "M7.5 16.5c.5 2 2.3 3 4.5 3 2.6 0 4.5-1.3 4.5-3.5 0-.7-.2-1.3-.5-1.8",
  ],
  bulletList: ["M9 6h12M9 12h12M9 18h12", "M4 6h.01M4 12h.01M4 18h.01"],
  numberList: [
    "M10 6h11M10 12h11M10 18h11",
    "M3.5 5 5 4v5M3.5 9h3",
    "M3.5 15.500a1.6 1.6 0 1 1 2.8 1L3.500 20h3.2",
  ],
  taskList: [tile(3, 4, 6, 1.5), "m3.500 17.500 1.8 1.8 3.5-3.8", "M13 7h8M13 17h8"],
  quote: ["M4 6v12", "M9 7h11M9 12h11M9 17h7"],
  codeBlock: [tile(3, 3, 18, 3), "m10 9-3 3 3 3M14 9l3 3-3 3"],
  inlineCode: ["m8 7-5 5 5 5M16 7l5 5-5 5"],
  table: [tile(3, 3, 18, 2.5), "M3 9.500h18M3 15.500h18M12 9.500V21"],
  link: [
    "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1",
    "M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  ],
  /* Weather and map marks for cards. */
  sun: [
    ring(12, 12, 4),
    "M12 2.5v2M12 19.5v2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M2.5 12h2M19.5 12h2M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4",
  ],
  moon: ["M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"],
  cloud: ["M7 18a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5z"],
  cloudSun: [
    "M8 4.5V3M3.8 6.3l1 1M2 11h1.5M12.2 6.3l-1 1",
    "M5.2 12.4a3.6 3.6 0 0 1 5.7-4",
    "M9 20a3.5 3.5 0 0 1-.4-7 5 5 0 0 1 9.7 1.2A3 3 0 0 1 18 20z",
  ],
  cloudRain: [
    "M7 15a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 6.5a4.3 4.3 0 0 1-.5 8.5z",
    "M8 18.5l-1 2.5M12 18.5l-1 2.5M16 18.5l-1 2.5",
  ],
  cloudSnow: [
    "M7 15a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 6.5a4.3 4.3 0 0 1-.5 8.5z",
    "M8 19h.01M12 21h.01M16 19h.01",
  ],
  cloudBolt: [
    "M7 15a4 4 0 0 1-.6-7.96A6 6 0 0 1 18 6.5a4.3 4.3 0 0 1-.5 8.5z",
    "m12.5 13.5-2.5 3.5h3.5l-2 3.5",
  ],
  fog: ["M5 8h14M3 12h18M5 16h14"],
  drop: ["M12 3.5c3 3.6 5.5 6.6 5.5 10a5.5 5.5 0 0 1-11 0c0-3.4 2.5-6.4 5.5-10z"],
  mapPin: ["M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z", ring(12, 9.5, 2.5)],
} as const;

/**
 * The Farstep mark on the 24px grid: a ring that runs down three steps, and the base below them, with
 * an open groove between the two. In the app it stands alone, with no tile behind it.
 * `public/icon.svg`, `public/favicon.svg` and `public/favicon-waiting.svg` hold the same mark drawn for other sizes. The mark
 * before it, and how to go back to it, is in `packages/shell/icon/steps`.
 */
export const markPaths = {
  ring: "M4.19 18.25A10 10 0 1 1 21.61 9.25H17.25V12.25H13.25V15.25H9.25V18.25ZM5.61 17H8V14H12V11H16V8H18.59A0.35 0.35 0 0 0 18.89 7.46A8.25 8.25 0 0 0 5.33 16.86A0.35 0.35 0 0 0 5.61 17Z",
  base: "M4.71 18.85H9.85V15.85H13.85V12.85H17.85V9.85H21.77A10 10 0 0 1 4.71 18.85Z",
};

export const mark = <Msg>(h: Html.H<Msg>, size = 24) =>
  h.svg
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs({ d: markPaths.ring, fill: "var(--mark-ring)" }),
      h.path.attrs({ d: markPaths.base, fill: "var(--mark-base)" }),
    );

/** The part of the mark's grid that the scene fills. */
export const SCENE = { x: -3, y: 1, width: 30, height: 24 };

/**
 * The picture of a place with nothing to do: the mark as a hill, with a sky in its ring and trees on
 * its steps. Each part has one color, and the ring and the base are those of the mark.
 */
export const scenePaths = {
  sky: "M5.61 17H8V14H12V11H16V8H18.59A0.35 0.35 0 0 0 18.89 7.46A8.25 8.25 0 0 0 5.33 16.86A0.35 0.35 0 0 0 5.61 17Z",
  far: "M6.7 9.2a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0 -3.8 0ZM-1.4 8.8a1 1 0 0 1 -0.1 -2a1.5 1.5 0 0 1 2.75 -0.5a1.25 1.25 0 0 1 0.75 2.5ZM22.6 17.2a1 1 0 0 1 -0.1 -2a1.5 1.5 0 0 1 2.75 -0.5a1.25 1.25 0 0 1 0.75 2.5ZM5 24H19a.2 .2 0 0 1 0 .4H5a.2 .2 0 0 1 0-.4Z",
  ring: markPaths.ring,
  base: `${markPaths.base}M13.56 11V9.54H13.84V11ZM12.75 8.4a0.95 1.19 0 1 0 1.9 0a0.95 1.19 0 1 0 -1.9 0ZM10.06 14V13.12H10.34V14ZM9.5 12.3a0.7 0.88 0 1 0 1.4 0a0.7 0.88 0 1 0 -1.4 0Z`,
};

export const scene = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("scene")
    .attrs({
      width: "180",
      height: "144",
      viewBox: `${SCENE.x} ${SCENE.y} ${SCENE.width} ${SCENE.height}`,
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs({ d: scenePaths.sky, fill: "var(--bubble)" }),
      h.path.attrs({ d: scenePaths.far, fill: "var(--track)" }),
      h.path.attrs({ d: scenePaths.ring, fill: "var(--mark-ring)" }),
      h.path.attrs({ d: scenePaths.base, fill: "var(--mark-base)" }),
    );

export type IconName = keyof typeof iconPaths;

export const icon = <Msg>(h: Html.H<Msg>, name: IconName, size = 17, strokeWidth = 1.8) =>
  h.svg
    .class("icon", `icon-${name}`)
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: name === "more" ? "currentColor" : "none",
      stroke: "currentColor",
      "stroke-width": String(strokeWidth),
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      name === "more"
        ? [ring(5, 12, 0.8), ring(12, 12, 0.8), ring(19, 12, 0.8)].map((d) =>
            h.path.attrs({ d, "stroke-width": "1.6" }),
          )
        : iconPaths[name].map((d) => h.path.attr("d", d)),
    );

/** Three dots that swell in turn: an agent works, in its own chat. Lists show the spinner. */
export const workingDots = <Msg>(h: Html.H<Msg>) =>
  h.span.class("working-dots").attr("aria-hidden", "true").children(h.span, h.span, h.span);

/** The spinner ring for a short wait, and for a thread that works in a list: a track and a quarter arc that turns. */
export const spinner = <Msg>(h: Html.H<Msg>, size = 15) =>
  h.svg
    .class("icon spinner")
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: "none",
      "stroke-width": "2.6",
      "aria-hidden": "true",
    })
    .children(
      h.path.attrs({ d: ring(12, 12, 8), stroke: "var(--track)" }),
      h.path.attrs({ d: "M12 4a8 8 0 0 1 8 8", stroke: "currentColor", "stroke-linecap": "round" }),
    );

/** The icon of each state. Working has none: it shows the spinner. */
const glyphOf: Record<ThreadState, IconName | null> = {
  WaitingOnYou: "waiting",
  ReadyForReview: "ready",
  Working: null,
  Landing: "merge",
  Idle: "idle",
  Resolved: "check",
};

/**
 * The state glyph used in every view, each with a shape of its own: waiting is an amber ring that
 * is half full, a needed sign-in a red alert, ready an outline check, working a spinner, landing a
 * merge mark, idle a ring of dots.
 */
export const stateGlyph = <Msg>(h: Html.H<Msg>, state: ThreadState, signIn = false) => {
  if (signIn) return h.span.class("glyph glyph-failed").children(icon(h, "failed", 15, 2.2));

  const glyph = glyphOf[state];

  return h.span
    .class("glyph", `glyph-${state}`)
    .children(glyph === null ? spinner(h, 16) : icon(h, glyph, 16, state === "Idle" ? 2.4 : 2));
};
