import type { AskCard } from "@farstep/contract/Ask";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AGENT_SAYS } from "./ApprovalCards.ts";
import type { Verdict } from "./Approvals.ts";
import { fail, ok, tool } from "./ChangeTools.ts";
import * as ProjectRules from "./ProjectRules.ts";
import type { ReviewAgent } from "@farstep/contract/ReviewAgent";
import {
  type Asked,
  Case,
  type Comparison,
  comparisonFacts,
  HOLD_BACK_FROM,
  MAX_CASES,
  MAX_LIMIT_USD,
  MAX_REPEATS,
  type Plan,
  type Test,
  usdText,
} from "./ReviewTests.ts";
import type { Wanted } from "./SettingWords.ts";

/**
 * The tools with which a thread's agent tests a review agent on old changes (lib/ReviewTests.ts).
 * The agent finds the changes and writes rules. The owner agrees to each test with its limit, and
 * to each new rule.
 */

export interface Deps {
  readonly now: () => number;
  readonly cases: Effect.Effect<ReadonlyArray<Case>, never, RuntimeContext>;
  readonly tests: Effect.Effect<ReadonlyArray<Test>, never, RuntimeContext>;
  readonly agents: Effect.Effect<ReadonlyArray<ReviewAgent>, never, RuntimeContext>;
  /** A string is why none was saved. */
  readonly saveCases: (
    cases: ReadonlyArray<Case>,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly removeCases: (
    commits: ReadonlyArray<string>,
  ) => Effect.Effect<void, never, RuntimeContext>;
  /** A string is why it is not possible. */
  readonly plan: (asked: Asked) => Effect.Effect<Plan | string, never, RuntimeContext>;
  readonly start: (
    asked: Asked,
    agreed: Pick<Plan, "cases">,
  ) => Effect.Effect<
    | { readonly ok: true; readonly id: string; readonly reviews: number }
    | { readonly ok: false; readonly reason: string },
    never,
    RuntimeContext
  >;
  readonly stop: (test: string) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly result: (test: string) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly suggestion: (test: string) => Effect.Effect<
    | string
    | {
        readonly name: string;
        readonly instructions: string;
        readonly comparison: Comparison;
      },
    never,
    RuntimeContext
  >;
  readonly saveAgent: (
    next: ReviewAgent,
  ) => Effect.Effect<ReadonlyArray<ReviewAgent> | null, never, RuntimeContext>;
  readonly approve: (
    tool: string,
    input: string,
    about?: AskCard,
  ) => Effect.Effect<Verdict, never, RuntimeContext>;
  readonly said: (
    tool: string,
    input: string,
    wanted: Wanted,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

export const READ_TOOL = "reviewer_test_read";
export const CASES_TOOL = "reviewer_test_cases";
export const START_TOOL = "reviewer_test_start";
export const STOP_TOOL = "reviewer_test_stop";
export const SUGGEST_TOOL = "reviewer_rule_suggest";

const text = { type: "string" };

const REASON_LIMIT = 300;

const reason = {
  type: "string",
  description: `For the owner: one or two plain sentences, at most ${REASON_LIMIT} characters.`,
};

export const TOOLS = [
  tool(
    READ_TOOL,
    "Test a review agent (code review, security, slop) on the project's past bugs, and improve its rules: which old changes with a known bug would it have caught? Read this first when the owner wants to evaluate, tune or teach the reviewers. Gives how it works, the test set and the last tests, or with test the whole result of one.",
    { test: { type: "string", description: "The id of a test. Omit it for the overview." } },
    [],
    true,
  ),
  tool(
    CASES_TOOL,
    "Add old changes to the set for tests of the review agents, replace them, or take them out. Nothing runs and nothing is spent.",
    {
      add: {
        type: "array",
        items: {
          type: "object",
          properties: {
            repository: { type: "string", description: "owner/name, as the project has it." },
            commit: {
              type: "string",
              description:
                "All 40 characters of the commit on the default branch that brought the change in.",
            },
            title: { type: "string", description: "What the change was, with no word on the bug." },
            task: {
              type: "string",
              description:
                "What the change was asked to do, from its description. The reviewer reads it, so give no hint of the bug or its fix.",
            },
            fault: {
              type: ["object", "null"],
              description: "The bug that it brought in. null: none is known.",
              properties: {
                path: { type: "string", description: "The file with the bug." },
                text: { type: "string", description: "What went wrong, and when." },
                fixedBy: { type: "string", description: "The commit that corrected it." },
              },
              required: ["path", "text", "fixedBy"],
              additionalProperties: false,
            },
          },
          required: ["repository", "commit", "title", "task", "fault"],
          additionalProperties: false,
        },
      },
      remove: { type: "array", items: text, description: "Commits to take out." },
    },
    [],
    false,
  ),
  tool(
    START_TOOL,
    "Run a review agent on the test set. It uses the owner's model, so they get a card with the number of reviews, what it will cost and your limit. Do not ask in words first. The result comes as your next message.",
    {
      agent: { type: "string", description: "The name of a review agent. It can be off." },
      instructions: {
        type: "string",
        description:
          "Only to try new rules: the whole new text of what the agent looks for. It is compared with the last test of the rules as they are.",
      },
      repeats: {
        type: "integer",
        description: `Reviews of each change, 1 to ${MAX_REPEATS}. Without it: ${MAX_REPEATS}, because the same reviewer finds other things each time. New rules use the number of the test before.`,
      },
      limitUsd: {
        type: "number",
        description: `The most that it may cost, in dollars, 1 to ${MAX_LIMIT_USD}. Use the owner's number when they gave one.`,
      },
      reason,
    },
    ["agent", "limitUsd", "reason"],
    false,
  ),
  tool(
    STOP_TOOL,
    "Stop a test that runs. What it found until now stays.",
    { test: text },
    ["test"],
    false,
  ),
  tool(
    SUGGEST_TOOL,
    "Give the owner the new rules of a test, when they found more. They get a card with the rules and what was measured, and the review agent changes only with their yes.",
    { test: { type: "string", description: "The test of the new rules." }, reason },
    ["test", "reason"],
    false,
  ),
];

export const Args = Schema.Struct({
  test: Schema.optional(Schema.String),
  add: Schema.optional(Schema.Array(Case)),
  remove: Schema.optional(Schema.Array(Schema.String)),
  agent: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  repeats: Schema.optional(Schema.Int),
  limitUsd: Schema.optional(Schema.Finite),
  reason: Schema.optional(Schema.String),
});

type Args = typeof Args.Type;

const GUIDE = `How to teach a review agent from past bugs:
1. Find changes that brought in a bug. Look in the git history for fixes and reverts (git log -i --grep='fix\\|revert' and what the owner says about incidents), then find with git log and git blame which commit on the default branch brought the fault in. Read both diffs: the fault must be in the lines of that change, visible in the code, and really corrected later. Leave out one that you are not sure of. Take the merge or squash commit of a pull request, because one commit is one change here.
2. Start with 3 such changes and 3 of about the same size with no known bug, which show how much the agent says for nothing. Save them with ${CASES_TOOL}. For scores that can be compared, grow the set to about ${HOLD_BACK_FROM} of each. From ${HOLD_BACK_FROM} bugs on, Farstep holds a third of them back and tells you only their total.
3. Test the agent as it is with ${START_TOOL}. The owner says yes to each test and its limit. End your turn after that.
4. Read what it missed. Write a rule for that kind of fault, not for that one case: no names of files, functions or commits from the set. Keep the rules that are there. Short rules work better than long ones.
5. Test the new rules on the same changes, then give them to the owner with ${SUGGEST_TOOL} if they helped.
A bug counts as found when more than half of the reviews of its change report it with high severity, because only such findings go back to the author.`;

const caseLine = (item: Case) =>
  `- ${item.repository} ${item.commit} "${item.title}": ${item.fault === null ? "no known bug" : `bug in ${item.fault.path}, fixed by ${item.fault.fixedBy.slice(0, 10)}: ${item.fault.text}`}`;

const testLine = ({ agent, base, id, state, why }: Test) =>
  `- ${id} "${agent.name}", ${base === null ? "rules as they were" : `new rules, compared with ${base}`}: ${state}${why === null ? "" : `. ${why}`}`;

const overview = (deps: Deps) =>
  Effect.gen(function* () {
    const cases = yield* deps.cases;
    const tests = yield* deps.tests;

    return ok(
      [
        GUIDE,
        `The test set, ${cases.length} of at most ${MAX_CASES} changes:\n${cases.map(caseLine).join("\n") || "(empty)"}`,
        `Tests, newest first:\n${tests.map(testLine).join("\n") || "(none)"}`,
      ].join("\n\n"),
    );
  });

const changeCases = (deps: Deps, { add = [], remove = [] }: Args) =>
  Effect.gen(function* () {
    if (add.length + remove.length === 0) return fail("Give changes to add or commits to remove.");

    // A set that is full needs the room first.
    if (remove.length > 0) yield* deps.removeCases(remove);

    const problem = add.length === 0 ? null : yield* deps.saveCases(add);

    if (problem !== null) return fail(`Nothing was added. ${problem}`);

    const cases = yield* deps.cases;
    const bugs = cases.filter(({ fault }) => fault !== null).length;

    return ok(
      `Saved. The set has ${bugs} changes with a known bug and ${cases.length - bugs} with none.`,
    );
  });

const BUGS_SHOWN = 8;

const count = (number: number, one: string) => `${number} ${number === 1 ? one : `${one}s`}`;

/** The card before money is spent: what runs, what it costs, and where it stops. */
export const startCard = (plan: Plan, why: string): AskCard => {
  const { agent, base, cases, expectedUsd, limitUsd, repeats } = plan;

  const bugs = cases.flatMap(({ fault, title }) =>
    fault === null ? [] : [`${title}: ${fault.text}`],
  );

  const more = bugs.length - BUGS_SHOWN;
  const limit = usdText(limitUsd);

  const facts: ReadonlyArray<readonly [string, string]> = [
    [AGENT_SAYS, why],
    [
      "What runs",
      `${count(cases.length * repeats, "review")}: ${count(bugs.length, "old change")} with a known bug and ${cases.length - bugs.length} with none, ${repeats === 1 ? "once" : `${repeats} times`} each. Nothing in your code changes.`,
    ],
    [
      "Expected cost",
      expectedUsd === null
        ? "Not known: this agent did no review here yet."
        : `About ${usdText(expectedUsd)}, from its earlier reviews.${expectedUsd > limitUsd ? " That is over the limit, so the test will not get to its end." : ""}`,
    ],
    [
      "Limit",
      `Farstep starts no new review when the cost reaches ${limit}, and stops the ones that run. Some models tell the cost of a review only at its end, so it can be a little over. On a plan with a monthly price, this is the value of the usage, and it counts for the limits of the plan.`,
    ],
    [
      "The bugs",
      [...bugs.slice(0, BUGS_SHOWN), ...(more > 0 ? [`And ${more} more.`] : [])].join("\n"),
    ],
    ...(base === null ? [] : [["New rules to try", agent.instructions] as const]),
  ];

  return {
    question:
      base === null
        ? `Test “${agent.name}” on past bugs, for at most ${limit}?`
        : `Test new rules of “${agent.name}” on past bugs, for at most ${limit}?`,
    link: null,
    facts: facts.map(([label, said]) => ({ label, text: said, tone: "plain" })),
    code: null,
    covered: true,
    once: {
      label: `Test it, for at most ${limit}`,
      says: "The thread waits for the result. Stop the thread to end the test.",
    },
    always: null,
    deny: { label: "Don't test it", says: "Nothing is spent." },
  };
};

const inputOf = ({ agent, cases, limitUsd, repeats }: Plan) =>
  JSON.stringify({
    agent: agent.name,
    instructions: agent.instructions,
    changes: cases.map(({ commit }) => commit),
    repeats,
    limitUsd,
  });

/** After a test, words in the chat start no other one for this time: a card asks. */
const WORDS_MS = 24 * 60 * 60_000;

const reasonOf = ({ reason: said = "" }: Args) => {
  const given = said.trim();

  return given === "" || given.length > REASON_LIMIT ? null : given;
};

const REASON_WANTED = `Give a reason of at most ${REASON_LIMIT} characters.`;

const start = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const why = reasonOf(args);

    if (why === null) return fail(REASON_WANTED);

    const asked: Asked = {
      agent: args.agent ?? "",
      instructions: args.instructions,
      repeats: args.repeats,
      limitUsd: args.limitUsd ?? 0,
    };

    const plan = yield* deps.plan(asked);

    if (Schema.is(Schema.String)(plan)) return fail(plan);

    const input = inputOf(plan);

    // "For at most $10" is about one test, not about each one that an agent wants after it.
    const isFirst = (yield* deps.tests).every(({ startedAt }) => deps.now() - startedAt > WORDS_MS);

    const words = !isFirst
      ? null
      : yield* deps.said(START_TOOL, input, {
          what: "A test of a review agent on old changes. It spends the owner's money on models, up to the limit. The words must allow a test and name an amount that is not under this limit",
          before: { spends: "nothing" },
          after: {
            agent: plan.agent.name,
            reviews: plan.cases.length * plan.repeats,
            limit: usdText(plan.limitUsd),
          },
        });

    // Words with no amount are no yes to this cost, whatever a model reads in them.
    if (words === null || !/\d/.test(words)) {
      const verdict = yield* deps.approve(START_TOOL, input, startCard(plan, why));

      if (!verdict.ok) return fail(verdict.message);
    }

    const started = yield* deps.start(asked, plan);

    return started.ok
      ? ok(
          `The test ${started.id} runs: ${count(started.reviews, "review")}, for at most ${usdText(plan.limitUsd)}. Its result comes as your next message. End your turn now with no report, and do not poll it.`,
        )
      : fail(`Not started. ${started.reason}`);
  });

const suggest = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const why = reasonOf(args);

