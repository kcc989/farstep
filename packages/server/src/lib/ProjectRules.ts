import type { AskCard } from "@farstep/contract/Ask";
import {
  type MergeRule,
  mergeRuleOf,
  mergeRuleProblem,
  type MergeRules,
  mergeRuleText,
} from "@farstep/contract/Merge";
import { MergeMethod } from "@farstep/contract/Project";
import { isVerifier, type ReviewAgent, reviewAgentProblem } from "@farstep/contract/ReviewAgent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AGENT_SAYS } from "./ApprovalCards.ts";
import type { Wanted } from "./SettingWords.ts";

/**
 * How a project merges and reviews, changed from a chat: the owner says it in words, and the
 * agent calls `settings_update`. When the words do not clearly ask for it, the owner confirms on
 * a card. What a yes is for (`input`) is the whole result and not the difference, so a yes never
 * saves more than the card was about.
 */

export const MergeArgs = Schema.Struct({
  mode: Schema.optional(Schema.Literals(["ask", "auto"])),
  needsChecks: Schema.optional(Schema.Boolean),
  needsProof: Schema.optional(Schema.Boolean),
  /** 0: any size. */
  maxLines: Schema.optional(Schema.Finite),
  addAskPaths: Schema.optional(Schema.Array(Schema.String)),
  removeAskPaths: Schema.optional(Schema.Array(Schema.String)),
  repository: Schema.optional(Schema.String),
  followProject: Schema.optional(Schema.Boolean),
});

export type MergeArgs = typeof MergeArgs.Type;

export const ReviewerArgs = Schema.Struct({
  name: Schema.String,
  enabled: Schema.optional(Schema.Boolean),
  fix: Schema.optional(Schema.Boolean),
  instructions: Schema.optional(Schema.String),
  paths: Schema.optional(Schema.Array(Schema.String)),
});

export type ReviewerArgs = typeof ReviewerArgs.Type;

const text = { type: "string" };
const texts = { type: "array", items: text };

/** The fields that `settings_update` has for them. */
export const FIELDS = {
  merge: {
    type: "object",
    description:
      "When finished changes merge. Give only what changes. For a limited time use merge_grant.",
    properties: {
      mode: {
        type: "string",
        enum: ["ask", "auto"],
        description:
          "ask: the owner says yes to each merge; without repository, also in each repository with its own rule. auto: a change merges by itself when it is done, its checks passed and no review has an open high finding.",
      },
      needsChecks: { type: "boolean", description: "With auto: a change with no checks asks." },
      needsProof: {
        type: "boolean",
        description: "With auto: a change asks until the Verifier ran it and all passed.",
      },
      maxLines: {
        type: "number",
        description: "With auto: a change of more lines asks. 0 is any size.",
      },
      addAskPaths: { ...texts, description: "File patterns that always ask, such as **/auth/**." },
      removeAskPaths: texts,
      repository: {
        ...text,
        description: "Only for this repository of the project, which then has its own rule.",
      },
      followProject: {
        type: "boolean",
        description: "With repository: true ends its own rule.",
      },
    },
  },
  mergeMethod: {
    type: "string",
    enum: MergeMethod.literals,
    description: "How a change goes into the default branch. auto follows each repository.",
  },
  reviewAgent: {
    type: "object",
    description:
      "Change one review agent, by its name in settings_read. A new name with instructions adds one.",
    properties: {
      name: text,
      enabled: { type: "boolean", description: "On: it reviews each new commit of a change." },
      fix: { type: "boolean", description: "Whether high findings go back to the thread." },
      instructions: { ...text, description: "What to look for. Replaces the whole text." },
      paths: { ...texts, description: "Only changes with these files. Empty is every change." },
    },
    required: ["name"],
  },
};

const METHODS: Record<MergeMethod, string> = {
  auto: "The way that each repository prefers",
  squash: "As one commit",
  merge: "With a merge commit",
  rebase: "By a rebase",
};

/** A change that waits for the owner's yes. */
export interface Asked<A> {
  readonly next: A;
  /** What the yes is for. */
  readonly input: string;
  readonly card: AskCard;
  /** What the owner's words in the chat must ask for, when there is to be no card. */
  readonly wanted: Wanted;
}

/** What a change of a setting is about. Words, a card and a no hold for one of these. */
export const SUBJECTS = {
  grant: "grant",
  /** One for the project and its repositories: a new rule for the one can undo the other. */
  merge: "merge",
  mergeMethod: "mergeMethod",
  reviewAgent: (name: string) => `reviewAgent:${name.toLowerCase()}`,
};

