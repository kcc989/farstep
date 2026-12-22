import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";
import { Author, ThreadKind } from "./Thread.ts";

/** What started a run. */
export const RunTrigger = Schema.Literals([
  /** The owner sent a message. */
  "message",
  /** The project chat routed work to this thread. */
  "route",
  /** Another thread of the project sent a message. */
  "thread",
  "schedule",
  /** An MCP event the project subscribes to. */
  "event",
  "linear",
  "auto-fix",
  /** The owner answered a tool approval. */
  "approval",
  /** An MCP tool result that arrived after its turn ended. */
  "tool-result",
]);

export type RunTrigger = typeof RunTrigger.Type;

const TRIGGER_PREFIXES: ReadonlyArray<readonly [string, RunTrigger]> = [
  ["sched:", "schedule"],
  ["evt:", "event"],
  ["linear:", "linear"],
  ["autofix:", "auto-fix"],
  ["appr-", "approval"],
  ["route:", "route"],
  ["relay:", "thread"],
  ["mcp:", "tool-result"],
  ["mcptask:", "tool-result"],
];

/** The trigger a turn's request id names. An id with no known prefix is an owner message. */
export const triggerOf = (requestId: string): RunTrigger =>
  TRIGGER_PREFIXES.find(([prefix]) => requestId.startsWith(prefix))?.[1] ?? "message";

export const RunOutcome = Schema.Literals(["completed", "stopped", "interrupted", "failed"]);

export type RunOutcome = typeof RunOutcome.Type;

/** How often a run called one tool. */
export const ToolCount = Schema.Struct({ name: Schema.String, count: Schema.Number });

export type ToolCount = typeof ToolCount.Type;

/** The longest prompt text a run keeps. */
export const RUN_PROMPT_LIMIT = 240;

/**
 * One run of an agent: one turn of a thread from its start to its end. The
 * record is written once, when the run ends, and never changed after.
 */
export const Run = Schema.Struct({
  id: Schema.String,
  projectId: ProjectId,
  threadId: ThreadId,
  /** The thread's title and kind when the run ended. */
  threadTitle: Schema.String,
  threadKind: ThreadKind,
  trigger: RunTrigger,
  /** Who started it, in a shared project. Missing for work that started by itself. */
  author: Schema.optionalKey(Author),
  /** The start of the text that began the run. */
  prompt: Schema.String,
  model: Schema.String,
  credentialId: Schema.NullOr(Schema.String),
  startedAt: Schema.Number,
  endedAt: Schema.Number,
  outcome: RunOutcome,
  error: Schema.NullOr(Schema.String),
  /** Times the run picked up again after its container or worker stopped. */
  resumes: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  /** As the provider or CLI reports it; the API-equivalent cost for a subscription. */
  costUsd: Schema.Number,
  /** Usage reports in the run: model calls, or one per CLI turn. */
  calls: Schema.Number,
  /** Tools the run called, most used first. */
  tools: Schema.Array(ToolCount),
  toolErrors: Schema.Number,
  /** The thread entries the run covers, for a link into the transcript. */
  firstEntryId: Schema.Number,
  lastEntryId: Schema.Number,
});

export type Run = typeof Run.Type;

/** Runs a project keeps; the oldest go first. */
export const MAX_RUNS = 2000;

/** Runs one ListRuns call answers when it names no limit, and the most it answers. */
export const RUNS_PAGE = 50;
export const RUNS_LIMIT = 500;

/** Threads ListThreadSpend answers at most: those that spent the most. */
export const SPEND_THREADS = 100;
