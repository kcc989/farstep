import type { CheckSummary, Pipeline, PipelineLog } from "@farstep/contract/Checks";
import { type ChangeDiff, type ChangeRequest, type ThreadSummary } from "@farstep/contract/Thread";
import { hasOpenChange } from "@farstep/contract/Issue";
import { mergeProblem, type Review as AgentReview } from "@farstep/contract/ReviewAgent";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import { MARKER } from "./AutoFix.ts";
import * as GitHubWork from "./GitHubWork.ts";
import * as ReviewAgents from "./ReviewAgents.ts";

/**
 * The change and CI tools of the `project` server. A change is a pull request on GitHub or a
 * change request on a repository stored in Farstep, and CI is GitHub's checks or Farstep's
 * pipelines. The agent names a change the same way for both, and reads the same words back.
 */

export interface Result {
  readonly text: string;
  readonly isError: boolean;
  /** For Farstep's own reader: the CI watch reads the state, not the words. */
  readonly structured?: { readonly state: CiState };
}

export const ok = (text: string): Result => ({ text, isError: false });
export const fail = (text: string): Result => ({ text, isError: true });

export interface Deps {
  readonly caller: string;
  readonly threads: Effect.Effect<ReadonlyArray<ThreadSummary>, never, RuntimeContext>;
  readonly githubRepos: ReadonlyArray<string>;
  readonly github: GitHubWork.Call;
  /** The log of a GitHub Actions job; null when it cannot be read from here. */
  readonly githubLog: (
    slug: string,
    job: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Push the caller's commits and open its change. */
  readonly open: (title: string, body: string) => Effect.Effect<Result, never, RuntimeContext>;
  readonly storedDiff: (threadId: string) => Effect.Effect<ChangeDiff, never, RuntimeContext>;
  /** Ask the owner, always: the answer holds for exactly this input, once. */
  readonly approve: (tool: string, input: string) => Effect.Effect<Verdict, never, RuntimeContext>;
  /** Merge a thread's change, if its tip is still `head`. A string is why not. */
  readonly land: (
    threadId: string,
    head: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** What the project's review agents found in a thread's change. */
  readonly reviews: (
    threadId: string,
  ) => Effect.Effect<ReadonlyArray<AgentReview>, never, RuntimeContext>;
  readonly checks: (
    repository: string,
    sha: string,
  ) => Effect.Effect<CheckSummary, never, RuntimeContext>;
  readonly pipeline: (
    repository: string,
    id: string,
  ) => Effect.Effect<Pipeline | null, never, RuntimeContext>;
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
  readonly watch: (change: string) => Effect.Effect<string | null, never, RuntimeContext>;
}

const change = {
  type: "string",
  description:
    "Which change: a thread id, or owner/name#12 for a GitHub pull request. Omit for this thread's own change.",
};

/** The JSON Schema of a tool's arguments, by name. */
export interface Properties {
  readonly [name: string]: {
    readonly type: string;
    readonly description?: string;
    readonly enum?: ReadonlyArray<string>;
    readonly items?: { readonly type: string };
    readonly additionalProperties?: { readonly type: string };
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

export const TOOLS = [
  tool(
    "change_list",
    "List the changes that wait for review: this project's threads, and the open pull requests of its GitHub repositories.",
    {},
    [],
    true,
  ),
  tool(
    "change_read",
    "Read one change: title, state, description, checks, what the review agents found, and on GitHub its reviews and comments.",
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
    "Open the change of this thread for review: a GitHub pull request, or a change request when the repository is stored in Farstep. Commit your work first; this pushes the branch. When the change is open already, it pushes and gives the change back.",
    { title: { type: "string" }, body: { type: "string" } },
    ["title", "body"],
    false,
  ),
  tool(
    "change_comment",
    "Write a comment on a GitHub pull request. For a change request stored in Farstep, message its thread.",
    { change, text: { type: "string" } },
    ["text"],
    false,
  ),
  tool(
    MERGE_TOOL,
    "Merge a change. The owner is always asked first, for exactly the commit that is at its tip now. Checks must have passed, and no review finding of high severity may be open. Your own change merges when your turn ends. Call this only when the owner wants the merge.",
    { change },
    [],
    false,
  ),
  tool(
    "ci_status",
    "Read the checks of a change's newest commit: GitHub checks, or the Farstep pipeline.",
    { change },
    [],
    true,
  ),
  tool(
    "ci_log",
    "Read the end of one check's log.",
    { change, check: { type: "string", description: "The check's name, as ci_status shows it." } },
    ["check"],
    true,
  ),
  tool(
    "ci_start",
    "Run the checks of a change again. On GitHub this runs the failed jobs again.",
    { change },
    [],
    false,
  ),
  tool(
    "ci_wait",
    "Wake this thread with the result when the checks of a change end. Call it, then end your turn: never poll or sleep for CI.",
    { change },
    [],
    false,
  ),
];

export const Args = Schema.Struct({
  change: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Number),
  title: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  check: Schema.optional(Schema.String),
});

type Args = typeof Args.Type;

/** A change, on either host. `thread` is the project's thread that made it, if one did. */
export type Target =
  | {
      readonly host: "github";
      readonly slug: string;
      readonly number: number;
      readonly thread: ThreadSummary | undefined;
    }
  | { readonly host: "farstep"; readonly change: ChangeRequest; readonly thread: ThreadSummary };

const PR_URL = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/;
const PR_REF = /^([\w.-]+\/[\w.-]+)#(\d+)$/;

const refused = (message: string) => new GitHubWork.GitHubRefused({ message });

/** The change that an agent's `change` argument names. */
export const targetOf = (deps: Deps, name: string) =>
  Effect.gen(function* () {
    const threads = yield* deps.threads;
    const wanted = name.trim() === "" ? deps.caller : name.trim();
    const match = PR_REF.exec(wanted) ?? PR_URL.exec(wanted);

    if (match !== null) {
      const [, written = "", number = ""] = match;
      const slug = deps.githubRepos.find((item) => item.toLowerCase() === written.toLowerCase());

      if (slug === undefined)
        return yield* refused(`${written} is not a GitHub repository of this project.`);

      const url = `https://github.com/${slug}/pull/${number}`.toLowerCase();

      const target: Target = {
        host: "github",
        slug,
        number: Number(number),
        thread: threads.find((item) => item.prUrl?.toLowerCase() === url),
      };

      return target;
    }

    const thread = threads.find((item) => item.id === wanted);

    if (thread === undefined) return yield* refused(`This project has no thread ${wanted}.`);

    if (thread.change !== undefined) {
      const target: Target = { host: "farstep", change: thread.change, thread };

      return target;
    }

    const own = PR_URL.exec(thread.prUrl ?? "");

    if (own === null)
      return yield* refused(
        thread.id === deps.caller
          ? "This thread has no open change yet: commit your work and call change_open."
          : `The thread "${thread.title}" has no change yet.`,
      );

    const target: Target = {
      host: "github",
      slug: own[1] ?? "",
      number: Number(own[2]),
      thread,
    };

    return target;
  });

/** How a change is named in the answers, and in `change` again. */
export const refOf = (target: Target) =>
  target.host === "github" ? `${target.slug}#${target.number}` : target.thread.id;

const Person = Schema.NullOr(Schema.Struct({ login: Schema.String }));

const Pull = Schema.Struct({
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  merged: Schema.Boolean,
  draft: Schema.Boolean,
  html_url: Schema.String,
  user: Person,
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
  base: Schema.Struct({ ref: Schema.String }),
});

const PullRow = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  draft: Schema.Boolean,
  html_url: Schema.String,
});

const Review = Schema.Struct({
  user: Person,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
});

const Comment = Schema.Struct({ user: Person, body: Schema.String });

const LineComment = Schema.Struct({
  user: Person,
  body: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
});

const CheckRuns = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      details_url: Schema.NullOr(Schema.String),
    }),
  ),
});

