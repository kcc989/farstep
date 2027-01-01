import type { AskCard } from "@farstep/contract/Ask";
import {
  type CheckSummary,
  isWaiting,
  type Pipeline,
  type PipelineLog,
  stepName,
} from "@farstep/contract/Checks";
import {
  changesOf,
  type ChangeDiff,
  changeKey,
  rivalsOf,
  sameRepo,
  type ThreadChange,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import { hasOpenChange } from "@farstep/contract/Issue";
import {
  isRunning,
  isProof,
  isVerifier,
  mergeProblem,
  type Review as AgentReview,
  type ReviewAgent,
} from "@farstep/contract/ReviewAgent";
import { MergeAllowed, type Merges } from "@farstep/contract/Merge";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as ApprovalCards from "./ApprovalCards.ts";
import type { Verdict } from "./Approvals.ts";
import { MARKER } from "./AutoFix.ts";
import * as Checks from "./Checks.ts";
import * as DeployWait from "./DeployWait.ts";
import { type Host, HostRefused, type Pull, pullAt, type Remark, type Remote } from "./GitHost.ts";
import type { Check, CiState } from "./GitHubCi.ts";
import type { MergeAsked } from "./MergeQueue.ts";
import { NO_PROOF, NOT_DONE } from "./MergeRule.ts";
import type { Words } from "./MergeWords.ts";
import * as ReviewAgents from "./ReviewAgents.ts";
import type { Requested } from "./Reviews.ts";

/**
 * The change and CI tools of the `project` server. A change is a pull request on a Git host or a
 * change request on a repository stored in Farstep, and CI is GitHub's checks or Farstep's
 * pipelines. The agent names a change the same way for both, and reads the same words back.
 */

export interface Result {
  readonly text: string;
  readonly isError: boolean;
  /** For Farstep's own reader: the CI watch reads the state, not the words. */
  readonly structured?: {
    readonly state: CiState;
    /** A check, a review or the thread of the change still works. */
    readonly running?: boolean;
    /** The change is merged or closed. */
    readonly over?: boolean;
  } & Partial<Omit<DeployWait.Deploy, "state">>;
}

export const ok = (text: string): Result => ({ text, isError: false });
export const fail = (text: string): Result => ({ text, isError: true });

export interface Deps {
  readonly caller: string;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  /** The project's repositories that are on a Git host. */
  readonly remotes: ReadonlyArray<Remote>;
  /** Push the caller's commits and open its changes: all, or the one to a repository. */
  readonly open: (
    title: string,
    body: string,
    repository: string | null,
  ) => Effect.Effect<Result, never, RuntimeContext>;
  readonly storedDiff: (
    threadId: string,
    repository: string,
  ) => Effect.Effect<ChangeDiff, never, RuntimeContext>;
  /** Ask the owner, always: the answer holds for exactly this input, once. */
  readonly approve: (
    tool: string,
    input: string,
    about?: AskCard,
    /** The changes that a yes puts in the merge queue, in this order. */
    merges?: ReadonlyArray<MergeAsked>,
  ) => Effect.Effect<Verdict, never, RuntimeContext>;
  /**
   * The words with which the owner asked for this merge, in the caller's chat, the project chat
   * or the change's thread. Null: they did not, or a change like this needs a yes on a card.
   */
  readonly asked: (
    thread: ThreadSummary,
    repository: string,
    input: string,
    /** Only words after this time count. */
    since: number,
  ) => Effect.Effect<
    /** `heardAt`: when the chats were read. What the owner does after that is newer. */
    (Words & { readonly heardAt: number }) | null,
    never,
    RuntimeContext
  >;
  /**
   * What is substantially different since the owner's last yes to this merge, and when that work
   * came. Null: there was no yes, or it still holds.
   */
  readonly changedSince: (
    threadId: string,
    repository: string,
  ) => Effect.Effect<
    { readonly reason: string; readonly since: number } | null,
    never,
    RuntimeContext
  >;
  /** Open a resolved thread again, so that the merge queue takes its change. */
  readonly reopenForMerge: (threadId: string) => Effect.Effect<void, never, RuntimeContext>;
  /** Why the merge rule, or a grant, does not let this change in; null when it does. */
  readonly mergeProblem: (
    threadId: string,
    repository: string,
    hasChecks: boolean,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Whether a person's yes put this change in the merge queue already. */
  readonly mergeAllowed: (
    threadId: string,
    repository: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  /**
   * When the owner chose "Merge when verified" for this change, or said so in words. Null: its
   * merge waits for no review.
   */
  readonly mergeAfterReviews: (
    threadId: string,
    repository: string,
  ) => Effect.Effect<number | null, never, RuntimeContext>;
  /** Put a thread's change in the merge queue. A string is why not. */
  readonly queueMerge: (
    threadId: string,
    repository: string,
    allowed: MergeAllowed,
    /** It waits for its reviews too, not only for its checks. */
    afterReviews: boolean,
    /** When the words that allow it were read. */
    heardAt?: number,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /**
   * Put several changes in the merge queue, to merge in this order. All or none go in: a string is
   * why not. `ruled`: the rule or a grant allows them, and not the owner's words.
   */
  readonly queueMerges: (
    merges: ReadonlyArray<MergeAsked>,
    options: {
      readonly afterReviews: boolean;
      readonly ruled: boolean;
      /** When the words that allow them were read. */
      readonly heardAt?: number;
    },
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /**
   * Wake the caller when the owner can be asked about these merges. A string is why it asks now.
   */
  readonly askLater: (
    changes: ReadonlyArray<{ readonly change: string; readonly commit: string }>,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /**
   * Take a thread's changes out of the merge queue. Gives how many were in it. `sent`: the merge
   * of one is on its way to the host already.
   */
  readonly stopMerge: (
    threadId: string,
  ) => Effect.Effect<{ readonly count: number; readonly sent: boolean }, never, RuntimeContext>;
  /** Merge a change that no thread made, at this commit. The owner approved it. */
  readonly mergePull: (
    slug: string,
    number: number,
    head: string,
  ) => Effect.Effect<Result, never, RuntimeContext>;
  /** What the project's review agents found in a thread's change. */
  readonly reviews: (
    threadId: string,
  ) => Effect.Effect<ReadonlyArray<AgentReview>, never, RuntimeContext>;
  /** The project's review agents that are on. */
  readonly reviewAgents: Effect.Effect<ReadonlyArray<ReviewAgent>, never, RuntimeContext>;
  /** The last merges of the project. */
  readonly merges: Effect.Effect<Pick<Merges, "records">, never, RuntimeContext>;
  readonly requestReview: (threadId: string) => Effect.Effect<Requested, never, RuntimeContext>;
  readonly checks: (
    repository: string,
    sha: string,
  ) => Effect.Effect<CheckSummary, never, RuntimeContext>;
  readonly pipeline: (
    repository: string,
    id: string,
  ) => Effect.Effect<Pipeline | null, never, RuntimeContext>;
  /** The last pipelines of a repository. */
  readonly pipelines: (
    repository: string,
  ) => Effect.Effect<ReadonlyArray<Pipeline>, never, RuntimeContext>;
  readonly pipelineLog: (
    repository: string,
    id: string,
    step: number,
  ) => Effect.Effect<PipelineLog, never, RuntimeContext>;
  readonly startPipeline: (
    repository: string,
    branch: string,
    sha: string,
    /** The thread of the change: its copy of the repository holds the commit. */
    owner: string,
  ) => Effect.Effect<Pipeline, never, RuntimeContext>;
  /** Wake the caller when the checks of a change end. A string is why not. */
  readonly watch: (
    change: string,
    deploy: boolean,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

const forDeploy = {
  type: "boolean",
  description:
    "True: the deploy of the default branch after the change merged, in place of the checks before it.",
};

const change = {
  type: "string",
  description:
    "Which change: a thread id, or owner/name#12 for a pull request (merge request on GitLab), or #12 for a change request stored in Farstep. Omit for this thread's own change. A thread that changed several repositories has one change for each: change_list and change_open name them.",
};

/** The JSON Schema of a tool's arguments, by name. */
export interface Properties {
  readonly [name: string]: {
    readonly type: string | ReadonlyArray<string>;
    readonly description?: string;
    readonly enum?: ReadonlyArray<string>;
    readonly items?: {
      readonly type: string;
      readonly properties?: Properties;
      readonly required?: ReadonlyArray<string>;
      readonly additionalProperties?: boolean;
    };
    readonly properties?: Properties;
    readonly required?: ReadonlyArray<string>;
    readonly additionalProperties?: boolean | { readonly type: string };
  };
}

export const tool = (
  name: string,
  description: string,
  properties: Properties,
  required: ReadonlyArray<string>,
  readOnlyHint: boolean,
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint },
});

export const MERGE_TOOL = "change_merge";

/** Changes that one question can be about. */
const GROUP_LIMIT = 10;

export const REVIEW_TOOL = "change_review";

export const TOOLS = [
  tool(
    "change_list",
    "List the changes that wait for review: this project's threads, and the open pull requests of its repositories on a Git host.",
    {},
    [],
    true,
  ),
  tool(
    "change_read",
    "Read one change: title, state, description, checks, what the review agents found, and on a Git host its reviews and comments.",
    { change },
    [],
    true,
  ),
  tool(
    "change_diff",
    "Read the diff of one change, in parts when it is long.",
    { change, offset: { type: "number", description: "Start at this character." } },
    [],
    true,
  ),
  tool(
    "change_open",
    "Open the change of this thread for review: a pull request on its Git host, or a change request when the repository is stored in Farstep. Commit your work first; this pushes the branch. When the change is open already, it pushes and gives the change back.",
    {
      title: { type: "string" },
      body: { type: "string" },
      repository: {
        type: "string",
        description:
          "Open only the change to this repository. Omit to open one for each repository that you committed to.",
      },
    },
    ["title", "body"],
    false,
  ),
  tool(
    "change_comment",
    "Write a comment on a pull request. For a change request stored in Farstep, message its thread.",
    { change, text: { type: "string" } },
    ["text"],
    false,
  ),
  tool(
    REVIEW_TOOL,
    "Start a review of a change with the project's review agents. They run by themselves when a turn ends, so call this only when a review is missing or did not finish. A commit that has a result is not reviewed again: you get that result.",
    { change },
    [],
    false,
  ),
  tool(
    MERGE_TOOL,
    `Merge a change or ask for merge approval on a card. Use this tool instead of asking in text or with \`ask_owner\`. Call it as soon as the owner wants the merge ("merge it when it passes"), also while checks still run: the merge queue waits for them, and brings in the base itself, so do not push again for that. When neither the owner's words, the merge rule nor a grant allows it, the owner gets a card, but only after its checks and reviews ended: until then the answer says that you are woken to call it again. When changes depend on each other, ask once with \`changes\`. A conflict or a failed check that comes up there goes to the change's thread, and the change merges after the repair with no new question. A repair that the owner asks for first goes to that thread before this call. It is refused when a check failed or a review finding of high severity is open. It waits for reviews only when the owner's words say so; for a change that is in the queue already, call it with \`stop\` and then again. When the owner wants to wait after all, call it at once with \`stop\`. It never merges before the checks end. Only a person can force that, and only for a change stored in Farstep: when they want it, tell them to choose "Force merge" in the menu beside Merge, in the thread's Change request tab.`,
    {
      change,
      changes: {
        type: "array",
        items: { type: "string" },
        description:
          "In place of `change`: 2 to 10 changes that depend on each other, named in the same way, in the order to merge them. The owner gets one card for all, and each merges after the one before it.",
      },
      stop: { type: "boolean", description: "True: do not merge it, take it out of the queue." },
    },
    [],
    false,
  ),
  tool(
    "ci_status",
    "Read the checks of a change's newest commit: the checks of its Git host, or the Farstep pipeline. With `deploy`: what runs on the default branch after the change merged.",
    { change, deploy: forDeploy },
    [],
    true,
  ),
  tool(
    "ci_log",
    "Read the end of one check's log. For what ran after a merge, such as a deploy to production, use deploy_read.",
    { change, check: { type: "string", description: "The check's name, as ci_status shows it." } },
    ["check"],
    true,
  ),
  tool(
    "ci_start",
    "Run the checks of a change again. On a Git host this runs the failed jobs again.",
    { change },
    [],
    false,
  ),
  tool(
    "ci_wait",
    "Wake this thread with the result when the checks of a change end, or with `deploy`, when the deploy after its merge ends. Call it, then end your turn: never poll or sleep for CI. For work that goes on after the deploy of your own change, call it with `deploy` before you report: the thread waits for the merge and the deploy, and then goes on by itself.",
    { change, deploy: forDeploy },
    [],
    false,
  ),
];

export const Args = Schema.Struct({
  deploy: Schema.optional(Schema.Boolean),
  change: Schema.optional(Schema.String),
  changes: Schema.optional(Schema.Array(Schema.String)),
  offset: Schema.optional(Schema.Number),
  title: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  check: Schema.optional(Schema.String),
  stop: Schema.optional(Schema.Boolean),
  /** No tool has it: an agent that tries it hears that only a person can. */
  force: Schema.optional(Schema.Unknown),
});

type Args = typeof Args.Type;

/** A change, on a Git host or (`host` is null) stored in Farstep. `thread` is the project's thread that made it, if one did. */
export type Target =
  | {
      readonly host: Host;
      readonly slug: string;
      readonly number: number;
      readonly thread: ThreadSummary | undefined;
    }
  | { readonly host: null; readonly change: ThreadChange; readonly thread: ThreadSummary };

/** A change stored in Farstep, when its thread has several: the thread's id and the repository. */
const STORED_REF = /^([^:#/\s]+):(\S+)$/;

/** How one of a thread's changes is named, in the answers and in `change` again. */
const nameOf = (thread: ThreadSummary, item: ThreadChange, hosts: ReadonlyArray<Host>) => {
  const pull = pullAt(hosts, item.url);

  if (pull !== null) return `${pull.slug}#${pull.number}`;

  return changesOf(thread).length > 1 ? `${thread.id}:${item.repository}` : thread.id;
};

/** The number of a change stored in Farstep, also with its repository before it. */
const NUMBER_REF = /^[\w.-]*#(\d+)$/;

const PR_REF = /^([\w.-]+\/[\w.-]+)#(\d+)$/;

const refused = (message: string) => new HostRefused({ message });

/** The change that an agent's `change` argument names. */
export const targetOf = (deps: Deps, name: string) =>
  Effect.gen(function* () {
    const threads = yield* deps.threads;
    const wanted = name.trim() === "" ? deps.caller : name.trim();
    const hosts = deps.remotes.map((remote) => remote.host);
    const [, slug = "", number = ""] = PR_REF.exec(wanted) ?? [];
    const named = slug === "" ? pullAt(hosts, wanted) : { slug, number: Number(number) };

    if (named !== null) {
      const remote = deps.remotes.find(
        (item) => item.slug.toLowerCase() === named.slug.toLowerCase(),
      );

      if (remote === undefined)
        return yield* refused(`${named.slug} is not a repository of this project on a Git host.`);

      const url = remote.host.urlOf(remote.slug, named.number).toLowerCase();

      const target: Target = {
        host: remote.host,
        slug: remote.slug,
        number: named.number,
        thread: threads.find((item) =>
          changesOf(item).some((made) => made.url?.toLowerCase() === url),
        ),
      };

      return target;
    }

    const counted = NUMBER_REF.exec(wanted)?.[1];

    if (counted !== undefined) {
      for (const thread of threads) {
        const made = changesOf(thread).find((item) => item.number === Number(counted));

        if (made !== undefined) {
          const target: Target = { host: null, change: made, thread };

          return target;
        }
      }

      return yield* refused(
        `No change stored in Farstep has the number ${counted}. A pull request is owner/name#${counted}, and issues share these numbers.`,
      );
    }

    const [, holder = wanted, repository = null] = STORED_REF.exec(wanted) ?? [];
    const thread = threads.find((item) => item.id === holder);

    if (thread === undefined) return yield* refused(`This project has no thread ${wanted}.`);

    const all = changesOf(thread);
    const made = repository === null ? all : all.filter((item) => item.repository === repository);
    const open = made.filter((item) => item.state === "open");
    const [only, ...more] = open.length > 0 ? open : made.slice(0, 1);

    if (more.length > 0)
      return yield* refused(
        `The thread "${thread.title}" has several changes. Name one: ${open.map((item) => nameOf(thread, item, hosts)).join(", ")}.`,
      );

    if (only !== undefined && only.url === null) {
      const target: Target = { host: null, change: only, thread };

      return target;
    }

    const own = pullAt(hosts, only?.url ?? null);

    if (own === null)
      return yield* refused(
        thread.id === deps.caller
          ? "This thread has no open change yet: commit your work and call change_open."
          : `The thread "${thread.title}" has no change yet.`,
      );

    const target: Target = { ...own, thread };

    return target;
  });

/** How a change is named in the answers, and in `change` again. */
export const refOf = (target: Target) =>
  target.host !== null
    ? `${target.slug}#${target.number}`
    : nameOf(target.thread, target.change, []);

const MergeInput = Schema.fromJsonString(Schema.Struct({ change: Schema.String }));

/** The pull request that the input of a merge card names, if it is one. */
export const pullIn = (input: string) => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(MergeInput)(input));
  const [, slug = "", number = ""] = PR_REF.exec(asked?.change ?? "") ?? [];

  return slug === "" ? null : { slug, number: Number(number) };
};

type CheckRow = Check;

export interface Ci {
  readonly state: CiState;
  /** For "pending": nothing runs, and the rest waits for a person. */
  readonly waits?: boolean;
  readonly sha: string;
  readonly checks: ReadonlyArray<CheckRow>;
  readonly pipelineId: string | null;
  /** Why a part of the checks could not be read, or null. */
  readonly problem: string | null;
}

const hostCi = (host: Host, slug: string, sha: string) =>
  host.ci(slug, sha).pipe(Effect.map((found): Ci => ({ ...found, sha, pipelineId: null })));

/** The checks of a change's newest commit. */
export const ciOf = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    if (target.host !== null) {
      const pull = yield* target.host.pull(target.slug, target.number);

      return yield* hostCi(target.host, target.slug, pull.head);
    }

    const sha = target.change.head ?? "";
    const found = yield* deps.checks(target.change.repository, sha);

    const ci: Ci = {
      state: found.state,
      sha,
      checks: found.checks.map((check) => ({
        ...check,
        result: check.state,
        title: "",
        summary: "",
        url: null,
        seconds: null,
        run: null,
        job: null,
      })),
      pipelineId: found.pipelineId,
      problem: null,
    };

    return ci;
  });

const STATE_WORDS: Readonly<Record<CiState, string>> = {
  none: "no checks",
  pending: "still running",
  success: "passed",
  failure: "failed",
};

const APPROVAL = "nothing runs, and a deploy waits for an approval that a person gives there";

/** The deploy of the preview stopped at something that a preview cannot do. */
const isCutShort = (check: CheckRow) => check.preview === true && check.state === "neutral";

export const describeCi = (target: Target, ci: Ci) => {
  const cutShort = ci.state === "success" && ci.checks.some(isCutShort);

  return [
    `Checks of ${refOf(target)} at ${ci.sha.slice(0, 7)}: ${ci.state === "pending" && ci.waits === true ? APPROVAL : STATE_WORDS[ci.state]}${cutShort ? ", but the preview did not deploy. So nothing shows that the deploy after the merge works, and what comes after the deploy in that step did not run. Say so when you report. preview_read says why" : ""}.`,
    ...ci.checks.map(
      (check) =>
        `- ${check.name}: ${isWaiting(check) ? "waits for an approval" : isCutShort(check) ? "did not finish" : check.state}`,
    ),
    ...(ci.problem === null ? [] : [ci.problem]),
  ].join("\n");
};

const list = (deps: Deps) =>
  Effect.gen(function* () {
    const threads = (yield* deps.threads).filter(hasOpenChange);

    const pulls = yield* Effect.forEach(
      deps.remotes,
      ({ slug, host }) =>
        host.openPulls(slug).pipe(
          Effect.map((rows) =>
            rows.map((row) => {
              const thread = threads.find((item) =>
                changesOf(item).some((made) => made.url === row.url),
              );

              return `- ${slug}#${row.number} ${row.title}${row.state === "draft" ? " (draft)" : ""}${thread === undefined ? "" : ` (thread ${thread.id})`}`;
            }),
          ),
          Effect.catch((error) => Effect.succeed([`- ${slug}: ${error.message}`])),
        ),
      { concurrency: 4 },
    );

    const stored = threads.flatMap((thread) =>
      changesOf(thread)
        .filter((item) => item.url === null && item.state === "open")
        .map(
          (item) =>
            `- ${nameOf(thread, item, [])}${item.number === undefined ? "" : ` #${item.number}`} ${thread.title} (${item.repository}, ${item.files} files, +${item.insertions} -${item.deletions})`,
        ),
    );

    const lines = [...stored, ...pulls.flat()];

    return ok(lines.length === 0 ? "No open changes." : lines.join("\n"));
  });

const TEXT_LIMIT = 3000;

const said = ({ who, text }: Remark) => `${who}: ${text.trim().slice(0, TEXT_LIMIT)}`;

const describeRemark = (remark: Remark) => {
  switch (remark.kind) {
    case "review":
      return `Review, ${remark.result}. ${said(remark)}`;
    case "line":
      return `On ${remark.path}${remark.line === null ? "" : `:${remark.line}`}. ${said(remark)}`;
    case "talk":
      return said(remark);
  }
};

const repositoryOf = (target: Target) =>
  target.host === null ? target.change.repository : target.slug;

const reviewsOf = (deps: Deps, target: Target) =>
  target.thread === undefined
    ? Effect.succeed([])
    : deps
        .reviews(target.thread.id)
        .pipe(
          Effect.map((all) =>
            all.filter(
              (review) => review.repository.toLowerCase() === repositoryOf(target).toLowerCase(),
            ),
          ),
        );

const review = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const { thread } = target;

    if (thread === undefined)
      return fail("Review agents look only at changes of this project's threads.");

    const asked = yield* deps.requestReview(thread.id);

    if (asked.starts === "no") return fail(asked.why);

    if (asked.starts === "later")
      return ok(
        thread.id === deps.caller
          ? "The review starts when your turn ends and your change is open. Finish your work and end your turn: serious findings come back to you."
          : `The thread "${thread.title}" still works. The review starts when its turn ends.`,
      );

    const now = yield* reviewsOf(deps, target);
    const found = ReviewAgents.describe(now, Date.now());

    return ok(
      now.some((item) => isRunning(item, Date.now()))
        ? `${found}\n\nSerious findings go to the thread of the change by themselves. Do not wait for the review and do not ask the owner about it.`
        : found || "No review agent looks at this change: its files do not fit their paths.",
    );
  });

/** Whether an open change of a thread still needs the owner's yes. */
const describeMerge = (deps: Deps, target: Target, ci: Ci) =>
  Effect.gen(function* () {
    const { thread } = target;

    if (thread === undefined) return [];

    const repository = repositoryOf(target);

    if (yield* deps.mergeAllowed(thread.id, repository)) {
      const waits = (yield* deps.mergeAfterReviews(thread.id, repository)) !== null;

      return [
        `Merge: the owner said yes, and it is in the merge queue. It waits for its checks${waits ? " and its reviews" : ""}.`,
      ];
    }

    const problem = yield* deps.mergeProblem(thread.id, repository, ci.state !== "none");

    return problem === null || problem === NOT_DONE
      ? [
          "Merge: it needs no yes from the owner. It merges by itself when its thread reported it as done and its checks and reviews passed.",
        ]
      : [
          `Merge: not by itself now. The owner reads this reason, so "you" is the owner: ${problem}`,
        ];
  });

/** The record on the thread's change says more than the host: Farstep merges for a person. */
const mergedByOf = ({ thread }: Target, { mergedBy = null, url }: Pull) =>
  (thread === undefined
    ? undefined
    : changesOf(thread).find((item) => item.url === url)?.mergedBy) ??
  (mergedBy === null ? null : `Merged by ${mergedBy}`);

/** Who merged a change, when that is known. */
const describeMerged = (by: string | null | undefined) =>
  by === null || by === undefined ? [] : [`${by}.`];

const read = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const found = ReviewAgents.describe(yield* reviewsOf(deps, target), Date.now());
    const agents = found === "" ? [] : [found];

    if (target.host === null) {
      const { change: item, thread } = target;
      const ci = yield* ciOf(deps, target);

      return ok(
        [
          `${thread.title} (change request${item.number === undefined ? "" : ` #${item.number}`}, ${item.state})\n${item.repository}: ${item.branch} into ${item.base}, ${item.commits} commits, ${item.files} files, +${item.insertions} -${item.deletions}`,
          thread.report?.summary ?? "No report yet.",
          describeCi(target, ci),
          ...(item.state === "open"
            ? yield* describeMerge(deps, target, ci)
            : describeMerged(item.mergedBy)),
          ...agents,
        ].join("\n\n"),
      );
    }

    const { host, slug, number } = target;

    const [pull, remarks] = yield* Effect.all(
      [host.pull(slug, number), host.remarks(slug, number, null)],
      {
        concurrency: 2,
      },
    );

    const ci = yield* hostCi(host, slug, pull.head);

    return ok(
      [
        `${pull.title} (${host.noun}, ${pull.state})\n${pull.url}\n${pull.branch} into ${pull.base}, by ${pull.author}`,
        pull.body.trim() || "(no description)",
        describeCi(target, ci),
        ...(pull.state === "open"
          ? yield* describeMerge(deps, target, ci)
          : describeMerged(mergedByOf(target, pull))),
        ...agents,
        ...remarks.map(describeRemark),
      ].join("\n\n"),
    );
  });

