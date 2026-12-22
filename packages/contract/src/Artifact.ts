import { usesArtifactStyle, withArtifactStyle } from "@farstep/design/Artifact";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";
import { IssueStatus } from "./Issue.ts";
import { ThreadState } from "./Project.ts";

/**
 * Artifacts: self-contained HTML pages that agents make and update. Each one
 * belongs to a project, keeps every version, opens in a sandboxed panel beside
 * the chat, and has its own link.
 */

/** The agent's own name for an artifact, unique in its project: lowercase, digits and "-". */
export const ArtifactId = Schema.String.pipe(Schema.brand("ArtifactId"));

export type ArtifactId = typeof ArtifactId.Type;

export const isArtifactId = (value: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

/** The most characters one version may hold. Durable Object values stay under 128 KiB. */
export const ARTIFACT_HTML_LIMIT = 100_000;

/** The most artifacts one project may hold. */
export const ARTIFACT_COUNT_LIMIT = 200;

/** The most versions kept per artifact; the oldest go first. */
export const ARTIFACT_VERSION_LIMIT = 50;

/** The most MCP tools one page may declare. */
export const ARTIFACT_TOOL_LIMIT = 20;

/** The most characters in one saved value, as JSON. Durable Object values stay under 128 KiB. */
export const ARTIFACT_DATA_VALUE_LIMIT = 32_000;

/** The most saved values one artifact may hold. */
export const ARTIFACT_DATA_COUNT_LIMIT = 1000;

/** A key of saved data: letters, digits and . _ : / - , at most 120. */
export const isArtifactDataKey = (value: string) =>
  /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value);

/** One MCP tool a page says it calls: a connection of the project, and a tool on it. */
export const ArtifactTool = Schema.Struct({ server: Schema.String, tool: Schema.String });

export type ArtifactTool = typeof ArtifactTool.Type;

/**
 * The tools in a block's `tools` attribute: `server/tool` items with spaces or
 * commas between them. An item that is not `server/tool` is skipped; the list
 * stops at ARTIFACT_TOOL_LIMIT.
 */
export const parseArtifactTools = (text: string) => {
  const out: Array<ArtifactTool> = [];

  for (const item of text.split(/[\s,]+/)) {
    const cut = item.indexOf("/");
    const server = item.slice(0, cut);
    const tool = item.slice(cut + 1);

    if (cut < 1 || tool === "" || !/^[a-z0-9-]{1,40}$/.test(server) || tool.length > 120) continue;

    if (out.some((known) => known.server === server && known.tool === tool)) continue;

    out.push({ server, tool });

    if (out.length === ARTIFACT_TOOL_LIMIT) break;
  }

  return out;
};