    if (why === null) return fail(REASON_WANTED);

    const found = yield* deps.suggestion(args.test ?? "");

    if (Schema.is(Schema.String)(found)) return fail(found);

    const asked = ProjectRules.askReviewer(
      yield* deps.agents,
      { name: found.name, instructions: found.instructions },
      why,
      () => "",
    );

    // An agent from a file is changed in its file, which the owner merges.
    if (Schema.is(Schema.String)(asked)) return fail(asked);

    const facts = comparisonFacts(found.comparison).map(([label, said]) => ({
      label,
      text: said,
      tone: "plain" as const,
    }));

    const words = yield* deps.said(SUGGEST_TOOL, asked.input, asked.wanted);

    if (words === null) {
      const verdict = yield* deps.approve(SUGGEST_TOOL, asked.input, {
        ...asked.card,
        question: `Give “${found.name}” these better rules?`,
        facts: [...asked.card.facts.slice(0, 1), ...facts, ...asked.card.facts.slice(1)],
      });

      if (!verdict.ok) return fail(verdict.message);
    }

    return (yield* deps.saveAgent(asked.next)) === null
      ? fail("The rules were not saved.")
      : ok("Saved. The new rules hold from the next commit of a change.");
  });

export const call = (deps: Deps, name: string, args: Args) =>
  Effect.gen(function* () {
    if (name === CASES_TOOL) return yield* changeCases(deps, args);

    if (name === START_TOOL) return yield* start(deps, args);

    if (name === SUGGEST_TOOL) return yield* suggest(deps, args);

    if (name === STOP_TOOL)
      return (yield* deps.stop(args.test ?? ""))
        ? ok("Stopped. Its result until now comes as your next message.")
        : fail("No such test runs.");

    if (args.test === undefined) return yield* overview(deps);

    const result = yield* deps.result(args.test);

    return result === null ? fail(`There is no test ${args.test}.`) : ok(result);
  });