const DIFF_LIMIT = 50_000;

const diff = (deps: Deps, target: Target, offset: number) =>
  Effect.gen(function* () {
    const patch =
      target.host === null
        ? yield* deps
            .storedDiff(target.thread.id, target.change.repository)
            .pipe(Effect.map((found) => `${found.patch}${found.truncated ? "\n(cut here)" : ""}`))
        : yield* target.host
            .pullDiff(target.slug, target.number)
            .pipe(
              Effect.map((found) =>
                [
                  ...found.files.map(
                    (file) =>
                      `--- ${file.path} (${file.status})\n${file.patch ?? "(no text diff)"}`,
                  ),
                  ...(found.truncated ? [`(only the first ${found.files.length} files)`] : []),
                ].join("\n"),
              ),
            );

    if (patch.trim() === "") return ok("The diff is empty.");

    const start = Math.max(0, Math.trunc(offset));
    const end = start + DIFF_LIMIT;
    const more = end < patch.length ? `\n[Read on with offset ${end} of ${patch.length}.]` : "";

    return ok(`${patch.slice(start, end)}${more}`);
  });

const comment = (target: Target, text: string) =>
  Effect.gen(function* () {
    if (text.trim() === "") return fail("Give text.");

    if (target.host === null)
      return fail(
        `A change request has no comments. Message its thread with message_thread (to ${target.thread.id}).`,
      );

    const url = yield* target.host.remark(
      target.slug,
      target.number,
      `${text.trim()}\n\n${MARKER}`,
    );

    return ok(`Commented: ${url}`);
  });

