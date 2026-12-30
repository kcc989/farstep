import type { RuntimeContext } from "alchemy";
import { CONTEXT_HOST } from "@farstep/contract/Project";
import { compactCommand } from "@farstep/contract/Thread";
import * as Abbreviate from "../lib/Abbreviate.ts";
import { CARRY_OPEN, withoutParts } from "../lib/Recent.ts";
import { A_PAGE, writesArtifact } from "../lib/Artifacts.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { decide, type EffectiveControls } from "@farstep/contract/Controls";
import { claudeArgs } from "../lib/Approvals.ts";
import { ORCHESTRATOR_CAP } from "../lib/ContextBudget.ts";
import * as AgyHook from "../lib/AgyHook.ts";
import * as BackgroundWork from "../lib/BackgroundWork.ts";
import * as Prompt from "../lib/Prompt.ts";
import { AccessGrant } from "../lib/Secrets.ts";
import * as ShellText from "../lib/ShellText.ts";
import * as Stalled from "../lib/Stalled.ts";
import {
  AdapterError,
  AgentEvent,
  attachmentDir,
  attachmentNote,
  CredentialRejected,
  hasRefusedStatus,
  type Adapter,
  type AgentSession,
  type SessionContext,
  type TurnInput,
} from "./Adapter.ts";

/** What the Thread DO gives a Mode B adapter: its container, its grant, its saved progress. */
export interface CliHost {
  readonly grant: Effect.Effect<AccessGrant, AdapterError, RuntimeContext>;
  /** Ensure the container runs and the workspace is restored. True when it was (re)started. */
  readonly ensureContainer: Effect.Effect<boolean, AdapterError, RuntimeContext>;
  /** Run a shell script; the env map goes to that one process only. */
  readonly sh: (
    script: string,
    env?: Readonly<Record<string, string>>,
  ) => Effect.Effect<{ exitCode: number; output: string }, AdapterError, RuntimeContext>;
  /** Persisted tail position: the next log line to read for a turn. */
  readonly offset: (turnId: string) => Effect.Effect<number, never, RuntimeContext>;
  readonly saveOffset: (turnId: string, line: number) => Effect.Effect<void, never, RuntimeContext>;
  /** The newest running cost total a CLI conversation reported, and which conversation. */
  readonly costSeen: Effect.Effect<CostSeen | undefined, never, RuntimeContext>;
  readonly saveCostSeen: (seen: CostSeen) => Effect.Effect<void, never, RuntimeContext>;
  /** The conversation before the message `text`, as text for a CLI that has lost its own copy. */
  readonly earlier: (text: string) => Effect.Effect<string, never, RuntimeContext>;
}

export interface CostSeen {
  readonly sessionId: string;
  readonly totalUsd: number;
}

/** In place of the id of a copy that the CLI makes now: its count goes on from the first one's. */
export const COPY = "copy";

/**
 * The cost of one turn, from a CLI that reports the running total of its conversation.
 * A total below the last one seen is a conversation whose count started again.
 */
export const turnCost = (seen: CostSeen | undefined, sessionId: string, totalUsd: number) => {
  const before =
    seen?.sessionId === sessionId || seen?.sessionId === COPY ? (seen?.totalUsd ?? 0) : 0;

  return totalUsd >= before ? totalUsd - before : totalUsd;
};

const { quote } = ShellText;

const CHAT_TURN = "/opt/farstep/bin/chat-turn";

/** Shell: end the process that stays open between turns, if there is one. */
const END_OPEN = `{ [ ! -x ${CHAT_TURN} ] || ${CHAT_TURN} --end; } && `;

/**
 * The scripts in the container name a turn's files after its id. The id of one of Farstep's own
 * messages can hold a repository (`review:…:acme/app:1`), and a file name can hold no slash.
 */
const turnIdOf = (input: Pick<TurnInput, "requestId">) => input.requestId.replaceAll("/", "%2F");

/**
 * Shell: says where work that the CLI began by itself is. "here": in its own log, which ended or
 * is still written. "joined": in the turn of a message. "gone": its workspace stopped.
 */
export const findWork = (turnId: string, dir = "/var/farstep") => {
  const file = `${dir}/turn-${quote(turnId)}`;

  return `if [ -f ${file}.joined ]; then echo joined; elif [ -f ${file}.jsonl ] && { [ -f ${file}.exit ] || kill -0 "$(cat ${file}.pid)"; } 2>/dev/null; then echo here; else echo gone; fi`;
};

const EXIT_MARK = '\n{"type":"farstep_exit"';

/**
 * One `read-turn` answer: the log's complete new lines, and the exit line once the turn
 * is over. A line the CLI is still writing has no newline yet and waits for the next read.
 */
export const parseTurnRead = (text: string) => {
  const mark = text.lastIndexOf(EXIT_MARK);
  const body = mark === -1 ? text : text.slice(0, mark);
  const pieces = body.split("\n");
  const open = pieces.pop() ?? "";

  return mark === -1
    ? { lines: pieces, exit: null }
    : {
        // The turn is over: a last line without a newline is all there will be.
        lines: open === "" ? pieces : [...pieces, open],
        exit: (text.slice(mark + 1).split("\n")[0] ?? "").trim(),
      };
};

/** The error of a turn that ended with this exit code, or null. */
const endOf = (code: number | undefined) => {
  if (code === 0) return null;

  if (code === Stalled.HUNG) return Stalled.HUNG_TEXT;

  return code === Stalled.KILLED ? Stalled.KILLED_TEXT : `exit ${code ?? -1}`;
};

/** How long one `read-turn` waits in the container for a new line. */
const READ_WAIT_MS = 2000;

/** The pause between reads when the container has an older `read-turn` that does not wait. */
const OLD_READ_EVERY_MS = 700;

/**
 * A turn's log lines from line `from`, as they are written. The log is read with short
 * commands, which do not depend on how the container delivers a long command's output.
 * Each read waits in the container for a new line, so a line arrives when it is written.
 * The exit line comes last and is not a log line.
 */
export const turnLines = (
  sh: (script: string) => Effect.Effect<{ output: string }, AdapterError, RuntimeContext>,
  turnId: string,
  from: number,
): Stream.Stream<{ text: string; log: boolean }, AdapterError, RuntimeContext> => {
  let next = from;

  const read = Effect.gen(function* () {
    const asked = Date.now();
    const out = yield* sh(`/opt/farstep/bin/read-turn ${quote(turnId)} ${next} ${READ_WAIT_MS}`);
    const got = parseTurnRead(out.output);

    next += got.lines.length;

    // An empty answer that came at once is from a `read-turn` that does not wait.
    const early = OLD_READ_EVERY_MS - (Date.now() - asked);

    if (got.lines.length === 0 && got.exit === null && early > 0)
      yield* Effect.sleep(`${early} millis`);

    return got;
  });

  return Stream.fromEffectRepeat(read).pipe(
    Stream.takeUntil((got) => got.exit !== null),
    Stream.flatMap((got) =>
      Stream.fromIterable([
        ...got.lines.map((text) => ({ text, log: true })),
        ...(got.exit === null ? [] : [{ text: got.exit, log: false }]),
      ]),
    ),
  );
};

// Claude Code `--output-format stream-json` and Gemini-lineage `stream-json` events.
const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Json),
  tool_use_id: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Json),
  is_error: Schema.optional(Schema.Boolean),
});

