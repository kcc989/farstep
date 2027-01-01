import { AGENT_FILE_GUIDE, inFile } from "@farstep/contract/AgentFile";
import { ACTIONS_ON_EVENTS_GUIDE } from "./ActionCalls.ts";
import type { AskCard } from "@farstep/contract/Ask";
import {
  GRANT_TOOL,
  type MergeGrant,
  type MergeRule,
  mergeRuleOf,
  mergeRuleProblem,
  type MergeRules,
  mergeRuleText,
} from "@farstep/contract/Merge";
import { Effort, EFFORT_LABELS } from "@farstep/contract/Controls";
import {
  MAX_THREAD_LIMIT,
  MergeMethod,
  modelOf,
  type Project,
  threadLimitProblem,
} from "@farstep/contract/Project";
import {
  isVerifier,
  type ReviewAgent,
  reviewAgentProblem,
  VERIFIER_ID,
  RUN_NOTES_LIMIT,
  type RunNotes,
} from "@farstep/contract/ReviewAgent";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AGENT_SAYS } from "./ApprovalCards.ts";
import type { Wanted } from "./SettingWords.ts";

/**
 * How a project merges, reviews and learns, changed from a chat: the owner says it in words, and the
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
  /** The name of a model, or one of `REVIEWER_MODELS`. */
  model: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
});

export type ReviewerArgs = typeof ReviewerArgs.Type;

/** What a reviewer can run on besides a named model. */
export const REVIEWER_MODELS = { project: "project", otherVendor: "other vendor" };

export const NotesArgs = Schema.Struct({
  repository: Schema.optional(Schema.String),
  text: Schema.String,
});

export type NotesArgs = typeof NotesArgs.Type;

/** Names as the owner says them. */
export const DefaultsArgs = Schema.Struct({
  threadModel: Schema.optional(Schema.String),
  threadEffort: Schema.optional(Effort),
  chatModel: Schema.optional(Schema.String),
});