const stopMerge = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const { count, sent } =
      target.thread === undefined
        ? { count: 0, sent: false }
        : yield* deps.stopMerge(target.thread.id);

    if (sent)
      return ok(
        `The merge of ${refOf(target)} was on its way already, so it can still go in. If it does not, it stays out of the merge queue until the owner asks again. Tell the owner, and read the change again to see how it ended.`,
      );

    return count === 0
      ? fail(
          `${refOf(target)} is not in the merge queue, and no card asks for its merge. The rule for merges, or a permission for a time, can still merge it when it is ready: settings_read says what holds now.`,
        )
      : ok(
          `${refOf(target)} does not merge now: it is out of the merge queue, and no card asks for it. It merges only when the owner asks again.`,
        );
  });

/** What stands against a merge now, or what a question about it needs to say. */
const mergeable = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    // The owner's words for the task can ask to merge the best one, and an agent is not its judge.
    if (
      target.thread !== undefined &&
      target.thread.id === deps.caller &&
      rivalsOf(target.thread, yield* deps.threads).length > 0
    )
      return "You are one of several attempts at this task. The owner compares them and keeps one first, so report your work as done and end your turn.";

    const pull = target.host !== null ? yield* target.host.pull(target.slug, target.number) : null;

    const isOpen = target.host !== null ? pull?.state === "open" : target.change.state === "open";

    if (!isOpen) return `${refOf(target)} is not open for a merge.`;

    const ci = yield* ciOf(deps, target);

    if (ci.state === "failure")
      return `${describeCi(target, ci)}\nFix them first. The owner can still merge in the app.`;

    if (ci.problem !== null) return `${ci.problem}\nThe owner can still merge in the app.`;

    const reviews = yield* reviewsOf(deps, target);
    const findings = mergeProblem(reviews);

    if (findings !== null) return findings;

    if (ci.sha === "")
      return "The change's newest commit is not known. The owner can merge it in the app.";

    const title = pull?.title ?? target.thread?.title ?? "";

    // The commit is in what the owner approves. Only a substantial change after it asks again.
    const input = {
      change: refOf(target),
      title,
      // The owner can say "merge #12".
      ...(target.host === null && target.change.number !== undefined
        ? { number: target.change.number }
        : undefined),
      commit: ci.sha,
    };

    return { ci, input, pull, reviews, target, title };
  });

