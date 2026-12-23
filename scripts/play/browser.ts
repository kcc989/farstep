/** A browser on a test deployment, with the few things a player can do in it. */
import { type BrowserContext, type Page, chromium } from "playwright-core";
import * as Schema from "effect/Schema";
import type { Tool } from "./model.ts";

const web = (process.env["FARSTEP_WEB_URL"] ?? "").replace(/\/$/, "");
const api = (process.env["FARSTEP_API"] ?? "").replace(/\/$/, "");
const token = process.env["FARSTEP_TOKEN"] ?? "";

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** What the player sees of a page. A longer one loses its middle: a chat's news is at its end. */
const MAX_PAGE = 16_000;
const ACTION_MS = 8000;

/** A new window loads the whole app with an empty cache, from a deployment a few minutes old. */
const OPEN_MS = 45_000;
const RELOAD_AFTER_MS = 1500;
const MAX_WAIT_S = 120;

/** GitHub's machines have Chrome. Elsewhere, name one in FARSTEP_CHROME. */
export const openBrowser = () => {
  const path = process.env["FARSTEP_CHROME"] ?? "";

  return chromium.launch(path === "" ? { channel: "chrome" } : { executablePath: path });
};

export const TOOLS: ReadonlyArray<Tool> = [
  {
    name: "click",
    description: "Click the element with this ref.",
    properties: { ref: { type: "string" } },
    required: ["ref"],
  },
  {
    name: "hover",
    description: "Point at the element with this ref, to see what shows only then.",
    properties: { ref: { type: "string" } },
    required: ["ref"],
  },
  {
    name: "fill",
    description: "Put this text in the field with this ref, in place of what it holds.",
    properties: { ref: { type: "string" }, text: { type: "string" } },
    required: ["ref", "text"],
  },
  {
    name: "choose",
    description: "Choose the option with this label in the native select (combobox) with this ref.",
    properties: { ref: { type: "string" }, text: { type: "string" } },
    required: ["ref", "text"],
  },
  {
    name: "press",
    description: "Press a key, such as Enter, Escape, Tab or Control+a.",
    properties: { key: { type: "string" } },
    required: ["key"],
  },
  {
    name: "go",
    description:
      'Open a path of the app, such as "/projects". Also "back", "forward" and "reload".',
    properties: { to: { type: "string" } },
    required: ["to"],
  },
  {
    name: "wait",
    description: `Wait for a number of seconds (at most ${MAX_WAIT_S}). With text, only until the page shows that text.`,
    properties: { seconds: { type: "number" }, text: { type: "string" } },
    required: ["seconds"],
  },
  {
    name: "window",
    description: 'Make the window the size of a "phone" or a "desktop".',
    properties: { size: { type: "string", enum: ["phone", "desktop"] } },
    required: ["size"],
  },
  {
    name: "look",
    description:
      "Get a picture of the window. Use it when the look matters, or when the text of the page does not make sense.",
    properties: {},
    required: [],
  },
];

const Input = Schema.Struct({
  ref: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  to: Schema.optional(Schema.String),
  size: Schema.optional(Schema.String),
  seconds: Schema.optional(Schema.Number),
});

const inputOf = Schema.decodeUnknownSync(Input);

/** One signed-in window of its own, and what went wrong in it. */
export class Window {
  /** Errors that need no opinion: uncaught ones in the page, and answers of the server with 5xx. */
  readonly errors: Array<string> = [];
  private readonly context: BrowserContext;
  private page: Page;

  private constructor(context: BrowserContext, page: Page) {
    this.context = context;
    this.page = page;
    this.listen(page);

    // A link that opens a new tab moves the player to it.
    context.on("page", (opened) => {
      this.page = opened;
      this.listen(opened);
    });
  }

