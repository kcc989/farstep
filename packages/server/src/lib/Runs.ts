import {
  MessageSource,
  RepeatedCalls,
  type Run,
  RUN_PROMPT_LIMIT,
  type RunOutcome,
  TRIGGER_OF,
} from "@farstep/contract/Run";
import { Author, type ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AgentEvent } from "../adapter/Adapter.ts";
import type * as Meter from "./Meter.ts";
import * as Repeats from "./RepeatedCalls.ts";
import { sourceOf } from "./Source.ts";

/** The `author` field of a message, entry or run, left out when there is none. */
export const authored = (author: Author | undefined) => {
  if (author === undefined) return {};

  return { author };
};

/** A run in progress, kept in the thread's storage until the run ends. */
export const Draft = Schema.Struct({
  id: Schema.String,
  source: Schema.optional(MessageSource),
  author: Schema.optionalKey(Author),
  prompt: Schema.String,
  model: Schema.String,
  credentialId: Schema.NullOr(Schema.String),
  startedAt: Schema.Number,
  firstEntryId: Schema.Number,
  resumes: Schema.Number,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  costUsd: Schema.Number,
  /** Missing until the container was counted: a run can need none. */
  containerUsd: Schema.optionalKey(Schema.Number),
  containerCpuSeconds: Schema.optionalKey(Schema.Number),
  calls: Schema.Number,
  tools: Schema.Record(Schema.String, Schema.Number),
  toolErrors: Schema.Number,
  /** Missing on a run that an older version started. */
  repeatedCalls: Schema.optionalKey(RepeatedCalls),
  /** How the agent's turn ended, once it said so. */
  stop: Schema.NullOr(Schema.Literals(["end", "interrupted", "error"])),
  error: Schema.NullOr(Schema.String),
});

export type Draft = typeof Draft.Type;

export interface Start {
  readonly requestId: string;
  readonly source: MessageSource;
  readonly author?: Author | undefined;
  readonly text: string;
  readonly model: string;
  readonly credentialId: string | null;
  readonly startedAt: number;
  /** The newest entry of the thread when the run starts. */
  readonly lastEntryId: number;
}

export const start = (from: Start): Draft => ({
  id: from.requestId,
  source: from.source,
  ...authored(from.author),
  prompt: from.text.trim().slice(0, RUN_PROMPT_LIMIT),
  model: from.model,
  credentialId: from.credentialId,
  startedAt: from.startedAt,
  firstEntryId: from.lastEntryId + 1,
  resumes: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  calls: 0,
  tools: {},
  toolErrors: 0,
  repeatedCalls: Repeats.NONE,
  stop: null,
  error: null,
});

/** The draft after one agent event. Null when the event changes nothing, so no write is needed. */
export const note = (draft: Draft, event: AgentEvent): Draft | null =>
  AgentEvent.match(event, {
    Usage: (value) => ({
      ...draft,
      inputTokens: draft.inputTokens + value.inputTokens,
      outputTokens: draft.outputTokens + value.outputTokens,
      cacheReadTokens: draft.cacheReadTokens + value.cacheReadTokens,
      cacheWriteTokens: draft.cacheWriteTokens + value.cacheWriteTokens,
      costUsd: draft.costUsd + value.costUsd,
      calls: draft.calls + 1,
    }),
    ToolCall: (value) => ({
      ...draft,
      tools: { ...draft.tools, [value.name]: (draft.tools[value.name] ?? 0) + 1 },
    }),
    ToolResult: (value) => (value.isError ? { ...draft, toolErrors: draft.toolErrors + 1 } : null),
    TurnEnded: (value) => ({ ...draft, stop: value.stopReason, error: value.error }),
    TextDelta: () => null,
    Making: () => null,
    Text: () => null,
    Thinking: () => null,
    Background: () => null,
    Session: () => null,
    ModelCall: () => null,
    Filled: () => null,
    Context: () => null,
    Compacted: () => null,
  });

/**
 * What the calls of this run are compared with. It is only in memory, so after a restart of the
 * object there is none for the run, and the comparison starts again.
 */
