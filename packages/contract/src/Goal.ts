import * as Schema from "effect/Schema";
import { GoalId, IssueId, ProjectId, ThreadId } from "./Ids.ts";

/**
 * An outcome that a project works toward over many rounds. The project chat's agent plans
 * it as issues, Farstep starts each issue when what blocks it is done, and a separate agent
 * checks the criteria. Only a person starts a goal, changes it or raises its limits.
 */

/** "blocked": the check could not judge it. That is never a pass. */
export const CriterionResult = Schema.Literals(["open", "passed", "failed", "blocked"]);

export type CriterionResult = typeof CriterionResult.Type;

export const GoalCriterion = Schema.Struct({
  /** Stays the same while the text stays the same: c1, c2, ... */
  id: Schema.String,
  text: Schema.String,
  result: CriterionResult,
  /** What the last check saw. Empty before the first one. */
  evidence: Schema.String,
});

export type GoalCriterion = typeof GoalCriterion.Type;

export const GoalLimits = Schema.Struct({
  costUsd: Schema.Number,
  /** Hours in which an agent worked on it. Waiting for a person does not count. */
  hours: Schema.Number,
  /** Threads that work at the same time. */
  threads: Schema.Number,
});

export type GoalLimits = typeof GoalLimits.Type;

/** What a goal gets when nobody chose limits. */
export const DEFAULT_LIMITS: GoalLimits = { costUsd: 25, hours: 4, threads: 3 };

/** "proposed": an agent wrote it, and nothing runs before a person starts it. */
export const GoalState = Schema.Literals(["proposed", "active", "paused", "done", "stopped"]);

export type GoalState = typeof GoalState.Type;

/** Where one issue of the goal is. */
export const GoalPhase = Schema.Literals([
  "done",
  "running",
  /** Its change is finished and not merged yet. */
  "review",
  /** Its thread waits for an answer from a person. */
  "waiting",
  /** Its last try ended without a result. */
  "stuck",
  /** It starts when there is room. */
  "ready",
  /** Another issue has to be done first. */
  "blocked",
]);

export type GoalPhase = typeof GoalPhase.Type;

export const GoalWork = Schema.Struct({
  issueId: IssueId,
  number: Schema.Number,
  title: Schema.String,
  phase: GoalPhase,
  threadId: Schema.NullOr(ThreadId),
  /** Open issues that it waits for. */
  waitsFor: Schema.Array(Schema.Number),
});

export type GoalWork = typeof GoalWork.Type;

/** A goal as clients see it. */
export const Goal = Schema.Struct({
  id: GoalId,
  projectId: ProjectId,
  outcome: Schema.String,
  criteria: Schema.Array(GoalCriterion),
  limits: GoalLimits,
  state: GoalState,
  /** Why it is paused, when it paused by itself. */
  reason: Schema.NullOr(Schema.String),
  /** The project chat's agent plans the next steps now. */
  planning: Schema.Boolean,
  /** The thread that checks the criteria now. */
  checkThreadId: Schema.NullOr(ThreadId),
  work: Schema.Array(GoalWork),
  spentUsd: Schema.Number,
  workedMs: Schema.Number,
  /** Its finished changes merge without a question: a person allowed that for this goal. */
  merges: Schema.optionalKey(Schema.Boolean),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

export type Goal = typeof Goal.Type;

/**
 * What a person does with a goal. "finish": they say it is met. "dismiss": put it away.
 * "ask": it asks before each merge again.
 */
export const GoalAction = Schema.Literals(["pause", "resume", "stop", "finish", "dismiss", "ask"]);

export type GoalAction = typeof GoalAction.Type;

export const GOAL_OUTCOME_LIMIT = 4000;
export const GOAL_CRITERIA_LIMIT = 20;
export const CRITERION_LIMIT = 1000;

export interface GoalDraft {
  readonly outcome: string;
  readonly criteria: ReadonlyArray<string>;
  readonly limits: GoalLimits;
}

/** A draft without blank lines around or between its parts. */
export const cleanGoal = (draft: GoalDraft): GoalDraft => ({
  outcome: draft.outcome.trim(),
  criteria: [...new Set(draft.criteria.map((text) => text.trim()))].filter((text) => text !== ""),
  limits: draft.limits,
});

const inRange = (value: number, most: number) =>
  Number.isFinite(value) && value > 0 && value <= most;

/** Why a goal cannot be saved, or null. */
export const goalProblem = ({ outcome, criteria, limits }: GoalDraft): string | null => {
  if (outcome === "") return "Say what the goal is.";

  if (outcome.length > GOAL_OUTCOME_LIMIT)
    return `Keep the goal under ${GOAL_OUTCOME_LIMIT} characters.`;

  if (criteria.length === 0) return "Give at least one criterion, so that it can be checked.";

  if (criteria.length > GOAL_CRITERIA_LIMIT) return `Give at most ${GOAL_CRITERIA_LIMIT} criteria.`;

  if (criteria.some((text) => text.length > CRITERION_LIMIT))
    return `Keep each criterion under ${CRITERION_LIMIT} characters.`;

  if (!inRange(limits.costUsd, 10_000)) return "Give a spending limit from $1 to $10,000.";

  if (!inRange(limits.hours, 500)) return "Give a time limit of at most 500 hours.";

  if (!Number.isInteger(limits.threads) || !inRange(limits.threads, 10))
    return "Give a number of threads from 1 to 10.";

  return null;
};

const PHASE_LABEL: Record<GoalPhase, string> = {
  done: "Done",
  running: "Working",
  review: "Ready to merge",
  waiting: "Needs you",
  stuck: "Stuck",
  ready: "Next",
  blocked: "Waits",
};

/** An issue's place in the goal, in the words that the card shows. */
export const phaseLabel = (work: Pick<GoalWork, "phase" | "waitsFor">) =>
  work.phase === "blocked"
    ? `Waits for ${work.waitsFor.map((number) => `#${number}`).join(", ")}`
    : PHASE_LABEL[work.phase];

/** What happens now, in one line for the card. */
export const goalStatus = (goal: Goal): string => {
  if (goal.state === "proposed") return "Proposed";

  if (goal.state === "done") return "Goal met";

  if (goal.state === "stopped") return "Stopped";

  if (goal.state === "paused") return "Paused";

  if (goal.planning) return "Planning";

  if (goal.checkThreadId !== null) return "Checking the criteria";

  const count = (phase: GoalPhase) => goal.work.filter((item) => item.phase === phase).length;
  const running = count("running");

  if (running > 0) return `${running} working`;

  if (count("waiting") > 0) return "Needs you";

  if (count("review") > 0) return `${count("review")} to merge`;

  return "Starting";
};