type Mergeable = Exclude<Effect.Success<ReturnType<typeof mergeable>>, string>;

/**
 * Its thread, a check or a review still works: what the owner would read now can still change. The
 * thread that asks does not count: it shows as working while it waits for this.
 */
const stillRuns = (
  { caller }: Deps,
  thread: ThreadSummary | undefined,
  ci: Ci,
  reviews: ReadonlyArray<AgentReview>,
) =>
  (thread?.state === "Working" && thread.id !== caller) ||
  (ci.state === "pending" && ci.waits !== true) ||
  reviews.some((item) => isRunning(item, Date.now()));

/** The answer while something still runs: the owner gets no question yet. Null: ask now. */
const askedLater = (deps: Deps, all: ReadonlyArray<Mergeable>) =>
  Effect.gen(function* () {
    if (!all.some(({ ci, reviews, target }) => stillRuns(deps, target.thread, ci, reviews)))
      return null;

    const now = yield* deps.askLater(
      all.map(({ ci, target }) => ({ change: refOf(target), commit: ci.sha })),
    );

    return now === null
      ? ok(
          `Not merged, and the owner has no question yet: they get one only when the checks and reviews of ${all.map(({ target }) => refOf(target)).join(", ")} ended. You are woken then, to call change_merge again. Do not ask them in words before that, and do not poll: go on with what is left, or end your turn.`,
        )
      : null;
  });