const cardOf = (
  question: string,
  reason: string,
  facts: ReadonlyArray<readonly [label: string, text: string]>,
  after: string,
): AskCard => ({
  question,
  link: null,
  facts: [[AGENT_SAYS, reason] as const, ...facts].map(([label, said]) => ({
    label,
    text: said,
    tone: "plain",
  })),
  code: null,
  covered: true,
  once: { label: "Save the change", says: after },
  always: null,
  deny: { label: "Leave it as it is", says: "The agent goes on without this change." },
});

const cleaned = (paths: ReadonlyArray<string>) =>
  paths.flatMap((path) => (path.trim() === "" ? [] : [path.trim()]));

const sameRule = (a: MergeRule, b: MergeRule) =>
  a.mode === b.mode &&
  a.needsChecks === b.needsChecks &&
  a.needsProof === b.needsProof &&
  a.maxLines === b.maxLines &&
  a.askPaths.join("\n") === b.askPaths.join("\n");

export interface NextRule {
  /** Null: the rule of the project. */
  readonly repository: string | null;
  /** Null: the repository follows the project again. */
  readonly rule: MergeRule | null;
  /** "Ask me each time" for the project ends the rules of these repositories too. */
  readonly alsoAsk?: ReadonlyArray<OwnRule>;
}

interface OwnRule {
  readonly repository: string;
  readonly rule: MergeRule;
}

/** The repositories that merge by themselves by a rule of their own, with that rule on "ask". */
const askingAgain = ({ repositories }: MergeRules): ReadonlyArray<OwnRule> =>
  Object.entries(repositories).flatMap(([repository, rule]) =>
    rule.mode === "auto" ? [{ repository, rule: { ...rule, mode: "ask" } }] : [],
  );

/** What a change of the project's rule leaves as it is, for the agent to tell. */
export const ownRulesLeft = (rules: MergeRules, next: NextRule): ReadonlyArray<string> => {
  if (next.repository !== null) return [];

  const changed = new Set(next.alsoAsk?.map(({ repository }) => repository));

  return Object.entries(rules.repositories).flatMap(([repository, rule]) =>
    changed.has(repository)
      ? []
      : [`${repository} keeps its own rule: ${mergeRuleText(rule, Infinity)}`],
  );
};

const ruleQuestion = (before: MergeRule, after: MergeRule, where: string) => {
  if (before.mode === after.mode)
    return `Change which finished changes merge by themselves${where}?`;

  return after.mode === "auto"
    ? `Let finished changes merge by themselves${where}?`
    : `Ask you before each merge${where}?`;
};

