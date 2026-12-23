import {
  cleanGoal,
  DEFAULT_LIMITS,
  type Goal,
  type GoalDraft,
  goalProblem,
} from "@farstep/contract/Goal";
import type { GoalId } from "@farstep/contract/Ids";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { fail, ok, tool } from "./ChangeTools.ts";
import * as Goals from "./Goals.ts";
import type { ToolCall } from "./MemoryMcp.ts";

/**
 * The tools of the `project` server for goals. The project chat plans, a checker judges, and
 * neither can start a goal, change its criteria or raise its limits: only a person can.
 */

export interface Deps {
  readonly goal: Effect.Effect<Goal | null, never, RuntimeContext>;
  /** A string is why it is not taken. */
  readonly propose: (draft: GoalDraft) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly pause: (reason: string) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly submit: (
    verdicts: ReadonlyArray<Goals.Verdict>,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** The goal that an issue may join now. */
  readonly join: Effect.Effect<
    { readonly ok: true; readonly id: GoalId } | { readonly ok: false; readonly reason: string },
    never,
    RuntimeContext
  >;
  /** Start an issue of the goal again. False: it is no step of a goal. */
  readonly again: (number: number) => Effect.Effect<boolean, never, RuntimeContext>;
}

const text = { type: "string" };

const READ = tool(
  "goal_read",
  "Read the project's goal: its criteria with the evidence of the last check, what it used, and where each issue is.",
  {},
  [],
  true,
);

/** For the project chat. They ask no one: the goal's card does. */
export const PLANNER_TOOLS = [
  READ,
  tool(
    "goal_propose",
    "Propose a goal for the project. The owner sees it on a card, can change it, and starts it. Nothing runs before that. A new proposal replaces one that is not started.",
    {
      outcome: { type: "string", description: "The result that the owner wants, in their words." },
      criteria: {
        type: "array",
        items: text,
        description:
          "3 to 8 short statements that are true when the goal is met. Someone who did not do the work must be able to check each one.",
      },
      costUsd: {
        type: "number",
        description: `The most it may spend, in dollars. Default ${DEFAULT_LIMITS.costUsd}.`,
      },
      hours: {
        type: "number",
        description: `Hours of work, without waits for the owner. Default ${DEFAULT_LIMITS.hours}.`,
      },
      threads: {
        type: "integer",
        description: `Threads that work at the same time. Default ${DEFAULT_LIMITS.threads}.`,
      },
    },
    ["outcome", "criteria"],
    true,
  ),
  tool(
    "goal_pause",
    "Pause the active goal, because it cannot go on without the owner. The owner gets your reason.",
    {
      reason: {
        type: "string",
        description: "What you need from the owner, in one or two sentences.",
      },
    },
    ["reason"],
    true,
  ),
];

/** For other threads: what their work is part of. */
export const WORKER_TOOLS = [READ];

export const CHECK_TOOL = {
  name: "goal_check",
  description: "Give your result for each criterion of the goal, in one call.",
  inputSchema: {
    type: "object",
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: "The criterion's id, such as c1." },
            result: { type: "string", enum: ["passed", "failed", "blocked"] },
            evidence: { type: "string", description: "What you did and what you saw." },
          },
          required: ["id", "result", "evidence"],
          additionalProperties: false,
        },
      },
    },
    required: ["results"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
};

export const TOOLS = [...PLANNER_TOOLS, CHECK_TOOL];

const Args = Schema.Struct({
  outcome: Schema.optional(Schema.String),
  criteria: Schema.optional(Schema.Array(Schema.String)),
  costUsd: Schema.optional(Schema.Finite),
  hours: Schema.optional(Schema.Finite),
  threads: Schema.optional(Schema.Int),
  reason: Schema.optional(Schema.String),
  results: Schema.optional(Schema.Array(Goals.Verdict)),
});

/** Run one of these tools. */
export const call = (deps: Deps, { name, arguments: given }: ToolCall) =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(Args)(given ?? {});

    if (Option.isNone(decoded)) return fail("The arguments do not match the tool's schema.");

    const args = decoded.value;

    if (name === "goal_propose") {
      const draft = cleanGoal({
        outcome: args.outcome ?? "",
        criteria: args.criteria ?? [],
        limits: {
          costUsd: args.costUsd ?? DEFAULT_LIMITS.costUsd,
          hours: args.hours ?? DEFAULT_LIMITS.hours,
          threads: args.threads ?? DEFAULT_LIMITS.threads,
        },
      });

      const problem = goalProblem(draft) ?? (yield* deps.propose(draft));

      return problem === null
        ? ok("The owner has the proposal on a card. End your turn now, and do not repeat it.")
        : fail(`Not proposed: ${problem}`);
    }

    if (name === "goal_pause") {
      const reason = (args.reason ?? "").trim().slice(0, 1000);

      if (reason === "") return fail("Give the reason.");

      const problem = yield* deps.pause(reason);

      return problem === null
        ? ok("The goal is paused, and the owner has your reason.")
        : fail(`Not paused: ${problem}`);
    }

    if (name === CHECK_TOOL.name) {
      const problem = yield* deps.submit(args.results ?? []);

      return problem === null
        ? ok("The results are saved. Report and end your turn.")
        : fail(problem);
    }

    const goal = yield* deps.goal;

    return ok(goal === null ? "The project has no goal." : Goals.describe(goal));
  });