/** What a card says about one change. */
const cardFacts = (
  { ci, pull, reviews, target, title }: Mergeable,
  caller: string,
  reviewable: boolean,
  changed: string | null,
): ApprovalCards.Merge => ({
  title: title === "" ? refOf(target) : title,
  link:
    target.host === null || pull === null
      ? null
      : { label: `View ${target.host.noun} ${target.number}`, url: pull.url },
  thread: target.thread === undefined || target.thread.id === caller ? null : target.thread,
  base: target.host === null ? target.change.base : (pull?.base ?? "the default branch"),
  commit: ci.sha,
  checks: ci.state,
  waits: ci.waits === true,
  reviews,
  reviewable,
  queued: target.thread !== undefined,
  changed,
});

const patchOf = (target: Target) => (target.host === null ? (target.change.patch ?? null) : null);

/** Several changes with one yes, in the order that the agent gives. */
const mergeAll = (deps: Deps, names: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (names.length < 2 || names.length > GROUP_LIMIT)
      return fail(`Give 2 to ${GROUP_LIMIT} changes, or one with \`change\`.`);

    const all: Array<Mergeable & { readonly thread: ThreadSummary }> = [];

    for (const name of names) {
      const target = yield* targetOf(deps, name);
      const { thread } = target;

      if (thread === undefined)
        return fail(
          `No thread of this project made ${refOf(target)}, so it cannot merge in an order with others. Merge it alone.`,
        );

      if (all.some((one) => refOf(one.target) === refOf(target)))
        return fail(`${refOf(target)} is there twice.`);

      const found = yield* mergeable(deps, target);

      if (Predicate.isString(found))
        return fail(`None of them merges now, because of ${refOf(target)}: ${found}`);

      all.push({ ...found, thread });
    }

    const merges = all.map(({ ci, target, thread, title }): MergeAsked => ({
      threadId: thread.id,
      repository: repositoryOf(target),
      head: ci.sha,
      patch: patchOf(target),
      title,
    }));

    const refs = all.map(({ target }) => refOf(target)).join(", then ");

    const queue = (why: string, options: Parameters<Deps["queueMerges"]>[1]) =>
      Effect.gen(function* () {
        for (const { thread } of all)
          if (thread.state === "Resolved") yield* deps.reopenForMerge(thread.id);

        const problem = yield* deps.queueMerges(merges, options);

        return problem === null
          ? ok(
              `${why}. They are in the merge queue and merge in this order: ${refs}. Each waits for its ${options.afterReviews ? "reviews and checks" : "checks"}, and for the one before it. Their threads show the result. Do not wait for them.`,
            )
          : fail(`Not merged: ${problem}`);
      });

    const allowed = yield* Effect.forEach(all, ({ target, thread }) =>
      deps.mergeAllowed(thread.id, repositoryOf(target)),
    );

    if (!allowed.includes(false))
      return ok(
        "The owner allowed these merges before, and the changes are in the merge queue, in the order of that yes: this call changed nothing. Their threads show the result. Do not wait for them. If the order must be another one, call this with `stop`, then again in the new order.",
      );

    const ruled = yield* Effect.forEach(all, ({ ci, target, thread }) =>
      deps.mergeProblem(thread.id, repositoryOf(target), ci.state !== "none"),
    );

    if (ruled.every((problem) => problem === null))
      return yield* queue("The project's merge rule allows these changes", {
        afterReviews: true,
        ruled: true,
      });

    const heard: Array<Words & { readonly heardAt: number }> = [];
    // One that the owner did not ask for makes it a card for all.
    let inWords = true;
    const changed: Array<string | null> = [];

    for (const [index, { input, target, thread }] of all.entries()) {
      const repository = repositoryOf(target);
      const since = yield* deps.changedSince(thread.id, repository);

      changed.push(since?.reason ?? null);

      if (allowed[index] === true || !inWords) continue;

      const words = yield* deps.asked(thread, repository, JSON.stringify(input), since?.since ?? 0);

      if (words === null) inWords = false;
      else heard.push(words);
    }

    if (inWords)
      return yield* queue(
        `The owner asked for these merges in words ("${heard[0]?.words ?? ""}")`,
        {
          afterReviews: heard.some((words) => words.afterReviews),
          ruled: false,
          ...(heard.length === 0
            ? undefined
            : { heardAt: Math.min(...heard.map((words) => words.heardAt)) }),
        },
      );

    const later = yield* askedLater(deps, all);

    if (later !== null) return later;

    const on = yield* deps.reviewAgents;

    const card = ApprovalCards.mergesCard(
      all.map((one, index) => ({
        ...cardFacts(one, deps.caller, on.length > 0, changed[index] ?? null),
        ref: refOf(one.target),
      })),
      Date.now(),
    );

    const verdict = yield* deps.approve(
      MERGE_TOOL,
      JSON.stringify({
        changes: all.map(({ input }) => input.change),
        titles: all.map(({ title }) => title),
        commits: all.map(({ ci }) => ci.sha),
      }),
      card,
      merges,
    );

    return verdict.ok
      ? yield* queue("Approved", { afterReviews: false, ruled: false })
      : fail(verdict.message);
  });