const ClaudeUsage = Schema.Struct({
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_input_tokens: Schema.optional(Schema.Number),
  cache_creation_input_tokens: Schema.optional(Schema.Number),
});

const Line = Schema.Struct({
  type: Schema.String,
  subtype: Schema.optional(Schema.String),
  uuid: Schema.optional(Schema.String),
  session_id: Schema.optional(Schema.String),
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  code: Schema.optional(Schema.Number),
  /** `farstep_exit`: the messages that the turn took and its agent did not read. */
  unread: Schema.optional(Schema.Array(Schema.String)),
  /** `farstep_background`: all that runs in the background, from `chat-turn`. */
  tasks: Schema.optional(Schema.Array(Schema.Json)),
  /** `farstep_background_end`: the call that started what ended, and what came of it. */
  call: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  /** `chat-turn` puts this on a result that is not the turn's last one. */
  farstep_more: Schema.optional(Schema.Boolean),
  num_turns: Schema.optional(Schema.Number),
  /** Claude Code result: what it belongs to, when that is not a message. */
  origin: Schema.optional(Schema.Struct({ kind: Schema.optional(Schema.String) })),
  message: Schema.optional(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      content: Schema.optional(Schema.Union([Schema.String, Schema.Array(Block)])),
      // Claude Code: the usage of the model call this assistant message came from
      usage: Schema.optional(ClaudeUsage),
    }),
  ),
  /** Claude Code `compact_boundary`: what started a compaction, and the context size after it. */
  compact_metadata: Schema.optional(
    Schema.Struct({
      trigger: Schema.optional(Schema.String),
      post_tokens: Schema.optional(Schema.Number),
    }),
  ),
  /** Claude Code: a tool's result in fields. */
  tool_use_result: Schema.optional(Schema.Json),
  /** Set on a subagent's messages; their usage is not the main context. */
  parent_tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
  subagent_type: Schema.optional(Schema.String),
  /** Claude Code, on a message: when it was whole. */
  timestamp: Schema.optional(Schema.String),
  /** On a partial message: the model call that it belongs to, and the wait for its first piece. */
  api_message_id: Schema.optional(Schema.String),
  ttft_ms: Schema.optional(Schema.Number),
  /** `chat-turn` puts the time on the start and the end of a model call. */
  farstep_at: Schema.optional(Schema.Number),
  /** Claude Code result: per model, with its context window. */
  modelUsage: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ contextWindow: Schema.optional(Schema.Number) })),
  ),
  /** Claude Code `--include-partial-messages`: one raw model stream event. */
  event: Schema.optional(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      message: Schema.optional(
        Schema.Struct({
          id: Schema.optional(Schema.String),
          model: Schema.optional(Schema.String),
          usage: Schema.optional(ClaudeUsage),
        }),
      ),
      usage: Schema.optional(ClaudeUsage),
      content_block: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
      delta: Schema.optional(
        Schema.Struct({
          type: Schema.optional(Schema.String),
          text: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
  // Gemini-lineage fields
  role: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Json),
  delta: Schema.optional(Schema.Boolean),
  tool_name: Schema.optional(Schema.String),
  tool_id: Schema.optional(Schema.String),
  parameters: Schema.optional(Schema.Json),
  status: Schema.optional(Schema.String),
  output: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.Json),
  // Claude Code result usage and cost
  usage: Schema.optional(ClaudeUsage),
  total_cost_usd: Schema.optional(Schema.Number),
  // Gemini-lineage result stats
  stats: Schema.optional(
    Schema.Struct({
      input_tokens: Schema.optional(Schema.Number),
      output_tokens: Schema.optional(Schema.Number),
      cached: Schema.optional(Schema.Number),
    }),
  ),
});

type Line = typeof Line.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(Line));

const stringOf = (value: Schema.Json | undefined): string =>
  value === undefined
    ? ""
    : Schema.decodeUnknownOption(Schema.String)(value).pipe(
        Option.getOrElse(() => JSON.stringify(value)),
      );

const decodeBlocks = Schema.decodeUnknownOption(Schema.Array(Schema.Json));

const decodeBlock = Schema.decodeUnknownOption(
  Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
);

/**
 * A tool's result for the transcript. A long list of blocks gives its text: as JSON, the data of a
 * picture at its end would take the place of the last words.
 */
const keptResultOf = (value: Schema.Json | undefined) => {
  const text = stringOf(value);

  if (text.length <= Abbreviate.TRANSCRIPT_LIMIT) return { output: text };

  return Abbreviate.keptOf(
    Option.match(decodeBlocks(value), {
      onNone: () => text,
      onSome: (blocks) =>
        blocks
          .map((block) => {
            const { type, text: said } = Option.getOrElse(decodeBlock(block), () => ({
              type: "",
              text: undefined,
            }));

            return type === "image" ? "[The model got the picture.]" : (said ?? stringOf(block));
          })
          .join("\n"),
    }),
  );
};

const decodeHandBack = Schema.decodeUnknownOption(
  Schema.Struct({
    agentId: Schema.String,
    status: Schema.String,
    content: Schema.optional(Schema.Array(Schema.Json)),
  }),
);

/**
 * What a subagent gave back, or null for the result of another tool. The text that the model gets
 * has notes for the model around it.
 */
const handBackOf = (result: Schema.Json | undefined) =>
  Option.match(decodeHandBack(result), {
    onNone: () => null,
    onSome: ({ content, status }) => {
      if (status === "async_launched") return { output: "It works in the background." };

      return content === undefined
        ? null
        : Abbreviate.keptOf(
            content
              .flatMap((block) => Option.toArray(decodeBlock(block)))
              .flatMap(({ text }) => (text === undefined ? [] : [text]))
              .join("\n\n"),
          );
    },
  });

/**
 * What the CLIs say when the sign-in itself is refused, read from Claude Code 2.1.356 and
 * Antigravity 1.6.4. An error can also have paths, code and the words of other tools, so a word
 * such as "auth" alone says nothing.
 */