/** Checks that other services report the old way, one row for each service. */
const Statuses = Schema.Struct({
  statuses: Schema.Array(Schema.Struct({ context: Schema.String, state: Schema.String })),
});

export type CiState = CheckSummary["state"];

interface CheckRow {
  readonly name: string;
  readonly state: "pending" | "success" | "failure" | "neutral";
  /** GitHub Actions' run and job, when the check is one. */
  readonly run: string | null;
  readonly job: string | null;
}

export interface Ci {
  readonly state: CiState;
  readonly sha: string;
  readonly checks: ReadonlyArray<CheckRow>;
  readonly pipelineId: string | null;
}

const GOOD = new Set(["success", "neutral", "skipped"]);
const ACTIONS_JOB = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/;

/** One word for all checks of a commit. Something that runs still outranks a failure. */
export const sumUp = (checks: ReadonlyArray<Pick<CheckRow, "state">>): CiState => {
  if (checks.length === 0) return "none";

  if (checks.some((check) => check.state === "pending")) return "pending";

  return checks.some((check) => check.state === "failure") ? "failure" : "success";
};

const pullOf = (deps: Deps, slug: string, number: number) =>
  GitHubWork.ask(deps.github, Pull, "GET", `${GitHubWork.repoPath(slug)}/pulls/${number}`);