const merge = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const found = yield* mergeable(deps, target);

    if (Predicate.isString(found)) return fail(found);

    const { ci, pull, reviews } = found;
    const { thread } = target;
    const repository = repositoryOf(target);
    const input = JSON.stringify(found.input);

    if (thread?.state === "Resolved") yield* deps.reopenForMerge(thread.id);

    // The owner pressed Merge in the app: no second question about it.
    if (thread !== undefined && (yield* deps.mergeAllowed(thread.id, repository))) {
      const since = yield* deps.mergeAfterReviews(thread.id, repository);

      if (since !== null) {
        // They chose to wait for the reviews. Only newer words ask for the merge at once.
        const newer = yield* deps.asked(thread, repository, input, since);

        if (newer === null || newer.afterReviews)
          return ok(
            'The owner wants this merge when it is verified. The change is in the merge queue and merges by itself when its reviews and its checks pass. Do not wait for it. To merge it before that, the owner can press "Merge now" on the change.',
          );

        const problem = yield* deps.queueMerge(
          thread.id,
          repository,
          MergeAllowed.cases.Approval.make({ head: ci.sha, patch: patchOf(target) }),
          false,
          newer.heardAt,
        );

        if (problem !== null) return fail(`Not merged: ${problem}`);
      }

      return ok(
        thread.id === deps.caller
          ? "The owner allowed this merge, and the change is in the merge queue. It merges after this turn: end your turn now, and change nothing more."
          : `The owner allowed this merge, and the change is in the merge queue. The thread "${thread.title}" shows the result. Do not wait for it.`,
      );
    }

    const ruled =
      thread === undefined
        ? null
        : yield* deps.mergeProblem(thread.id, repository, ci.state !== "none");

    const byRule = ({ id, title }: ThreadSummary) =>
      Effect.gen(function* () {
        const problem = yield* deps.queueMerge(
          id,
          repository,
          MergeAllowed.cases.Rule.make({}),
          false,
        );

        return problem === null
          ? ok(
              id === deps.caller
                ? "The project's merge rule allows this change. It merges by itself after your turn: report it as done and end your turn."
                : `The project's merge rule allows it. The change is in the merge queue; the thread "${title}" shows the result.`,
            )
          : fail(`Not merged: ${problem}`);
      });

    if (thread !== undefined && ruled === null) return yield* byRule(thread);

    // Only the queue waits for checks, so words are enough only for what goes in it.
    const changed = thread === undefined ? null : yield* deps.changedSince(thread.id, repository);

    const words =
      thread === undefined
        ? null
        : yield* deps.asked(thread, repository, input, changed?.since ?? 0);

    // Its turn can still end with a report of done, so the owner gets no question before that.
    if (thread?.state === "Working" && words === null && ruled === NOT_DONE)
      return yield* byRule(thread);

    if (words === null) {
      const on = yield* deps.reviewAgents;

      // Only the proof is missing: the verifier gives it, so the owner gets no question.
      if (thread !== undefined && ruled === NO_PROOF && on.some(isVerifier)) {
        const tried = reviews.some((item) => isProof(item) && item.head === ci.sha);

        const asked = tried ? null : yield* deps.requestReview(thread.id);

        const runs =
          asked?.starts === "later" ||
          (yield* reviewsOf(deps, target)).some(
            (item) => isProof(item) && isRunning(item, Date.now()),
          );

        if (runs)
          return ok(
            `Not merged yet: the merge rule needs proof that the change works, and ${on
              .filter(isVerifier)
              .map((agent) => agent.name)
              .join(
                " and ",
              )} will give it without the owner. When it passes, a finished change merges by itself. Do not wait for it and do not ask the owner.`,
          );
      }

      const later = yield* askedLater(deps, [found]);

      if (later !== null) return later;

      const card = ApprovalCards.mergeCard(
        cardFacts(found, deps.caller, on.length > 0, changed?.reason ?? null),
        Date.now(),
      );

      const verdict = yield* deps.approve(
        MERGE_TOOL,
        input,
        card,
        thread === undefined
          ? undefined
          : [
              {
                threadId: thread.id,
                repository,
                head: ci.sha,
                patch: patchOf(target),
                title: found.title,
              },
            ],
      );

      if (!verdict.ok) return fail(verdict.message);
    }

    if (thread !== undefined) {
      // "Merge what you see fit" are such words too, and what a grant allows waits for its reviews.
      const afterReviews = words !== null && (words.afterReviews || ruled === NOT_DONE);

      const problem = yield* deps.queueMerge(
        thread.id,
        repository,
        MergeAllowed.cases.Approval.make({
          head: ci.sha,
          patch: patchOf(target),
        }),
        afterReviews,
        words?.heardAt,
      );

      if (problem !== null) return fail(`Not merged: ${problem}`);

      const why =
        words === null ? "Approved" : `The owner asked for this merge in words ("${words.words}")`;

      const waitsFor = afterReviews ? "reviews and checks" : "checks";

      return ok(
        thread.id === deps.caller
          ? `${why}. The change merges after this turn, when its ${waitsFor} pass: end your turn now, and change nothing more.`
          : `${why}. It is in the merge queue, which waits for its ${waitsFor} and then merges it. The thread "${thread.title}" shows the result. Do not wait for it.`,
      );
    }

    if (target.host === null || pull === null) return fail("The change has no thread.");

    // The queue would wait for its checks; without a thread nothing does.
    return yield* deps.mergePull(pull.slug, pull.number, ci.sha);
  });