export const ArtifactSummary = Schema.Struct({
  id: ArtifactId,
  projectId: ProjectId,
  title: Schema.String,
  /** The MCP tools the latest version says it calls. A page can call no other tool. */
  tools: Schema.Array(ArtifactTool).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The latest version number, from 1. */
  version: Schema.Number,
  /** The thread that wrote the latest version. */
  threadId: ThreadId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

export type ArtifactSummary = typeof ArtifactSummary.Type;

export const ArtifactVersion = Schema.Struct({
  artifactId: ArtifactId,
  version: Schema.Number,
  title: Schema.String,
  html: Schema.String,
  threadId: ThreadId,
  at: Schema.Number,
});

export type ArtifactVersion = typeof ArtifactVersion.Type;

/**
 * One declared tool as the owner sees it. `ready`: a call can run. `off`: the
 * project's controls deny the tool or its server. `missing`: the project has
 * no working connection of that name.
 */
export const ArtifactToolState = Schema.Struct({
  server: Schema.String,
  tool: Schema.String,
  state: Schema.Literals(["ready", "off", "missing"]),
  /** The owner allowed this page to call the tool with no question each time. */
  allowed: Schema.Boolean,
});

export type ArtifactToolState = typeof ArtifactToolState.Type;

/** One version with the artifact it belongs to, for the viewer. */
export const ArtifactView = Schema.Struct({
  summary: ArtifactSummary,
  current: ArtifactVersion,
  /** Version numbers still stored, oldest first. */
  versions: Schema.Array(Schema.Number),
  /** The tools the page may call, and what the owner allowed. */
  tools: Schema.Array(ArtifactToolState),
});

export type ArtifactView = typeof ArtifactView.Type;

/** One request to an artifact's saved data, from its page or from an agent. */
export const ArtifactDataRequest = Schema.Union([
  Schema.Struct({ op: Schema.Literal("get"), key: Schema.String }),
  /** `json` is the value as JSON text. */
  Schema.Struct({ op: Schema.Literal("set"), key: Schema.String, json: Schema.String }),
  Schema.Struct({ op: Schema.Literal("delete"), key: Schema.String }),
  /** Keys that start with `prefix`, in key order, after the key `after` ("" for the start). */
  Schema.Struct({
    op: Schema.Literal("list"),
    prefix: Schema.String,
    after: Schema.String,
    limit: Schema.Number,
  }),
  /** The threads, issues and checks of the artifact's project: a PageProject. */
  Schema.Struct({ op: Schema.Literal("project") }),
]);

export type ArtifactDataRequest = typeof ArtifactDataRequest.Type;

/**
 * The answer as JSON text. get: the value, or null. set and delete: null.
 * list: `{ items: [{ key, value, at }], next }`, where `next` is the key to pass
 * as `after` for more, or null. project: a PageProject.
 */
export const ArtifactDataReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), json: Schema.String }),
  Schema.Struct({ ok: Schema.Literal(false), message: Schema.String }),
]);

export type ArtifactDataReply = typeof ArtifactDataReply.Type;

/** The checks of a change, as a page sees them. */
export const PageChecks = Schema.Struct({
  state: Schema.Literals(["none", "pending", "success", "failure"]),
  checks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      state: Schema.Literals(["pending", "success", "failure", "neutral"]),
    }),
  ),
});

export type PageChecks = typeof PageChecks.Type;

/** A project as its artifact pages read it, with `farstep.project.get()`. Never the messages. */
export const PageProject = Schema.Struct({
  name: Schema.String,
  /** The newest first. */
  threads: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      state: ThreadState,
      /** What it waits for, when it waits on a person. */
      waitingReason: Schema.NullOr(Schema.String),
      updatedAt: Schema.Number,
      change: Schema.NullOr(
        Schema.Struct({
          repository: Schema.NullOr(Schema.String),
          /** The pull request on GitHub; null for a change stored in Farstep. */
          url: Schema.NullOr(Schema.String),
          /** null: a pull request, whose state only GitHub knows. */
          state: Schema.NullOr(Schema.Literals(["open", "merged"])),
          checks: PageChecks,
        }),
      ),
    }),
  ),
  /** Open ones first. */
  issues: Schema.Array(
    Schema.Struct({
      number: Schema.Number,
      title: Schema.String,
      status: IssueStatus,
      threadId: Schema.NullOr(Schema.String),
      createdAt: Schema.Number,
      updatedAt: Schema.Number,
    }),
  ),
});

export type PageProject = typeof PageProject.Type;

/**
 * What a page's tool call came to. `ask`: the owner has not allowed this page
 * to call the tool; the app asks them and sends the call again with a grant.
 */
export const ArtifactToolReply = Schema.Struct({
  status: Schema.Literals(["done", "ask", "refused"]),
  /** The tool's whole result (content, structuredContent, isError) as JSON text, when done. */
  resultJson: Schema.String,
  /** Why not, for the page and the owner. */
  message: Schema.String,
});

export type ArtifactToolReply = typeof ArtifactToolReply.Type;

/** How the owner answered the question about one call. */
export const ArtifactToolGrant = Schema.Literals(["none", "once", "always"]);

export type ArtifactToolGrant = typeof ArtifactToolGrant.Type;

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
  const project = Object.freeze({ get: () => ask("project.get", {}) });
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
