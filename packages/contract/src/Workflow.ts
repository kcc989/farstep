import * as Schema from "effect/Schema";
import { ThreadId } from "./Ids.ts";

/**
 * Workflows: a small program that an agent writes and that starts other agents in steps. The
 * program decides what runs next, so the plan is the same each time that it runs. The names in
 * it (`agent`, `parallel`, `pipeline`, `phase`, `log`, `args`, `meta`) are those of Claude Code's.
 */

/** Where a repository keeps its workflows. Read from the default branch only, as agent files are. */
export const WORKFLOW_DIR = ".farstep/workflows";

/** A longer program is not run. */
export const WORKFLOW_BYTES = 60_000;

/** Agents that one run may start. */
export const MAX_WORKFLOW_AGENTS = 100;

/** Agents of one run that work at the same time. */
export const WORKFLOW_AT_ONCE = 6;

export const WorkflowAgentState = Schema.Literals([
  "queued",
  "running",
  /** A thread with a change of its own, which waits for a person. */
  "waiting",
  "done",
  "failed",
]);

export type WorkflowAgentState = typeof WorkflowAgentState.Type;

/** One agent that a run started. */
export const WorkflowAgent = Schema.Struct({
  id: Schema.Int,
  label: Schema.String,
  /** The step that it belongs to; null: none was named. */
  phase: Schema.NullOr(Schema.String),
  state: WorkflowAgentState,
  threadId: Schema.NullOr(ThreadId),
  /** It is a normal thread that can change code. The others only read and run. */
  change: Schema.Boolean,
  /** It did not run: an earlier run had the same agent, and this is its result. */
  reused: Schema.Boolean,
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  /** The start of its result, or why it failed. */
  text: Schema.String,
});

export type WorkflowAgent = typeof WorkflowAgent.Type;

export const WorkflowRunState = Schema.Literals(["running", "done", "failed", "stopped"]);

export type WorkflowRunState = typeof WorkflowRunState.Type;

export const WorkflowRun = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  state: WorkflowRunState,
  /** The steps in order: the ones that the program announced, then others as they came. */
  phases: Schema.Array(Schema.String),
  /** The step that it is at. */
  phase: Schema.NullOr(Schema.String),
  /** The last lines that the program wrote for people. */
  log: Schema.Array(Schema.String),
  agents: Schema.Array(WorkflowAgent),
  /** The input, as JSON; empty: none. */
  args: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  /** What the program returned, or why the run failed. */
  result: Schema.String,
  /** The thread whose agent started it; null: a person or an automation. */
  by: Schema.NullOr(ThreadId),
  /** The same program is saved under this name. */
  saved: Schema.Boolean,
});

export type WorkflowRun = typeof WorkflowRun.Type;

/** A workflow with a name, which people and agents can run again. */
export const SavedWorkflow = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  /** `repository/path` of its file; missing: the project itself keeps it. */
  file: Schema.optionalKey(Schema.String),
});

export type SavedWorkflow = typeof SavedWorkflow.Type;

export const WorkflowList = Schema.Struct({
  saved: Schema.Array(SavedWorkflow),
  /** Newest first. */
  runs: Schema.Array(WorkflowRun),
});

export type WorkflowList = typeof WorkflowList.Type;

/** What to run: a saved workflow by its name, or a run again. */
export const WorkflowStart = Schema.TaggedUnion({
  Saved: {
    name: Schema.String,
    /** JSON, or plain text; empty: none. */
    args: Schema.String,
  },
  /** `keep`: agents that ended well give their results again and do not run. */
  Again: { runId: Schema.String, keep: Schema.Boolean },
});

export type WorkflowStart = typeof WorkflowStart.Type;

/** How many agents ended, for one line about a run. */
export const workflowProgress = ({ agents }: Pick<WorkflowRun, "agents">) => ({
  ended: agents.filter(({ state }) => state === "done" || state === "failed").length,
  all: agents.length,
});
