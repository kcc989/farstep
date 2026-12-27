import { usesArtifactStyle, withArtifactStyle } from "@farstep/design/Artifact";

/*
 * An artifact's page as its sandboxed frame loads it. This file needs nothing but
 * strings: the Mac app runs the same code in the page around its frame
 * (scripts/native-gen.ts puts it there).
 */

/** How a page asks the app for something and gets the answer: `ask`, and `listeners` for news. */
const ASK = `  const host = window.parent;
  const waiting = new Map();
  const listeners = new Set();
  let next = 1;
  const ask = (op, params) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    host.postMessage({ farstep: 1, id, op, params: JSON.parse(JSON.stringify(params)) }, "*");
  });
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== host || !message || message.farstep !== 1) return;
    if (message.event === "data") return listeners.forEach((listener) => listener());
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.ok) return entry.resolve(message.value);
    const error = new Error(message.message || "The request failed.");
    error.code = message.code || "failed";
    entry.reject(error);
  });`;

/**
 * The page's side of the bridge to the app: `window.farstep`, set before any
 * page code runs. The frame has an opaque origin and no network, so each call
 * is a message to the app, which knows which artifact the frame shows and
 * asks the server with the owner's session. The page never names its own
 * artifact and never holds a token.
 */
export const ARTIFACT_BRIDGE = `(() => {
${ASK}
  const jsonOf = (value) => {
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError("The value cannot be saved as JSON.");
    return json;
  };
  const data = Object.freeze({
    get: (key) => ask("data.get", { key }),
    set: async (key, value) => ask("data.set", { key, json: jsonOf(value) }),
    delete: (key) => ask("data.delete", { key }),
    list: (options) => ask("data.list", options || {}),
    onChange: (listener) => {
      const own = () => listener();
      listeners.add(own);
      return () => listeners.delete(own);
    },
  });
  const tools = Object.freeze({
    list: () => ask("tools.list", {}),
    call: async (server, tool, args) =>
      ask("tools.call", { server, tool, argsJson: jsonOf(args || {}) }),
  });
  const project = Object.freeze({
    get: () => ask("project.get", {}),
    send: async (text) => ask("project.send", { text: String(text) }),
  });
  Object.defineProperty(window, "farstep", { value: Object.freeze({ data, project, tools }) });
})();`;

/** The most faults one page reports, and the most characters of each. */
const FAULT_LIMIT = 8;

const FAULT_CHARS = 300;

/**
 * Tells the app when the page's code fails, ahead of any page code. The text is the page's
 * own: show it, never trust it. `before` is how many lines stand before the page's first one.
 */
const faultReport = (before: number) => `(() => {
  const seen = new Set();
  const tell = (kind, text) => {
    text = String(text).slice(0, ${FAULT_CHARS});
    if (seen.size === ${FAULT_LIMIT} || seen.has(text) || text.startsWith("ResizeObserver")) return;
    seen.add(text);
    window.parent.postMessage({ farstep: 1, fault: { kind, text } }, "*");
  };
  window.addEventListener("error", (event) => {
    const from = event.target;
    if (from && from !== window) return tell("load", "Could not load " + (from.src || from.href || from.tagName));
    const line = event.lineno - ${before};
    tell("script", event.message + (line > 0 && !/^https?:/.test(event.filename) ? " (line " + line + ")" : ""));
  }, true);
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    if (reason && reason.code === "denied") return;
    tell("script", "Unhandled rejection: " + ((reason && reason.message) || reason));
  });
  window.addEventListener("securitypolicyviolation", (event) =>
    tell("load", "The page policy stopped " + (event.blockedURI || "a request") + " (" + event.effectiveDirective + ")"));
})();`;

/**
 * Tells the app of Esc, which ends full screen: a frame that has the focus keeps its keys. A key
 * that the page uses itself, or that closes its dialog, stays with the page.
 */
const ESCAPE_REPORT = `window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing || document.querySelector("dialog[open]")) return;
  setTimeout(() => event.defaultPrevented || window.parent.postMessage({ farstep: 1, key: "Escape" }, "*"));
});`;

/**
 * What an artifact page may do inside its sandboxed frame: run its own scripts
 * and styles, load scripts, styles, fonts and images over HTTPS, and nothing
 * else. No fetch, no forms, no frames. The frame also has an opaque origin, so
 * the page never sees the app's storage or token.
 */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: blob: https:",
  "font-src data: https:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join("; ");