export type DefaultsArgs = typeof DefaultsArgs.Type;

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
  threadLimit: {
    type: "integer",
    minimum: 0,
    maximum: MAX_THREAD_LIMIT,
    description:
      "How many threads work at the same time, for the whole project. 0: no limit. The other threads wait for a place and start by themselves, and one that a person writes to starts at once.",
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
      model: {
        ...text,
        description: `The model it runs on, as the owner said it, such as "opus". "${REVIEWER_MODELS.project}" is the model of the project's threads, and "${REVIEWER_MODELS.otherVendor}" one that is not from the vendor of the model that wrote the change.`,
      },
      remove: { type: "boolean", description: "true deletes it. The Verifier can only be off." },
    },
    required: ["name"],
  },
  runNotes: {
    type: "object",
    description:
      "How the Verifier builds, starts and uses a repository, in the owner's words. It finds this out by itself, so set it only when the owner says how. An empty text lets it find out again.",
    properties: {
      repository: { ...text, description: "Needed when the project has more than one." },
      text: { ...text, description: "Replaces the whole text." },
    },
    required: ["text"],
  },
  defaults: {
    type: "object",
    description:
      "The model and effort that the project's threads and its chat run on, for all later work. For one new thread give model and effort to start_thread instead. Give only what changes.",
    properties: {
      threadModel: {
        ...text,
        description:
          'The model of the threads, as the owner said it, such as "opus" or "sonnet 5.6". For "the default model" with no more said, give the same name as chatModel too.',
      },
      threadEffort: {
        type: "string",
        enum: Effort.literals,
        description:
          "How hard the threads think: what the owner calls effort, reasoning or thinking level. xhigh is extra high.",
      },
      chatModel: {
        ...text,
        description:
          "The model of the project chat, which is the coordinator. It has no effort: the model chooses that itself.",
      },
    },
  },
  learnFromThreads: {
    type: "boolean",
    description: "Whether the project's memory saves facts by itself from threads that went quiet.",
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
  threadLimit: "threadLimit",
  reviewAgent: (name: string) => `reviewAgent:${name.toLowerCase()}`,
  runNotes: "runNotes",
  learning: "learnFromThreads",
  defaults: "defaults",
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

const limitText = (limit: number | null) => (limit === null ? "no limit" : `at most ${limit}`);

export const askThreadLimit = (
  before: number | null,
  next: number | null,
  reason: string,
): Asked<number | null> | string =>
  threadLimitProblem(next) ??
  (before === next
    ? "It is this limit already."
    : {
        next,
        input: JSON.stringify({ threadLimit: next }),
        card: cardOf(
          "Change how many threads work at the same time?",
          reason,
          [["At the same time", limitText(next)]],
          "Threads that work now go on. More threads use up your plans sooner.",
        ),
        wanted: {
          what: "How many threads of the project work at the same time",
          before: limitText(before),
          after: limitText(next),
        },
      });

const reviewerQuestion = (before: ReviewAgent | undefined, after: ReviewAgent) => {
  if (before === undefined) return `Add the review agent “${after.name}”?`;

  if (before.enabled === after.enabled) return `Change the review agent “${after.name}”?`;

  return `Turn ${after.enabled ? "on" : "off"} the review agent “${after.name}”?`;
};

/** What a yes is for: all that a chat can change of a review agent. */
const reviewerPart = (agent: ReviewAgent) => ({
  name: agent.name,
  enabled: agent.enabled,
  fix: agent.fix,
  instructions: agent.instructions,
  paths: agent.paths,
  ...(agent.model === null && agent.otherVendor !== true
    ? undefined
    : { model: agent.model?.model ?? REVIEWER_MODELS.otherVendor }),
});

const modelText = (agent: ReviewAgent) =>
  agent.model?.model ??
  agent.modelName ??
  (agent.otherVendor === true
    ? "One that is not from the vendor of the model that wrote the change"
    : "The model of the project's threads");

const reviewerInput = (agent: ReviewAgent) => JSON.stringify({ reviewAgent: reviewerPart(agent) });

/** The review agent that the arguments ask for. A string is why it is not possible. */
export const askReviewer = (
  agents: ReadonlyArray<ReviewAgent>,
  args: ReviewerArgs,
  reason: string,
  newId: () => string,
  /** The model that `args.model` names. Missing: it stays as it is. */
  model?: Pick<ReviewAgent, "model" | "otherVendor">,
): Asked<ReviewAgent> | string => {
  const name = args.name.trim();
  const before = agents.find((agent) => agent.name.toLowerCase() === name.toLowerCase());

  if (before === undefined && args.instructions === undefined)
    return `No review agent has the name ${name}. There are: ${agents.map((agent) => agent.name).join(", ")}. To add one, give instructions.`;

  if (
    before?.file !== undefined &&
    [args.instructions, args.paths, args.fix, args.model].some((value) => value !== undefined)
  )
    return inFile(before);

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
    ...model,
  };

  // A file that cannot be read has no text here, and can be turned off all the same.
  const problem = next.file === undefined ? reviewAgentProblem(next) : null;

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
    ...(modelText(before ?? from) === modelText(next) ? [] : [["Model", modelText(next)] as const]),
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

const removalInput = (name: string) => JSON.stringify({ reviewAgent: { name, removed: true } });

/** The review agent to delete. A string is why it is not possible. */
export const askRemoval = (
  agents: ReadonlyArray<ReviewAgent>,
  name: string,
  reason: string,
): Asked<ReviewAgent> | string => {
  const next = agents.find((agent) => agent.name.toLowerCase() === name.trim().toLowerCase());

  if (next === undefined)
    return `No review agent has the name ${name}. There are: ${agents.map((agent) => agent.name).join(", ")}.`;

  if (next.file !== undefined) return inFile(next);

  if (next.id === VERIFIER_ID)
    return `${next.name} cannot be deleted. Give enabled false to turn it off.`;

  return {
    next,
    input: removalInput(next.name),
    card: cardOf(
      `Delete the review agent “${next.name}”?`,
      reason,
      [["What it looks for", next.instructions]],
      "Its instructions go away with it.",
    ),
    wanted: {
      what: "Delete an agent that reviews changes, with its instructions",
      before: reviewerPart(next),
      after: null,
    },
  };
};

type Notes = Pick<RunNotes, "repository" | "text">;

/** How to run a repository. A string is why it is not possible. */
export const askNotes = (
  notes: ReadonlyArray<RunNotes>,
  args: NotesArgs,
  reason: string,
): Asked<Notes> | string => {
  const [first, ...more] = notes;
  const wanted = args.repository?.trim() ?? (more.length === 0 ? first?.repository : undefined);
  const before = notes.find(({ repository }) => repository === wanted);

  if (before === undefined)
    return `Give the repository. The project has: ${notes.map(({ repository }) => repository).join(", ") || "none"}.`;

  const next = { repository: before.repository, text: args.text.trim() };

  if (next.text.length > RUN_NOTES_LIMIT)
    return `Keep the text under ${RUN_NOTES_LIMIT} characters.`;

  if (next.text === before.text && (before.byOwner || next.text === ""))
    return "The notes are like this already.";

  return {
    next,
    input: JSON.stringify({ runNotes: next }),
    card: cardOf(
      `Change how the Verifier runs ${next.repository}?`,
      reason,
      [["How to run it", next.text || "The Verifier finds out by itself"]],
      "It holds from the next check.",
    ),
    wanted: {
      what: `How the agent that tries out changes runs the repository ${next.repository}`,
      before: before.text,
      after: next.text,
    },
  };
};

export const askLearning = (
  before: boolean,
  next: boolean,
  reason: string,
): Asked<boolean> | string =>
  before === next
    ? `Learning from threads is ${next ? "on" : "off"} already.`
    : {
        next,
        input: JSON.stringify({ learnFromThreads: next }),
        card: cardOf(
          next
            ? "Let the project's memory learn from its threads?"
            : "Stop the project's memory from learning by itself?",
          reason,
          [
            [
              "After it",
              next
                ? "A small model saves decisions and facts from threads that went quiet."
                : "Only agents and people add to the memory. What is there stays.",
            ],
          ],
          "It holds until someone changes it again.",
        ),
        wanted: {
          what: "Whether a small model saves facts from quiet threads in the project's memory",
          before: before ? "on" : "off",
          after: next ? "on" : "off",
        },
      };

/** What the threads and the chat run on, by the ids of the models. Null: nobody chose. */
const Defaults = Schema.Struct({
  threadModel: Schema.NullOr(Schema.String),
  threadEffort: Schema.NullOr(Effort),
  chatModel: Schema.NullOr(Schema.String),
});

export type Defaults = typeof Defaults.Type;

export const defaultsOf = (
  project: Pick<Project, "model" | "orchestratorModel" | "threadEffort">,
): Defaults => ({
  threadModel: modelOf(project, "worker")?.model ?? null,
  threadEffort: project.threadEffort ?? null,
  chatModel: modelOf(project, "orchestrator")?.model ?? null,
});

const DEFAULT_NAMES: Record<keyof Defaults, string> = {
  threadModel: "Model of the threads",
  threadEffort: "How hard the threads think",
  chatModel: "Model of the project chat",
};

const defaultText = (key: keyof Defaults, defaults: Defaults) =>
  key === "threadEffort"
    ? defaults.threadEffort === null
      ? "The model's usual level"
      : EFFORT_LABELS[defaults.threadEffort]
    : (defaults[key] ?? "The first of the owner's list");

/** The new models and effort. `next` has only what the owner asked for. */
export const askDefaults = (
  before: Defaults,
  next: Partial<Defaults>,
  reason: string,
): Asked<Partial<Defaults>> | string => {
  const after = { ...before, ...next };

  const keys = (["threadModel", "threadEffort", "chatModel"] as const).filter(
    (key) => next[key] !== undefined,
  );

  if (keys.length === 0) return "Give threadModel, threadEffort or chatModel.";

  if (keys.every((key) => before[key] === after[key])) return "It is like this already.";

  return {
    next,
    input: JSON.stringify({ defaults: next }),
    card: cardOf(
      "Change what the project's agents run on?",
      reason,
      keys.map((key) => [DEFAULT_NAMES[key], defaultText(key, after)] as const),
      "It holds from the next message. A thread with a choice of its own keeps it.",
    ),
    wanted: {
      what: "The model that the project's threads and its chat run on by default, and how hard the threads think (their effort, reasoning or thinking level)",
      before,
      after,
    },
  };
};

const isAuto = ({ mode }: MergeRule) => mode === "auto";

/** What the project has now. */
export interface Now {
  readonly defaults: Defaults;
  readonly rules: MergeRules;
  readonly mergeMethod: MergeMethod;
  readonly threadLimit: number | null;
  readonly reviewAgents: ReadonlyArray<ReviewAgent>;
  readonly runNotes: ReadonlyArray<RunNotes>;
  readonly learning: boolean;
}

const describeReviewer = (agent: ReviewAgent) =>
  [
    `- ${agent.name} (${agent.enabled ? "on" : "off"})`,
    ...(agent.file === undefined
      ? []
      : [
          agent.repository === undefined
            ? `from the file ${agent.file} of an extension`
            : `from the file ${agent.file} in ${agent.repository}`,
        ]),
    ...(agent.problem === undefined
      ? []
      : [`THE FILE CANNOT BE USED, so no change merges by itself: ${agent.problem}`]),
    ...(agent.shell === true ? ["has a shell"] : []),
    ...(agent.file !== undefined && isVerifier(agent)
      ? ["plays scenarios with the running app, like the Verifier"]
      : []),
    `serious findings ${agent.fix ? "go back to the thread" : "wait for the owner"}`,
    `model: ${modelText(agent)}`,
    ...(agent.paths.length === 0 ? [] : [`only changes with ${agent.paths.join(", ")}`]),
    `instructions: ${agent.instructions}`,
  ].join("; ");

const rulesText = (rules: MergeRules) =>
  `${mergeRuleText(rules.project, Infinity, true)}${Object.entries(rules.repositories)
    .map(([slug, rule]) => `\n${slug} has its own rule: ${mergeRuleText(rule, Infinity, true)}`)
    .join("")}`;

/** That changes merge now whatever the rule says. */
export const grantText = ({ allPaths, until }: Pick<MergeGrant, "until" | "allPaths">) =>
  `Until ${new Date(until).toISOString()} finished changes still merge without a question${allPaths ? ", also when the rule asks because of their files" : ""}, because the owner allowed that for a time. When they want that to stop, also for one change that they want to look at first, call ${GRANT_TOOL} with end.`;

/** The key of the section below in the prompt of the threads and the project chat. */
export const MERGES_SECTION = "merges";

/** What allows a merge now, for the prompt: an agent does not look for a permission it never heard of. */
export const mergesPrompt = (rules: MergeRules, grant: MergeGrant | null) => {
  const byItself =
    grant !== null || [rules.project, ...Object.values(rules.repositories)].some(isAuto);

  const { askPaths } = rules.project;

  return [
    "# Merges",
    rulesText(rules),
    "When a merge needs the owner's approval, call `change_merge` to show the merge approval card. Never ask for that approval in text or with `ask_owner`. Respect a decision to wait or not merge. Do not ask again when their words, a rule, a grant or an existing card covers the change.",
    ...(grant === null ? [] : [grantText(grant)]),
    ...(grant === null || grant.allPaths || askPaths.length === 0
      ? []
      : [`A change of one of these files still needs their yes: ${askPaths.join(", ")}.`]),
    ...(byItself
      ? [
          "A change that may merge without a question waits only for its thread to report done, its checks and its reviews. Do not ask the owner for a yes to it, or say that it waits for one. `change_read` says what holds for one change.",
        ]
      : []),
  ].join("\n");
};

const describeMerges = ({ mergeMethod, rules }: Now): ReadonlyArray<string> => [
  `Merges: ${rulesText(rules)}`,
  `Merge method: ${METHODS[mergeMethod]}`,
];

/** For `settings_read`. */
export const describe = (now: Now): ReadonlyArray<string> => [
  ...describeMerges(now),
  `Review agents:\n${now.reviewAgents.map(describeReviewer).join("\n")}\n${AGENT_FILE_GUIDE}\n${ACTIONS_ON_EVENTS_GUIDE}\nA thread can test these agents on old changes that caused bugs, and suggest better rules: give it that task when the owner asks how good they are or wants to improve them (its tool reviewer_test_read says how). Each test needs the owner's yes.`,
  ...now.runNotes.flatMap(({ byOwner, repository, text: notes }) =>
    notes === ""
      ? []
      : [
          `How to run ${repository}, ${byOwner ? "from the owner" : "as the Verifier found out"}:\n${notes}`,
        ],
  ),
  `Learning from threads: ${now.learning ? "on" : "off"}`,
  `Threads that work at the same time: ${limitText(now.threadLimit)}. The rest wait for a place, and start by themselves.`,
  ...(["threadModel", "threadEffort", "chatModel"] as const).map(
    (key) => `${DEFAULT_NAMES[key]}: ${defaultText(key, now.defaults)}`,
  ),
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
    Schema.Struct({ threadLimit: Schema.NullOr(Schema.Number) }),
    Schema.Struct({
      reviewAgent: Schema.Struct({
        name: Schema.String,
        removed: Schema.optionalKey(Schema.Boolean),
      }),
    }),
    Schema.Struct({
      runNotes: Schema.Struct({ repository: Schema.String, text: Schema.String }),
    }),
    Schema.Struct({ learnFromThreads: Schema.Boolean }),
    Schema.Struct({
      defaults: Schema.Struct({
        threadModel: Schema.optionalKey(Schema.String),
        threadEffort: Schema.optionalKey(Effort),
        chatModel: Schema.optionalKey(Schema.String),
      }),
    }),
  ]),
);

