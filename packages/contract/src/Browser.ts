import * as Schema from "effect/Schema";
import type { SentComments } from "./Thread.ts";

/**
 * The workspace browser: one headless Chromium in a thread's container that the
 * agent drives with the `browser` command and the person watches, and can take
 * over, in the app. The screen reaches the app as JPEG frames.
 */

/** Who drives the browser. While the person does, agent commands are refused. */
export const BrowserController = Schema.Literals(["agent", "human"]);

export type BrowserController = typeof BrowserController.Type;

/* ---------- Comments on parts of the page ---------- */

/**
 * A point of the page, in page pixels. To look there changes nothing in the page, so it works while
 * the agent drives. `keep` writes what the agent needs to know of the element, for a comment.
 */
export const BrowserPoint = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  keep: Schema.Boolean,
});

export type BrowserPoint = typeof BrowserPoint.Type;

/** One element of the page on show, as a comment names it. Its words come from the page. */
export const BrowserElement = Schema.Struct({
  /** The file in the workspace with its HTML and look, for the agent. Empty: only pointed at. */
  id: Schema.String,
  url: Schema.String,
  /** What it is and says: `button "Save"`. */
  label: Schema.String,
  /** A CSS selector that finds it. */
  selector: Schema.String,
  /** Its component and file, when the page's framework tells them in development. */
  source: Schema.NullOr(Schema.String),
  /** Its box on the screen, in page pixels. */
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  /** The size of the page then: an agent can show it as on a phone. */
  pageWidth: Schema.Number,
  pageHeight: Schema.Number,
});

export type BrowserElement = typeof BrowserElement.Type;

export const BrowserState = Schema.Struct({
  /** False when the workspace is not running or the agent has not opened the browser. */
  running: Schema.Boolean,
  controller: BrowserController,
  url: Schema.String,
  title: Schema.String,
  /** The page size in CSS pixels; frames have this size. */
  width: Schema.Number,
  height: Schema.Number,
  /** Why the browser is not running, for the panel; empty when it runs. */
  reason: Schema.String,
  /** What is at the point that the app asked about; null: nothing. Missing: it did not ask. */
  element: Schema.optional(Schema.NullOr(BrowserElement)),
});

export type BrowserState = typeof BrowserState.Type;

/** One screen picture, newer than the `after` the app asked for. */
export const BrowserFrame = Schema.Struct({
  seq: Schema.Number,
  /** A JPEG, base64. */
  jpeg: Schema.String,
  url: Schema.String,
  title: Schema.String,
  controller: BrowserController,
});

export type BrowserFrame = typeof BrowserFrame.Type;

/**
 * The person's input while they control the browser. Mouse and wheel positions
 * are in page pixels (0..width, 0..height). Typed characters go as text,
 * and other keys as a named key press.
 */
export const MouseInput = Schema.TaggedStruct("mouse", {
  type: Schema.Literals(["mousePressed", "mouseReleased", "mouseMoved"]),
  x: Schema.Number,
  y: Schema.Number,
  button: Schema.Literals(["left", "middle", "right", "none"]),
  clickCount: Schema.Number,
  modifiers: Schema.Number,
});

export const WheelInput = Schema.TaggedStruct("wheel", {
  x: Schema.Number,
  y: Schema.Number,
  dx: Schema.Number,
  dy: Schema.Number,
});

/** One named key: Enter, Tab, Escape, Backspace, Delete, arrows, Home, End, PageUp, PageDown. */
export const PressInput = Schema.TaggedStruct("press", { key: Schema.String });

export const TextInput = Schema.TaggedStruct("text", { text: Schema.String });

export const NavigateInput = Schema.TaggedStruct("navigate", { url: Schema.String });

export const HistoryInput = Schema.TaggedStruct("history", {
  action: Schema.Literals(["back", "forward", "reload"]),
});

export const BrowserInput = Schema.Union([
  MouseInput,
  WheelInput,
  PressInput,
  TextInput,
  NavigateInput,
  HistoryInput,
]);

export type BrowserInput = typeof BrowserInput.Type;

export const BrowserComment = Schema.Struct({ element: BrowserElement, text: Schema.String });

export type BrowserComment = typeof BrowserComment.Type;

export const MAX_BROWSER_COMMENTS = 30;
export const MAX_BROWSER_COMMENT = 4000;

/** Where the browser server writes what it knows of each element (browserd.mjs). */
const ELEMENTS = "/tmp/farstep-comments";

/** Whether an element's file can have this name. */
export const isElementId = (id: string) => /^[a-z0-9]{1,40}$/.test(id);

const oneLine = (text: string, limit: number) => text.replace(/\s+/g, " ").trim().slice(0, limit);

const placeOf = ({ label, url }: BrowserElement) => `${oneLine(label, 80)} on ${oneLine(url, 300)}`;

/**
 * The comments as the message that the agent reads and the thread shows. A person's message can
 * permit things, so it has few words of the page: its HTML is in the file that it names.
 */
export const browserMessage = (comments: ReadonlyArray<BrowserComment>): string =>
  [
    `Comments on the running app: ${comments.length === 1 ? "1 comment" : `${comments.length} comments`}`,
    ...comments.map(({ element, text }, index) =>
      [
        `${index + 1}. ${placeOf(element)}`,
        ...text
          .trim()
          .split("\n")
          .map((line) => `   ${line}`),
        `   Element: ${oneLine(element.selector, 300)}`,
        ...(element.source === null ? [] : [`   Code: ${oneLine(element.source, 200)}`]),
        `   Details: ${ELEMENTS}/${element.id}.md`,
      ].join("\n"),
    ),
    "Address each comment, check the result in the browser, then say what you changed for each one.",
  ].join("\n\n");

/** The same comments for the cards in the chat. */
export const sentFromApp = (comments: ReadonlyArray<BrowserComment>): SentComments => ({
  on: "app",
  note: "",
  items: comments.map(({ element, text }) => ({
    place: placeOf(element),
    quote: "",
    text: text.trim(),
  })),
});

/** The browser server's port inside the workspace container. */
export const BROWSER_PORT = 9230;

/** The agent's instructions for the `browser` command, in both run modes. */
export const BROWSER_PROMPT = `# Browser
The workspace has a real Chromium browser that the user can watch in the app. Use it for pages that need JavaScript, clicks, forms or a sign-in, and to test web apps you build (open http://localhost:<port>). For plain reading, web fetch is faster. The first \`browser\` command in a workspace installs the browser, which takes about a minute.
Drive it with the \`browser\` shell command: \`browser open <url>\`, \`browser snapshot\`, \`browser click <n>\`, \`browser type <n> <text>\`, \`browser select <n> <option>\`, \`browser press Enter\`, \`browser scroll down\`, \`browser back\`, \`browser screenshot /tmp/page.png\` (then read the image, and show it to the user with the \`share_files\` tool), \`browser resize phone\`, \`browser console\` (errors of the page), \`browser eval <js>\`. \`browser help\` lists all. Each action prints the page as text with numbered elements; use those numbers.
When a page asks for a sign-in, a password, an MFA code, a CAPTCHA or a payment, do not guess or ask for secrets in chat: stop, and ask the user to take over the browser in the app ("Take over" in the browser panel) and to hand it back when done. While the user controls it, \`browser\` commands are refused.`;