const CDNS = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com";

/**
 * The policy of a page that uses the bridge. What it reads there can be
 * private, and an image or script URL can carry data to any host, so it loads
 * only from public package hosts, and images only from the page itself.
 */
export const ARTIFACT_BRIDGE_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${CDNS}`,
  `style-src 'unsafe-inline' https://fonts.googleapis.com ${CDNS}`,
  "img-src data: blob:",
  `font-src data: https://fonts.gstatic.com ${CDNS}`,
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join("; ");

/**
 * Whether a page gets the bridge: it names `farstep`. Such a page also gets
 * the tighter policy, so a page that can load from any host has no bridge, and
 * the app answers none of its messages.
 */
export const usesArtifactBridge = (html: string) => /\bfarstep\b(?!\.css)/.test(html);

/**
 * The frame flags. Never add allow-same-origin: with allow-scripts it lifts the
 * sandbox. Without allow-forms a page's own submit handler does not run; the
 * policy's form-action still stops a form from sending anything.
 */
export const ARTIFACT_SANDBOX = "allow-scripts allow-modals allow-downloads allow-forms";

/**
 * `window.farstep` of an extension's screen: the file that the person opened, and the project files
 * that they let the extension read. The app adds which screen it is, and the server decides.
 */
const SCREEN_BRIDGE = `(() => {
${ASK}
  const files = Object.freeze({
    opened: () => ask("files.opened", {}),
    list: () => ask("files.list", {}),
    read: async (path) => {
      const { bytes, type } = await ask("files.read", { path: String(path) });
      return new Blob([bytes], { type });
    },
  });
  Object.defineProperty(window, "farstep", { value: Object.freeze({ files }) });
})();`;

/**
 * The policy of a screen. A stranger wrote it and it reads private files, so it loads only from
 * `sources`: exact versions of public packages, which are also what the owner said yes to.
 */
const screenPolicy = (sources: ReadonlyArray<string>) => {
  const from = sources.join(" ");

  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' blob: ${from}`,
    "worker-src blob:",
    `style-src 'unsafe-inline' https://fonts.googleapis.com ${from}`,
    "img-src data: blob:",
    `font-src data: https://fonts.gstatic.com ${from}`,
    "media-src data: blob:",
    // Loaders of 3D models take pictures out of a file as blobs, and decoders from their package.
    `connect-src data: blob: ${from}`,
    "form-action 'none'",
    "frame-src 'none'",
  ].join("; ");
};

/** The frame flags of a screen: no windows, dialogs or downloads. Never add allow-same-origin. */
export const SCREEN_SANDBOX = "allow-scripts allow-forms";

const linesOf = (text: string) => text.split("\n").length - 1;

const framed = (
  html: string,
  theme: "light" | "dark" | null,
  policy: string,
  bridge: string | null,
) => {
  const styled = usesArtifactStyle(html);

  const head = `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${policy}">${styled ? "" : "<style>html{background-color:Canvas;color:CanvasText}</style>"}${bridge === null ? "" : `<script>${bridge}</script>`}<script>${ESCAPE_REPORT}`;

  const report = linesOf(faultReport(0));

  return `${head}${faultReport(linesOf(head) + report)}</script>${withArtifactStyle(html).replace(/^\s*<!doctype html>/i, "")}${theme === null ? "" : `<style>:root{color-scheme:${theme}}</style>`}`;
};

/**
 * The page as the frame loads it: the policy first, so no page markup can run
 * before it, then a canvas color that follows the page's own color scheme, so
 * a light-only page stays readable in dark mode, then the bridge. The page's
 * styles win. `theme` is the app's own light or dark, when the owner picked one:
 * a page with the shared stylesheet follows it.
 */
export const sandboxDocument = (html: string, theme: "light" | "dark" | null = null) => {
  const bridge = usesArtifactBridge(html);

  return framed(
    html,
    theme,
    bridge ? ARTIFACT_BRIDGE_CSP : ARTIFACT_CSP,
    bridge ? ARTIFACT_BRIDGE : null,
  );
};

/** The same for a screen of an extension. */
export const screenDocument = (
  html: string,
  sources: ReadonlyArray<string>,
  theme: "light" | "dark" | null = null,
) => framed(html, theme, screenPolicy(sources), SCREEN_BRIDGE);