const githubCi = (deps: Deps, slug: string, sha: string) =>
  Effect.gen(function* () {
    const commit = `${GitHubWork.repoPath(slug)}/commits/${sha}`;

    const [runs, old] = yield* Effect.all(
      [
        GitHubWork.ask(deps.github, CheckRuns, "GET", `${commit}/check-runs?per_page=100`),
        GitHubWork.ask(deps.github, Statuses, "GET", `${commit}/status?per_page=100`),
      ],
      { concurrency: 2 },
    );

    const checks: ReadonlyArray<CheckRow> = [
      ...runs.check_runs.map((run): CheckRow => {
        const place = ACTIONS_JOB.exec(run.details_url ?? "");

        return {
          name: run.name,
          state:
            run.status !== "completed"
              ? "pending"
              : GOOD.has(run.conclusion ?? "")
                ? run.conclusion === "success"
                  ? "success"
                  : "neutral"
                : "failure",
          run: place?.[1] ?? null,
          job: place?.[2] ?? null,
        };
      }),
      ...old.statuses.map((status): CheckRow => ({
        name: status.context,
        state: status.state === "pending" || status.state === "success" ? status.state : "failure",
        run: null,
        job: null,
      })),
    ];

    const ci: Ci = { state: sumUp(checks), sha, checks, pipelineId: null };

    return ci;
  });

/** The checks of a change's newest commit. */
export const ciOf = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    if (target.host === "github") {
      const pull = yield* pullOf(deps, target.slug, target.number);

      return yield* githubCi(deps, target.slug, pull.head.sha);
    }

    const sha = target.change.head ?? "";
    const found = yield* deps.checks(target.change.repository, sha);

    const ci: Ci = {
      state: found.state,
      sha,
      checks: found.checks.map((check) => ({ ...check, run: null, job: null })),
      pipelineId: found.pipelineId,
    };

    return ci;
  });

const STATE_WORDS: Readonly<Record<CiState, string>> = {
  none: "no checks",
  pending: "still running",
  success: "passed",
  failure: "failed",
};

export const describeCi = (target: Target, ci: Ci) =>
  [
    `Checks of ${refOf(target)} at ${ci.sha.slice(0, 7)}: ${STATE_WORDS[ci.state]}.`,
    ...ci.checks.map((check) => `- ${check.name}: ${check.state}`),
  ].join("\n");

