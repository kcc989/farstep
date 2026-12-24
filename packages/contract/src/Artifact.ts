import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";
import { IssueStatus } from "./Issue.ts";
import { ThreadState } from "./Project.ts";
import { Author } from "./Thread.ts";

export * from "./ArtifactPage.ts";

export * from "./Document.ts";

/**
 * Artifacts: self-contained HTML pages, and documents in Markdown (Document.ts), that agents
 * make and update. Each one belongs to a project, keeps every version, opens in a sandboxed panel beside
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

/** What an artifact is: a page, or a document that a person edits and comments on. */
export const ArtifactFormat = Schema.Literals(["html", "markdown"]);

export type ArtifactFormat = typeof ArtifactFormat.Type;

export const ArtifactSummary = Schema.Struct({
  id: ArtifactId,
  projectId: ProjectId,
  title: Schema.String,
  /** Missing: a page. It never changes for one artifact. */
  format: Schema.optionalKey(ArtifactFormat),
  /** The MCP tools the latest version says it calls. A page can call no other tool. */
  tools: Schema.Array(ArtifactTool).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The latest version number, from 1. */
  version: Schema.Number,
  /** The thread that wrote the latest version. A person's edit leaves it as it is. */
  threadId: ThreadId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

export type ArtifactSummary = typeof ArtifactSummary.Type;

export const ArtifactVersion = Schema.Struct({
  artifactId: ArtifactId,
  version: Schema.Number,
  title: Schema.String,
  /** The page. For a document: a plain page with its text, for an app that knows only pages. */
  html: Schema.String,
  /** The text of a document. */
  markdown: Schema.optionalKey(Schema.String),
  threadId: ThreadId,
  /** A person wrote this version, not the thread. */
  edited: Schema.optionalKey(
    Schema.Struct({
      /** Which person; missing outside shared projects. */
      author: Schema.optionalKey(Author),
    }),
  ),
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
  /** Only for a page that explains a thread's change (Explain.ts). */
  explains: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        threadId: ThreadId,
        repository: Schema.String,
        /** The change has a newer commit than the one that the page is about. */
        old: Schema.Boolean,
        /** The page is being made again. */
        running: Schema.Boolean,
      }),
    ),
  ),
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