const refusals = [
  // "Login expired · Please run /login", "Your organization does not have access. Please login again"
  /\brun [`']?(?:\/login|(?:claude|agy) (?:auth )?login)\b/,
  /\b(?:log ?in|sign in) again\b/,
  // Not `gh`: "You are not logged into any GitHub hosts".
  /\bnot (?:logged|signed) in(?:to antigravity)?\b/,
  /\b(?:log ?in|sign-in|oauth (?:session|token)|(?:access|refresh|bearer) token|credentials|api key)(?: has| have| is| are)?(?: been)? (?:expired|revoked|not valid)\b/,
  /\blogin reached its time limit\b/,
  /\binvalid (?:api key|x-api-key|auth token|bearer token|(?:authentication )?credentials)\b/,
  /\b(?:failed to|couldn't) authenticate\b/,
  /\bnot authenticated\b/,
  // Not the proxy, a git host ("Authentication failed for 'https://…'") or a cipher.
  /(?<!\b(?:proxy|github|message|network) )\bauthentication (?:required|expired|timed out|failed(?! for\b))/,
  /\b(?:authentication_error|authentication_failed|oauth_org_not_allowed|invalid_grant|api_key_invalid)\b/,
  /(?<![\w/.-])(?:unauthori[sz]ed|unauthenticated)(?![\w/-]|\.\w)/,
].map((pattern) => new RegExp(pattern, "i"));

/** A CLI's help text names `login` too; a refused argument is no fault of the credential. */
const usagePattern = /Available subcommands|^usage:|unknown (option|flag|argument)|unrecognized/im;

/** Whether a turn's error says that the credential was refused. */
export const isAuthError = (error: string) =>
  (hasRefusedStatus(error) || refusals.some((pattern) => pattern.test(error))) &&
  !usagePattern.test(error);

/**
 * The Antigravity CLI's newer `stream-json` shape: `{"event": "<name>", "<name>": {...}}`.
 * Read from the real CLI, version 1.6.4. A tool call has a line when it starts (`ACTIVE`) and one
 * when it ends. The CLI is not pinned, so a turn also works with the `result` line alone, which
 * holds the whole answer.
 */
const NamedUsage = Schema.Struct({
  input_tokens: Schema.optional(Schema.Number),
  output_tokens: Schema.optional(Schema.Number),
  cache_read_tokens: Schema.optional(Schema.Number),
});

const NamedLine = Schema.Struct({
  event: Schema.String,
  conversation_id: Schema.optional(Schema.String),
  step_update: Schema.optional(
    Schema.Struct({
      conversation_id: Schema.optional(Schema.String),
      step_index: Schema.optional(Schema.Number),
      state: Schema.optional(Schema.String),
      step_type: Schema.optional(Schema.String),
      text_delta: Schema.optional(Schema.String),
      tool_name: Schema.optional(Schema.String),
      tool_info: Schema.optional(
        Schema.Struct({
          parameters: Schema.optional(Schema.JsonObject),
          output: Schema.optional(Schema.Json),
          error: Schema.optional(
            Schema.NullOr(Schema.Struct({ message: Schema.optional(Schema.String) })),
          ),
        }),
      ),
      subagent_info: Schema.optional(Schema.JsonObject),
      /** On the last line of an answer: what this model call used. */
      usage: Schema.optional(NamedUsage),
    }),
  ),
  result: Schema.optional(
    Schema.Struct({
      conversation_id: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      response: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
      /** The messages of the conversation up to now, and what all of them used. */
      num_turns: Schema.optional(Schema.Number),
      usage: Schema.optional(NamedUsage),
    }),
  ),
});

type NamedLine = typeof NamedLine.Type;

const decodeNamedLine = Schema.decodeUnknownOption(Schema.fromJsonString(NamedLine));

/** The tokens of a model call. What the CLI did not give stays out. */
const callTokens = (
  input: number | undefined,
  output: number | undefined,
  cacheRead: number | undefined,
  cacheWrite: number | undefined,
) => ({
  ...(input !== undefined && { inputTokens: input }),
  ...(output !== undefined && { outputTokens: output }),
  ...(cacheRead !== undefined && { cacheReadTokens: cacheRead }),
  ...(cacheWrite !== undefined && { cacheWriteTokens: cacheWrite }),
});

/** `output`: only the end of a call has the real count. */
const claudeTokens = (usage: typeof ClaudeUsage.Type | undefined, output?: number) =>
  callTokens(
    usage?.input_tokens,
    output,
    usage?.cache_read_input_tokens,
    usage?.cache_creation_input_tokens,
  );

/** The start and the end of a model call of Claude Code, in its partial messages. */
const callOfPartial = (line: Line): ReadonlyArray<AgentEvent> => {
  const at = line.farstep_at ?? Date.now();
  const { message, type, usage } = line.event ?? {};

  if (type === "message_start" && message?.id !== undefined)
    return [
      AgentEvent.cases.ModelCall.make({
        id: message.id,
        startedAt: at - (line.ttft_ms ?? 0),
        ...(message.model !== undefined && { model: message.model }),
        ...claudeTokens(message.usage),
      }),
    ];

  if (type === "message_delta" && line.api_message_id !== undefined)
    return [
      AgentEvent.cases.ModelCall.make({
        id: line.api_message_id,
        endedAt: at,
        ...claudeTokens(usage, usage?.output_tokens),
      }),
    ];

  return [];
};

/**
 * What a whole message says of its model call: the tools, and for a subagent, which has no partial
 * messages, all that is known. The tokens of the answer are not in it: the CLI has the count of the
 * answer's start there.
 */
const callOfMessage = (line: Line): ReadonlyArray<AgentEvent> => {
  const id = line.message?.id;
  const blocks = Array.isArray(line.message?.content) ? line.message.content : [];

  const tools = blocks.flatMap(({ id: call, name, type }) =>
    type === "tool_use" && call !== undefined ? [{ id: call, name: name ?? "tool" }] : [],
  );

  const helper = (line.parent_tool_use_id ?? null) !== null;

  if (id === undefined || (tools.length === 0 && !helper)) return [];

  const ended = Date.parse(line.timestamp ?? "");

  return [
    AgentEvent.cases.ModelCall.make({
      id,
      tools,
      ...(helper && {
        agent: line.subagent_type ?? "Subagent",
        ...(line.message?.model !== undefined && { model: line.message.model }),
        ...(!Number.isNaN(ended) && { endedAt: ended }),
        ...claudeTokens(line.message?.usage),
      }),
    }),
  ];
};

const usageOf = (usage: typeof NamedUsage.Type | undefined) =>
  AgentEvent.cases.Usage.make({
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    cacheReadTokens: usage?.cache_read_tokens ?? 0,
    cacheWriteTokens: 0,
    costUsd: 0,
  });

/** Marks an answer that `agy-mail` wrote into the log. The CLI's own lines of it come later. */
const SAID = "farstep_said";

/** The step of an answer's line, or null. */
const answerStepOf = (raw: string) =>
  Option.match(decodeNamedLine(raw), {
    onNone: () => null,
    onSome: ({ event, step_update: step }) =>
      step?.step_type === "agent_response"
        ? { said: event === SAID, id: `${step.conversation_id ?? ""}:${step.step_index ?? ""}` }
        : null,
  });

const eventsOfStep = (step: NonNullable<NamedLine["step_update"]>): ReadonlyArray<AgentEvent> => {
  const text = step.text_delta ?? "";

  if (step.tool_name === undefined)
    return [
      ...(text === "" ? [] : [AgentEvent.cases.TextDelta.make({ text })]),
      ...(step.usage === undefined
        ? []
        : [
            usageOf(step.usage),
            AgentEvent.cases.ModelCall.make({
              id: `${step.conversation_id ?? ""}:${step.step_index ?? ""}`,
              // The CLI gives no times and no model.
              endedAt: Date.now(),
              ...callTokens(
                step.usage.input_tokens,
                step.usage.output_tokens,
                step.usage.cache_read_tokens,
                undefined,
              ),
            }),
          ]),
    ];

  // The number goes on over the turns of a conversation.
  const callId = `${step.conversation_id ?? ""}:${step.step_index ?? ""}`;
  const info = step.tool_info;

  if (step.state === "ACTIVE")
    return [
      AgentEvent.cases.ToolCall.make({
        callId,
        ...AgyHook.stepOf(step.tool_name, info?.parameters ?? step.subagent_info ?? {}),
      }),
    ];

  if (step.state !== "DONE" && step.state !== "ERROR") return [];

  return [
    AgentEvent.cases.ToolResult.make({
      callId,
      ...keptResultOf(
        info?.error?.message ?? AgyHook.outputOf(step.tool_name, stringOf(info?.output)),
      ),
      isError: step.state === "ERROR",
    }),
  ];
};

const eventsOfNamedLine = (raw: string): ReadonlyArray<AgentEvent> =>
  Option.match(decodeNamedLine(raw), {
    onNone: () => [],
    onSome: ({ conversation_id, event, result, step_update }): ReadonlyArray<AgentEvent> => {
      // Known from the start, so a stopped turn does not lose its conversation. The CLI writes
      // this line only when it has the conversation.
      if (event === "init" && (conversation_id ?? "") !== "")
        return [AgentEvent.cases.Session.make({ sessionId: conversation_id ?? "" })];

      if (event === "step_update" && step_update !== undefined) return eventsOfStep(step_update);

      // `agy-mail` read it from the CLI's own file, before the CLI wrote its line.
      if (event === SAID && step_update?.text_delta !== undefined)
        return [AgentEvent.cases.Text.make({ text: step_update.text_delta })];

      if (event !== "result" || result === undefined) return [];

      const failed = result.status === "ERROR" || (result.error ?? "") !== "";
      const id = result.conversation_id ?? "";
      const answer = result.response ?? "";

      return [
        ...(id === "" || failed ? [] : [AgentEvent.cases.Session.make({ sessionId: id })]),
        ...(answer === "" ? [] : [AgentEvent.cases.Text.make({ text: answer })]),
        // From the second message on, this has the earlier ones too.
        ...((result.num_turns ?? 1) > 1 ? [] : [usageOf(result.usage)]),
        AgentEvent.cases.TurnEnded.make({
          stopReason: failed ? "error" : "end",
          error: failed ? (result.error ?? "The CLI gave no reason.") : null,
        }),
      ];
    },
  });

/** What marks a Claude Code partial-message line. */
const PARTIAL = '"type":"stream_event"';

/** Map one CLI output line to agent events. Unknown lines are dropped. */
export const eventsOfLine = (raw: string): ReadonlyArray<AgentEvent> =>
  Option.match(decodeLine(raw), {
    onNone: () => eventsOfNamedLine(raw),
    onSome: (line: Line): ReadonlyArray<AgentEvent> => {
      const events: Array<AgentEvent> = [];
      const parent = line.parent_tool_use_id ?? null;

      if (line.type === "farstep_background")
        return [AgentEvent.cases.Background.make({ tasks: BackgroundWork.tasksIn(line.tasks) })];

      if (line.type === "farstep_background_end" && line.call !== undefined)
        return [
          AgentEvent.cases.ToolResult.make({
            callId: line.call,
            output: Abbreviate.transcriptOf(line.text ?? ""),
            isError: line.is_error ?? false,
          }),
        ];

      if (line.session_id !== undefined && (line.type === "system" || line.type === "init")) {
        events.push(AgentEvent.cases.Session.make({ sessionId: line.session_id }));
      }

      // Where the conversation stands: a rewind can go on from here (`SessionPoints`).
      if (
        (line.type === "assistant" || line.type === "user") &&
        line.session_id !== undefined &&
        line.uuid !== undefined &&
        parent === null
      )
        events.push(AgentEvent.cases.Session.make({ sessionId: line.session_id, at: line.uuid }));

      // Text as the model writes it. A subagent's text is not part of the answer.
      if (line.type === "stream_event") {
        const delta = line.event?.delta;
        const main = parent === null;
        const call = callOfPartial(line);

        if (call.length > 0) return call;

        if (main && line.event?.type === "content_block_start")
          return writesArtifact(line.event.content_block?.name)
            ? [AgentEvent.cases.Making.make({ title: A_PAGE })]
            : [];

        return delta?.type === "text_delta" && delta.text !== undefined && delta.text !== "" && main
          ? [AgentEvent.cases.TextDelta.make({ text: delta.text })]
          : [];
      }

      const blocks = Array.isArray(line.message?.content) ? line.message.content : [];
      const callUsage = line.message?.usage;

      const used =
        callUsage === undefined
          ? 0
          : (callUsage.input_tokens ?? 0) +
            (callUsage.cache_read_input_tokens ?? 0) +
            (callUsage.cache_creation_input_tokens ?? 0) +
            (callUsage.output_tokens ?? 0);

      // Synthetic messages (such as a command's answer) report zero; they say nothing of the context.
      if (line.type === "assistant" && used > 0 && parent === null)
        events.push(AgentEvent.cases.Context.make({ usedTokens: used, windowTokens: null }));

      if (line.type === "assistant" && used > 0) events.push(...callOfMessage(line));

      if (line.subtype === "compact_boundary")
        events.push(
          AgentEvent.cases.Compacted.make({ auto: line.compact_metadata?.trigger !== "manual" }),
        );

      const compactedTo = line.compact_metadata?.post_tokens;

      if (compactedTo !== undefined && compactedTo > 0)
        events.push(AgentEvent.cases.Context.make({ usedTokens: compactedTo, windowTokens: null }));

      const windows = Object.values(line.modelUsage ?? {}).flatMap((model) =>
        model.contextWindow === undefined ? [] : [model.contextWindow],
      );

      // Subagent models are listed too; the main model has the largest window.
      if (line.type === "result" && windows.length > 0)
        events.push(
          AgentEvent.cases.Context.make({ usedTokens: null, windowTokens: Math.max(...windows) }),
        );

      for (const block of blocks) {
        if (block.type === "text" && block.text !== undefined) {
          // Claude Code writes notes to the model as user messages: the size of an image it
          // read, the text of a skill. Only an assistant message is the agent's own words.
          // What a subagent says goes to the agent, as the result of the call that started it.
          if (line.type === "user" || parent !== null) continue;

          events.push(AgentEvent.cases.Text.make({ text: block.text }));
        } else if (block.type === "thinking" && block.thinking !== undefined) {
          if (parent !== null) continue;

          // Claude Code asks for `display: "updates"`: a block with text is what the model writes
          // to the person between two steps. Its reasoning comes as a block with no text.
          events.push(
            block.thinking.trim() === ""
              ? AgentEvent.cases.Thinking.make({ text: "" })
              : AgentEvent.cases.Text.make({ text: block.thinking, note: true }),
          );
        } else if (block.type === "tool_use") {
          events.push(
            AgentEvent.cases.ToolCall.make({
              callId: block.id ?? "",
              name: block.name ?? "tool",
              input: JSON.stringify(block.input ?? {}),
              ...(parent !== null && { parent }),
            }),
          );
        } else if (block.type === "tool_result") {
          events.push(
            AgentEvent.cases.ToolResult.make({
              callId: block.tool_use_id ?? "",
              ...(handBackOf(line.tool_use_result) ?? keptResultOf(block.content)),
              isError: block.is_error ?? false,
            }),
          );
        }
      }

      if (line.type === "message" && line.role === "assistant") {
        const text = stringOf(line.content);

        events.push(
          line.delta === true
            ? AgentEvent.cases.TextDelta.make({ text })
            : AgentEvent.cases.Text.make({ text }),
        );
      }

      if (line.type === "tool_use") {
        events.push(
          AgentEvent.cases.ToolCall.make({
            callId: line.tool_id ?? "",
            name: line.tool_name ?? "tool",
            input: JSON.stringify(line.parameters ?? {}),
          }),
        );
      }

      if (line.type === "tool_result") {
        events.push(
          AgentEvent.cases.ToolResult.make({
            callId: line.tool_id ?? "",
            ...keptResultOf(line.output ?? line.error),
            isError: line.status === "error",
          }),
        );
      }

      if (line.type === "result" && (line.usage !== undefined || line.stats !== undefined)) {
        events.push(
          AgentEvent.cases.Usage.make({
            inputTokens: line.usage?.input_tokens ?? line.stats?.input_tokens ?? 0,
            outputTokens: line.usage?.output_tokens ?? line.stats?.output_tokens ?? 0,
            cacheReadTokens: line.usage?.cache_read_input_tokens ?? line.stats?.cached ?? 0,
            cacheWriteTokens: line.usage?.cache_creation_input_tokens ?? 0,
            costUsd: line.total_cost_usd ?? 0,
          }),
        );
      }

      // A resumed conversation first takes note of a command that the stop of its workspace cut
      // off. It asks the model nothing for that, and then starts on the message.
      const noted = line.origin?.kind === "task-notification" && line.num_turns === 0;

      // The CLI goes on with a message that joined the turn while it wrote this answer.
      if (line.type === "result" && line.farstep_more !== true && !noted) {
        const failed = line.is_error === true || line.status === "error";
        const error = failed ? (line.result ?? stringOf(line.error)) : null;

        events.push(
          AgentEvent.cases.TurnEnded.make({ stopReason: failed ? "error" : "end", error }),
        );
      }

      if (line.type === "farstep_exit") {
        events.push(
          AgentEvent.cases.TurnEnded.make({
            stopReason: line.code === 0 ? "end" : "interrupted",
            error: endOf(line.code),
            ...(line.unread !== undefined && { unread: line.unread }),
          }),
        );
      }

      return events;
    },
  });

/** What marks the Antigravity CLI's last line of one answer. */
const ANSWERED = ['"step_type":"agent_response"', '"state":"DONE"'];

/**
 * Reads the log of one turn. A CLI that writes its answer in pieces (`joins`) gives no whole text to
 * store after them. The pieces are joined here, and stored when the answer ends.
 */
export const turnReader = (joins: boolean) => {
  let pieces = "";
  let joined = false;
  /** The answers said what they used, so the total in the last line would count it twice. */
  let counted = false;
  /** The calls with no result yet. */
  const open = new Set<string>();
  /** The answers that came before the CLI's own lines of them. */
  const said = new Set<string>();

  const whole = (): ReadonlyArray<AgentEvent> => {
    const text = pieces;

    pieces = "";

    if (text.trim() === "") return [];

    joined = true;

    return [AgentEvent.cases.Text.make({ text })];
  };

  const next = (event: AgentEvent, ends: boolean): ReadonlyArray<AgentEvent> => {
    if (AgentEvent.guards.TextDelta(event)) {
      pieces += event.text;

      return [event];
    }

    if (AgentEvent.guards.Text(event)) {
      // The last line has all answers of the turn again.
      if (ends && (joined || pieces !== "")) return whole();

      pieces = "";

      return [event];
    }

    if (AgentEvent.guards.Usage(event)) {
      if (ends && counted) return whole();

      counted = true;
    }

    if (AgentEvent.guards.ToolCall(event)) open.add(event.callId);

    if (AgentEvent.guards.ToolResult(event)) open.delete(event.callId);

    if (AgentEvent.guards.TurnEnded(event)) {
      // The CLI ends a command in the background with itself, and has no line for that.
      const left = [...open].map((callId) =>
        AgentEvent.cases.ToolResult.make({
          callId,
          output: "It still ran when the turn ended.",
          isError: false,
        }),
      );

      open.clear();

      return [...whole(), ...left, event];
    }

    return AgentEvent.isAnyOf(["ToolCall", "ToolResult", "Usage"])(event)
      ? [...whole(), event]
      : [event];
  };

  return {
    read: (raw: string): ReadonlyArray<AgentEvent> => {
      const all = eventsOfLine(raw);

      if (!joins) return all;

      const answer = answerStepOf(raw);

      if (answer?.said === true) {
        said.add(answer.id);
        joined = true;

        return [...whole(), ...all];
      }

      const events =
        answer !== null && said.has(answer.id)
          ? all.filter((event) => !AgentEvent.guards.TextDelta(event))
          : all;

      const ends = events.some(AgentEvent.guards.TurnEnded);
      const read = events.flatMap((event) => next(event, ends));

      return ANSWERED.every((mark) => raw.includes(mark)) ? [...read, ...whole()] : read;
    },
    /** In the middle of an answer: a reader that starts after this line would lose its start. */
    midway: () => pieces !== "",
  };
};

/** What the chat shows when the CLI stopped without a result: its exit and its last words. */
export const exitMessage = (exit: string, stderr: string) =>
  Stalled.isStall(exit)
    ? exit
    : stderr === ""
      ? `The agent's CLI stopped (${exit}).`
      : `The agent's CLI stopped (${exit}): ${stderr}`;

interface CommandInput {
  readonly prompt: string;
  readonly model: string;
  readonly systemPrompt: string;
  readonly sessionId: string | null;
  /** Go on in a copy of the session that ends at this message. */
  readonly at: string | null;
  readonly controls: EffectiveControls;
  readonly servers: ReadonlyArray<string>;
  /** A `reviewer` reads code that another agent wrote, and takes nothing from it. */
  readonly kind: SessionContext["kind"];
  /** A reviewer that runs the change, so it has a shell. */
  readonly runs: boolean;
}

/**
 * A reviewer's checkout holds a change that nobody looked at yet. Its settings, hooks, MCP
 * servers and CLAUDE.md must not load, and the CLI has no tool that writes or runs.
 * The verifier has a shell, because it runs the change.
 */
const reviewerFlags = (runs: boolean, web: boolean) => [
  "--setting-sources",
  "user",
  "--strict-mcp-config",
  "--tools",
  [...(runs ? ["Bash"] : []), "Read", "Grep", "Glob", ...(web ? ["WebSearch"] : [])].join(","),
];

interface CliSpec {
  readonly provider: "claude-subscription" | "antigravity-subscription";
  /** Whether the CLI runs `/compact` itself when it is the whole prompt. */
  readonly compacts: boolean;
  /** What makes the CLI compact a chat of this kind sooner than it would by itself. */
  readonly compactsAt: (context: SessionContext) => Readonly<Record<string, string>>;
  /** Build the CLI command for one turn. */
  readonly command: (input: CommandInput) => ReadonlyArray<string>;
  /**
   * The command of a process that stays open and takes each turn's message on stdin, without
   * the conversation to resume (`chat-turn` adds that). Null when the CLI has no such mode.
   */
  readonly chat:
    | ((input: Omit<CommandInput, "prompt" | "sessionId" | "at">) => ReadonlyArray<string>)
    | null;
  /**
   * Shell: fails when the workspace does not have the conversation, up to `at` if that is given.
   * It prints what the conversation cost so far, when the CLI keeps that.
   */
  readonly find: (sessionId: string, at: string | null) => string;
  /** The cost in a result is the conversation's running total, not the turn's. */
  readonly runningCost: boolean;
  /** The CLI writes its answer in pieces with no whole text after them. */
  readonly joinsPieces: boolean;
  /** Put the subscription credential where only the CLI reads it. */
  readonly prepare: (
    host: CliHost,
    grant: AccessGrant,
  ) => Effect.Effect<Readonly<Record<string, string>>, AdapterError, RuntimeContext>;
}

/**
 * Farstep's own hooks. A workspace from before a script goes on as before.
 *
 * `end-turn` ends the turn after the call that the agent makes last, in place of one more model
 * call with nothing left to say. `type-errors` tells the agent the type errors of a file that it
 * just changed.
 */
const HOOKS = JSON.stringify({
  hooks: {
    PostToolUse: [
      {
        matcher:
          "mcp__project__(work_report|stay_quiet|review_submit|proof_submit|start_thread|message_thread|thread_start|thread_message)",
        hooks: [
          {
            type: "command",
            command: "[ ! -x /opt/farstep/bin/end-turn ] || /opt/farstep/bin/end-turn",
            timeout: 5,
          },
        ],
      },
      {
        matcher: "Edit|Write|MultiEdit",
        hooks: [
          {
            type: "command",
            command: "[ ! -x /opt/farstep/bin/type-errors ] || /opt/farstep/bin/type-errors --hook",
            timeout: 15,
          },
        ],
      },
    ],
  },
});

/** Claude Code's `--effort` levels; it has no "off", so that is its lowest. */
const claudeEffort = (controls: EffectiveControls) =>
  controls.effort === null ? [] : ["--effort", controls.effort === "off" ? "low" : controls.effort];

const claudeFlags = ({
  model,
  systemPrompt,
  controls,
  servers,
  kind,
  runs,
}: Omit<CommandInput, "prompt" | "sessionId" | "at">) => [
  ...(kind === "reviewer"
    ? reviewerFlags(runs, decide(controls, "web_search") !== "deny")
    : ["--settings", HOOKS]),
  "--output-format",
  "stream-json",
  "--verbose",
  "--include-partial-messages",
  "--model",
  model,
  ...claudeEffort(controls),
  ...claudeArgs(controls, servers, kind),
  "--append-system-prompt",
  systemPrompt,
  // Not in its help. Without it a subagent, also one that the project defines, gets none of our rules.
  "--append-subagent-system-prompt",
  Prompt.SUBAGENT_RULES,
  "--mcp-config",
  "/var/farstep/mcp.json",
];

/** Where Claude Code keeps its conversations: a folder for each directory it ran in. */
const CLAUDE_TALKS = "/root/.claude/projects";

/** See `CliSpec.find`. */
export const findTalk = (sessionId: string, at: string | null, root = CLAUDE_TALKS) =>
  [
    `set -- ${root}/*/${quote(sessionId)}.jsonl`,
    `[ -f "$1" ] || exit 1`,
    ...(at === null ? [] : [`grep -qF ${quote(`"uuid":"${at}"`)} "$1" || exit 1`]),
    `grep -F '"type":"cost-state"' "$1" | tail -n 1 | grep -oE '"totalCostUSD":[0-9.e+-]+' | cut -d: -f2 || true`,
  ].join("\n");

const claude: CliSpec = {
  provider: "claude-subscription",
  compacts: true,
  // The same size as in Mode A. A variable and not a flag: an older CLI ignores it.
  compactsAt: ({ fresh, kind }) =>
    fresh === true
      ? // `chat-turn` marks the recent turns for the cache with this TTL too.
        { DISABLE_AUTO_COMPACT: "1", CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" }
      : kind === "orchestrator"
        ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(ORCHESTRATOR_CAP) }
        : {},
  joinsPieces: false,
  find: findTalk,
  command: ({ prompt, sessionId, at, ...rest }) => [
    "claude",
    "-p",
    prompt,
    ...claudeFlags(rest),
    ...(sessionId === null ? [] : ["--resume", sessionId]),
    ...(at === null ? [] : ["--fork-session", "--resume-session-at", at]),
  ],
  chat: (input) => ["claude", "-p", "--input-format", "stream-json", ...claudeFlags(input)],
  // Since Claude Code 2.1.277 a resumed conversation reports its whole spend.
  runningCost: true,
  prepare: (_host, grant) =>
    AccessGrant.guards.ClaudeToken(grant)
      ? Effect.succeed({
          CLAUDE_CODE_OAUTH_TOKEN: grant.token,
          IS_SANDBOX: "1",
          // Farstep's memory is the agent's memory; the CLI's own would be lost with the container.
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          // The newest models get no task list by default, and then the owner sees no progress.
          CLAUDE_CODE_ENABLE_TODO_TOOLS: "1",
        })
      : Effect.fail(new AdapterError({ message: "wrong grant for Claude", retryable: false })),
};

/** The MCP servers of an Antigravity thread, written by the Thread DO with the container's files. */
export const AGY_MCP_FILE = "/var/farstep/agy-mcp.json";

/**
 * Put the servers where the CLI reads them: `~/.gemini/config/mcp_config.json` (its docs,
 * 2026-12), and the path that its older versions used. A missing file is not an error.
 */
const AGY_MCP_INSTALL = `{ [ ! -f ${AGY_MCP_FILE} ] || for dir in /root/.gemini/config /root/.gemini/antigravity; do mkdir -p "$dir" && cp ${AGY_MCP_FILE} "$dir/mcp_config.json"; done; }`;

/**
 * Rules for each agent of the CLI, also for its subagents, which see no message of ours. Without
 * the `trigger` the CLI skips the file (1.6.4).
 */
const AGY_RULES = `---\ntrigger: always_on\n---\n${Prompt.SUBAGENT_RULES}`;

const AGY_RULES_INSTALL = `mkdir -p /root/.gemini/config/rules && printf '%s\\n' ${quote(AGY_RULES)} > /root/.gemini/config/rules/farstep.md`;

/** See `CliSpec.find`. The CLI has a file `conversations/<id>.db` (1.6.4). */
export const findAgyTalk = (sessionId: string, _at: string | null, root = "/root/.gemini") =>
  `find ${root} -path '*/conversations/*' -name ${quote(`${sessionId}.*`)} 2>/dev/null | grep -q .`;

const antigravity: CliSpec = {
  provider: "antigravity-subscription",
  // No confirmed agy command or flag for compaction or effort yet.
  compacts: false,
  compactsAt: () => ({}),
  joinsPieces: true,
  chat: null,
  runningCost: false,
  find: findAgyTalk,
  // It has no flag for tool rules: its hook asks the thread before each call (lib/AgyHook.ts).
  command: ({ prompt, model, systemPrompt, sessionId }) => [
    "agy",
    "-p",
    Prompt.inMessage(systemPrompt, prompt),
    "--output-format",
    "stream-json",
    "--model",
    model,
    // The CLI's names since it dropped `--yolo` (its help, read on the diag stage 2026-12-21).
    "--dangerously-skip-permissions",
    ...(sessionId === null ? [] : ["--conversation", sessionId]),
  ],
  prepare: (host, grant) =>
    AccessGrant.guards.AgyCache(grant)
      ? host
          .sh(
            // The servers go in after the sign-in files, which may hold a config of their own.
            `mkdir -p /root && printf %s ${quote(grant.tarBase64)} | base64 -d | tar -C /root -xzf - && ${AGY_MCP_INSTALL} && ${AgyHook.INSTALL} && ${AGY_RULES_INSTALL}`,
          )
          .pipe(Effect.as({}))
      : Effect.fail(new AdapterError({ message: "wrong grant for Antigravity", retryable: false })),
};

/**
 * Copy a turn's attachments from project storage into the container, through
 * the project files host, so the CLI reads them as local files.
 */
const fetchAttachments = (host: CliHost, input: TurnInput) =>
  Effect.gen(function* () {
    if (input.attachments.length === 0) return [];

    const dir = attachmentDir(input.requestId);

    const files = input.attachments.map((file) => ({
      name: file.name,
      contentType: file.contentType,
      where: `${dir}/${file.path.split("/").at(-1) ?? "file"}`,
      url: `http://${CONTEXT_HOST}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`,
    }));

    const script = [
      `mkdir -p ${quote(dir)}`,
      ...files.map((file) => `curl -fsS -o ${quote(file.where)} ${quote(file.url)}`),
    ].join(" && ");

    const result = yield* host.sh(script);

    if (result.exitCode !== 0)
      return yield* new AdapterError({
        message: `attachments: ${result.output}`,
        retryable: true,
      });

    return files;
  });

const MISSING =
  "Files that changed shortly before can be missing: compare with your pushed branch and with what you did.";

/**
 * What a turn says to the CLI when the container died under it. A conversation that goes on needs
 * only the news. One that is new, or was saved before this message came, gets the whole message again.
 */
export const textAfterRestart = (
  input: Pick<TurnInput, "text" | "newContext">,
  sessionId: string | null,
  /** The conversation on the disk has this message. */
  has: boolean,
) => {
  if (sessionId === null) return input.text;

  return input.newContext === true || !has
    ? `<restarted>\nThe container restarted while you worked on the message below. Some of its steps may be done already: check before you repeat one. ${MISSING}\n</restarted>\n\n${input.text}`
    : `The container restarted and the last tool call did not finish. ${MISSING} Then continue the task.`;
};

/** Mode B: an unmodified vendor CLI in the container, driven through headless stream output. */
const cliAdapter =
  (spec: CliSpec) =>
  (host: CliHost): Adapter => ({
    provider: spec.provider,
    mode: "B",
    open: (context: SessionContext) =>
      Effect.sync(() => {
        let sessionId = context.sessionId;
        /** The conversation to copy, until the CLI says the id of the copy. */
        let copyOf = context.from === null ? null : { at: context.from, sessionId };
        let turnId = "";
        let lastText = "";
        /** A turn answered here without the CLI, such as `/compact` where it has none. */
        let answered: ReadonlyArray<AgentEvent> | undefined;

        const launch = (input: TurnInput) =>
          Effect.gen(function* () {
            answered = undefined;
            turnId = turnIdOf(input);
            // The report is this turn's last text, never an earlier turn's.
            lastText = "";

            if (!spec.compacts && compactCommand(input.text) !== null) {
              answered = [
                AgentEvent.cases.Text.make({
                  text: "This agent's CLI cannot compact its conversation. Start a new chat or fork this one to free context.",
                }),
                AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null }),
              ];

              return;
            }

            yield* host.ensureContainer;

            const copy = copyOf !== null && copyOf.sessionId === sessionId ? copyOf : null;

            // The CLI keeps its conversations on the workspace disk. A workspace that
            // started from the image (no snapshot, or a new image) has none, and a resume
            // of a missing conversation fails. The CLI gets the conversation as text then.
            const found =
              sessionId === null
                ? null
                : yield* (
                    host
                      // The open process writes what the conversation cost when it ends.
                      .sh(
                        `${copy === null ? "" : END_OPEN}${spec.find(sessionId, copy?.at ?? null)}`,
                      )
                      .pipe(Effect.map((out) => (out.exitCode === 0 ? out.output.trim() : null)))
                  );

            const lost = sessionId !== null && found === null;

            if (lost) sessionId = null;

            const at = lost ? null : (copy?.at ?? null);

            if (at !== null)
              yield* host.saveCostSeen({ sessionId: COPY, totalUsd: Number(found) || 0 });

            // A new conversation for this turn: the prompt carries what the model needs.
            const restart = input.newContext === true;

            if (restart) sessionId = null;

            const before =
              lost && !restart && !input.text.startsWith("/") && !input.text.startsWith(CARRY_OPEN)
                ? yield* host.earlier(input.text)
                : "";

            const grant = yield* host.grant;
            const env = { ...(yield* spec.prepare(host, grant)), ...spec.compactsAt(context) };

            const files = yield* fetchAttachments(host, input);

            const prompt = `${before}${input.text}${attachmentNote(files)}`;

            const settings = {
              model: context.model,
              systemPrompt: context.systemPrompt,
              controls: context.controls,
              servers: context.servers,
              kind: context.kind,
              runs: context.runs,
            };

            // The prompts can be long: see `lib/ShellText.ts`.
            const texts = ShellText.make(`/var/farstep/text-${turnId.replaceAll(/[^\w.-]/g, "_")}`);

            const once = `/opt/farstep/bin/turn ${quote(turnId)} ${spec
              .command({ ...settings, prompt: withoutParts(prompt), sessionId, at })
              .map(texts.word)
              .join(" ")}`;

            // A command (`/compact`, a skill) runs in a process of its own: the open process
            // ends first, so two processes never write one conversation. `/goal` can work for
            // hours, so it runs in the open process, where it can still take a message (`join`).
            // A new conversation, also after a rewind with no copy, ends the open process too: it
            // would go on with the old one and what was taken back. (For a copy it has ended
            // already.) The new process stays open, so that this turn can still take a message.
            const chatTurn = (word: string, long: boolean, rest: string) =>
              long
                ? // Too long for an argument. A container from an older image cannot take it.
                  `{ grep -q -e --stdin ${CHAT_TURN} || { echo "The message is too long for this older workspace."; false; }; } && printf %s ${word} | ${CHAT_TURN} --stdin ${quote(turnId)} ${rest}`
                : `${CHAT_TURN} ${quote(turnId)} ${word} ${rest}`;

            const run =
              spec.chat === null
                ? once
                : prompt.startsWith("/") && !/^\/goal\b/.test(prompt)
                  ? `${END_OPEN}${once}`
                  : `${sessionId === null ? END_OPEN : ""}if [ -x ${CHAT_TURN} ]; then ${chatTurn(
                      texts.word(prompt),
                      ShellText.bytesOf(prompt) > ShellText.ARGUMENT_LIMIT,
                      [
                        at === null ? (sessionId ?? "") : `${sessionId}@${at}`,
                        ...spec.chat(settings),
                      ]
                        .map(texts.word)
                        .join(" "),
                    )}; else ${once}; fi`;

            const { before: writes, open } = texts.setup();

            for (const write of writes) {
              const written = yield* host.sh(write);

              if (written.exitCode !== 0)
                return yield* new AdapterError({ message: written.output, retryable: true });
            }

            const started = yield* host.sh(
              `cd "$(cat /var/farstep/cwd 2>/dev/null || echo /workspace)" && ${open}${run}`,
              env,
            );

            if (started.exitCode !== 0) {
              return yield* new AdapterError({ message: started.output, retryable: true });
            }
          });

        const hasLog = (id: string) =>
          host
            .sh(`test -f /var/farstep/turn-${quote(id)}.jsonl`)
            .pipe(Effect.map((result) => result.exitCode === 0));

        /** The end of what the CLI wrote to stderr: why it stopped, when its output does not say. */
        // The start too: a CLI that refuses its arguments says why first, then prints its help.
        const stderrTail = (id: string) =>
          host
            .sh(
              `f=/var/farstep/turn-${quote(id)}.err; if [ "$(wc -c < "$f" 2>/dev/null || echo 0)" -gt 1600 ]; then head -c 500 "$f"; printf '\n[...]\n'; tail -c 1000 "$f"; else cat "$f" 2>/dev/null || true; fi`,
            )
            .pipe(
              Effect.map((out) => out.output.trim()),
              Effect.catch(() => Effect.succeed("")),
            );

        /**
         * The lines an earlier reader of this turn already took, read again without events:
         * the session ID and the last text are in them, and the report needs the text.
         */
        const recall = (reader: ReturnType<typeof turnReader>, id: string, before: number) =>
          host
            .sh(`head -n ${before} /var/farstep/turn-${quote(id)}.jsonl 2>/dev/null || true`)
            .pipe(
              Effect.map((out) => {
                for (const event of out.output.split("\n").flatMap(reader.read)) {
                  if (AgentEvent.guards.Session(event)) sessionId = event.sessionId;

                  if (AgentEvent.guards.Text(event)) lastText = event.text;
                }
              }),
              Effect.catch(() => Effect.void),
            );

        const tailed: AgentSession["stream"] = Stream.unwrap(
          Effect.gen(function* () {
            const id = turnId;
            const from = yield* host.offset(id);
            const reader = turnReader(spec.joinsPieces);
            let line = from;

            if (from > 1 && (lastText === "" || spec.joinsPieces))
              yield* recall(reader, id, from - 1);

            return turnLines(host.sh, id, from).pipe(
              Stream.map((raw) => ({
                ...raw,
                events: reader.read(raw.text),
                midway: reader.midway(),
              })),
              Stream.tap((raw) => {
                if (!raw.log) return Effect.void;

                line += 1;

                // Partial text comes many lines a second, and a reader that starts again
                // loses nothing by reading those lines twice.
                return raw.midway || raw.text.includes(PARTIAL)
                  ? Effect.void
                  : host.saveOffset(id, line);
              }),
              Stream.mapEffect((raw) =>
                // The CLI went away without a result line: say what it printed last.
                raw.log
                  ? Effect.succeed(raw.events)
                  : Effect.forEach(raw.events, (event) =>
                      AgentEvent.guards.TurnEnded(event) && event.error !== null
                        ? stderrTail(id).pipe(
                            Effect.map((detail) =>
                              AgentEvent.cases.TurnEnded.make({
                                ...event,
                                error: exitMessage(event.error ?? "", detail),
                              }),
                            ),
                          )
                        : Effect.succeed(event),
                    ),
              ),
              Stream.flatMap((events) => Stream.fromIterable(events)),
              Stream.tap((event) =>
                Effect.sync(() => {
                  if (AgentEvent.guards.Session(event)) sessionId = event.sessionId;

                  if (AgentEvent.guards.Text(event)) lastText = event.text;
                }),
              ),
              Stream.mapEffect((event) =>
                Effect.gen(function* () {
                  const talk = sessionId;

                  if (!spec.runningCost || !AgentEvent.guards.Usage(event) || talk === null)
                    return event;

                  const costUsd = turnCost(yield* host.costSeen, talk, event.costUsd);

                  yield* host.saveCostSeen({ sessionId: talk, totalUsd: event.costUsd });

                  return AgentEvent.cases.Usage.make({ ...event, costUsd });
                }),
              ),
              Stream.mapEffect((event) =>
                AgentEvent.guards.TurnEnded(event) &&
                event.error !== null &&
                isAuthError(event.error)
                  ? Effect.fail(new CredentialRejected({ reason: event.error, byProvider: true }))
                  : Effect.succeed(event),
              ),
              Stream.takeUntil(AgentEvent.guards.TurnEnded),
            );
          }),
        );

        const stream: AgentSession["stream"] = Stream.suspend(() =>
          answered === undefined ? tailed : Stream.fromIterable(answered),
        );

        /**
         * Claude Code takes a message only in a turn on its open process. A container from an older image
         * answers with its usage and an error, and the message then waits for a turn of its own.
         */
        const join = (input: TurnInput) =>
          Effect.gen(function* () {
            if (turnId === "" || answered !== undefined) return false;

            const files = yield* fetchAttachments(host, input);
            const prompt = `${input.text}${attachmentNote(files)}`;

            const given = yield* host.sh(
              spec.chat === null
                ? AgyHook.joinCommand(turnId, input.requestId, prompt)
                : `${CHAT_TURN} --join ${quote(turnId)} ${quote(input.requestId)} ${quote(prompt)}${input.patience === undefined ? "" : ` ${input.patience}`}`,
            );

            return given.exitCode === 0;
          }).pipe(Effect.catch(() => Effect.succeed(false)));

        /** Go on from the log of work that the CLI does by itself (lib/BackgroundWork.ts). */
        const follow = (input: TurnInput) =>
          Effect.gen(function* () {
            yield* host.ensureContainer;

            answered = undefined;
            turnId = turnIdOf(input);
            lastText = "";

            const { output } = yield* host.sh(findWork(turnId));

            // The turn of a message has this work in it.
            if (output.trim() === "joined")
              answered = [AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null })];
            else if (output.trim() !== "here") yield* launch(input);
          });

        const session: AgentSession = {
          start: host.ensureContainer.pipe(Effect.asVoid),
          send: (input) => (input.follow === true ? follow(input) : launch(input)),
          resume: (input) =>
            Effect.gen(function* () {
              if (input.follow === true && (yield* host.offset(turnIdOf(input))) <= 1)
                return yield* follow(input);

              const restarted = yield* host.ensureContainer;

              answered = undefined;
              turnId = turnIdOf(input);

              // The turn ran in this container (live or finished): re-attach to its log.
              if (!restarted && (yield* hasLog(turnId))) return;

              // No line of this turn was read: the CLI may never have started, so it gets the
              // message itself. Else the container died mid-turn: resume the CLI session by ID.
              const began = (yield* host.offset(turnId)) > 1;

              // The log is on the disk only when the workspace was saved during this turn.
              const has = yield* hasLog(turnId);

              yield* host.saveOffset(turnId, 1);
              // A copy that was not made yet has not read the message either.
              const talk = copyOf !== null && copyOf.sessionId === sessionId ? null : sessionId;

              yield* launch(began ? { ...input, text: textAfterRestart(input, talk, has) } : input);
            }),
          stream,
          join,
          // `stop-turn` ends the CLI and what it started, and marks the turn as over. A
          // container from an older image has only the wrapper to end.
          stop: Effect.suspend(() =>
            turnId === ""
              ? Effect.void
              : host.sh(
                  `if [ -x /opt/farstep/bin/stop-turn ]; then /opt/farstep/bin/stop-turn ${quote(turnId)}; else pkill -f /opt/farstep/bin/turn || true; fi`,
                ),
          ).pipe(Effect.ignore),
          answer: Effect.sync(() => lastText),
        };

        return session;
      }),
  });

export const claudeAdapter = cliAdapter(claude);
export const antigravityAdapter = cliAdapter(antigravity);