const list = (deps: Deps) =>
  Effect.gen(function* () {
    const threads = (yield* deps.threads).filter(hasOpenChange);

    const pulls = yield* Effect.forEach(
      deps.githubRepos,
      (slug) =>
        GitHubWork.ask(
          deps.github,
          Schema.Array(PullRow),
          "GET",
          `${GitHubWork.repoPath(slug)}/pulls?state=open&per_page=100`,
        ).pipe(
          Effect.map((rows) =>
            rows.map((row) => {
              const thread = threads.find((item) => item.prUrl === row.html_url);

              return `- ${slug}#${row.number} ${row.title}${row.draft ? " (draft)" : ""}${thread === undefined ? "" : ` (thread ${thread.id})`}`;
            }),
          ),
          Effect.catch((error) => Effect.succeed([`- ${slug}: ${error.message}`])),
        ),
      { concurrency: 4 },
    );

    const stored = threads.flatMap((thread) =>
      thread.change === undefined
        ? []
        : [
            `- ${thread.id} ${thread.title} (${thread.change.repository}, ${thread.change.files} files, +${thread.change.insertions} -${thread.change.deletions})`,
          ],
    );

    const lines = [...stored, ...pulls.flat()];

    return ok(lines.length === 0 ? "No open changes." : lines.join("\n"));
  });

const TEXT_LIMIT = 3000;

const said = (who: { readonly login: string } | null, text: string) =>
  `${who?.login ?? "someone"}: ${text.trim().slice(0, TEXT_LIMIT)}`;

const reviewsOf = (deps: Deps, target: Target) =>
  target.thread === undefined ? Effect.succeed([]) : deps.reviews(target.thread.id);

const read = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const found = ReviewAgents.describe(yield* reviewsOf(deps, target), Date.now());
    const agents = found === "" ? [] : [found];

    if (target.host === "farstep") {
      const { change: item, thread } = target;

      return ok(
        [
          `${thread.title} (change request, ${item.state})\n${item.repository}: ${item.branch} into ${item.base}, ${item.commits} commits, ${item.files} files, +${item.insertions} -${item.deletions}`,
          thread.report?.summary ?? "No report yet.",
          describeCi(target, yield* ciOf(deps, target)),
          ...agents,
        ].join("\n\n"),
      );
    }

    const root = GitHubWork.repoPath(target.slug);
    const at = `${root}/pulls/${target.number}`;

    const [pull, reviews, lines, comments] = yield* Effect.all(
      [
        pullOf(deps, target.slug, target.number),
        GitHubWork.ask(deps.github, Schema.Array(Review), "GET", `${at}/reviews?per_page=100`),
        GitHubWork.ask(
          deps.github,
          Schema.Array(LineComment),
          "GET",
          `${at}/comments?per_page=100`,
        ),
        GitHubWork.ask(
          deps.github,
          Schema.Array(Comment),
          "GET",
          `${root}/issues/${target.number}/comments?per_page=100`,
        ),
      ],
      { concurrency: 4 },
    );

    const ci = yield* githubCi(deps, target.slug, pull.head.sha);
    const state = pull.merged ? "merged" : pull.draft ? "draft" : pull.state;

    return ok(
      [
        `${pull.title} (pull request, ${state})\n${pull.html_url}\n${pull.head.ref} into ${pull.base.ref}, by ${pull.user?.login ?? "someone"}`,
        (pull.body ?? "").trim() || "(no description)",
        describeCi(target, ci),
        ...agents,
        ...reviews.map(
          (review) =>
            `Review, ${review.state.toLowerCase()}. ${said(review.user, review.body ?? "")}`,
        ),
        ...lines.map(
          (line) =>
            `On ${line.path}${line.line === null ? "" : `:${line.line}`}. ${said(line.user, line.body)}`,
        ),
        ...comments.map((comment) => said(comment.user, comment.body)),
      ].join("\n\n"),
    );
  });

const DIFF_LIMIT = 50_000;

const File = Schema.Struct({
  filename: Schema.String,
  status: Schema.String,
  patch: Schema.optionalKey(Schema.String),
});