/** The merge rule that the arguments ask for. A string is why it is not possible. */
export const askRule = (
  rules: MergeRules,
  repositories: ReadonlyArray<string>,
  args: MergeArgs,
  reason: string,
): Asked<NextRule> | string => {
  const repository = args.repository?.trim() ?? null;

  if (repository !== null && !repositories.includes(repository))
    return `${repository} is not in the project. It has: ${repositories.join(", ") || "none"}.`;

  const before = repository === null ? rules.project : mergeRuleOf(rules, repository);
  const where = repository === null ? "" : ` in ${repository}`;

  if (args.followProject === true) {
    if (repository === null) return "Give the repository that follows the project again.";

    if (rules.repositories[repository] === undefined)
      return `${repository} follows the project already.`;

    const next: NextRule = { repository, rule: null };

    return {
      next,
      // The project's rule is a part of what the yes is for.
      input: JSON.stringify({ merge: next, project: rules.project }),
      card: cardOf(
        `Let ${repository} follow the project's merge rule?`,
        reason,
        [["The project's rule", mergeRuleText(rules.project, Infinity)]],
        "Its own rule goes away.",
      ),
      wanted: { what: `The merge rule of ${repository}`, before, after: rules.project },
    };
  }

  const removed = new Set(cleaned(args.removeAskPaths ?? []));
  const missing = [...removed].find((path) => !before.askPaths.includes(path));

  if (missing !== undefined)
    return `${missing} is not in the list. It has: ${before.askPaths.join(", ") || "none"}.`;

  const rule: MergeRule = {
    mode: args.mode ?? before.mode,
    needsChecks: args.needsChecks ?? before.needsChecks,
    needsProof: args.needsProof ?? before.needsProof,
    maxLines:
      args.maxLines === undefined ? before.maxLines : args.maxLines === 0 ? null : args.maxLines,
    askPaths: [...new Set([...before.askPaths, ...cleaned(args.addAskPaths ?? [])])].filter(
      (path) => !removed.has(path),
    ),
  };

  const problem = mergeRuleProblem(rule);

  if (problem !== null) return problem;

  const alsoAsk = repository === null && args.mode === "ask" ? askingAgain(rules) : [];

  if (sameRule(before, rule) && alsoAsk.length === 0) return "The merge rule is like this already.";

  const next: NextRule = {
    repository,
    rule,
    ...(alsoAsk.length === 0 ? undefined : { alsoAsk }),
  };

  // With "ask" the conditions wait for a later "auto", so the card names them too.
  const conditions: ReadonlyArray<readonly [string, string]> =
    rule.mode === "ask" && !sameRule({ ...before, mode: "ask" }, rule)
      ? [
          [
            "If changes merge by themselves later",
            mergeRuleText({ ...rule, mode: "auto" }, Infinity),
          ],
        ]
      : [];

  return {
    next,
    input: JSON.stringify({ merge: next }),
    card: cardOf(
      alsoAsk.length === 0 ? ruleQuestion(before, rule, where) : "Ask you before each merge?",
      reason,
      [
        ["The rule after it", mergeRuleText(rule, Infinity)],
        ...(alsoAsk.length === 0
          ? []
          : [["Also in", alsoAsk.map((own) => own.repository).join(", ")] as const]),
        ...conditions,
        ...(removed.size === 0
          ? []
          : [["These files no longer ask", [...removed].join(", ")] as const]),
      ],
      "It holds until someone changes it again.",
    ),
    wanted: {
      what:
        repository === null
          ? "The merge rule of the project, with no end"
          : `The merge rule of the repository ${repository}, with no end`,
      ...(alsoAsk.length === 0
        ? { before, after: rule }
        : {
            before: { project: before, repositories: rules.repositories },
            after: { project: rule, asksAgainToo: alsoAsk.map((own) => own.repository) },
          }),
    },
  };
};

export const askMethod = (
  before: MergeMethod,
  next: MergeMethod,
  reason: string,
): Asked<MergeMethod> | string =>
  before === next
    ? "Changes are merged this way already."
    : {
        next,
        input: JSON.stringify({ mergeMethod: next }),
        card: cardOf(
          "Change how merges go into the default branch?",
          reason,
          [["How changes go in", METHODS[next]]],
          "A repository that does not allow it uses a way that it allows.",
        ),
        wanted: {
          what: "How a merge goes into the default branch",
          before: METHODS[before],
          after: METHODS[next],
        },
      };

const reviewerQuestion = (before: ReviewAgent | undefined, after: ReviewAgent) => {
  if (before === undefined) return `Add the review agent “${after.name}”?`;

  if (before.enabled === after.enabled) return `Change the review agent “${after.name}”?`;

  return `Turn ${after.enabled ? "on" : "off"} the review agent “${after.name}”?`;
};

/** What a yes is for: all that a chat can change of a review agent. */
const reviewerPart = ({ enabled, fix, instructions, name, paths }: ReviewAgent) => ({
  name,
  enabled,
  fix,
  instructions,
  paths,
});

const reviewerInput = (agent: ReviewAgent) => JSON.stringify({ reviewAgent: reviewerPart(agent) });

