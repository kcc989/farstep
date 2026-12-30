import * as Customize from "../lib/Customize.ts";
import * as Inspect from "../lib/Inspect.ts";
import type { RuntimeContext } from "alchemy";
import { BACKGROUND_CONTEXT, type Context as CallContext } from "@earendil-works/chord/context";
import type {
  Context,
  ImageContent,
  JsonObject,
  Message,
  OAuthCredential,
  TextContent,
  Api,
  Model,
} from "@earendil-works/pi-ai";
import { clampThinkingLevel, createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
  configure,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  section,
  type AgentChange,
  type Conversation,
  type ConversationView,
  type ConversationWatch,
  type EntryRecord,
  type Extension,
  type Submission,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode/portable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import {
  arr,
  bool,
  num,
  obj,
  opt,
  str,
  unsafe,
  type Schema as PiSchema,
} from "@earendil-works/pi-schema";
import { CARDS_SERVER } from "@farstep/contract/Card";
import {
  decide,
  mcpToolKey,
  type Effort,
  type EffectiveControls,
} from "@farstep/contract/Controls";
import { frontmatter } from "@farstep/contract/Customization";
import { CONTEXT_HOST, isTextFile, PINNED_TEXT_LIMIT } from "@farstep/contract/Project";
import {
  compactCommand,
  IMAGE_INLINE_BYTES,
  IMAGE_TYPES,
  type Attachment,
} from "@farstep/contract/Thread";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as EffectSchema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Abbreviate from "../lib/Abbreviate.ts";
import { withoutParts } from "../lib/Recent.ts";
import type * as Mcp from "../lib/Mcp.ts";
import { toolName } from "../lib/Mcp.ts";
import { type SamplingRequest, textOfSamplingContent } from "../lib/McpClient.ts";
import type { Verdict } from "../lib/Approvals.ts";
import { WORK_RULES } from "../lib/Prompt.ts";
import type { McpThreadError, McpTool, ResultSink } from "../lib/McpThread.ts";
import { AccessGrant } from "../lib/Secrets.ts";
import type * as CodeFiles from "../lib/CodeFiles.ts";
import * as CodeMode from "../lib/CodeMode.ts";
import * as ContextBudget from "../lib/ContextBudget.ts";
import { A_PAGE, writesArtifact } from "../lib/Artifacts.ts";
import { endsTurn, lastCallsIn, LAST_TOOLS } from "../lib/EndTurn.ts";
import { FETCH_TOOL } from "../lib/ProjectMcp.ts";
import * as FolderMcp from "../lib/FolderMcp.ts";
import * as ToolSearch from "../lib/ToolSearch.ts";
import * as WorkspaceTools from "../lib/WorkspaceTools.ts";
import {
  AdapterError,
  AgentEvent,
  attachmentNote,
  CredentialRejected,
  hasRefusedStatus,
  PICTURE_NOTE,
  type Adapter,
  type AgentSession,
  type SessionContext,
  type TurnInput,
} from "./Adapter.ts";
import * as PiCommands from "./PiCommands.ts";
import { copyAt } from "./PiCopy.ts";
import * as PiSubagents from "./PiSubagents.ts";

export type PiConversationId = Conversation["id"];

export type PiEntryId = EntryRecord["id"];

/** What the Thread DO gives a Mode A adapter. */
export interface PiHost {
  /** A project chat whose project has code to read. */
  readonly readsCode: boolean;
  /** The conversation of each generation after the first (which uses the root conversation). */
  readonly conversations: {
    readonly get: (
      generation: number,
    ) => Effect.Effect<PiConversationId | undefined, never, RuntimeContext>;
    readonly put: (
      generation: number,
      id: PiConversationId,
    ) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** The conversation before the message `text`, as text for a new conversation in place of a lost one. */
  readonly earlier: (text: string) => Effect.Effect<string, never, RuntimeContext>;
  /**
   * The last transcript entry a turn's reader took (null: none yet), kept so a reader
   * that starts again after a restart goes on from it and drops nothing.
   */
  readonly cursor: {
    readonly get: (
      turnId: string,
    ) => Effect.Effect<EntryRecord["id"] | null | undefined, never, RuntimeContext>;
    readonly put: (
      turnId: string,
      entryId: EntryRecord["id"] | null,
    ) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** The same for the subagents of a turn: how far the thread has read each one. */
  readonly followed: {
    readonly get: (
      turnId: string,
    ) => Effect.Effect<ReadonlyArray<PiSubagents.Followed>, never, RuntimeContext>;
    readonly put: (
      turnId: string,
      followed: ReadonlyArray<PiSubagents.Followed>,
    ) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** The answer that a person stopped last, until the next message told the model of it. */
  readonly stopped: {
    readonly get: Effect.Effect<StoppedAnswer | undefined, never, RuntimeContext>;
    readonly put: (answer: StoppedAnswer | null) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** The commands that went on in the background, so that a message did not wait for them. */
  readonly moved: {
    readonly get: Effect.Effect<ReadonlyArray<PiCommands.MovedCommand>, never, RuntimeContext>;
    readonly put: (
      commands: ReadonlyArray<PiCommands.MovedCommand>,
    ) => Effect.Effect<void, never, RuntimeContext>;
  };
  /** The DO's native SQLite storage, for the Pi Durable harness. */
  readonly storage: Parameters<typeof openDurableObjectSqliteStorage>[0];
  /** A fresh grant from the Credential DO; never a refresh token. */
  readonly grant: Effect.Effect<AccessGrant, AdapterError, RuntimeContext>;
  /**
   * The project's code at a path, read without a container. Null when it has to come from the
   * workspace: the agent has one of its own, or the repository does not fit here.
   */
  readonly code: (
    path: string,
  ) => Effect.Effect<CodeFiles.Reader<RuntimeContext> | null, never, RuntimeContext>;
  /** Run a shell script in the thread's workspace container. */
  readonly sh: (
    script: string,
  ) => Effect.Effect<{ exitCode: number; output: string }, AdapterError, RuntimeContext>;
  /** Whether one tool call may run now, from the chat's controls; an "ask" files an approval. */
  readonly gate: (
    tool: string,
    input: string,
    /** The program that makes the call (code mode), if one does. */
    program?: string,
  ) => Effect.Effect<Verdict, never, RuntimeContext>;
  /** The thread's id, as `session_id` for hooks. */
  readonly threadId: string;
  /** Hook events of the project's `.claude/settings.json`, such as PreToolUse. */
  readonly hooks: ReadonlyArray<string>;
  /** Subagents of `.claude/agents`; the files are in the container's `/root/.claude/agents`. */
  readonly agents: ReadonlyArray<PiSubagents.SubagentInfo>;
  /** The project's MCP servers, reached through the gateway (no tokens here). */
  readonly mcp: {
    readonly servers: ReadonlyArray<string>;
    readonly list: (
      server: string,
    ) => Effect.Effect<ReadonlyArray<McpTool>, McpThreadError, RuntimeContext>;
    /** Text for the model: a result, an error, or a note that the result comes later. */
    readonly call: (
      server: string,
      tool: McpTool,
      args: Mcp.ToolArguments,
      /** A program makes the call (code mode): the whole result, and no app page. */
      program: boolean,
      whole?: ResultSink,
    ) => Effect.Effect<string, never, RuntimeContext>;
    /** Every server's resources and templates, as text for the model. */
    readonly resources: Effect.Effect<string, never, RuntimeContext>;
    /** One resource's contents as text; errors are text too. */
    readonly read: (server: string, uri: string) => Effect.Effect<string, never, RuntimeContext>;
    /** The message with each `@server:uri` resource it names added below it. */
    readonly expand: (text: string) => Effect.Effect<string, never, RuntimeContext>;
  };
  /** Where the agent's programs run (code mode). */
  readonly sandbox: CodemodeSandboxBase;
  /** Web tools on Cloudflare: provider search on this credential, fetch through Egress. */
  readonly web: {
    readonly search: (query: string) => Effect.Effect<string, never, RuntimeContext>;
    readonly fetch: (url: string, question: string) => Effect.Effect<string, never, RuntimeContext>;
  };
  /** Run an Effect from a Pi tool callback. */
  readonly runPromise: <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) => Promise<A>;
  /** The bytes of a project file, or null when it is gone. */
  readonly readFile: (path: string) => Effect.Effect<Uint8Array | null, never, RuntimeContext>;
}

/** An answer cut off by Stop, or by a message sent at once. */
export interface StoppedAnswer {
  /** A rewound chat starts a new conversation, and the stop is not part of that one. */
  readonly generation: number;
  /** What the person saw of it. */
  readonly text: string;
}

/** The most text of a stopped answer that goes back to the model: its end counts. */
const STOPPED_TEXT_LIMIT = 6000;

/**
 * The harness leaves a stopped answer out of the model's context. The model would then see
 * two messages with no answer between them, and do the stopped one again.
 */
export const afterStop = (text: string, stopped: string) => {
  const kept = stopped.trim().slice(-STOPPED_TEXT_LIMIT);

  return [
    "<stopped>",
    "The person stopped your work on the message before this one. Do not go on with that work, and do not start it again, unless the message below asks for it.",
    ...(kept === "" ? [] : ["The end of what you had written, which the person can see:", kept]),
    "</stopped>",
    "",
    text,
  ].join("\n");
};

/**
 * A user message with its attachments as content parts: small images as image
 * content, small text files as text, and anything else as a URL the agent can
 * fetch from its workspace.
 */
export const userContent = (
  text: string,
  files: ReadonlyArray<{ readonly file: Attachment; readonly bytes: Uint8Array | null }>,
): string | Array<TextContent | ImageContent> => {
  if (files.length === 0) return text;

  const parts: Array<TextContent | ImageContent> = [];
  const elsewhere: Array<{ name: string; contentType: string; where: string }> = [];

  for (const { file, bytes } of files) {
    if (
      bytes !== null &&
      IMAGE_TYPES.includes(file.contentType) &&
      bytes.length <= IMAGE_INLINE_BYTES
    )
      parts.push({ type: "image", data: Base64.encode(bytes), mimeType: file.contentType });
    else if (
      bytes !== null &&
      isTextFile(file.name, file.contentType) &&
      bytes.length <= PINNED_TEXT_LIMIT
    )
      parts.push({
        type: "text",
        text: `Attached file ${file.name}:\n\n${new TextDecoder().decode(bytes)}`,
      });
    else
      elsewhere.push({
        name: file.name,
        contentType: file.contentType,
        where: `http://${CONTEXT_HOST}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`,
      });
  }

  return [{ type: "text", text: `${text}${attachmentNote(elsewhere)}` }, ...parts];
};

/** The providers that run in the Thread DO with no vendor CLI. */
export type PiProvider = "openrouter-key" | "codex-subscription" | "anthropic-key";

const piProviderId = {
  "openrouter-key": "openrouter",
  "codex-subscription": "openai-codex",
  "anthropic-key": "anthropic",
} as const;

/**
 * pi-ai loads a provider's OAuth flow from its own files with an import that a bundler
 * cannot follow, so in the Worker bundle that file does not exist ("Module not found").
 * The Credential DO does the sign-in and the refresh; all this side needs of the flow is
 * the token as the request's key, so that part is given here and nothing is loaded.
 */
export const codexProvider = () => {
  const provider = openaiCodexProvider();
  const oauth = provider.auth?.oauth;

  if (oauth !== undefined)
    oauth.toAuth = (credential) => Promise.resolve({ apiKey: credential.access });

  return provider;
};

/** pi-ai refreshes a token with less than five minutes left; the refresh is not its job here. */
const PI_REFRESH_MARGIN_MS = 10 * 60 * 1000;

const piProviderOf = {
  "openrouter-key": openrouterProvider,
  "codex-subscription": codexProvider,
  // The owner's own API key: the tool names stay as Farstep gives them.
  "anthropic-key": () => anthropicProvider({ claudeCodeToolNames: false }),
} as const;

const textOf = (message: Message) =>
  message.role === "user" || message.role === "toolResult"
    ? Array.isArray(message.content)
      ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")
      : message.content
    : "";

/** What a tool gave, for the transcript: a picture is named, so its result does not look empty. */
const shownOf = (message: Message) =>
  message.role === "toolResult" && message.content.some((part) => part.type === "image")
    ? `${textOf(message)}${PICTURE_NOTE}`
    : textOf(message);

/** Map one Pi transcript entry to agent events. `window` is the model's context window. */
/** The part of the harness's live document that holds the answer in progress. */
const LivePartial = EffectSchema.Struct({
  generation: EffectSchema.optional(
    EffectSchema.Struct({
      message: EffectSchema.optional(
        EffectSchema.Struct({
          content: EffectSchema.Array(
            EffectSchema.Struct({
              type: EffectSchema.String,
              text: EffectSchema.optional(EffectSchema.String),
              name: EffectSchema.optional(EffectSchema.String),
              arguments: EffectSchema.optional(EffectSchema.Json),
            }),
          ),
        }),
      ),
    }),
  ),
});

const decodeLivePartial = EffectSchema.decodeUnknownOption(LivePartial);

/** The text of the answer the model is writing now, from the harness's `pi.live` document. */
export const partialText = (live: ConversationView["docs"][string] | undefined): string =>
  Option.match(decodeLivePartial(live), {
    onNone: () => "",
    onSome: (doc) =>
      (doc.generation?.message?.content ?? [])
        .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
        .join(""),
  });

const Titled = EffectSchema.Struct({ title: EffectSchema.String });

/** The title of the page that the model writes now, in a call of `page_write` or `document_write`, or null. */
export const partialPage = (live: ConversationView["docs"][string] | undefined): string | null => {
  const part = Option.getOrNull(decodeLivePartial(live))?.generation?.message?.content.at(-1);

  if (part?.type !== "toolCall" || !writesArtifact(part.name)) return null;

  return Option.match(EffectSchema.decodeUnknownOption(Titled)(part.arguments), {
    onNone: () => A_PAGE,
    onSome: ({ title }) => title || A_PAGE,
  });
};

/** Pi Durable's compaction summary entry (`CompactionEntry`): its data says why it ran. */
const COMPACTION_ENTRY = "pi.compaction";

const decodeCompactionData = EffectSchema.decodeUnknownOption(
  EffectSchema.Struct({ reason: EffectSchema.String }),
);

/** A compaction summary is a user message to the model, but news to the thread. */
export const compactedOf = (record: Pick<EntryRecord, "kind" | "data">) => {
  if (record.kind !== COMPACTION_ENTRY) return null;

  const reason = Option.match(decodeCompactionData(record.data), {
    onNone: () => null,
    onSome: (data) => data.reason,
  });

  return AgentEvent.cases.Compacted.make({ auto: reason !== "manual" });
};

const eventsOf = (record: EntryRecord, window: number | null): ReadonlyArray<AgentEvent> => {
  const compacted = compactedOf(record);

  return compacted !== null ? [compacted] : modelEventsOf(record, window);
};

/** The model call behind an answer. One with no tokens failed before it had an answer. */
const callOf = ({
  content,
  durationMs,
  model,
  responseId,
  timestamp,
  usage,
}: Extract<Message, { role: "assistant" }>) => {
  const counted = usage.input + usage.cacheRead + usage.cacheWrite + usage.output > 0;

  return AgentEvent.cases.ModelCall.make({
    // The time too: not each service gives an answer an id of its own.
    id: `${timestamp}:${responseId ?? ""}`,
    model,
    startedAt: timestamp,
    ...(durationMs !== undefined && { endedAt: timestamp + durationMs }),
    ...(counted && {
      inputTokens: usage.input,
      outputTokens: usage.output,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      // Zero: the model has no price in Pi's list.
      ...(usage.cost.total > 0 && { costUsd: usage.cost.total }),
    }),
    tools: content.flatMap((part) =>
      part.type === "toolCall" ? [{ id: part.id, name: part.name }] : [],
    ),
  });
};

/** What one stored entry says to the thread. */
export const modelEventsOf = (
  record: Pick<EntryRecord, "model">,
  window: number | null,
): ReadonlyArray<AgentEvent> =>
  (record.model ?? []).flatMap((message): ReadonlyArray<AgentEvent> => {
    if (message.role === "assistant") {
      const usage = AgentEvent.cases.Usage.make({
        inputTokens: message.usage.input,
        outputTokens: message.usage.output,
        cacheReadTokens: message.usage.cacheRead,
        cacheWriteTokens: message.usage.cacheWrite,
        costUsd: message.usage.cost.total,
      });

      // What this call sent plus what it wrote: the context the next call starts from.
      const context = AgentEvent.cases.Context.make({
        usedTokens:
          message.usage.input +
          message.usage.cacheRead +
          message.usage.cacheWrite +
          message.usage.output,
        windowTokens: window,
      });

      return [
        callOf(message),
        ...message.content.map(
          Match.type<(typeof message.content)[number]>().pipe(
            Match.discriminatorsExhaustive("type")({
              text: (part): AgentEvent => AgentEvent.cases.Text.make({ text: part.text }),
              thinking: (part): AgentEvent =>
                AgentEvent.cases.Thinking.make({ text: part.thinking }),
              toolCall: (part): AgentEvent =>
                AgentEvent.cases.ToolCall.make({
                  callId: part.id,
                  name: part.name,
                  input: JSON.stringify(part.arguments),
                }),
            }),
          ),
        ),
        usage,
        context,
      ];
    }

    if (message.role === "toolResult") {
      return [
        AgentEvent.cases.ToolResult.make({
          callId: message.toolCallId,
          ...Abbreviate.keptOf(shownOf(message)),
          isError: message.isError,
        }),
      ];
    }

    return [];
  });

/** Whether a failed model call says the credential was refused. */
export const isAuthFailure = (message: string) =>
  hasRefusedStatus(message) ||
  /unauthori[sz]ed|authenticat|oauth|invalid[^.]{0,20}(api key|token)|expired[^.]{0,20}token/i.test(
    message,
  );

/**
 * What the chat shows when a run ended without an answer. Pi gives a fixed reason and,
 * for a failed model call, the provider's own error text.
 */
export const unansweredMessage = (reason: string, detail: EffectSchema.Json | undefined) => {
  const text =
    detail === undefined || detail === null
      ? ""
      : EffectSchema.decodeUnknownOption(EffectSchema.String)(detail).pipe(
          Option.getOrElse(() => JSON.stringify(detail)),
        );

  switch (reason) {
    case "model_error":
      return text === "" ? "The model call failed." : `The model call failed: ${text}`;
    case "no_model":
      // Pi's own model list lacks it: the provider was not asked, so this says nothing of the key.
      return `Farstep cannot run ${text === "" ? "this model" : text} yet. Choose another model.`;
    case "turn_limit":
      return "The agent reached its limit of tool rounds for one message.";
    case "aborted":
      return "The turn was stopped.";
    default:
      return `The run ended without an answer (${reason}${text === "" ? "" : `: ${text}`}).`;
  }
};

/** How a turn's submission ended. */
type Settled =
  | { readonly kind: "done" }
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "failed"; readonly reason: string; readonly message: string };

const text = (value: string): ToolText => ({ output: [{ type: "text" as const, text: value }] });

/** A tool's result: text or a picture for the model, and its value for a program that called it. */
type ToolText = Omit<ToolExecutionResult, "output"> & {
  readonly output: Array<TextContent | ImageContent>;
};

/** Whether a program (code mode) makes this call: Pi names those `<call>/c<number>`. */
const fromProgram = (api: { readonly callId: string }) => programOf(api) !== undefined;

const programOf = (api: { readonly callId: string }) => /^(.*)\/c\d+$/.exec(api.callId)?.[1];

/** Why a call did not run. For a program that is an error, so it never takes the note for data. */
const notRun = (api: { readonly callId: string }, why: string): ToolText =>
  fromProgram(api) ? { ...text(`not run: ${why}`), isError: true } : text(`not run: ${why}`);

/** The grant as Pi's credential shape. Refresh happens only in the Credential DO. */
const piCredentialOf = (grant: AccessGrant) =>
  AccessGrant.match(grant, {
    ApiKey: (key) => ({ type: "api_key" as const, key: key.key }),
    Bearer: (bearer) => {
      const credential: OAuthCredential = {
        type: "oauth",
        access: bearer.token,
        refresh: "",
        // Never inside pi-ai's refresh window: its refresh would load the flow file.
        expires: Math.max(bearer.expires, Date.now() + PI_REFRESH_MARGIN_MS),
      };

      if (bearer.accountId !== null) credential["accountId"] = bearer.accountId;

      return credential;
    },
    ClaudeToken: () => undefined,
    AgyCache: () => undefined,
  });

const entryQuery = (after: EntryRecord["id"] | undefined) =>
  after === undefined
    ? { order: "ascending" as const }
    : { order: "ascending" as const, minEntryId: after };

/** Claude Code's tool names, so hook matchers and subagent tool lists written for Claude Code fit. */
const CLAUDE_TOOL_NAMES = new Map([
  ["bash", "Bash"],
  ["read", "Read"],
  ["write", "Write"],
  ["edit", "Edit"],
  ["grep", "Grep"],
  ["glob", "Glob"],
  ["web_search", "WebSearch"],
  ["web_fetch", "WebFetch"],
  ["task", "Task"],
]);

/** A Pi tool's name as Claude Code would call it; MCP tools get the `mcp__` prefix. */
const claudeToolName = (name: string, mcp: boolean) =>
  CLAUDE_TOOL_NAMES.get(name) ?? (mcp ? `mcp__${name}` : name);

/**
 * Run the command hooks of one event in the container and read the result as Claude
 * Code does. `match` is the tool name or SessionStart source; empty runs every hook.
 * Null when the event has no hooks or they could not run.
 */
/** The event-specific fields of a hook's input, named as Claude Code names them. */
interface HookInput {
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly tool_response?: string;
  readonly prompt?: string;
  readonly source?: string;
  readonly stop_hook_active?: boolean;
  readonly last_assistant_message?: string;
}

const runHook = async (
  host: PiHost,
  event: string,
  match: string,
  payload: HookInput,
): Promise<Customize.HookOutcome | null> => {
  if (!host.hooks.includes(event)) return null;

  const body = JSON.stringify({
    session_id: host.threadId,
    cwd: "/workspace",
    hook_event_name: event,
    ...payload,
  });

  const result = await host
    .runPromise(host.sh(Customize.hookCommand(event, match, body)))
    .catch(() => null);

  return result === null ? null : Customize.hookOutcome(result.output);
};

/** Run one tool event's hooks; the reason when they block (or, after the call, give feedback). */
const toolHook = async (host: PiHost, event: string, key: string, payload: HookInput) => {
  const tool = CLAUDE_TOOL_NAMES.get(key) ?? key;
  const outcome = await runHook(host, event, tool, { tool_name: tool, ...payload });

  return outcome?.block ?? null;
};

/**
 * Wait for a tool's work, but not after a stop: the harness ends a stopped turn only when its
 * tools have returned. `end` ends work that would go on by itself, and the stop waits for it.
 */
export const untilStopped = async <A>(
  signal: AbortSignal | undefined,
  work: () => Promise<A>,
  end?: () => Promise<void>,
): Promise<A> => {
  if (signal === undefined) return work();

  signal.throwIfAborted();

  const left = Promise.withResolvers<never>();
  const leave = () => left.reject(signal.reason);

  signal.addEventListener("abort", leave, { once: true });

  try {
    return await Promise.race([work(), left.promise]);
  } catch (error) {
    // What cannot be ended keeps nobody waiting.
    if (signal.aborted) await end?.().catch(() => {});

    throw error;
  } finally {
    // The harness aborts the signal of each call that is over, too.
    signal.removeEventListener("abort", leave);
  }
};

/**
 * Run a tool only when the chat's controls let it; otherwise the model gets why not.
 * PreToolUse hooks can block it, and PostToolUse hooks can add feedback, as in Claude Code.
 * After a stop it starts nothing more; `end` ends a `run` that would go on by itself.
 */
const guarded = async (
  host: PiHost,
  api: { readonly callId: string },
  { abortSignal }: CallContext,
  key: string,
  input: string,
  run: () => Promise<ToolText>,
  end?: () => Promise<void>,
): Promise<ToolText> => {
  const verdict = await untilStopped(abortSignal, () =>
    host.runPromise(host.gate(key, input, programOf(api))),
  );

  if (!verdict.ok) return notRun(api, verdict.message);

  const toolInput: unknown = JSON.parse(input);

  const blocked = await untilStopped(abortSignal, () =>
    toolHook(host, "PreToolUse", key, { tool_input: toolInput }),
  );

  if (blocked !== null) return notRun(api, `a PreToolUse hook blocked it: ${blocked}`);

  const result = await untilStopped(abortSignal, run, end);
  const output = result.output.map((part) => (part.type === "text" ? part.text : "")).join("");

  const feedback = await untilStopped(abortSignal, () =>
    toolHook(host, "PostToolUse", key, {
      tool_input: toolInput,
      tool_response: output.slice(0, 20_000),
    }),
  );

  return feedback === null
    ? result
    : {
        ...result,
        output: [...result.output, { type: "text", text: `\n\nPostToolUse hook: ${feedback}` }],
      };
};

/** The workspace tools' controls keys. */
const WORKSPACE_KEYS = {
  bash: "bash",
  read: "read",
  write: "edit",
  edit: "edit",
} as const;

/** Tools the controls turn off are left out, so the model never sees them. */
const offered = (controls: EffectiveControls, key: string) => decide(controls, key) !== "deny";

/**
 * Read the project's code without a container, or with `script` in the workspace when the code
 * is not to be had here.
 */
const lookIn = <A>(
  host: PiHost,
  path: string,
  here: (
    code: CodeFiles.Reader<RuntimeContext>,
  ) => Effect.Effect<A, CodeFiles.Unfit, RuntimeContext>,
  script: string,
) =>
  host.runPromise(
    Effect.gen(function* () {
      const code = yield* host.code(path);

      if (code !== null) {
        const found = yield* here(code).pipe(
          Effect.map((value) => ({ value })),
          Effect.catchTag("Unfit", () => Effect.succeed(null)),
        );

        if (found !== null) return { here: found.value, shell: null };
      }

      return { here: null, shell: yield* host.sh(script) };
    }),
  );

/** Search for agents that read code without a shell. The others search with bash. */
const searchTools = (host: PiHost) =>
  defineExtension({
    name: "farstep.search",
    tools: [
      defineTool({
        name: "grep",
        description:
          "Search file contents under a folder with an extended regular expression. Returns path:line:text.",
        parameters: obj({ pattern: str(), path: str(), glob: opt(str()) }),
        replay: "safe",
        execute: async (args, api, context) =>
          guarded(host, api, context, "read", JSON.stringify(args), async () => {
            const { here, shell } = await lookIn(
              host,
              args.path,
              (code) => code.grep(args.pattern, args.path, args.glob),
              WorkspaceTools.grepScript(args.pattern, args.path, args.glob),
            );

            if (here !== null) return failedWhen(here.failed, text(here.text));

            return text(shell.output === "" ? "No match." : shell.output);
          }),
      }),
      defineTool({
        name: "glob",
        description:
          "List the files under a folder whose path fits a pattern, such as **/* for all, *.ts at any depth or src/**/*.ts. node_modules is left out.",
        parameters: obj({ pattern: str(), path: str() }),
        replay: "safe",
        execute: async (args, api, context) =>
          guarded(host, api, context, "read", JSON.stringify(args), async () => {
            const { here, shell } = await lookIn(
              host,
              args.path,
              (code) => code.glob(args.pattern, args.path),
              WorkspaceTools.globScript(args.pattern, args.path),
            );

            if (here !== null) return failedWhen(here.failed, text(here.text));

            return text(shell.output === "" ? "No match." : shell.output);
          }),
      }),
    ],
  });

/** Tells the model that a call failed, with the same text. */
const failedWhen = (failed: boolean, result: ToolText): ToolText =>
  failed ? { ...result, isError: true } : result;

/** `sees`: the model takes pictures as input. `only`: the tools to give, when not all. */
const codingTools = (
  host: PiHost,
  controls: EffectiveControls,
  sees: boolean,
  commands: PiCommands.Commands,
  only: ReadonlyArray<string> | null = null,
) => {
  const shell = (script: string) => host.runPromise(host.sh(script));

  const lookAt = async (path: string, mimeType: string): Promise<ToolText> => {
    if (!sees) return text(WorkspaceTools.BLIND);

    const found = await lookIn(
      host,
      path,
      (code) => code.bytes(path, IMAGE_INLINE_BYTES),
      WorkspaceTools.imageScript(path),
    );

    if (found.here !== null)
      return found.here instanceof Uint8Array
        ? { output: [{ type: "image", data: Base64.encode(found.here), mimeType }] }
        : failedWhen(true, text(found.here.text));

    const { exitCode, output } = found.shell;

    return exitCode === 0
      ? { output: [{ type: "image", data: output.trim(), mimeType }] }
      : failedWhen(true, text(output));
  };

  const tools = [
    defineTool({
      name: "bash",
      description: `Run a bash command in the workspace. Each call is a new shell that starts in the same folder: for a worker thread, its repository. Returns the exit code and the output. It stops after timeout_seconds (${WorkspaceTools.COMMAND_SECONDS.usual} when not given, ${WorkspaceTools.COMMAND_SECONDS.most} at most). Start a server or a watcher in the background with "&"; it keeps running for later calls. To search code use \`rg\`.`,
      parameters: obj({ command: str(), timeout_seconds: opt(num()) }),
      execute: async (args, api, context) => {
        const id = crypto.randomUUID();

        return guarded(
          host,
          api,
          context,
          "bash",
          JSON.stringify(args),
          async () =>
            text(
              await commands.run(api, {
                id,
                text: args.command,
                seconds: args.timeout_seconds,
              }),
            ),
          async () => void (await shell(WorkspaceTools.endCommandScript(id))),
        );
      },
    }),
    defineTool({
      name: "read",
      description:
        "Read a file from the workspace. Text comes with line numbers, which are not part of the file; a folder gives its names; a long file comes in parts, so give offset (the first line) and limit to read on. A picture (png, jpg, gif, webp), such as a screenshot, is shown to you.",
      parameters: obj({ path: str(), offset: opt(num()), limit: opt(num()) }),
      replay: "safe",
      execute: async (args, api, context) =>
        guarded(host, api, context, "read", JSON.stringify(args), async () => {
          const picture = WorkspaceTools.imageTypeOf(args.path);

          if (picture !== null) return lookAt(args.path, picture);

          const { here, shell: result } = await lookIn(
            host,
            args.path,
            (code) => code.read(args.path, args.offset, args.limit),
            WorkspaceTools.readScript(args.path, args.offset, args.limit),
          );

          return here === null
            ? failedWhen(result.exitCode !== 0, text(result.output))
            : failedWhen(here.failed, text(here.text));
        }),
    }),
    defineTool({
      name: "write",
      description:
        "Write a whole text file in the workspace, creating directories. To change part of a file, use edit.",
      parameters: obj({ path: str(), content: str() }),
      replay: "safe",
      execute: async (args, api, context) =>
        guarded(host, api, context, "edit", JSON.stringify(args), async () => {
          const { exitCode, output } = await shell(
            WorkspaceTools.thenTypeErrors(
              args.path,
              WorkspaceTools.writeScript(args.path, Base64.encode(args.content)),
            ),
          );

          return exitCode === 0
            ? text(`written\n${output}`.trimEnd())
            : failedWhen(true, text(output));
        }),
    }),
    defineTool({
      name: "edit",
      description:
        "Replace old_text with new_text in a file. old_text must be the exact text of the file, without line numbers, and be there once; set replace_all to change every place.",
      parameters: obj({
        path: str(),
        old_text: str(),
        new_text: str(),
        replace_all: opt(bool()),
      }),
      execute: async (args, api, context) =>
        guarded(host, api, context, "edit", JSON.stringify(args), async () => {
          const result = await shell(
            WorkspaceTools.thenTypeErrors(
              args.path,
              WorkspaceTools.editScript(
                args.path,
                args.old_text,
                args.new_text,
                args.replace_all === true,
              ),
            ),
          );

          return failedWhen(result.exitCode !== 0, text(result.output));
        }),
    }),
  ];

  return defineExtension({
    name: "farstep.workspace",
    tools: tools.filter((tool) => {
      if (only !== null && !only.includes(tool.name)) return false;

      const known = Object.entries(WORKSPACE_KEYS).find(([name]) => name === tool.name)?.[1];

      return known === undefined || offered(controls, known);
    }),
  });
};

/** The task list the owner sees over the message box while the agent works. */
const planTools = defineExtension({
  name: "farstep.plan",
  tools: [
    defineTool({
      name: "update_plan",
      description:
        "Show the owner your task list. Use it for work with three or more steps: send the whole list each time, mark one task in_progress before you start it, and mark it completed as soon as it is done. Not for short answers.",
      parameters: obj({
        plan: arr(obj({ step: str(), status: str() })),
      }),
      replay: "safe",
      callers: ["model"],
      execute: async () => text("The list is shown."),
    }),
  ],
});

/** Web search and fetch, the same names and output format in every Mode A thread. */
const webTools = (host: PiHost, controls: EffectiveControls) =>
  defineExtension({
    name: "farstep.web",
    tools: [
      defineTool({
        name: "web_search",
        description:
          "Search the web for current information. Returns a short summary and the source links. Cite the sources you use as markdown links.",
        parameters: obj({ query: str() }),
        replay: "safe",
        execute: async (args, api, context) =>
          guarded(host, api, context, "web_search", JSON.stringify(args), async () =>
            text(await host.runPromise(host.web.search(args.query))),
          ),
      }),
      defineTool({
        name: "web_fetch",
        description: FETCH_TOOL.description,
        parameters: obj({ url: str(), question: str() }),
        replay: "safe",
        execute: async (args, api, context) =>
          guarded(host, api, context, "web_fetch", JSON.stringify(args), async () =>
            text(await host.runPromise(host.web.fetch(args.url, args.question))),
          ),
      }),
    ].filter((tool) => offered(controls, tool.name)),
  });

/**
 * The tools of each MCP server that the controls allow. A server that can't list its tools is left out.
 * All are asked at once. The result keeps the order of the servers, for the prompt cache.
 */
const mcpGroups = (host: PiHost, controls: EffectiveControls) =>
  Effect.forEach(
    host.mcp.servers,
    (server) =>
      host.mcp.list(server).pipe(
        Effect.map((tools) => ({
          server,
          tools: tools.filter((tool) => offered(controls, mcpToolKey(server, tool.name))),
        })),
        Effect.orElseSucceed((): ToolSearch.ServerTools => ({ server, tools: [] })),
      ),
    { concurrency: "unbounded" },
  );

/** The project's MCP tools as Pi tools. Those of a `deferred` server load through `tool_search`. */
/**
 * The calls of the model's last step, when one of them ends the turn. Pi ends a turn only when each
 * call of the step asks for it, so a call beside that one, such as a note to memory, asks too.
 */
type LastCalls = Set<string>;

const mcpTools = (
  host: PiHost,
  groups: ReadonlyArray<ToolSearch.ServerTools>,
  deferred: ReadonlyArray<ToolSearch.ServerTools>,
  programs: boolean,
  lastCalls: LastCalls,
  commands: PiCommands.Commands,
  /** The model takes pictures as input. */
  sees: boolean,
) =>
  defineExtension({
    name: "farstep.mcp",
    hooks: [
      hook(GenerationTask, {
        afterResponse: (message) => {
          lastCalls.clear();

          for (const id of lastCallsIn(message.content)) lastCalls.add(id);
        },
      }),
    ],
    sections:
      deferred.length === 0
        ? []
        : [
            section(
              "searchable-tools",
              () =>
                `These servers have tools that are not loaded yet. ${programs ? 'For one or two short calls, load the tool with tool_search, then call it. For the same call over many items, or to count, add up, compare or join results, do not load or call the tools one by one: write one codemode program, which calls them without loading (`await api("<server>")` in it shows them) and returns only the answer.' : "When one fits the task, load it with tool_search first, then call it."}\n${ToolSearch.deferredPrompt(deferred)}`,
            ),
          ],
    tools: [
      ...groups.flatMap(({ server, tools }) =>
        tools.map((tool) => {
          const definition = defineTool({
            name: toolName(server, tool.name),
            description: `${server}: ${tool.description ?? tool.name}`.slice(0, 1000),
            // SAFETY: the server's inputSchema is a JSON Schema; the server validates arguments itself.
            parameters: unsafe<Mcp.ToolArguments>(
              (tool.inputSchema ?? { type: "object" }) as PiSchema,
            ),
            execute: async (args, api, context) =>
              guarded(
                host,
                api,
                context,
                mcpToolKey(server, tool.name),
                JSON.stringify(args),
                async (): Promise<ToolText> => {
                  const program = fromProgram(api);
                  let pictures: Array<ImageContent> = [];

                  const result = await host.runPromise(
                    host.mcp.call(server, tool, args, program, (whole) => {
                      if (sees && server === FolderMcp.FOLDER_SERVER)
                        pictures = FolderMcp.picturesOf(whole);
                    }),
                  );

                  if (result.startsWith("error: ") && program)
                    return { ...text(result), isError: true };

                  return {
                    output: [...text(result).output, ...pictures],
                    structuredOutput: CodeMode.valueOf(result),
                    control: {
                      terminate:
                        !result.startsWith("error: ") &&
                        // A Stop hook of the project runs only when the model ends the turn.
                        !host.hooks.includes("Stop") &&
                        // The agent still gets the result of a command in the background.
                        !(await commands.wait()) &&
                        (lastCalls.has(api.callId) ||
                          endsTurn({ server, tool: tool.name, last: args["last"] === true })),
                    },
                  };
                },
              ),
          });

          const scripted = {
            ...definition,
            structuredOutputSchema: CodeMode.RESULT_SCHEMA,
            namespace: { name: server, description: `The connected ${server} server` },
            // A card is for the owner's eyes: the answer needs its own call for it.
            callers: server === CARDS_SERVER ? (["model"] as const) : (["model", "tools"] as const),
          };

          const waits = deferred.some(
            (group) => group.server === server && group.tools.includes(tool),
          );

          return waits ? { ...scripted, deferred: true as const } : scripted;
        }),
      ),
      ...(host.mcp.servers.length === 0 ? [] : resourceTools(host)),
    ],
  });

/**
 * Pi's code mode over this chat's tools, or null when it has no use or is turned off.
 * Each call inside a program is a tool call of its own, with its own gate and hooks.
 */
const codeMode = (
  host: PiHost,
  controls: EffectiveControls,
  groups: ReadonlyArray<ToolSearch.ServerTools>,
  kind: SessionContext["kind"],
) => {
  const connected = groups.flatMap(({ server, tools }) => (tools.length === 0 ? [] : [server]));
  const verdict = decide(controls, CodeMode.CODE_KEY);

  if (!CodeMode.usefulWith(connected, kind) || verdict === "deny") return null;

  const extension = createCodemodeExtension({ sandbox: host.sandbox, models: false });

  if (verdict === "allow") return extension;

  // The owner wants to see each program first.
  return defineExtension({
    ...extension,
    tools: (extension.tools ?? []).map((tool) => ({
      ...tool,
      execute: async (args, api, context) => {
        const asked = await host.runPromise(host.gate(CodeMode.CODE_KEY, JSON.stringify(args)));

        return asked.ok ? tool.execute(args, api, context) : notRun(api, asked.message);
      },
    })),
  });
};

/** MCP resources for the model, as Claude Code offers them: list, then read by URI. */
const resourceTools = (host: PiHost) => [
  defineTool({
    name: "mcp_list_resources",
    description:
      "List the resources and resource templates of the connected MCP servers (server, URI, name).",
    parameters: obj({}),
    replay: "safe",
    execute: async (_args, _api, { abortSignal }) =>
      text(await untilStopped(abortSignal, () => host.runPromise(host.mcp.resources))),
  }),
  defineTool({
    name: "mcp_read_resource",
    description: "Read one MCP resource by its server and URI.",
    parameters: obj({ server: str(), uri: str() }),
    replay: "safe",
    execute: async (args, _api, { abortSignal }) =>
      text(
        await untilStopped(abortSignal, () =>
          host.runPromise(host.mcp.read(args.server, args.uri)),
        ),
      ),
  }),
];

/** The most times Stop hooks may send the agent back to work in one turn. */
const STOP_HOOK_LIMIT = 3;

/** Turn state the hooks share: how often Stop hooks sent the agent back this turn. */
interface HookState {
  stops: number;
}

/**
 * Stop hooks, as in Claude Code: when the agent would end its turn, a hook that blocks
 * (exit code 2 or `decision: "block"`) sends it back to work with the hook's reason.
 */
const stopHooks = (host: PiHost, state: HookState) =>
  defineExtension({
    name: "farstep.hooks",
    hooks: [
      hook(GenerationTask, {
        onYield: async (answer) => {
          if (!host.hooks.includes("Stop") || state.stops >= STOP_HOOK_LIMIT) return undefined;

          const outcome = await runHook(host, "Stop", "", {
            stop_hook_active: state.stops > 0,
            last_assistant_message: answer.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("")
              .slice(-20_000),
          });

          if (outcome === null || outcome.block === null) return undefined;

          state.stops += 1;

          return { kind: "continue" as const, continue: `Stop hook feedback: ${outcome.block}` };
        },
      }),
    ],
  });

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/** The Claude Code tool names of a subagent's `tools:` field, or null when it allows all. */
const toolList = (value: string | undefined) => {
  const names = (value ?? "")
    .split(/[\s,[\]"']+/)
    .map((name) => name.replace(/^-/, ""))
    .filter((name) => name !== "");

  return names.length === 0 ? null : new Set(names);
};

/** Whether a `tools:` list allows a tool; `mcp__server` allows all of that server's tools. */
const allows = (list: ReadonlySet<string>, name: string) =>
  list.has(name) ||
  [...list].some((entry) => entry.startsWith("mcp__") && name.startsWith(`${entry}__`));

/** The text of an answer entry. */
const answerOf = (record: EntryRecord | undefined) =>
  (record?.model ?? [])
    .flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
        : [],
    )
    .join("")
    .trim();

/** A subagent file's text: from the container's `~/.claude`, else from project storage. */
const agentFile = async (host: PiHost, path: string) => {
  const result = await host
    .runPromise(host.sh(`cat -- ${quoteSh(`/root/${path}`)}`))
    .catch(() => null);

  if (result !== null && result.exitCode === 0) return result.output;

  const bytes = await host.runPromise(host.readFile(path));

  return bytes === null ? null : new TextDecoder().decode(bytes);
};

/** What a subagent is told, which tools it gets (null: all) and on which model it runs. */
interface SubagentSetup {
  readonly instructions: string;
  readonly list: ReadonlySet<string> | null;
  readonly model: string;
}

/** The setup of a subagent, or why there is none. A project's file comes first. */
const subagentSetup = async (
  host: PiHost,
  builtIn: ReadonlyArray<PiSubagents.BuiltIn>,
  asked: string,
): Promise<{ readonly setup: SubagentSetup } | { readonly setup: null; readonly why: string }> => {
  const named = ({ name }: { readonly name: string }) => name.toLowerCase() === asked.toLowerCase();
  const own = host.agents.find(({ name }) => name === asked) ?? host.agents.find(named);

  if (own === undefined) {
    const found = builtIn.find(named);

    if (found !== undefined)
      return { setup: { instructions: found.instructions, list: found.tools, model: "" } };

    const names = [...host.agents, ...builtIn].map(({ name }) => name).join(", ");

    return { setup: null, why: `No subagent named ${asked}. Use one of: ${names}.` };
  }

  const file = await agentFile(host, own.path);

  if (file === null)
    return { setup: null, why: `The file of subagent ${own.name} could not be read.` };

  const fields = frontmatter(file);

  return {
    setup: {
      instructions: file.replace(FRONTMATTER, "").trim(),
      list: toolList(fields["tools"]),
      model: fields["model"] ?? "",
    },
  };
};

/** Where the tools of a subagent come from. */
interface ToolSource {
  readonly extension: Extension;
  readonly mcp: boolean;
  /** The main agent does not have it: only for a subagent whose list names one of its tools. */
  readonly listed?: boolean;
}

const toolsOf = ({ extension }: ToolSource) => extension.tools ?? [];

/**
 * Subagents, as Claude Code's Task tool runs them: the built-in ones and those of the project's
 * `.claude/agents`. Each call starts a child conversation with the agent's text as its instructions
 * and only the tools its `tools:` field names (all when it names none), and returns the final
 * answer. A model id with a slash in `model:` picks another model of the same provider.
 */
const subagentExtension = (
  host: PiHost,
  providerId: string,
  builtIn: ReadonlyArray<PiSubagents.BuiltIn>,
  sources: ReadonlyArray<ToolSource>,
  keepOut: ReadonlyArray<Extension>,
  following: PiSubagents.Subagents,
): Extension => {
  const extension: Extension = defineExtension({
    name: "farstep.subagents",
    tools: [
      defineTool({
        name: "task",
        description: [
          "Run a subagent on a self-contained task and get its final answer. It works in a context of its own, so a long search or a side task leaves only the answer in yours. It does not see this conversation: give it everything it needs in the prompt, such as paths and what to give back.",
          "Start several in one step when their tasks do not depend on each other, but never two that change the same files. Do not use one for what a few calls of your own can do, and do not do its work again yourself. The owner does not see its answer.",
          "Subagents:",
          ...[...host.agents, ...builtIn].map((agent) => `- ${agent.name}: ${agent.description}`),
        ].join("\n"),
        parameters: obj({ subagent_type: str(), description: str(), prompt: str() }),
        callers: ["model"],
        // A rerun after a restart finds the same child and the same submission.
        replay: "safe",
        execute: async (args, api, context) =>
          guarded(host, api, context, "task", JSON.stringify(args), async () => {
            const found = await subagentSetup(host, builtIn, args.subagent_type);

            if (found.setup === null) return failedWhen(true, text(found.why));

            const { instructions, list, model } = found.setup;

            const allowed = (source: ToolSource, tool: { readonly name: string }) =>
              // These end the turn of the thread, which is not for a subagent to do.
              !(source.mcp && LAST_TOOLS.has(tool.name)) &&
              (list === null || allows(list, claudeToolName(tool.name, source.mcp)));

            const has = (source: ToolSource) =>
              toolsOf(source).some((tool) => allowed(source, tool));

            const extra = sources.filter(
              (source) => source.listed === true && list !== null && has(source),
            );

            const given = [...sources.filter(({ listed }) => listed !== true), ...extra];

            const removed = given.flatMap((source) =>
              toolsOf(source).filter((tool) => !allowed(source, tool)),
            );

            const child = await api.commit(async (tx) => {
              const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1))
                .items[0];

              if (existing !== undefined) return existing.id;

              const created = await tx.createConversation({
                ownership: { kind: "task", taskId: api.taskId },
              });

              // A named tool is there from the start, also one the main agent has to search for.
              const named = given.flatMap((source) =>
                toolsOf(source).filter(
                  (tool) => list !== null && tool.deferred === true && allowed(source, tool),
                ),
              );

              const change: AgentChange = {
                instructions: `You are the subagent "${args.subagent_type}", started by another agent for one task. Work on it alone, then end with a final answer that reports what you found or did; only that answer goes back.\n\n${WORK_RULES}\n\n${instructions}`,
                extensions: {
                  add: extra.map((source) => source.extension),
                  remove: [
                    extension,
                    ...keepOut,
                    // One with no tool left would still describe them in the prompt.
                    ...given.flatMap((source) => (has(source) ? [] : [source.extension])),
                  ],
                },
                tools: { remove: removed },
                modelTools: { add: named },
              };

              // Claude aliases (sonnet, inherit) mean nothing here; a provider model id does.
              await configure(
                tx,
                created.id,
                model.includes("/")
                  ? { ...change, model: { provider: providerId, modelId: model } }
                  : change,
              );

              return created.id;
            }, context);

            const handle = await api.conversation(child, context);

            if (handle === undefined)
              return failedWhen(true, text("The subagent could not start."));

            following.started(child, api.callId, args.subagent_type);

            try {
              const submission = await handle.submit(
                { type: "input", content: args.prompt, requestId: `task:${api.taskId}` },
                context,
              );

              const settled = await submission.wait(context);

              if (settled.type !== "input" || settled.status !== "done")
                return failedWhen(
                  true,
                  text(
                    `The subagent ended without an answer. ${settled.status === "unanswered" ? unansweredMessage(settled.reason, settled.reason === "no_model" ? model || undefined : settled.detail) : ""}`.trim(),
                  ),
                );

              const answer = await api.commit((tx) => tx.entry(settled.answer), context);

              return text(answerOf(answer) || "The subagent gave no answer.");
            } finally {
              following.ended(child);
            }
          }),
      }),
    ],
  });

  return extension;
};

/** Pi's model registry with the thread's own credential. Refresh stays in the Credential DO. */
const modelsFor = (provider: PiProvider, host: Pick<PiHost, "grant" | "runPromise">) => {
  const providerId = piProviderId[provider];

  const models = createModels({
    credentials: {
      read: (requested) =>
        requested !== providerId
          ? Promise.resolve(undefined)
          : host.runPromise(host.grant.pipe(Effect.map(piCredentialOf))),
      list: () =>
        Promise.resolve([
          { providerId, type: provider === "codex-subscription" ? "oauth" : "api_key" },
        ]),
      modify: (_provider, fn) => fn(undefined),
      delete: () => Promise.resolve(),
    },
  });

  models.setProvider(piProviderOf[provider]());

  return models;
};

/**
 * One MCP sampling request on the thread's own credential and model, after the
 * owner approved it. The messages go as one user message, so no tools run.
 */
export const sample = (
  provider: PiProvider,
  modelId: string,
  host: Pick<PiHost, "grant" | "runPromise">,
  request: SamplingRequest,
) =>
  Effect.tryPromise({
    try: async () => {
      const models = modelsFor(provider, host);
      const model = models.getModel(piProviderId[provider], modelId);

      if (model === undefined) throw new Error(`unknown model ${modelId}`);

      const content =
        request.messages.length === 1 && request.messages[0]?.role === "user"
          ? textOfSamplingContent(request.messages[0].content)
          : request.messages
              .map(
                (message) =>
                  `${message.role === "user" ? "User" : "Assistant"}: ${textOfSamplingContent(message.content)}`,
              )
              .join("\n\n");

      const context: Context = {
        messages: [{ role: "user", content, timestamp: Date.now() }],
      };

      if (request.systemPrompt !== undefined) context.systemPrompt = request.systemPrompt;

      const answer = await models.completeSimple(model, context, {
        maxTokens: Math.min(request.maxTokens ?? 1024, 8192),
      });

      return {
        model: modelId,
        text: answer.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("")
          .trim(),
      };
    },
    catch: (cause) => new AdapterError({ message: `sampling: ${String(cause)}`, retryable: false }),
  });

/**
 * One short completion on an owner credential with no thread, such as a chat
 * title. No tools and no reasoning.
 */
export const completeOnce = (
  provider: PiProvider,
  modelId: string,
  grant: PiHost["grant"],
  prompt: { readonly system: string; readonly user: string; readonly maxTokens: number },
) =>
  Effect.gen(function* () {
    const runtime = yield* Effect.context<RuntimeContext>();

    return yield* Effect.tryPromise({
      try: async () => {
        const models = modelsFor(provider, {
          grant,
          runPromise: (effect) => Effect.runPromiseWith(runtime)(effect),
        });

        const model = models.getModel(piProviderId[provider], modelId);

        if (model === undefined) throw new Error(`unknown model ${modelId}`);

        const answer = await models.completeSimple(
          model,
          {
            systemPrompt: prompt.system,
            messages: [{ role: "user", content: prompt.user, timestamp: Date.now() }],
          },
          { maxTokens: prompt.maxTokens },
        );

        return answer.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("")
          .trim();
      },
      catch: (cause) =>
        new AdapterError({ message: `completion: ${String(cause)}`, retryable: false }),
    });
  });

/** A tool of `lookAndAnswer`. It only reads. */
export interface LookTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: object;
  readonly run: (args: JsonObject) => Effect.Effect<CodeFiles.Said, never, RuntimeContext>;
}

export interface Look {
  readonly system: string;
  readonly user: string;
  readonly tools: ReadonlyArray<LookTool>;
  readonly seconds: number;
  /** Each call that gave something. */
  readonly onCall: (name: string, args: JsonObject) => void;
  /** The use of each model call, also when no answer comes. */
  readonly onUsage: (
    usage: Omit<Extract<AgentEvent, { _tag: "Usage" }>, "_tag">,
  ) => Effect.Effect<void, never, RuntimeContext>;
}

/** After this many steps, or this much text from its tools, the model has to answer. */
const LOOK = { steps: 24, characters: 300_000 } as const;

/**
 * One answer from a model that looks around first, with no thread of its own: the side chat.
 * Nothing is stored, so a restart loses the answer and the person asks again.
 */
export const lookAndAnswer = (
  provider: PiProvider,
  modelId: string,
  grant: PiHost["grant"],
  look: Look,
) =>
  Effect.gen(function* () {
    const runtime = yield* Effect.context<RuntimeContext>();

    const runPromise = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
      Effect.runPromiseWith(runtime)(effect);

    return yield* Effect.tryPromise({
      try: async (left) => {
        const models = modelsFor(provider, { grant, runPromise });
        const model = models.getModel(piProviderId[provider], modelId);

        if (model === undefined) throw new Error(`unknown model ${modelId}`);

        const signal = AbortSignal.any([left, AbortSignal.timeout(look.seconds * 1000)]);
        const level = thinkingOf(model, null);

        const options =
          level === null || level === "off" ? { signal } : { signal, reasoning: level };

        const messages: Array<Message> = [{ role: "user", content: look.user, timestamp: 0 }];

        let read = 0;

        for (let step = 1; ; step++) {
          const last = step >= LOOK.steps || read >= LOOK.characters;

          const said = await models.completeSimple(
            model,
            {
              systemPrompt: look.system,
              messages,
              tools: look.tools.map(({ description, name, parameters }) => ({
                name,
                description,
                parameters,
              })),
            },
            last && look.tools.length > 0 ? { ...options, toolChoice: "none" } : options,
          );

          await runPromise(
            look.onUsage({
              inputTokens: said.usage.input,
              outputTokens: said.usage.output,
              cacheReadTokens: said.usage.cacheRead,
              cacheWriteTokens: said.usage.cacheWrite,
              costUsd: said.usage.cost.total,
            }),
          );

          if (said.stopReason === "error" || said.stopReason === "aborted")
            throw new Error(said.errorMessage ?? said.stopReason);

          const calls = said.content.filter((part) => part.type === "toolCall");

          if (calls.length === 0 || last)
            return said.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join("")
              .trim();

          messages.push(said);

          const results = await Promise.all(
            calls.map(async (call) => {
              const tool = look.tools.find(({ name }) => name === call.name);

              const result =
                tool === undefined
                  ? { failed: true, text: `There is no tool ${call.name}.` }
                  : await runPromise(tool.run(call.arguments));

              if (!result.failed) look.onCall(call.name, call.arguments);

              return { call, result };
            }),
          );

          signal.throwIfAborted();

          for (const { call, result } of results) {
            read += result.text.length;
            messages.push({
              role: "toolResult",
              toolCallId: call.id,
              toolName: call.name,
              content: [{ type: "text", text: result.text }],
              isError: result.failed,
              timestamp: 0,
            });
          }
        }
      },
      catch: (cause) =>
        new AdapterError({ message: `side chat: ${String(cause)}`, retryable: false }),
    });
  });

const quoteSh = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * How long the model thinks. Pi reads no level as "off" and asks the provider for no thinking
 * at all, so a chat with no effort of its own names one: agents that did not think answered
 * from memory where they had to look something up.
 */
export const thinkingOf = (model: Model<Api> | undefined, effort: Effort | null) =>
  model === undefined ? effort : clampThinkingLevel(model, effort ?? "medium");

/** Mode A: the loop, transcript and queue live in the Thread DO, in Pi Durable. */
export const piAdapter = (provider: PiProvider, host: PiHost): Adapter => ({
  provider,
  mode: "A",
  open: (context: SessionContext) =>
    Effect.gen(function* () {
      const ctx = BACKGROUND_CONTEXT;
      const providerId = piProviderId[provider];
      const models = modelsFor(provider, host);

      const registry = createRegistry();
      const model = models.getModel(providerId, context.model);
      const sees = model?.input.includes("image") === true;
      /** Known when the conversation is open, further down. */
      let conversationId: PiConversationId | undefined;

      const commands = PiCommands.make({
        generation: context.generation,
        conversationId: () => conversationId,
        sh: (script) => host.runPromise(host.sh(script)),
        get: () => host.runPromise(host.moved.get),
        put: (moved) => host.runPromise(host.moved.put(moved)),
      });

      const workspace = codingTools(host, context.controls, sees, commands);
      const window = model?.contextWindow ?? null;
      const groups = yield* mcpGroups(host, context.controls);
      const deferred = ToolSearch.deferredTools(groups, window, context.kind);
      const code = codeMode(host, context.controls, groups, context.kind);
      const mcp = mcpTools(host, groups, deferred, code !== null, new Set(), commands, sees);
      const search = deferred.length === 0 ? null : createToolSearchExtension();
      const web = webTools(host, context.controls);

      // Hooks beyond tool events, and subagents, need the workspace: worker threads only.
      const worker = context.kind === "worker";
      const hookState: HookState = { stops: 0 };
      const hooks = stopHooks(host, hookState);

      /** Known when the harness is open, further down. */
      let withChildren: Harness | undefined;

      const following = PiSubagents.make({
        entries: async (id, after, limit) => {
          const child = await withChildren?.conversation(id, ctx);
          const page = await child?.entries(entryQuery(after), limit, undefined, ctx);

          return page?.items ?? [];
        },
        eventsOf: (entry) => modelEventsOf(entry, null),
      });

      const lookup = worker && context.folder !== true ? searchTools(host) : null;

      const subagents = worker
        ? subagentExtension(
            host,
            providerId,
            PiSubagents.builtInBeside(host.agents, offered(context.controls, "read")),
            [
              ...(context.folder === true ? [] : [{ extension: workspace, mcp: false }]),
              { extension: mcp, mcp: true },
              { extension: web, mcp: false },
              ...(search === null ? [] : [{ extension: search, mcp: false }]),
              ...(code === null ? [] : [{ extension: code, mcp: false }]),
              ...(lookup === null ? [] : [{ extension: lookup, mcp: false, listed: true }]),
            ],
            // The task list is the one of the thread.
            [hooks, commands.extension, planTools],
            following,
          )
        : null;

      const extensions = [
        // Before the Stop hooks: the work is not over while a command runs.
        ...(worker && context.folder !== true ? [workspace] : []),
        ...(worker ? [planTools, commands.extension] : []),
        ...(context.kind === "reviewer" ? [workspace, searchTools(host), commands.extension] : []),
        ...(context.kind === "orchestrator" && host.readsCode && offered(context.controls, "read")
          ? [codingTools(host, context.controls, sees, commands, ["read"]), searchTools(host)]
          : []),
        mcp,
        ...(search === null ? [] : [search]),
        web,
        ...(code === null ? [] : [code]),
        ...(worker && host.hooks.includes("Stop") ? [hooks] : []),
        ...(subagents === null ? [] : [subagents]),
      ];

      for (const extension of extensions) registry.install(extension);

      // Only subagents have it, so it is not in the list of the main conversation.
      if (lookup !== null) registry.install(lookup);

      const harness = yield* Effect.tryPromise({
        try: async () =>
          Harness.open(
            await openDurableObjectSqliteStorage(host.storage),
            { models, registry },
            ctx,
          ),
        catch: (cause) =>
          new AdapterError({ message: `harness open: ${String(cause)}`, retryable: true }),
      });

      withChildren = harness;

      const agent = {
        model: { provider: providerId, modelId: context.model },
        instructions: context.systemPrompt,
        extensions,
      };

      // A rewind or fork starts a new generation, with a conversation of its own: a copy of the
      // earlier one up to that point, or an empty one that gets the earlier turns as text.
      const known =
        context.generation === 0 ? undefined : yield* host.conversations.get(context.generation);

      const { from, sessionId } = context;

      const copied = async () =>
        from === null || sessionId === null
          ? undefined
          : copyAt(harness, { sessionId, at: from }, agent, ctx).catch(() => undefined);

      const conversation = yield* Effect.tryPromise({
        try: async () => {
          if (context.generation === 0) return harness.root(ctx, { agent });

          const existing = known === undefined ? undefined : await harness.conversation(known, ctx);

          return (
            existing ??
            (await copied()) ??
            (await harness.createConversation({ ownership: { kind: "ownerless" }, agent }, ctx))
          );
        },
        catch: (cause) =>
          new AdapterError({ message: `conversation: ${String(cause)}`, retryable: true }),
      });

      conversationId = conversation.id;

      if (context.generation > 0 && known !== conversation.id)
        yield* host.conversations.put(context.generation, conversation.id);

      // The chat's effort, as the model's nearest thinking level.
      const thinkingLevel = thinkingOf(model, context.controls.effort);

      // The extensions too: a conversation keeps the list it was made with, and tool search
      // comes and goes with the connected servers. And when it compacts, for this model's window.
      yield* Effect.tryPromise({
        try: () =>
          conversation.configure(
            context.fresh === true
              ? {
                  extensions,
                  thinkingLevel,
                  compaction: { enabled: false },
                  instructions: context.systemPrompt,
                }
              : {
                  extensions,
                  thinkingLevel,
                  compaction: ContextBudget.compactionFor(window, context.kind),
                },
            ctx,
          ),
        catch: (cause) =>
          new AdapterError({ message: `thinking level: ${String(cause)}`, retryable: true }),
      });

      let lastEntryId: EntryRecord["id"] | undefined;
      let lastText = "";
      let submissionId: Submission["id"] | undefined;
      /** Set by a `/compact` turn: the events it ends with, in place of a submission's. */
      let compacted: ReadonlyArray<AgentEvent> | undefined;

      const newEntries = Effect.tryPromise({
        try: async () => {
          const open = following.open();
          const page = await conversation.entries(entryQuery(lastEntryId), 200, undefined, ctx);

          const fresh = page.items.filter((item) => item.id !== lastEntryId);
          const last = fresh.at(-1);

          // Before the entries count as read: a read that fails must lose none of them.
          const steps = await following.read(open);

          if (last !== undefined) lastEntryId = last.id;

          return { entries: fresh, steps };
        },
        catch: (cause) =>
          new AdapterError({ message: `entries: ${String(cause)}`, retryable: true }),
      });

      /** The turn this session reads for, and whether its cursor is the one in storage. */
      let activeTurn = "";
      /** An idle session is stopped too, when its thread is resolved: no answer is cut then. */
      let answering = false;

      /**
       * Start reading after the newest entry. One read from the newest end: a page from the
       * oldest end would stop inside a long transcript, and its other entries would come
       * out again as if the agent had just written them.
       */
      const markSeen = Effect.tryPromise({
        try: async () => {
          const page = await conversation.entries({ order: "descending" }, 1, undefined, ctx);
          const newest = page.items[0];

          if (newest !== undefined) lastEntryId = newest.id;
        },
        catch: (cause) =>
          new AdapterError({ message: `entries: ${String(cause)}`, retryable: true }),
      });

      /** The text of one transcript entry, for the report of a turn whose reader started again. */
      const textOfEntry = async (id: EntryRecord["id"]) => {
        const page = await conversation.entries(
          { order: "ascending", minEntryId: id, maxEntryId: id },
          1,
          undefined,
          ctx,
        );

        return page.items
          .flatMap((item) => eventsOf(item, null))
          .flatMap((event) => (AgentEvent.guards.Text(event) ? [event.text] : []))
          .join("\n\n");
      };

      // The answer in progress. The harness commits it about ten times a second; a watch
      // keeps the newest copy here, and each poll sends on what is new.
      let partial = "";
      let partialSent = "";
      /** The page in progress, and what the thread was told of it. */
      let page: string | null = null;
      let pageSent: string | null = null;
      /** Partial text went out and was then taken back: wait for the entry before more. */
      let partialHeld = false;
      let watching: ConversationWatch | undefined;

      const watchPartial = Effect.tryPromise(async () => {
        if (watching !== undefined) return;

        const handle = await conversation.watch(ctx, { min: 1 });

        handle.start((call) => {
          if (call.kind === "value") {
            partial = partialText(call.value.docs["pi.live"]);
            page = partialPage(call.value.docs["pi.live"]);
          }

          return Promise.resolve();
        });
        watching = handle;
      }).pipe(Effect.ignore);

      const unwatchPartial = Effect.promise(async () => {
        const handle = watching;

        watching = undefined;
        partial = "";
        partialSent = "";
        partialHeld = false;
        page = null;
        pageSent = null;
        await handle?.stop().catch(() => undefined);
      });

      /** The new part of the answer in progress, after the entries of this poll went out. */
      const pageEvents = (): ReadonlyArray<AgentEvent> => {
        if (page === pageSent) return [];

        pageSent = page;

        return [AgentEvent.cases.Making.make({ title: page })];
      };

      const partialEvents = (wroteText: boolean): ReadonlyArray<AgentEvent> => {
        const now = partial;

        if (wroteText || now === "") {
          // An entry took the place of the partial text, or the harness dropped it.
          partialHeld = !wroteText && (partialHeld || partialSent !== "");
          partialSent = "";

          return [];
        }

        if (partialHeld || now.length <= partialSent.length || !now.startsWith(partialSent))
          return [];

        const added = now.slice(partialSent.length);

        partialSent = now;

        return [AgentEvent.cases.TextDelta.make({ text: added })];
      };

      // SessionStart hooks run before the first message this session sends.
      let sessionStarted = false;
      // Why a UserPromptSubmit hook blocked the last message; the turn then ends at once.
      let blocked: string | undefined;

      /**
       * SessionStart and UserPromptSubmit hooks for a new message, as in Claude Code: their
       * output is context added to the message, and a blocking prompt hook stops it.
       */
      const promptHooks = async (prompt: string) => {
        hookState.stops = 0;

        if (!worker) return { block: null, context: "" };

        const notes: Array<string> = [];

        if (!sessionStarted) {
          sessionStarted = true;

          const start = await runHook(
            host,
            "SessionStart",
            lastEntryId === undefined ? "startup" : "resume",
            {
              source: lastEntryId === undefined ? "startup" : "resume",
            },
          );

          if (start !== null && start.context !== "") notes.push(start.context);
        }

        const outcome = await runHook(host, "UserPromptSubmit", "", { prompt });

        if (outcome !== null && outcome.context !== "") notes.push(outcome.context);

        return { block: outcome?.block ?? null, context: notes.join("\n\n") };
      };

      /** `/compact`: summarize the older turns in place, as Claude Code does. */
      const compact = (instructions: string | null) =>
        Effect.tryPromise({
          try: async () => {
            submissionId = undefined;

            const task = await conversation.compact(instructions ?? undefined, ctx);

            await harness.waitForTask(task, ctx);

            const view = await conversation.context(ctx);

            // About four characters a token: a fair guess until the next model call reports it.
            const estimate = Math.round(
              (JSON.stringify(view.messages).length + context.systemPrompt.length) / 4,
            );

            compacted = [
              AgentEvent.cases.Text.make({
                text: "Compacted the conversation: earlier turns are now a summary.",
              }),
              AgentEvent.cases.Context.make({ usedTokens: estimate, windowTokens: window }),
              AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null }),
            ];
          },
          catch: (cause) =>
            new AdapterError({ message: `compact: ${String(cause)}`, retryable: true }),
        });

      const abortRun = async () => {
        try {
          // The text is read before the abort: the harness drops it then.
          if (answering)
            await host.runPromise(
              host.stopped.put({ generation: context.generation, text: partial }),
            );

          await Promise.all([conversation.abort(ctx), commands.stop()]);
        } catch {
          // The next message goes on also when the stop failed.
        }
      };

      let stopping: Promise<void> | undefined;

      /** A second stop joins the first: one of its own would end the message that came between. */
      const stopNow = () => {
        stopping ??= abortRun().finally(() => {
          stopping = undefined;
        });

        return stopping;
      };

      /**
       * A message waits for the stop before it. The harness queues one that comes while a run is
       * being aborted, and starts no run for it after that.
       */
      const afterStopping = Effect.promise(() => stopping ?? Promise.resolve());

      const submit = (input: TurnInput, fresh: boolean) => {
        const command = compactCommand(input.text);

        compacted = undefined;

        return command === null ? submitInput(input, fresh) : compact(command.instructions);
      };

      const filesOf = (input: TurnInput) =>
        host.runPromise(
          Effect.forEach(input.attachments, (file) =>
            host.readFile(file.path).pipe(Effect.map((bytes) => ({ file, bytes }))),
          ),
        );

      const submitInput = (input: TurnInput, fresh: boolean) =>
        Effect.tryPromise({
          try: async () => {
            const hooked = fresh ? await promptHooks(input.text) : { block: null, context: "" };

            if (hooked.block !== null) {
              blocked = hooked.block;
              submissionId = undefined;

              return;
            }

            // The copy could not be made, so the conversation is empty: the turns come as text.
            const lost = from !== null && lastEntryId === undefined;
            const before = lost ? await host.runPromise(host.earlier(input.text)) : "";
            const message = `${before}${withoutParts(input.text)}`;

            const prompt =
              hooked.context === ""
                ? message
                : `${message}\n\n<hook-context>\n${hooked.context}\n</hook-context>`;

            const cut = await host.runPromise(host.stopped.get);
            const expanded = await host.runPromise(host.mcp.expand(prompt));

            // A new context for this turn. Only on the first delivery: a resubmit after eviction
            // has the same request id, and the reset it would add could hide its own message.
            if (fresh && input.newContext === true) await conversation.reset(undefined, ctx);

            const told =
              cut?.generation === context.generation ? afterStop(expanded, cut.text) : expanded;

            const submission = await conversation.submit(
              {
                type: "input",
                content: userContent(told, await filesOf(input)),
                requestId: input.requestId,
              },
              ctx,
            );

            submissionId = submission.id;
            answering = true;

            if (cut !== undefined) await host.runPromise(host.stopped.put(null));
          },
          catch: (cause) =>
            new AdapterError({ message: `submit: ${String(cause)}`, retryable: true }),
        });

      /**
       * A steer: the harness places it after the current tool round. It refuses one that
       * comes when the run is over, and the message then opens the next turn. So does one
       * in a worker with prompt hooks, which may block it.
       */
      const join = (input: TurnInput) =>
        worker && host.hooks.includes("UserPromptSubmit")
          ? Effect.succeed(false)
          : Effect.tryPromise(async () => {
              const submission = await commands.join(
                async () => {
                  const expanded = await host.runPromise(host.mcp.expand(input.text));

                  return conversation.submit(
                    {
                      type: "input",
                      content: userContent(expanded, await filesOf(input)),
                      requestId: input.requestId,
                      whenBusy: "steer",
                      whenIdle: "reject",
                    },
                    ctx,
                  );
                },
                input.patience,
                ctx,
              );

              // One that comes while the last answer is written gets an answer of its own
              // after it: the turn ends with the newest message, not with the first.
              submissionId = submission.id;

              return true;
            }).pipe(Effect.catch(() => Effect.succeed(false)));

      const settled = Effect.suspend(() =>
        blocked !== undefined
          ? Effect.sync(() => {
              const reason = blocked;
              blocked = undefined;

              return Option.some<Settled>({ kind: "blocked", reason: reason ?? "" });
            })
          : submissionId === undefined
            ? Effect.succeed(Option.none<Settled>())
            : Effect.tryPromise({
                try: async () => {
                  const submission =
                    submissionId === undefined
                      ? undefined
                      : await harness.submission(submissionId, ctx);

                  const record =
                    submission === undefined ? undefined : await submission.status(ctx);

                  if (record === undefined) return Option.none<Settled>();

                  if (record.status === "unanswered")
                    return Option.some<Settled>({
                      kind: "failed",
                      reason: record.reason,
                      // Pi gives no detail when it does not know the model, so name it here.
                      message: unansweredMessage(
                        record.reason,
                        record.reason === "no_model" ? context.model : record.detail,
                      ),
                    });

                  if (record.status !== "done") return Option.none<Settled>();

                  // The answer is read by its id: a reader that started again after a
                  // restart did not see it go by, and the report is this text.
                  if (record.answer !== undefined) {
                    const answer = await textOfEntry(record.answer);

                    if (answer !== "") lastText = answer;
                  }

                  return Option.some<Settled>({ kind: "done" });
                },
                catch: (cause) =>
                  new AdapterError({ message: `status: ${String(cause)}`, retryable: true }),
              }),
      );

      /** For the session inspector. A turn does not fail for it. */
      const filled = Effect.tryPromise(async () => {
        const view = await conversation.context(ctx);

        const summaries = new Set(
          view.entries.flatMap((entry, index) =>
            entry.kind === COMPACTION_ENTRY ? (view.contributions[index] ?? []) : [],
          ),
        );

        return [
          AgentEvent.cases.Filled.make({
            parts: Inspect.partsOfRequest(view.messages, summaries),
          }),
        ];
      }).pipe(Effect.orElseSucceed((): ReadonlyArray<AgentEvent> => []));

      const polled: AgentSession["stream"] = Stream.fromEffectSchedule(
        Effect.zip(newEntries, settled),
        Schedule.spaced("100 millis"),
      ).pipe(
        Stream.takeUntil(([, done]) => Option.isSome(done)),
        // Kept before the entries go on: a reader that starts again takes none twice.
        Stream.tap(([{ entries, steps }]) =>
          Effect.gen(function* () {
            if (activeTurn === "") return;

            if (entries.length > 0 && lastEntryId !== undefined)
              yield* host.cursor.put(activeTurn, lastEntryId);

            if (steps.length > 0) yield* host.followed.put(activeTurn, following.kept());
          }),
        ),
        Stream.flatMap(([{ entries, steps }, done]) => {
          const written = PiSubagents.inOrder([
            ...entries.map((entry) => ({ id: entry.id, events: eventsOf(entry, window) })),
            ...steps,
          ]);

          const events = [
            ...written,
            ...(entries.length === 0 || lastEntryId === undefined
              ? []
              : [
                  AgentEvent.cases.Session.make({
                    sessionId: String(conversation.id),
                    at: String(lastEntryId),
                  }),
                ]),
            // After the entries: the end of a command comes after the note that it goes on.
            ...commands.takeEvents(),
            ...partialEvents(written.some(AgentEvent.guards.Text)),
            ...pageEvents(),
          ];

          const end = Option.match(done, {
            onNone: (): ReadonlyArray<AgentEvent> => [],
            onSome: (how): ReadonlyArray<AgentEvent> => {
              if (how.kind === "blocked")
                return [
                  AgentEvent.cases.Text.make({
                    text: `A UserPromptSubmit hook blocked this message: ${how.reason}`,
                  }),
                  AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null }),
                ];

              if (how.kind === "done")
                return [AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null })];

              return [
                AgentEvent.cases.TurnEnded.make({
                  stopReason: how.reason === "aborted" ? "interrupted" : "error",
                  error: how.message,
                }),
              ];
            },
          });

          return Stream.fromIterable([...events, ...end]);
        }),
        Stream.mapEffect((event) =>
          AgentEvent.guards.TurnEnded(event)
            ? Effect.map(filled, (all): ReadonlyArray<AgentEvent> => [...all, event])
            : Effect.succeed([event]),
        ),
        Stream.flatMap((all) => Stream.fromIterable(all)),
        Stream.tap((event) =>
          Effect.sync(() => {
            if (AgentEvent.guards.Text(event)) lastText = event.text;

            if (AgentEvent.guards.TurnEnded(event)) answering = false;
          }),
        ),
        Stream.mapEffect((event) =>
          AgentEvent.guards.TurnEnded(event) &&
          event.stopReason === "error" &&
          event.error !== null &&
          isAuthFailure(event.error)
            ? Effect.fail(new CredentialRejected({ reason: event.error, byProvider: true }))
            : Effect.succeed(event),
        ),
      );

      const stream: AgentSession["stream"] = Stream.suspend(() =>
        compacted === undefined
          ? Stream.fromEffect(watchPartial).pipe(
              Stream.flatMap(() => polled),
              Stream.ensuring(unwatchPartial),
            )
          : Stream.fromIterable(compacted),
      );

      const session: AgentSession = {
        start: markSeen,
        send: (input) =>
          Effect.gen(function* () {
            // Before the newest entry is read: a stop still writes entries of the turn that it ends.
            yield* afterStopping;
            yield* markSeen;

            activeTurn = input.requestId;
            lastText = "";
            following.begin([]);

            yield* host.cursor.put(input.requestId, lastEntryId ?? null);
            yield* Effect.promise(commands.forget);
            yield* submit(input, true);
          }),
        // `requestId` makes a resubmit after eviction return the same submission; hooks ran already.
        resume: (input) =>
          Effect.gen(function* () {
            yield* afterStopping;

            // A session that did not read this turn before (a restarted object) goes on from
            // the entry the last reader kept, not from the newest one.
            if (activeTurn !== input.requestId) {
              const kept = yield* host.cursor.get(input.requestId);

              if (kept !== undefined) lastEntryId = kept ?? undefined;

              following.begin(yield* host.followed.get(input.requestId));

              activeTurn = input.requestId;
            }

            yield* submit(input, false);
          }),
        stream,
        join,
        waits: Effect.promise(commands.wait),
        stop: Effect.promise(stopNow),
        answer: Effect.sync(() => lastText),
      };

      return session;
    }),
});
