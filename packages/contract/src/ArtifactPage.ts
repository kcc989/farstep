import { usesArtifactStyle, withArtifactStyle } from "@farstep/design/Artifact";

/*
 * An artifact's page as its sandboxed frame loads it. This file needs nothing but
 * strings: the Mac app runs the same code in the page around its frame
 * (scripts/native-gen.ts puts it there).
 */

/**
 * The page's side of the bridge to the app: `window.farstep`, set before any
 * page code runs. The frame has an opaque origin and no network, so each call
 * is a message to the app, which knows which artifact the frame shows and
 * asks the server with the owner's session. The page never names its own
 * artifact and never holds a token.
 */
export const ARTIFACT_BRIDGE = `(() => {
  const host = window.parent;
  const waiting = new Map();
  let next = 1;
  const ask = (op, params) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    host.postMessage({ farstep: 1, id, op, params: JSON.parse(JSON.stringify(params)) }, "*");
  });
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (event.source !== host || !message || message.farstep !== 1) return;
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.ok) return entry.resolve(message.value);
    const error = new Error(message.message || "The request failed.");
    error.code = message.code || "failed";
    entry.reject(error);
  });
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
 * The page as the frame loads it: the policy first, so no page markup can run
 * before it, then a canvas color that follows the page's own color scheme, so
 * a light-only page stays readable in dark mode, then the bridge. The page's
 * styles win. `theme` is the app's own light or dark, when the owner picked one:
 * a page with the shared stylesheet follows it.
 */
export const sandboxDocument = (html: string, theme: "light" | "dark" | null = null) => {
  const bridge = usesArtifactBridge(html);

  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${bridge ? ARTIFACT_BRIDGE_CSP : ARTIFACT_CSP}">${usesArtifactStyle(html) ? "" : "<style>html{background-color:Canvas;color:CanvasText}</style>"}${bridge ? `<script>${ARTIFACT_BRIDGE}</script>` : ""}${withArtifactStyle(html).replace(/^\s*<!doctype html>/i, "")}${theme === null ? "" : `<style>:root{color-scheme:${theme}}</style>`}`;
};
