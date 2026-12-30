import type { RuntimeContext } from "alchemy";
import type { EffectiveControls } from "@farstep/contract/Controls";
import type { Provider } from "@farstep/contract/Credential";
import { CallTool, ContextPart } from "@farstep/contract/Inspect";
import { type Attachment, BackgroundTask } from "@farstep/contract/Thread";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";

/** Stands in a result in place of a picture, which an event does not hold. */
export const PICTURE_NOTE = "[The model got the picture.]";

/**
 * What an agent emits while a turn runs. Every adapter maps its provider's
 * output to these events; nothing outside an adapter knows a provider's format.
 */
export const AgentEvent = Schema.TaggedUnion({
  TextDelta: { text: Schema.String },
  /** The agent writes a page now, in a tool call that is not whole yet. Null: no longer. */
  Making: { title: Schema.NullOr(Schema.String) },
  /** `note`: words for the person on the way to the next step, not an answer. */
  Text: { text: Schema.String, note: Schema.optionalKey(Schema.Boolean) },
  Thinking: { text: Schema.String },
  ToolCall: {
    callId: Schema.String,
    name: Schema.String,
    input: Schema.String,
    /** The call that started the subagent which made this one. */
    parent: Schema.optionalKey(Schema.String),
  },
  /** `whole`: all of the output, when `output` has only a part of it. */
  ToolResult: {
    callId: Schema.String,
    output: Schema.String,
    isError: Schema.Boolean,
    whole: Schema.optionalKey(Schema.String),
  },
  /** All that runs in the background now. */
  Background: { tasks: Schema.Array(BackgroundTask) },
  /** The provider's own session ID, and its last message when that is known (`SessionPoints`). */
  Session: { sessionId: Schema.String, at: Schema.optionalKey(Schema.String) },
  /** Tokens and cost of one model call or one CLI turn. */
  Usage: {
    inputTokens: Schema.Number,
    outputTokens: Schema.Number,
    cacheReadTokens: Schema.Number,
    cacheWriteTokens: Schema.Number,
    costUsd: Schema.Number,
  },
  /**
   * One request to a model, for the session inspector (lib/Inspect.ts). It can come several times
   * for one `id`, each time with what is known then. What a provider does not report stays out.
   */
  ModelCall: {
    id: Schema.String,
    model: Schema.optionalKey(Schema.String),
    startedAt: Schema.optionalKey(Schema.Number),
    endedAt: Schema.optionalKey(Schema.Number),
    inputTokens: Schema.optionalKey(Schema.Number),
    outputTokens: Schema.optionalKey(Schema.Number),
    cacheReadTokens: Schema.optionalKey(Schema.Number),
    cacheWriteTokens: Schema.optionalKey(Schema.Number),
    costUsd: Schema.optionalKey(Schema.Number),
    tools: Schema.optionalKey(Schema.Array(CallTool)),
    /** The subagent that made it. */
    agent: Schema.optionalKey(Schema.String),
  },
  /** What fills the context, from an agent whose requests Farstep makes itself. */
  Filled: { parts: Schema.Array(ContextPart) },
  /**
   * How full the context window is after a model call. A null field is not known
   * from this event; the thread keeps its last value for it.
   */
  Context: {
    usedTokens: Schema.NullOr(Schema.Number),
    windowTokens: Schema.NullOr(Schema.Number),
  },
  /**
   * The provider summarized the older turns so the conversation fits its window. `auto` when
   * it did so on its own, not for `/compact`. Only what the model sees changes.
   */
  Compacted: { auto: Schema.Boolean },
  TurnEnded: {
    stopReason: Schema.Literals(["end", "interrupted", "error"]),
    error: Schema.NullOr(Schema.String),
    /** The messages that `join` gave the turn, by request id, and that the agent never read. */
    unread: Schema.optionalKey(Schema.Array(Schema.String)),
  },
});

export type AgentEvent = typeof AgentEvent.Type;

export class AdapterError extends Schema.TaggedError<AdapterError>()("AdapterError", {
  message: Schema.String,
  retryable: Schema.Boolean,
}) {}

/** The credential failed: the thread goes to WaitingOnYou with a re-auth link. */
export class CredentialRejected extends Schema.TaggedError<CredentialRejected>()(
  "CredentialRejected",
  {
    reason: Schema.String,
    /** The provider refused it in the turn: `reason` has its words. Else they are Farstep's own. */
    byProvider: Schema.optional(Schema.Boolean),
  },
) {}

export type AdapterFailure = AdapterError | CredentialRejected;

/**
 * Whether an error has 401 or 403 as the status of an answer: "API Error: 401", "HTTP/1.1 403",
 * `"code":401`, "401 Unauthorized". Not as a part of a path or the number of a line:
 * "messages.403.content", "403 | const a = 1".
 */