/** The review agent that the arguments ask for. A string is why it is not possible. */
export const askReviewer = (
  agents: ReadonlyArray<ReviewAgent>,
  args: ReviewerArgs,
  reason: string,
  newId: () => string,
): Asked<ReviewAgent> | string => {
  const name = args.name.trim();
  const before = agents.find((agent) => agent.name.toLowerCase() === name.toLowerCase());

  if (before === undefined && args.instructions === undefined)
    return `No review agent has the name ${name}. There are: ${agents.map((agent) => agent.name).join(", ")}. To add one, give instructions.`;

  const from: ReviewAgent = before ?? {
    id: newId(),
    name,
    instructions: "",
    enabled: true,
    fix: true,
    paths: [],
    model: null,
  };

  const next: ReviewAgent = {
    ...from,
    enabled: args.enabled ?? from.enabled,
    fix: args.fix ?? from.fix,
    instructions: args.instructions?.trim() ?? from.instructions,
    paths: args.paths === undefined ? from.paths : cleaned(args.paths),
  };

  const problem = reviewAgentProblem(next);

  if (problem !== null) return problem;

  if (before !== undefined && reviewerInput(before) === reviewerInput(next))
    return `${before.name} is like this already.`;

  const facts: ReadonlyArray<readonly [string, string]> = [
    [
      "When it runs",
      next.enabled
        ? "On each new commit of a change. This adds to your usage."
        : "It does not run.",
    ],
    ...(before?.fix === next.fix
      ? []
      : [
          [
            "Serious findings",
            next.fix ? "Go back to the thread, which repairs them" : "Wait for you",
          ] as const,
        ]),
    ...(before !== undefined && before.paths.join("\n") === next.paths.join("\n")
      ? []
      : [["Only changes with", next.paths.join(", ") || "Any file"] as const]),
    ...(before?.instructions === next.instructions
      ? []
      : [[isVerifier(next) ? "How to check it" : "What to look for", next.instructions] as const]),
  ];

  return {
    next,
    input: reviewerInput(next),
    card: cardOf(
      reviewerQuestion(before, next),
      reason,
      facts,
      "It holds from the next commit of a change.",
    ),
    wanted: {
      what: "An agent that reviews changes. It adds to the owner's usage when it is on",
      before: before === undefined ? null : reviewerPart(before),
      after: reviewerPart(next),
    },
  };
};

/** What the project has now. */
export interface Now {
  readonly rules: MergeRules;
  readonly mergeMethod: MergeMethod;
  readonly reviewAgents: ReadonlyArray<ReviewAgent>;
}

/** For `settings_read`. */
export const describe = ({ mergeMethod, reviewAgents, rules }: Now): ReadonlyArray<string> => [
  `Merges: ${mergeRuleText(rules.project, Infinity)}${Object.entries(rules.repositories)
    .map(([slug, rule]) => `\n${slug} has its own rule: ${mergeRuleText(rule, Infinity)}`)
    .join("")}`,
  `Merge method: ${METHODS[mergeMethod]}`,
  `Review agents: ${reviewAgents.map((agent) => `${agent.name} (${agent.enabled ? "on" : "off"})`).join(", ")}`,
];

const Rule = Schema.Struct({
  mode: Schema.Literals(["ask", "auto"]),
  needsChecks: Schema.Boolean,
  needsProof: Schema.Boolean,
  maxLines: Schema.NullOr(Schema.Finite),
  askPaths: Schema.Array(Schema.String),
});

const Input = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      merge: Schema.Struct({
        repository: Schema.NullOr(Schema.String),
        rule: Schema.NullOr(Rule),
        alsoAsk: Schema.optionalKey(
          Schema.Array(Schema.Struct({ repository: Schema.String, rule: Rule })),
        ),
      }),
    }),
    Schema.Struct({ mergeMethod: MergeMethod }),
    Schema.Struct({ reviewAgent: Schema.Struct({ name: Schema.String }) }),
  ]),
);

/** Which of `SUBJECTS` the input of a card is about, or null. A chat keeps a long one cut. */
export const subjectOf = (input: string): string | null => {
  const [, field, name] =
    /^\{"(until|merge|mergeMethod|reviewAgent)":(?:\{"name":("(?:[^"\\]|\\.)*"))?/.exec(input) ??
    [];

  switch (field) {
    case "until":
      return SUBJECTS.grant;
    case "merge":
      return SUBJECTS.merge;
    case "mergeMethod":
      return SUBJECTS.mergeMethod;
    case "reviewAgent":
      return name === undefined ? null : SUBJECTS.reviewAgent(String(JSON.parse(name)));
    default:
      return null;
  }
};

/** Whether the project has what the input of an open card asks for. */
export const isSaved = (input: string, now: Now): boolean => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Input)(input));

  if (asked === null) return false;

  if ("mergeMethod" in asked) return asked.mergeMethod === now.mergeMethod;

  if ("reviewAgent" in asked) {
    const agent = now.reviewAgents.find(({ name }) => name === asked.reviewAgent.name);

    return agent !== undefined && reviewerInput(agent) === input;
  }

  const { alsoAsk = [], repository, rule } = asked.merge;

  return [{ repository, rule }, ...alsoAsk].every((item) => {
    const saved =
      item.repository === null ? now.rules.project : now.rules.repositories[item.repository];

    return item.rule === null
      ? saved === undefined
      : saved !== undefined && sameRule(saved, item.rule);
  });
};