const diff = (deps: Deps, target: Target, offset: number) =>
  Effect.gen(function* () {
    const patch =
      target.host === "farstep"
        ? yield* deps
            .storedDiff(target.thread.id)
            .pipe(Effect.map((found) => `${found.patch}${found.truncated ? "\n(cut here)" : ""}`))
        : yield* GitHubWork.ask(
            deps.github,
            Schema.Array(File),
            "GET",
            `${GitHubWork.repoPath(target.slug)}/pulls/${target.number}/files?per_page=100`,
          ).pipe(
            Effect.map((files) =>
              [
                ...files.map(
                  (file) =>
                    `--- ${file.filename} (${file.status})\n${file.patch ?? "(no text diff)"}`,
                ),
                ...(files.length === 100 ? ["(only the first 100 files)"] : []),
              ].join("\n"),
            ),
          );

    if (patch.trim() === "") return ok("The diff is empty.");

    const start = Math.max(0, Math.trunc(offset));
    const end = start + DIFF_LIMIT;
    const more = end < patch.length ? `\n[Read on with offset ${end} of ${patch.length}.]` : "";

    return ok(`${patch.slice(start, end)}${more}`);
  });

const Written = Schema.Struct({ html_url: Schema.String });

const comment = (deps: Deps, target: Target, text: string) =>
  Effect.gen(function* () {
    if (text.trim() === "") return fail("Give text.");

    if (target.host === "farstep")
      return fail(
        `A change request has no comments. Message its thread with thread_message (to ${target.thread.id}).`,
      );

    const written = yield* GitHubWork.ask(
      deps.github,
      Written,
      "POST",
      `${GitHubWork.repoPath(target.slug)}/issues/${target.number}/comments`,
      { body: `${text.trim()}\n\n${MARKER}` },
    );

    return ok(`Commented: ${written.html_url}`);
  });

const Merged = Schema.Struct({ merged: Schema.Boolean });

const merge = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    const pull = target.host === "github" ? yield* pullOf(deps, target.slug, target.number) : null;

    const isOpen =
      target.host === "github"
        ? pull?.state === "open" && !pull.draft
        : target.change.state === "open";

    if (!isOpen) return fail(`${refOf(target)} is not open for a merge.`);

    const ci = yield* ciOf(deps, target);

    if (ci.state === "pending" || ci.state === "failure")
      return fail(
        `${describeCi(target, ci)}\n${ci.state === "pending" ? "Call ci_wait, end your turn, and merge when they pass." : "Fix them first. The owner can still merge in the app."}`,
      );

    const findings = mergeProblem(yield* reviewsOf(deps, target), Date.now());

    if (findings !== null) return fail(findings);

    if (ci.sha === "")
      return fail("The change's newest commit is not known. The owner can merge it in the app.");

    // The commit is in what the owner approves: a later push asks again.
    const verdict = yield* deps.approve(
      MERGE_TOOL,
      JSON.stringify({
        change: refOf(target),
        title: pull?.title ?? target.thread?.title ?? "",
        commit: ci.sha,
      }),
    );

    if (!verdict.ok) return fail(verdict.message);

    if (target.thread !== undefined) {
      const problem = yield* deps.land(target.thread.id, ci.sha);

      if (problem !== null) return fail(`Not merged: ${problem}`);

      return ok(
        target.thread.id === deps.caller
          ? "Approved. The change merges when this turn ends: end it now, and change nothing more."
          : `Merging. The thread "${target.thread.title}" shows the result; read it with thread_read.`,
      );
    }

    if (target.host !== "github") return fail("The change has no thread.");

    const merged = yield* GitHubWork.ask(
      deps.github,
      Merged,
      "PUT",
      `${GitHubWork.repoPath(target.slug)}/pulls/${target.number}/merge`,
      { merge_method: "squash", sha: ci.sha },
    );

    return merged.merged ? ok(`Merged ${refOf(target)}.`) : fail("GitHub did not merge it.");
  });

