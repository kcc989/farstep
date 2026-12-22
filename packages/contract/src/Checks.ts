import * as Schema from "effect/Schema";

/**
 * Checks and deploys for repositories stored in Farstep. A **pipeline** is one
 * pass over one commit: a setup step, the checks, and a deploy, as the
 * repository's `.farstep/ci.ts` asks for them. (A "run" is an agent's turn; see Run.ts.) Checks belong to a commit,
 * so a change request reads them by the sha of its branch tip.
 */

/** One check on a commit. The same shape as a GitHub check on a pull request. */
export const Check = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["pending", "success", "failure", "neutral"]),
  /** Seconds the check ran, when it finished. */
  seconds: Schema.NullOr(Schema.Number),
});

export type Check = typeof Check.Type;

/**
 * The checks of one commit. `none`: no pipeline ran on it, or the repository
 * has no checks set up. `pipelineId` opens the logs.
 */
export const CheckSummary = Schema.Struct({
  repository: Schema.String,
  sha: Schema.String,
  state: Schema.Literals(["none", "pending", "success", "failure"]),
  checks: Schema.Array(Check),
  pipelineId: Schema.NullOr(Schema.String),
  updatedAt: Schema.Number,
});

export type CheckSummary = typeof CheckSummary.Type;

/** One commit of a stored repository, as ListChecks takes it. */
export const CommitRef = Schema.Struct({ repository: Schema.String, sha: Schema.String });

export type CommitRef = typeof CommitRef.Type;

export const StepKind = Schema.Literals(["setup", "check", "deploy"]);

export type StepKind = typeof StepKind.Type;

export const StepState = Schema.Literals([
  "queued",
  "running",
  "success",
  "failure",
  /** Not run: a step before it failed, or the pipeline was cancelled. */
  "skipped",
]);

export type StepState = typeof StepState.Type;

/** One command of a pipeline. Its log is read with GetPipelineLog by its index. */
export const PipelineStep = Schema.Struct({
  name: Schema.String,
  kind: StepKind,
  command: Schema.String,
  state: StepState,
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  exitCode: Schema.NullOr(Schema.Number),
});

export type PipelineStep = typeof PipelineStep.Type;

export const PipelineState = Schema.Literals([
  "queued",
  "running",
  "success",
  "failure",
  "cancelled",
]);

export type PipelineState = typeof PipelineState.Type;

export const PipelineTrigger = Schema.Literals([
  /** A push through Farstep: a thread's branch, or a merge. */
  "push",
  /** The owner pressed Run checks. */
  "manual",
]);

export type PipelineTrigger = typeof PipelineTrigger.Type;

export const Pipeline = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  /** Empty when the branch tip could not be read. */
  sha: Schema.String,
  branch: Schema.String,
  trigger: PipelineTrigger,
  state: PipelineState,
  /** In the order they started. A step is added when the pipeline's code asks for it. */
  steps: Schema.Array(PipelineStep),
  /** Why the pipeline has no steps or did not finish; null when there is nothing to say. */
  note: Schema.NullOr(Schema.String),
  /** Where its deploy is live, as https addresses. Missing when it did not deploy. */
  addresses: Schema.optionalKey(Schema.Array(Schema.String)),
  createdAt: Schema.Number,
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
});

export type Pipeline = typeof Pipeline.Type;

/** The output of one step. `truncated`: only the end of the output was kept. */
export const PipelineLog = Schema.Struct({ text: Schema.String, truncated: Schema.Boolean });

export type PipelineLog = typeof PipelineLog.Type;

/** The TypeScript file that says what a repository's pipeline does. See docs/checks.md. */
export const CI_FILE = ".farstep/ci.ts";

/** Characters of one step's output that are kept (its end). */
export const LOG_LIMIT = 64 * 1024;

/** Pipelines a repository keeps; older ones are deleted with their logs. */
export const PIPELINES_KEPT = 50;