export const hasRefusedStatus = (error: string) =>
  /(?:^|(?<![a-z])(?:error|status(?:[ _]?code)?|code|http(?:\/[\d.]+)?|failed|rejected)["']?[ :=("'[]{1,4})(?:401|403)(?![\w-]|[.:]\w| *\|)/i.test(
    error,
  ) || /(?<![\w./:-])(?:401|403)[ :,("]{1,3}(?:unauthori[sz]ed|forbidden|status code)/i.test(error);

export interface TurnInput {
  readonly text: string;
  readonly requestId: string;
  /** Files sent with the message, in project storage. */
  readonly attachments: ReadonlyArray<Attachment>;
  /**
   * Start this turn in a new provider context: the model sees only the system prompt and this
   * input, which then carries the recent conversation itself. The earlier context is not resumed.
   */
  readonly newContext?: boolean;
  /**
   * The agent does this work already, with no message (lib/BackgroundWork.ts): read it from the
   * start. `text` is for an agent whose workspace stopped meanwhile.
   */
  readonly follow?: boolean;
  /**
   * For `join`: how long the message may wait for a command that runs. After that, an adapter that
   * can do it lets the command go on in the background, so that the agent reads the message.
   */
  readonly patience?: number;
}

/** Where Mode B puts a turn's attachments in the container. Outside the repository, on purpose. */
export const attachmentDir = (turnId: string) =>
  `/var/farstep/attachments/${turnId.replaceAll(/[^\w.-]/g, "_")}`;

/** The note a prompt gets about attached files the model reads from a path or URL. */
export const attachmentNote = (
  files: ReadonlyArray<{
    readonly name: string;
    readonly contentType: string;
    readonly where: string;
  }>,
) =>
  files.length === 0
    ? ""
    : [
        "",
        "",
        "Attached files:",
        ...files.map((file) => `- ${file.name} (${file.contentType}): ${file.where}`),
      ].join("\n");

/** What a thread hands its adapter when it opens a session. */
export interface SessionContext {
  readonly threadId: string;
  readonly kind: "orchestrator" | "worker" | "reviewer";
  /** A reviewer that runs the change: it has a shell. */
  readonly runs: boolean;
  /** Its files and commands are on the person's Mac (lib/FolderMcp.ts), so it has no tools of its own for them. */
  readonly folder?: boolean;
  readonly model: string;
  readonly credentialId: string;
  /** The system prompt the conversation starts with (lib/Prompt.ts). Later changes come with the messages. */
  readonly systemPrompt: string;
  /** The project chat: each turn is a new session, so nothing compacts. */
  readonly fresh?: boolean;
  /** Provider session ID saved from an earlier run. */
  readonly sessionId: string | null;
  /** Rises on each rewind or fork; a new generation has a provider session of its own. */
  readonly generation: number;
  /**
   * After a rewind: go on in a copy of `sessionId` that ends at this message. Null once the copy
   * is there.
   */
  readonly from: string | null;
  /** What this chat may use (Settings, project and chat layers added up). */
  readonly controls: EffectiveControls;
  /** The MCP servers this chat may use, after the controls. */
  readonly servers: ReadonlyArray<string>;
}

/**
 * The one adapter interface: start, send, stream, stop, resume, answer.
 * A session belongs to one thread. Turns run one at a time.
 */
export interface AgentSession {
  /** Prepare the session: open the harness (Mode A) or the container and workspace (Mode B). */
  readonly start: Effect.Effect<void, AdapterFailure, RuntimeContext>;
  /** Begin a turn with this input. Returns once the turn is accepted. */
  readonly send: (input: TurnInput) => Effect.Effect<void, AdapterFailure, RuntimeContext>;
  /** Events of the running turn, ending after TurnEnded. */
  readonly stream: Stream.Stream<AgentEvent, AdapterFailure, RuntimeContext>;
  /**
   * Give the running turn another owner message, which the model reads after its current
   * step. False when the turn did not take it. Missing where the provider has no such way.
   */
  readonly join?: (input: TurnInput) => Effect.Effect<boolean, never, RuntimeContext>;
  /** Whether the turn stays open for a command in the background, with no step that is open. */
  readonly waits?: Effect.Effect<boolean, never, RuntimeContext>;
  /** Interrupt the running turn. */
  readonly stop: Effect.Effect<void, never, RuntimeContext>;
  /** Re-attach after DO eviction or container death; continues the running turn. */
  readonly resume: (input: TurnInput) => Effect.Effect<void, AdapterFailure, RuntimeContext>;
  /** The last text of the turn: the agent's final message. */
  readonly answer: Effect.Effect<string, AdapterFailure, RuntimeContext>;
}

export interface Adapter {
  readonly provider: Provider;
  readonly mode: "A" | "B";
  readonly open: (
    context: SessionContext,
  ) => Effect.Effect<AgentSession, AdapterFailure, RuntimeContext>;
}
