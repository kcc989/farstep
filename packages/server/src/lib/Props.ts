import { PreviewOwner } from "./Vault.ts";
import { Run } from "@farstep/contract/Run";
import { Author, ThreadSummary } from "@farstep/contract/Thread";
import { ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { MergeResult } from "./MergeQueue.ts";

/**
 * Props a Durable Object puts on the stub it hands a container intercept.
 * The Api Worker's fetch handler reads them from ctx.props and acts as the
 * egress proxy, the MCP gateway or the project files host.
 */
export const InterceptProps = Schema.TaggedUnion({
  Egress: {
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
    /** Hosts the vendor CLI needs, added to the environment's list (Mode B and sign-in). */
    extraHosts: Schema.Array(Schema.String),
    /** Set only while the setup script runs: the container may save the setup cache. */
    snapshotWrite: Schema.optional(Schema.Boolean),
    /** The thread's credential, so the proxy can note Claude's rate-limit headers for it. */
    credentialId: Schema.optional(Schema.NullOr(Schema.String)),
    /**
     * The request is Farstep's own: a Durable Object makes it, or a container that no agent
     * uses. It passes the chat's Git controls and may merge. Never set for an agent's workspace.
     */
    system: Schema.optional(Schema.Boolean),
    /**
     * Set for a pipeline's step. Any branch can hold any code, so a step only reads code
     * hosts, and the secrets of Cloudflare's API go to a deploy step alone.
     */
    ci: Schema.optional(Schema.Literals(["check", "deploy", "preview"])),
    /** The pipeline of that step, and for a change the start of its preview's names. */
    pipeline: Schema.optional(
      Schema.Struct({
        store: Schema.String,
        id: Schema.String,
        key: Schema.String,
        preview: Schema.NullOr(Schema.String),
        owner: Schema.optional(Schema.NullOr(PreviewOwner)),
      }),
    ),
    /** Set for a review agent: it reads code hosts, and gets no secret of the project. */
    reviewer: Schema.optional(Schema.Boolean),
    /**
     * Set when the web fetch tool reads a page, which no container can do: true when the page's
     * address was named to the agent, false when the agent wrote it itself. See Pages.ts.
     */
    page: Schema.optional(Schema.Boolean),
  },
  /**
   * threadId names the caller for the built-in memory server; missing on older stubs.
   * clientId is the thread when the thread itself is the client (Pi), not an agent in its
   * container: the two must stay apart, or a server that the thread answers would call itself.
   */
  Mcp: {
    projectId: Schema.String,
    threadId: Schema.optional(Schema.String),
    clientId: Schema.optional(Schema.String),
  },
  /** Project files for agents, at CONTEXT_HOST: read, list and save. */
  Context: {
    projectId: Schema.String,
    /** Set for a review agent: it saves only into this thread's attachments. */
    reviewer: Schema.optional(Schema.String),
  },
  /** A thread tells its project that its summary changed (threads never bind the Project DO). */
  Upcall: { projectId: Schema.String },
});

export type InterceptProps = typeof InterceptProps.Type;

/** What gh in a container sends as its token; Egress puts the real one in its place. */
export const GITHUB_PLACEHOLDER = "farstep-egress";

/**
 * The header with the key of a git step that Farstep runs in the agent's workspace. An agent
 * could read the key there, so it works only while the step runs and allows only what the step
 * does: read the project's repositories and push the thread's own branch. Egress drops it.
 */
export const STEP_HEADER = "x-farstep-step";

/** Hosts each vendor CLI needs to reach its own service. */
export const vendorHosts = {
  "claude-subscription": [
    "api.anthropic.com",
    "console.anthropic.com",
    "claude.ai",
    "*.claude.ai",
    "statsig.anthropic.com",
    "platform.claude.com",
  ],
  "antigravity-subscription": [
    "*.googleapis.com",
    "accounts.google.com",
    "oauth2.googleapis.com",
    "antigravity.google",
    "*.antigravity.google",
  ],
  "codex-subscription": [],
  "openrouter-key": [],
  "anthropic-key": [],
} as const;

/** What a thread sends its project through the Upcall loopback. */
export const KEPT = "kept";

export const UpcallBody = Schema.TaggedUnion({
  /** Read a web page and answer a question about it; the answer is the text for the agent. */
  ReadPage: { threadId: Schema.String, url: Schema.String, question: Schema.String },
  /** Addresses that a search found: the project's agents may read them. */
  Pages: { urls: Schema.Array(Schema.String) },
  Changed: {
    summary: ThreadSummary,
    /** Of a reviewer: the newest round that it got, and null when a message still waits (Reviews.ts). */
    round: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  },
  /** May this thread's change merge now? The answer's text is why not, or empty. */
  MayMerge: {
    threadId: ThreadId,
    repository: Schema.String,
    ticket: Schema.String,
    /** After a yes the merge goes to the host. */
    last: Schema.Boolean,
  },
  /** The checks of a commit of a repository stored in Farstep; the answer is a CheckSummary. */
  CommitChecks: { repository: Schema.String, sha: Schema.String },
  /** What the project's own code says about a change on a Git host (EventActions.ts). */
  ActionChecks: { repository: Schema.String, sha: Schema.String },
  /** The next free number for a change stored in Farstep; the answer is the number. */
  ChangeNumber: {},
  /** A try to merge a change ended. */
  MergeEnded: {
    threadId: ThreadId,
    repository: Schema.String,
    ticket: Schema.String,
    head: Schema.String,
    result: MergeResult,
  },
  /** The project chat is done with a message. */
  Routed: {
    threadId: Schema.String,
    requestId: Schema.String,
  },
  /** A turn finished: what a person wrote in it and the final answer, for memory to learn from. */
  Turn: {
    threadId: Schema.String,
    person: Schema.String,
    assistant: Schema.String,
    messages: Schema.optionalKey(Schema.Array(Schema.Number)),
  },
  /** Save the decisions of these turns to project memory. The answer is `KEPT` when they are there. */
  Keep: {
    threadId: Schema.String,
    turns: Schema.String,
    sources: Schema.optionalKey(Schema.Array(Schema.Number)),
  },
  /** A thread wants to start a turn (Places.ts). The answer is the limit when it must wait, else "". */
  TakePlace: { threadId: Schema.String, now: Schema.Boolean, begun: Schema.Boolean },
  /** It has no more turns to run. */
  LeavePlace: { threadId: Schema.String },
  /** The notes in memory that a thread's goal is about. The answer is their text, or empty. */
  Related: { goal: Schema.String, threadId: Schema.optionalKey(Schema.String) },
  /** A model call or CLI turn reported tokens and cost. */
  Usage: {
    threadId: Schema.String,
    /** Whose work it was, in a shared project. */
    author: Schema.optionalKey(Author),
    model: Schema.String,
    inputTokens: Schema.Number,
    outputTokens: Schema.Number,
    cacheReadTokens: Schema.Number,
    cacheWriteTokens: Schema.Number,
    costUsd: Schema.Number,
  },
  /** A run ended: its record, for the project's run history. */
  Run: { run: Run },
});

export type UpcallBody = typeof UpcallBody.Type;

/** What a request from a thread may do on a Git host. */
export interface GitCaller {
  readonly read: boolean;
  readonly write: "allow" | "ask" | "deny";
  /** Set when the request has the key of a git step that runs now. */
  readonly step: {
    /** The branch it may push, whatever the chat's controls say. */
    readonly branch: string | null;
    /** The one push with changed workflow files that the owner approved. */
    readonly workflows: { readonly repository: string; readonly head: string } | null;
  } | null;
}
