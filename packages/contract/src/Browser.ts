import * as Schema from "effect/Schema";

/**
 * The workspace browser: one headless Chromium in a thread's container that the
 * agent drives with the `browser` command and the person watches, and can take
 * over, in the app. The screen reaches the app as JPEG frames.
 */

/** Who drives the browser. While the person does, agent commands are refused. */
export const BrowserController = Schema.Literals(["agent", "human"]);

export type BrowserController = typeof BrowserController.Type;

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

/** The browser server's port inside the workspace container. */
export const BROWSER_PORT = 9230;

/** The agent's instructions for the `browser` command, in both run modes. */
export const BROWSER_PROMPT = `# Browser
The workspace has a real Chromium browser that the user can watch in the app. Use it for pages that need JavaScript, clicks, forms or a sign-in, and to test web apps you build (open http://localhost:<port>). For plain reading, web fetch is faster. The first \`browser\` command in a workspace installs the browser, which takes about a minute.
Drive it with the \`browser\` shell command: \`browser open <url>\`, \`browser snapshot\`, \`browser click <n>\`, \`browser type <n> <text>\`, \`browser select <n> <option>\`, \`browser press Enter\`, \`browser scroll down\`, \`browser back\`, \`browser screenshot /tmp/page.png\` (then read the image, and show it to the user with the \`share_files\` tool), \`browser resize phone\`, \`browser console\` (errors of the page), \`browser eval <js>\`. \`browser help\` lists all. Each action prints the page as text with numbered elements; use those numbers.
When a page asks for a sign-in, a password, an MFA code, a CAPTCHA or a payment, do not guess or ask for secrets in chat: stop, and ask the user to take over the browser in the app ("Take over" in the browser panel) and to hand it back when done. While the user controls it, \`browser\` commands are refused.`;
