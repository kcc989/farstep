import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";
import { Author, ThreadKind } from "./Thread.ts";

/**
 * Where a message to an agent came from. Whoever sends the message says so, and it is kept
 * with the message; only "person" is a person's own message in the app.
 */
export const MessageSource = Schema.Literals([
  "person",
  "linear",
  /** The project chat routed work to this thread. */
  "route",
  /** Another thread of the project: a message, or a thread that it started. */
  "thread",
  "schedule",
  /** An event: one that an automation listens to, or an MCP event the project subscribes to. */
  "event",
  /** Work on an issue started. */
  "issue",
  "auto-fix",
  /** The change conflicts with newer work. */
  "conflict",
  /** A review agent's work, or what it found. */
  "review",
  /** A pipeline ended, or the CI that the agent waited for. */
  "checks",
  "reminder",
  /** The owner answered a tool approval. */
  "approval",
  /** The owner answered the agent's question. */
  "answer",
  "reaction",
  /** An MCP tool result that arrived after its turn ended. */
  "tool-result",
  /** The page of an MCP App wrote it, and a person agreed to send it. */
  "app",
]);

export type MessageSource = typeof MessageSource.Type;

/** What started a run, in the words that every released client can read. */
export const RunTrigger = Schema.Literals([
  "message",
  "route",
  "thread",
  "schedule",
  "event",
  "linear",
  "auto-fix",
  "approval",
  "tool-result",
]);

export type RunTrigger = typeof RunTrigger.Type;

/** The nearest trigger, for clients that do not read a run's `source`. */
export const TRIGGER_OF: Record<MessageSource, RunTrigger> = {
  person: "message",
  linear: "linear",
  route: "route",
  thread: "thread",
  schedule: "schedule",
  event: "event",
  issue: "message",
  "auto-fix": "auto-fix",
  conflict: "auto-fix",
  review: "auto-fix",
  checks: "auto-fix",
  reminder: "schedule",
  approval: "approval",
  answer: "message",
  reaction: "message",
  "tool-result": "tool-result",
  app: "message",
};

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
  /** Where the message that started it came from. Missing on runs from before it was kept. */
  source: Schema.optionalKey(MessageSource),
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