export const watchOf = (draft: Draft, watched: Repeats.State | null): Repeats.State =>
  watched?.runId === draft.id ? watched : Repeats.goOn(draft.id, draft.repeatedCalls);

/**
 * `note`, with the count of repeated calls. The count alone is no reason to write: it goes with the
 * next change of the draft, or with the end of the run.
 */
export const follow = (draft: Draft, watched: Repeats.State | null, event: AgentEvent) => {
  const now = Repeats.step(watchOf(draft, watched), event);
  const next = note(draft, event);

  return {
    watched: now,
    draft: next === null ? null : { ...next, repeatedCalls: now.counts },
  };
};

/** The draft with what its container used since the last count. */
export const metered = (draft: Draft, used: Meter.Used): Draft => ({
  ...draft,
  containerUsd: (draft.containerUsd ?? 0) + used.usd,
  containerCpuSeconds: (draft.containerCpuSeconds ?? 0) + used.cpuSeconds,
});

/** The run is picked up again: its events may have a gap from here. */
export const resumed = (draft: Draft, watched: Repeats.State | null) => {
  const now = Repeats.restart(watchOf(draft, watched));

  return {
    watched: now,
    draft: { ...draft, resumes: draft.resumes + 1, repeatedCalls: now.counts },
  };
};

/** The draft with the last counts, when the run ends. */
export const counted = (draft: Draft, watched: Repeats.State | null): Draft => ({
  ...draft,
  repeatedCalls: Repeats.close(watchOf(draft, watched)),
});

const outcomeOf = (draft: Draft): RunOutcome => {
  if (draft.stop === "interrupted") return "interrupted";

  return draft.stop === "error" || draft.error !== null ? "failed" : "completed";
};

export interface End {
  readonly thread: ThreadSummary;
  readonly endedAt: number;
  readonly lastEntryId: number;
  /** The owner stopped the run, or resolved the thread while it ran. */
  readonly stopped: boolean;
}

/** The finished record of a run. */
export const finish = (draft: Draft, end: End): Run => {
  const source = sourceOf({ requestId: draft.id, source: draft.source });

  return {
    id: draft.id,
    projectId: end.thread.projectId,
    threadId: end.thread.id,
    threadTitle: end.thread.title,
    threadKind: end.thread.kind,
    trigger: TRIGGER_OF[source],
    source,
    ...authored(draft.author),
    prompt: draft.prompt,
    model: draft.model,
    credentialId: draft.credentialId,
    startedAt: draft.startedAt,
    endedAt: end.endedAt,
    outcome: end.stopped ? "stopped" : outcomeOf(draft),
    error: end.stopped ? null : draft.error,
    resumes: draft.resumes,
    inputTokens: draft.inputTokens,
    outputTokens: draft.outputTokens,
    cacheReadTokens: draft.cacheReadTokens,
    cacheWriteTokens: draft.cacheWriteTokens,
    costUsd: draft.costUsd,
    ...(draft.containerUsd === undefined ? undefined : { containerUsd: draft.containerUsd }),
    ...(draft.containerCpuSeconds === undefined
      ? undefined
      : { containerCpuSeconds: draft.containerCpuSeconds }),
    calls: draft.calls,
    tools: Object.entries(draft.tools)
      .map(([name, count]) => ({ name, count }))
      .toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    toolErrors: draft.toolErrors,
    ...(draft.repeatedCalls === undefined ? undefined : { repeatedCalls: draft.repeatedCalls }),
    firstEntryId: draft.firstEntryId,
    lastEntryId: Math.max(end.lastEntryId, draft.firstEntryId),
  };
};

/** The storage key of a run in its project: ordered by end time, then id. */
export const runKey = (run: Pick<Run, "endedAt" | "id">) =>
  `run:${String(run.endedAt).padStart(15, "0")}:${run.id}`;

/** The key every run that ended before `before` sorts under. */
export const runKeyBefore = (before: number) => `run:${String(before).padStart(15, "0")}`;
