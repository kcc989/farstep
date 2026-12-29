import * as Schema from "effect/Schema";
import { ThreadId } from "./Ids.ts";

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
  /** When it began, while it runs. Missing: it does not run now, or nobody said. */
  startedAt: Schema.optionalKey(Schema.Number),
  /** It serves only the change's preview and tests nothing, so nobody has to wait for it. */
  preview: Schema.optionalKey(Schema.Boolean),
});

export type Check = typeof Check.Type;

/**
 * The running copy of a change, at an address of its own on Cloudflare. `state` is of the
 * change's newest commit; the addresses serve `sha`, which can still be an older one.
 * `none`: nothing of the change deploys, and `note` can say why.
 */
export const Preview = Schema.Struct({
  state: Schema.Literals(["building", "ready", "failed", "none"]),
  /** The commit that runs at the addresses; empty: none does yet. */
  sha: Schema.String,
  /** The change's newest commit. Another one than `sha`: the preview is out of date. Missing: not known. */
  head: Schema.optionalKey(Schema.String),
  /** Its https addresses: one for each Worker, in the order they were deployed. */
  addresses: Schema.Array(Schema.String),
  /** Bindings it does not have, because they cannot be kept apart from production. */
  left: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
});

export type Preview = typeof Preview.Type;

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

/** `preview`: a deploy step that ran for a change, and so deployed the change's preview. */
export const StepKind = Schema.Literals(["setup", "check", "deploy", "preview"]);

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

/**
 * What happens to a repository, as Farstep tells its actions. A merge also puts new
 * commits on the default branch, so it runs what listens to `push` too.
 */
export const LifecycleEvent = Schema.Literals([
  /** A branch has new commits. */
  "push",
  /** A change was merged into the default branch. */
  "merge",
]);

export type LifecycleEvent = typeof LifecycleEvent.Type;

/** What started a pipeline: an event, or a person or an agent by hand. */
export const PipelineTrigger = Schema.Literals([...LifecycleEvent.literals, "manual"]);

export type PipelineTrigger = typeof PipelineTrigger.Type;

/** Something a repository can do, such as its checks or its deploy. By hand, always; else `on` events. */
export const Action = Schema.Struct({ name: Schema.String, on: Schema.Array(LifecycleEvent) });

export type Action = typeof Action.Type;

/** What a repository with no list of actions has: also the names Farstep's own buttons use. */
export const CHECKS_ACTION: Action = { name: "checks", on: ["push"] };

export const DEPLOY_ACTION: Action = { name: "deploy", on: ["merge"] };

/** Asks a pipeline of a change for the preview alone: another CI runs the checks. */
export const PREVIEW_ONLY = "preview";

/**
 * How a repository deploys, read from the files of its default branch, so that a person sees
 * before the first deploy whether there is one. `none`: nothing says how. `elsewhere`: its Git
 * host runs its actions, not Farstep. `unknown`: the files could not be read, or there are none yet.
 */
export const DeployPlan = Schema.Struct({
  repository: Schema.String,
  how: Schema.Literals(["actions", "script", "wrangler", "cf", "none", "elsewhere", "unknown"]),
  /** The open thread that sets up or corrects its deploy, when a person asked for one. */
  helperId: Schema.NullOr(ThreadId),
});

export type DeployPlan = typeof DeployPlan.Type;