const status = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const ci = yield* ciOf(deps, target);
    const { thread } = target;

    const made =
      target.host === null
        ? target.change
        : thread === undefined
          ? undefined
          : changesOf(thread).find((item) => sameRepo(item.repository, target.slug));

    const result: Result = {
      ...ok(describeCi(target, ci)),
      structured: {
        state: ci.state,
        running: stillRuns(deps, thread, ci, yield* reviewsOf(deps, target)),
        over: made !== undefined && made.state !== "open",
      },
    };

    return result;
  });

const stateOf = (target: Target) =>
  target.host === null
    ? Effect.succeed(target.change.state)
    : target.host
        .pull(target.slug, target.number)
        .pipe(Effect.map(({ state }) => (state === "draft" ? "open" : state)));

/** The checks of a merge's commit, or of the first newer one whose run was not cancelled for another. */
const deployCi = (host: Host, slug: string, commit: string, newer: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    let ci = yield* hostCi(host, slug, commit);

    for (const next of newer) {
      if (!DeployWait.isReplaced(ci)) break;

      ci = yield* hostCi(host, slug, next);
    }

    return ci;
  });

/** What runs on the default branch after a change merged. */
const deployStatus = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const pull = target.host === null ? null : yield* target.host.pull(target.slug, target.number);
    const state = pull?.state ?? (target.host === null ? target.change.state : "open");
    const none = { startedAt: null, usualMs: null, waits: false };

    if (state === "closed")
      return {
        ...ok("The change was closed without a merge, so nothing of it is deployed."),
        structured: { ...none, state: "none" as const },
      };

    if (state !== "merged")
      return {
        ...ok("The change is not merged yet, so nothing of it is deployed."),
        structured: { ...none, state: "pending" as const },
      };

    const repository = repositoryOf(target);
    const { records } = yield* deps.merges;

    const record = records.find(
      (item) =>
        sameRepo(item.repository, repository) &&
        (pull === null
          ? item.threadId === target.thread?.id &&
            (item.change === undefined ||
              target.host !== null ||
              item.change === changeKey(target.change))
          : item.commit === pull.mergeCommit),
    );

    const commit = pull?.mergeCommit ?? record?.commit ?? null;

    const ci =
      target.host === null || commit === null
        ? null
        : yield* deployCi(target.host, target.slug, commit, DeployWait.newer(records, record));

    // Farstep can deploy a repository of a Git host too. One that it does not run has no pipeline.
    const [newest, runs] =
      commit === null
        ? [null, null]
        : yield* Effect.all([deps.checks(repository, commit), deps.pipelines(repository)], {
            concurrency: 2,
          }).pipe(Effect.catchCause(() => Effect.succeed([null, null] as const)));

    const run = commit === null || runs === null ? null : DeployWait.runFor(runs, commit);

    // Checks that somebody started by hand on this commit deploy nothing: they do not count.
    const pipeline =
      run === null
        ? newest?.pipelineId == null
          ? newest
          : null
        : run.id === newest?.pipelineId
          ? newest
          : Checks.summaryOf(run);

    const deploy = DeployWait.of({ repository, host: ci, pipeline, record, records });

    const checks = [...(ci?.checks ?? []), ...(pipeline?.checks ?? [])];

    return {
      ...ok(
        [
          `The default branch of ${repository}${commit === null ? "" : ` at ${commit.slice(0, 7)}`}, after the merge of this change: ${deploy.waits ? APPROVAL : STATE_WORDS[deploy.state]}.`,
          ...checks.map((check) => `- ${check.name}: ${check.state}`),
          ...(run === null || run.sha === commit
            ? []
            : [
                `A newer merge took its place: the deploy of ${run.sha.slice(0, 7)} has this change too.`,
              ]),
          ...(run?.addresses === undefined ? [] : [`Live at ${run.addresses.join(", ")}`]),
          ...(deploy.state === "failure" && record?.problem ? [record.problem] : []),
          ...(deploy.state === "failure" && pipeline?.pipelineId
            ? [`The run is ${pipeline.pipelineId} of ${repository}.`]
            : []),
        ].join("\n"),
      ),
      structured: { ...deploy },
    };
  });

