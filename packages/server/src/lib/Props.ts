import { Run } from "@farstep/contract/Run";
import { Author, ThreadSummary } from "@farstep/contract/Thread";
import { ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { ArtifactBlock } from "./Artifacts.ts";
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
export const UpcallBody = Schema.TaggedUnion({
  /** Read a web page and answer a question about it; the answer is the text for the agent. */
  ReadPage: { threadId: Schema.String, url: Schema.String, question: Schema.String },
  /** The agent's session of a thread, for a fork of it (`Thread.lendSession`). Empty: it is gone. */
  LendSession: {
    threadId: ThreadId,
    sessionId: Schema.String,
    at: Schema.String,
    /** It is a conversation in Pi, and not one of a CLI in the workspace. */
    inThread: Schema.Boolean,
  },
  /** Addresses that a search found: the project's agents may read them. */
  Pages: { urls: Schema.Array(Schema.String) },
  Changed: { summary: ThreadSummary },
  /** May this thread's change merge now? The answer's text is why not, or empty. */
  MayMerge: { threadId: ThreadId, repository: Schema.String, ticket: Schema.String },
  /** The checks of a commit of a repository stored in Farstep; the answer is a CheckSummary. */
  CommitChecks: { repository: Schema.String, sha: Schema.String },
  /** A try to merge a change ended. */
  MergeEnded: {
    threadId: ThreadId,
    repository: Schema.String,
    ticket: Schema.String,
    head: Schema.String,
    result: MergeResult,
  },
  /**
   * A person wrote to the project chat: System One looks where the message goes. With `on` the
   * message goes there, and the answer's text says where. Empty: the project chat decides.
   */
  Route: {
    threadId: Schema.String,
    requestId: Schema.String,
    message: Schema.String,
    before: Schema.Array(
      Schema.Struct({ from: Schema.Literals(["person", "project chat"]), text: Schema.String }),
    ),
    on: Schema.Boolean,
  },
  /** The project chat finished with a message: its routes are compared with System One's. */
  Routed: {
    threadId: Schema.String,
    requestId: Schema.String,
    message: Schema.String,
    /** The turn ended with an error, so what it did is no decision. */
    failed: Schema.optionalKey(Schema.Boolean),
  },
  /** A thread sent a message to another thread of its project. */
  Relay: {
    from: Schema.String,
    to: Schema.String,
    text: Schema.String,
    requestId: Schema.String,
  },
  /** A turn finished: its prompt and final answer, for memory to learn from. */
  Turn: {
    threadId: Schema.String,
    user: Schema.String,
    /** The part of `user` that a person wrote in this thread. */
    person: Schema.String,
    assistant: Schema.String,
  },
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
  /** A thread's message held artifact pages to save. */
  Artifact: {
    threadId: Schema.String,
    blocks: Schema.Array(ArtifactBlock),
  },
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