const status = (deps: Deps, target: Target) =>
  ciOf(deps, target).pipe(
    Effect.map((ci): Result => ({
      ...ok(describeCi(target, ci)),
      structured: { state: ci.state },
    })),
  );

const LOG_LIMIT = 30_000;

const tail = (text: string) =>
  text.length > LOG_LIMIT ? `(the end of the log)\n${text.slice(-LOG_LIMIT)}` : text;

const log = (deps: Deps, target: Target, name: string) =>
  Effect.gen(function* () {
    const ci = yield* ciOf(deps, target);

    if (target.host === "farstep") {
      if (ci.pipelineId === null) return fail("No pipeline ran on this commit.");

      const { repository } = target.change;
      const pipeline = yield* deps.pipeline(repository, ci.pipelineId);
      const step = pipeline?.steps.findIndex((item) => item.name === name) ?? -1;

      if (step === -1)
        return fail(
          `No step is named ${name}. ${pipeline?.note ?? ""} Steps: ${pipeline?.steps.map((item) => item.name).join(", ") ?? "none"}.`,
        );

      return ok(tail((yield* deps.pipelineLog(repository, ci.pipelineId, step)).text) || "(empty)");
    }

    const check = ci.checks.find((item) => item.name === name);

    if (check === undefined) return fail(`No check is named ${name}.\n${describeCi(target, ci)}`);

    if (check.job === null)
      return fail(`${name} is not a GitHub Actions job, so its log is not on GitHub.`);

    const text = yield* deps.githubLog(target.slug, check.job);

    return text === null
      ? fail(
          "The log cannot be read from here: it may not be ready, or Farstep's GitHub App may lack access to Actions.",
        )
      : ok(tail(text) || "(empty)");
  });

const start = (deps: Deps, target: Target) =>
  Effect.gen(function* () {
    if (target.host === "farstep") {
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

    const runs = new Set(
      ci.checks.flatMap((check) =>
        check.state === "failure" && check.run !== null ? [check.run] : [],
      ),
    );

    if (runs.size === 0)
      return fail(
        `No failed GitHub Actions job to run again. A new push starts CI.\n${describeCi(target, ci)}`,
      );

    for (const run of runs) {
      const answer = yield* deps.github(
        "POST",
        `${GitHubWork.repoPath(target.slug)}/actions/runs/${run}/rerun-failed-jobs`,
        null,
      );

      if (answer.status === 403)
        return fail(
          "GitHub refused. This chat's controls may turn GitHub changes off, or Farstep's GitHub App may lack \"Actions: write\", which the owner can add in the App's settings on GitHub. A new push also starts CI.",
        );

      if (answer.status >= 300) return fail(`GitHub answered ${answer.status} for run ${run}.`);
    }

    return ok("The failed jobs run again. Use ci_wait to hear the result.");
  });

/** Run one change or CI tool. */
export const call = (deps: Deps, name: string, args: Args) =>
  Effect.gen(function* () {
    if (name === "change_list") return yield* list(deps);

    if (name === "change_open") {
      const title = (args.title ?? "").trim();

      return title === ""
        ? fail("Give a title.")
        : yield* deps.open(title.slice(0, 200), args.body ?? "");
    }

    const target = yield* targetOf(deps, args.change ?? "");

    switch (name) {
      case "change_read":
        return yield* read(deps, target);
      case "change_diff":
        return yield* diff(deps, target, args.offset ?? 0);
      case "change_comment":
        return yield* comment(deps, target, args.text ?? "");
      case MERGE_TOOL:
        return yield* merge(deps, target);
      case "ci_status":
        return yield* status(deps, target);
      case "ci_log":
        return yield* log(deps, target, args.check ?? "");
      case "ci_start":
        return yield* start(deps, target);
      default: {
        const problem = yield* deps.watch(refOf(target));

        return problem === null
          ? ok("You will be woken with the result. End your turn now; do not poll.")
          : fail(problem);
      }
    }
  }).pipe(Effect.catch((error) => Effect.succeed(fail(error.message))));