  static async open(browser: Awaited<ReturnType<typeof openBrowser>>) {
    const context = await browser.newContext({
      viewport: DESKTOP,
      permissions: ["clipboard-read", "clipboard-write"],
      storageState: {
        cookies: [],
        origins: [{ origin: web, localStorage: [{ name: "farstep.token", value: token }] }],
      },
    });

    context.setDefaultTimeout(ACTION_MS);
    context.setDefaultNavigationTimeout(OPEN_MS);

    const window = new Window(context, await context.newPage());

    await window.go("/");

    return window;
  }

  private listen(page: Page) {
    page.on("pageerror", (error) => this.errors.push(`Error in the page: ${error.message}`));
    page.on("dialog", (dialog) => void dialog.accept());

    page.on("response", (response) => {
      const url = response.url();

      if (response.status() >= 500 && (url.startsWith(web) || url.startsWith(api)))
        this.errors.push(
          `${response.request().method()} ${new URL(url).pathname} answered ${response.status()}`,
        );
    });
  }

  private async go(to: string) {
    if (to === "back") return void (await this.page.goBack());

    if (to === "forward") return void (await this.page.goForward());

    if (to === "reload") {
      // A person sees a click take effect first. At this speed the reload cuts its request off.
      await this.page.waitForTimeout(RELOAD_AFTER_MS);

      return void (await this.page.reload());
    }

    // Only this app: its owner token is in the window.
    const url = new URL(to, `${web}/`);

    if (url.origin !== web) throw new Error("Only pages of the app can be opened.");

    await this.page.goto(url.href);
  }

  private at(ref: string | undefined) {
    if (ref === undefined) throw new Error("Give the ref of the element.");

    return this.page.locator(`aria-ref=${ref.replace(/^\[?(?:ref=)?|\]$/g, "")}`);
  }

  /** Do one thing. Gives words for the player: a refusal of the page is news, not an end. */
  async act(name: string, json: string) {
    try {
      const input = inputOf(JSON.parse(json === "" ? "{}" : json));

      switch (name) {
        case "click":
          await this.at(input.ref).click();
          break;
        case "hover":
          await this.at(input.ref).hover();
          break;
        case "fill":
          await this.at(input.ref).fill(input.text ?? "");
          break;
        case "choose":
          await this.at(input.ref).selectOption({ label: input.text ?? "" });
          break;
        case "press":
          await this.page.keyboard.press(input.key ?? "Enter");
          break;
        case "go":
          await this.go(input.to ?? "/");
          break;
        case "window":
          await this.page.setViewportSize(input.size === "phone" ? PHONE : DESKTOP);
          break;
        case "wait":
          return await this.wait(Math.min(input.seconds ?? 5, MAX_WAIT_S) * 1000, input.text ?? "");
        case "look":
          return "The picture is below.";
        default:
          return `There is no tool "${name}".`;
      }

      await this.page.waitForTimeout(700);

      return "Done.";
    } catch (error) {
      return `That did not work: ${String(error).split("\n").slice(0, 6).join(" ").slice(0, 600)}`;
    }
  }

  private async wait(ms: number, text: string) {
    if (text === "") {
      await this.page.waitForTimeout(ms);

      return "Waited.";
    }

    const shown = await this.page
      .getByText(text)
      .first()
      .waitFor({ timeout: ms })
      .then(
        () => true,
        () => false,
      );

    return shown
      ? `The page shows "${text}".`
      : `After ${ms / 1000} s the page still does not show "${text}".`;
  }

  /** The page in words, with a ref for each element. */
  async read() {
    const tree = await this.page
      .ariaSnapshot({ mode: "ai", timeout: ACTION_MS })
      .catch((error: Error) => `The page cannot be read: ${error.message}`);

    const half = MAX_PAGE / 2;

    const text =
      tree.length <= MAX_PAGE
        ? tree
        : `${tree.slice(0, half)}\n… (the middle is left out) …\n${tree.slice(-half)}`;

    return `Address: ${this.page.url().replace(web, "")}\n${text}`;
  }

  picture() {
    return this.page.screenshot({ type: "jpeg", quality: 70, timeout: ACTION_MS });
  }

  isClosed() {
    return this.page.isClosed();
  }

  close() {
    return this.context.close();
  }
}