const LOG_LIMIT = 30_000;

export const tail = (text: string) =>
  text.length > LOG_LIMIT ? `(the end of the log)\n${text.slice(-LOG_LIMIT)}` : text;

const log = (deps: Deps, target: Target, name: string) =>
  Effect.gen(function* () {
    const ci = yield* ciOf(deps, target);

    if (target.host === null) {
      if (ci.pipelineId === null) return fail("No pipeline ran on this commit.");

      const { repository } = target.change;
      const pipeline = yield* deps.pipeline(repository, ci.pipelineId);

      // The list of checks has the names for people, and the CI file has its own.
      const step =
        pipeline?.steps.findIndex(
          (item) => item.name === name || stepName(pipeline, item) === name,
        ) ?? -1;

      if (step === -1)
        return fail(
          `No step is named ${name}. ${pipeline?.note ?? ""} Steps: ${pipeline?.steps.map((item) => item.name).join(", ") ?? "none"}.`,
        );

      return ok(tail((yield* deps.pipelineLog(repository, ci.pipelineId, step)).text) || "(empty)");
    }

    const check = ci.checks.find((item) => item.name === name);

    if (check === undefined) return fail(`No check is named ${name}.\n${describeCi(target, ci)}`);

    if (check.job === null)
      return fail(
        `${name} ran outside ${target.host.name}, so its log is not there. ${check.url ?? ""}`,
      );

    const text = yield* target.host.jobLog(target.slug, check.job);

    return text === null
      ? fail(
          `The log cannot be read from here: it may not be ready, or Farstep may lack access to it on ${target.host.name}.`,
        )
      : ok(tail(text) || "(empty)");
  });

const start = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    if (target.host === null) {
      const { branch, repository } = target.change;

      const pipeline = yield* deps.startPipeline(
        repository,
        branch,
        target.change.head ?? "",
        target.thread.id,
      );

      return ok(`Pipeline ${pipeline.id} is ${pipeline.state}. Use ci_wait to hear the result.`);
    }

    const ci = yield* ciOf(deps, target);

    if (!(yield* target.host.rerun(target.slug, ci.checks)))
      return fail(
        `No failed job that ${target.host.name} can run again. A new push starts CI.\n${describeCi(target, ci)}`,
      );

    return ok("The failed jobs run again. Use ci_wait to hear the result.");
  });

const isForced = ({ force }: Args) => force !== undefined && force !== false;

/** Run one change or CI tool. */
export const call = (deps: Deps, name: string, args: Args) =>
  Effect.gen(function* () {
    if (name === "change_list") return yield* list(deps);

    if (name === "change_open") {
      const title = (args.title ?? "").trim();

      return title === ""
        ? fail("Give a title.")
        : yield* deps.open(title.slice(0, 200), args.body ?? "", args.repository?.trim() || null);
    }

    if (name === MERGE_TOOL && args.changes !== undefined) {
      if (args.stop !== true && !isForced(args)) return yield* mergeAll(deps, args.changes);

      if (args.stop === true) {
        const lines: Array<string> = [];

        for (const one of args.changes)
          lines.push((yield* stopMerge(deps, yield* targetOf(deps, one))).text);

        return ok(lines.join("\n"));
      }
    }

    const target = yield* targetOf(deps, args.change ?? "");

    switch (name) {
      case "change_read":
        return yield* read(deps, target);
      case "change_diff":
        return yield* diff(deps, target, args.offset ?? 0);
      case "change_comment":
        return yield* comment(target, args.text ?? "");
      case REVIEW_TOOL:
        return yield* review(deps, target);
      case MERGE_TOOL:
        if (isForced(args))
          return fail(
            "Not merged: only a person can force a merge, in the thread's Change request tab. Without `force`, the change merges when its checks pass.",
          );

        return yield* args.stop === true ? stopMerge(deps, target) : merge(deps, target);
      case "ci_status":
        return yield* args.deploy === true ? deployStatus(deps, target) : status(deps, target);
      case "ci_log":
        return yield* log(deps, target, args.check ?? "");
      case "ci_start":
        return yield* start(deps, target);
      default: {
        const later = args.deploy === true;
        const problem = yield* deps.watch(refOf(target), later);

        return problem === null
          ? ok(
              later && (yield* stateOf(target)) === "open"
                ? "The change is not merged yet. You will be woken when the deploy after its merge ends. Report your work as done now, so that the owner can merge it, and say what you do after the deploy."
                : "You will be woken with the result. End your turn now; do not poll.",
            )
          : fail(problem);
      }
    }
  }).pipe(Effect.catch((error) => Effect.succeed(fail(error.message))));