/** Which of `SUBJECTS` the input of a card is about, or null. A chat keeps a long one cut. */
export const subjectOf = (input: string): string | null => {
  const [, field, name] =
    /^\{"(until|merge|mergeMethod|threadLimit|reviewAgent|runNotes|learnFromThreads|defaults)":(?:\{"name":("(?:[^"\\]|\\.)*"))?/.exec(
      input,
    ) ?? [];

  switch (field) {
    case "until":
      return SUBJECTS.grant;
    case "merge":
      return SUBJECTS.merge;
    case "mergeMethod":
      return SUBJECTS.mergeMethod;
    case "threadLimit":
      return SUBJECTS.threadLimit;
    case "reviewAgent":
      return name === undefined ? null : SUBJECTS.reviewAgent(String(JSON.parse(name)));
    case "runNotes":
      return SUBJECTS.runNotes;
    case "learnFromThreads":
      return SUBJECTS.learning;
    case "defaults":
      return SUBJECTS.defaults;
    default:
      return null;
  }
};

/** The key under which a project keeps when the owner last changed the environment themselves. */
export const ENVIRONMENT_TOPIC = "environment";

/** The same for deploys, an extension and what agents follow. */
export const topics = {
  deploys: "deploys",
  extension: (source: string) => `extension:${source.toLowerCase()}`,
  customize: (target: string) => `customize:${target}`,
};

/**
 * What a card is about, wider than `subjectOf`: a no to one host is a no to the words that would
 * open it together with another one. Two cards with one topic can still ask different things.
 */
export const topicOf = (input: string): string | null => {
  const [, field, name] =
    /^\{"(hosts|environment|deploys|source|target|project)":("(?:[^"\\]|\\.)*")?/.exec(input) ?? [];

  const value = name === undefined ? null : String(JSON.parse(name));

  switch (field) {
    case "hosts":
    case "environment":
      return ENVIRONMENT_TOPIC;
    case "deploys":
      return topics.deploys;
    case "source":
      return value === null ? null : topics.extension(value);
    case "target":
      return value === null ? null : topics.customize(value);
    case "project":
      return value === null ? null : `project:${value}`;
    default:
      return subjectOf(input);
  }
};

/** Whether the project has what the input of an open card asks for. */
export const isSaved = (input: string, now: Now): boolean => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Input)(input));

  if (asked === null) return false;

  if ("mergeMethod" in asked) return asked.mergeMethod === now.mergeMethod;

  if ("threadLimit" in asked) return asked.threadLimit === now.threadLimit;

  if ("learnFromThreads" in asked) return asked.learnFromThreads === now.learning;

  if ("defaults" in asked)
    return (["threadModel", "threadEffort", "chatModel"] as const).every(
      (key) => asked.defaults[key] === undefined || asked.defaults[key] === now.defaults[key],
    );

  if ("runNotes" in asked)
    return now.runNotes.some(
      ({ repository, text: notes }) =>
        repository === asked.runNotes.repository && notes === asked.runNotes.text,
    );

  if ("reviewAgent" in asked) {
    const agent = now.reviewAgents.find(({ name }) => name === asked.reviewAgent.name);

    if (asked.reviewAgent.removed === true) return agent === undefined;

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