export const Pipeline = Schema.Struct({
  id: Schema.String,
  repository: Schema.String,
  /** Empty when the branch tip could not be read. */
  sha: Schema.String,
  branch: Schema.String,
  trigger: PipelineTrigger,
  /** The one action a person asked for; missing: every action that listens to the trigger. */
  action: Schema.optionalKey(Schema.String),
  state: PipelineState,
  /** It runs for a change: its action "deploy" deploys the change's preview, not production. */
  preview: Schema.optionalKey(Schema.Boolean),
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

const IN_DEPLOY = `${DEPLOY_ACTION.name} / `;

/** The step only serves the preview of a change, such as the install of its action "deploy". */
export const isPreviewStep = (
  pipeline: Pick<Pipeline, "preview">,
  step: Pick<PipelineStep, "kind" | "name">,
) => step.kind === "preview" || (pipeline.preview === true && step.name.startsWith(IN_DEPLOY));

/** The name of a step for people. For a change, "deploy / ship" would read as a deploy to production. */
export const stepName = (
  pipeline: Pick<Pipeline, "preview">,
  step: Pick<PipelineStep, "kind" | "name">,
) => {
  if (!isPreviewStep(pipeline, step)) return step.name;

  if (step.name === DEPLOY_ACTION.name) return "preview";

  return step.name.startsWith(IN_DEPLOY)
    ? `preview / ${step.name.slice(IN_DEPLOY.length)}`
    : step.name;
};

/** The output of one step. `truncated`: only the end of the output was kept. */
export const PipelineLog = Schema.Struct({ text: Schema.String, truncated: Schema.Boolean });

export type PipelineLog = typeof PipelineLog.Type;

/** The TypeScript file that says what a repository's pipeline does. See docs/checks.md. */
export const CI_FILE = ".farstep/ci.ts";

/** Characters of one step's output that are kept (its end). */
export const LOG_LIMIT = 64 * 1024;

/** Pipelines a repository keeps; older ones are deleted with their logs. */
export const PIPELINES_KEPT = 50;

/** One check of a change, as far as its result goes. */
interface CheckResult {
  readonly state: "pending" | "success" | "failure" | "neutral";
  readonly preview?: boolean | undefined;
  readonly waits?: boolean | undefined;
}

/** What a check, a list and the inbox say while a person has to approve a deploy on the Git host. */
export const WAITS_FOR_APPROVAL = "Waits for approval";

/** The check does not run: a person has to approve it on the Git host first. */
export const isWaiting = (check: CheckResult) => check.waits === true && check.state === "pending";

/** Nothing runs: all checks that did not end wait for a person. */
export const onlyWaits = (checks: ReadonlyArray<CheckResult>) =>
  checks.some(isWaiting) && checks.every((check) => check.state !== "pending" || isWaiting(check));

/** The preview of a change deploys now. A person can look at the change and merge it meanwhile. */
export const isDeploying = (check: CheckResult) =>
  check.preview === true && check.state === "pending";

/** Nothing of a commit's checks runs or failed but the deploy of its preview, which has begun. */
export const onlyPreviewLeft = ({ checks, state }: Pick<CheckSummary, "checks" | "state">) =>
  state === "pending" &&
  checks.some((check) => check.preview === true) &&
  checks.every(
    (check) => check.state !== "failure" && (check.state !== "pending" || isDeploying(check)),
  );

/** The checks of one change in a few words: what failed, then what runs, then what passed. */
export const checksResult = (checks: ReadonlyArray<CheckResult>) => {
  const count = (state: CheckResult["state"]) =>
    checks.filter((check) => check.state === state && !isDeploying(check) && !isWaiting(check))
      .length;

  const waiting = checks.filter(isWaiting).length;

  if (count("failure") > 0)
    return { state: "failure" as const, label: `${count("failure")} of ${checks.length} failed` };

  if (count("pending") > 0)
    return { state: "pending" as const, label: `${count("pending")} of ${checks.length} running` };

  if (checks.length > 0 && checks.every(isDeploying))
    return { state: "pending" as const, label: "Deploying preview" };

  const parts = [
    ...(count("success") > 0 ? [`${count("success")} passed`] : []),
    ...(count("neutral") > 0 ? [`${count("neutral")} skipped`] : []),
    ...(waiting > 0 ? [`${waiting} ${waiting === 1 ? "waits" : "wait"} for approval`] : []),
  ];

  if (waiting > 0) return { state: "pending" as const, label: parts.join(", ") };

  return {
    state: count("success") > 0 ? ("success" as const) : ("neutral" as const),
    label: parts.join(", "),
  };
};
