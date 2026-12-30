import * as Schema from "effect/Schema";
import { MessageSource } from "./Run.ts";

/**
 * What the session inspector of a thread shows: the prompt, what fills the context, and each model
 * call. A null number was not reported: a client says so, and never shows it as zero.
 */

export const CallTool = Schema.Struct({ id: Schema.String, name: Schema.String });

/** One request to a model, from the provider's own numbers. */
export const ModelCall = Schema.Struct({
  id: Schema.String,
  model: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.Number),
  /** Null: it still runs, or it was cut off. */
  endedAt: Schema.NullOr(Schema.Number),
  /** Input that came from no cache. */
  inputTokens: Schema.NullOr(Schema.Number),
  outputTokens: Schema.NullOr(Schema.Number),
  cacheReadTokens: Schema.NullOr(Schema.Number),
  cacheWriteTokens: Schema.NullOr(Schema.Number),
  costUsd: Schema.NullOr(Schema.Number),
  /** The tools that the answer called. */
  tools: Schema.Array(CallTool),
  /** The subagent that made the call. Missing for the thread's own agent. */
  agent: Schema.optionalKey(Schema.String),
});

export type ModelCall = typeof ModelCall.Type;

/** The model calls of one run (`Run`), in order. */
export const RunCalls = Schema.Struct({
  /** The run's id. */
  id: Schema.String,
  source: Schema.optionalKey(MessageSource),
  /** The start of the text that began the run. */
  prompt: Schema.String,
  startedAt: Schema.Number,
  /** Null while it works. */
  endedAt: Schema.NullOr(Schema.Number),
  /** Of the whole run. A CLI can report this one and no cost per call. */
  costUsd: Schema.NullOr(Schema.Number),
  calls: Schema.Array(ModelCall),
  /** The first calls of a very long run are not kept: how many. */
  dropped: Schema.Number,
});

export type RunCalls = typeof RunCalls.Type;

/** One part of what fills the context, the largest first. */
export const ContextPart = Schema.Struct({
  name: Schema.String,
  tokens: Schema.Number,
  /** What is in it, the largest first. */
  items: Schema.Array(Schema.Struct({ name: Schema.String, tokens: Schema.Number })),
});

export type ContextPart = typeof ContextPart.Type;

export const PromptSection = Schema.Struct({
  key: Schema.String,
  text: Schema.String,
  /** An estimate. */
  tokens: Schema.Number,
  /** What happened to it after the conversation began. */
  change: Schema.optionalKey(Schema.Literals(["changed", "added", "removed"])),
});

export type PromptSection = typeof PromptSection.Type;

export const ThreadInspection = Schema.Struct({
  prompt: Schema.Struct({
    /** False: the next message sends it like this. */
    sent: Schema.Boolean,
    sections: Schema.Array(PromptSection),
    /** What else the agent is told that Farstep cannot show. Null: this is all. */
    unseen: Schema.NullOr(Schema.String),
  }),
  context: Schema.Struct({
    /** As the provider counted the last call. */
    usedTokens: Schema.NullOr(Schema.Number),
    windowTokens: Schema.NullOr(Schema.Number),
    parts: Schema.Array(ContextPart),
    /** When the parts were read; null when there is none. */
    at: Schema.NullOr(Schema.Number),
    /** Where the parts come from, and how exact they are. */
    note: Schema.String,
  }),
  /** The newest first. */
  runs: Schema.Array(RunCalls),
});

export type ThreadInspection = typeof ThreadInspection.Type;
