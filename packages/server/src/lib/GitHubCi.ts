import { type CheckSummary, onlyWaits } from "@farstep/contract/Checks";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as GitHubWork from "./GitHubWork.ts";

/**
 * The one reader of CI on GitHub. A service reports on a commit as a check run or, the older
 * way, as a commit status, and a repository can have both. The app, auto-fix and the agents'
 * CI tools all read a commit here, so they see the same checks and agree on what failed.
 */

export type CiState = CheckSummary["state"];

export interface Check {
  readonly name: string;
  readonly state: "pending" | "success" | "failure" | "neutral";
  /** It does not run: a person has to approve its deploy on GitHub first. */
  readonly waits?: boolean;
  /** Only of Farstep's own pipelines: it serves the preview of the change and tests nothing. */
  readonly preview?: boolean;
  /** GitHub's own word for the result, such as timed_out. */
  readonly result: string;
  /** What the service says about the result; "" when it says nothing. */
  readonly title: string;
  readonly summary: string;
  readonly url: string | null;
  /** Seconds the check ran, when it finished and the service says. */
  readonly seconds: number | null;
  /** When it began, while it runs and the service says. */
  readonly startedAt?: number;
  /** GitHub Actions' run and job, when the check is one. */
  readonly run: string | null;
  readonly job: string | null;
}

export interface CommitCi {
  readonly state: CiState;
  /** For "pending": nothing runs, and the rest waits for a person. */
  readonly waits?: boolean;
  readonly checks: ReadonlyArray<Check>;
  /** Why a part of the checks could not be read, or null when these are all of them. */
  readonly problem: string | null;
}

const CheckRun = Schema.Struct({
  id: Schema.optional(Schema.Number),
  head_sha: Schema.optional(Schema.String),
  app: Schema.optional(Schema.NullOr(Schema.Struct({ id: Schema.Number }))),
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  html_url: Schema.optional(Schema.NullOr(Schema.String)),
  details_url: Schema.optional(Schema.NullOr(Schema.String)),
  started_at: Schema.optional(Schema.NullOr(Schema.String)),
  completed_at: Schema.optional(Schema.NullOr(Schema.String)),
  output: Schema.optional(
    Schema.Struct({
      title: Schema.NullOr(Schema.String),
      summary: Schema.NullOr(Schema.String),
    }),
  ),
});

type CheckRun = typeof CheckRun.Type;

const CheckRuns = Schema.Struct({ check_runs: Schema.Array(CheckRun) });

/** One run of a workflow of GitHub Actions. Each of its jobs is a check run. */
const WorkflowRun = Schema.Struct({
  id: Schema.Number,
  workflow_id: Schema.Number,
  event: Schema.String,
  status: Schema.NullOr(Schema.String),
  /** "skipped" when none of its jobs ran. */
  conclusion: Schema.NullOr(Schema.String),
  /** When its newest attempt began. */
  run_started_at: Schema.String,
});

type WorkflowRun = typeof WorkflowRun.Type;

const WorkflowRuns = Schema.Struct({ workflow_runs: Schema.Array(WorkflowRun) });

/** One row for each service: its newest status. */
const Status = Schema.Struct({
  context: Schema.String,
  state: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  target_url: Schema.optional(Schema.NullOr(Schema.String)),
});

const Statuses = Schema.Struct({ statuses: Schema.Array(Status) });

const ACTIONS_JOB = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/;

/** Results that do not stop a merge. Any other result of a finished check is a failure. */
const stateOf = (result: string): Check["state"] =>
  result === "success"
    ? "success"
    : result === "neutral" || result === "skipped"
      ? "neutral"
      : "failure";

const secondsOf = (run: typeof CheckRun.Type) =>
  run.status === "completed" && run.started_at != null && run.completed_at != null
    ? Math.max(0, Math.round((Date.parse(run.completed_at) - Date.parse(run.started_at)) / 1000))
    : null;

/** When a check began, for one that runs now: a host also gives a time to one that waits in line. */
export const runsSince = (runs: boolean, startedAt: string | null | undefined) => {
  const at = runs && startedAt != null ? Date.parse(startedAt) : Number.NaN;

  return Number.isNaN(at) ? undefined : { startedAt: at };
};

const ofRun = (run: typeof CheckRun.Type): Check => {
  const place = ACTIONS_JOB.exec(run.details_url ?? "");
  const finished = run.status === "completed";

  return {
    name: run.name,
    state: finished ? stateOf(run.conclusion ?? "") : "pending",
    // GitHub Actions sets it for a job whose environment has a protection rule.
    ...(run.status === "waiting" ? { waits: true } : undefined),
    result: finished ? (run.conclusion ?? "") : run.status,
    title: run.output?.title ?? "",
    summary: run.output?.summary ?? "",
    url: run.html_url ?? run.details_url ?? null,
    seconds: secondsOf(run),
    ...runsSince(run.status === "in_progress", run.started_at),
    run: place?.[1] ?? null,
    job: place?.[2] ?? null,
  };
};

const ofStatus = (status: typeof Status.Type): Check => ({
  name: status.context,
  state: status.state === "pending" ? "pending" : stateOf(status.state),
  result: status.state,
  title: status.description ?? "",
  summary: "",
  url: status.target_url ?? null,
  seconds: null,
  run: null,
  job: null,
});

/**
 * One word for all checks of a commit. Something that runs still outranks a failure. What waits for
 * a person does not: that can take days, and the failure is there to fix now.
 */
export const sumUp = (checks: ReadonlyArray<Pick<Check, "state" | "waits">>): CiState => {
  if (checks.length === 0) return "none";

  const failed = checks.some((check) => check.state === "failure");

  if (checks.some((check) => check.state === "pending") && !(failed && onlyWaits(checks)))
    return "pending";

  return failed ? "failure" : "success";
};

const PAGE = 100;

/** GitHub keeps at most 1000 of either on one commit. */
const MAX_PAGES = 10;

/** All rows of a list with PAGE rows on a page. */
export const pages = <A, E, R>(read: (page: number) => Effect.Effect<ReadonlyArray<A>, E, R>) =>
  Effect.gen(function* () {
    const all: Array<A> = [];

    for (let page = 1; page <= MAX_PAGES; page++) {
      const rows = yield* read(page);

      all.push(...rows);

      if (rows.length < PAGE) break;
    }

    return all;
  });

const runIdOf = (check: CheckRun) => ACTIONS_JOB.exec(check.details_url ?? "")?.[1];

const isNewer = (one: WorkflowRun, other: WorkflowRun) => {
  const later = Date.parse(one.run_started_at) - Date.parse(other.run_started_at);

  return later === 0 ? one.id > other.id : later > 0;
};

/**
 * The check runs of a commit, without the cancelled ones that a newer run replaced: GitHub keeps
 * both. Two workflows can have a job of the same name, and only their runs tell them apart, so
 * without those a cancelled check still counts. A newer check that was skipped replaces one only
 * when its run passed for the same event: the conditions of the workflow then left it out, while a
 * run of another kind can skip what has to be tested. While the newer run goes on and does not have the check yet, the check is pending.
 */
const withoutReplaced = (call: GitHubWork.Call, slug: string, checks: ReadonlyArray<CheckRun>) =>
  Effect.gen(function* () {
    const cancelled = checks.filter((check) => check.conclusion === "cancelled");

    // Not the name that was asked for: it can be a branch.
    const sha = cancelled.find((check) => runIdOf(check) !== undefined)?.head_sha;

    const runs =
      sha === undefined
        ? []
        : yield* pages((page) =>
            GitHubWork.ask(
              call,
              WorkflowRuns,
              "GET",
              `${GitHubWork.repoPath(slug)}/actions/runs?head_sha=${sha}&per_page=${PAGE}&page=${page}`,
            ).pipe(Effect.map((found) => found.workflow_runs)),
          ).pipe(Effect.orElseSucceed((): ReadonlyArray<WorkflowRun> => []));

    const byId = new Map(runs.map((run) => [String(run.id), run]));

    return checks.flatMap((check): ReadonlyArray<CheckRun> => {
      if (check.conclusion !== "cancelled") return [check];

      const runId = runIdOf(check);
      const run = byId.get(runId ?? "");

      const newer =
        run === undefined
          ? []
          : runs.filter((other) => other.workflow_id === run.workflow_id && isNewer(other, run));

      const replaced = checks.some((other) => {
        if (other.name !== check.name || check.app == null || other.app?.id !== check.app.id)
          return false;

        const skipped = other.conclusion === "skipped";

        if (runId === undefined) return !skipped && (other.id ?? 0) > (check.id ?? 0);

        const by = newer.find(({ id }) => String(id) === runIdOf(other));

        return (
          by !== undefined && (!skipped || (by.conclusion === "success" && by.event === run?.event))
        );
      });

      if (replaced) return [];

      const going = newer.find(({ status }) => status !== "completed");

      return going === undefined
        ? [check]
        : [
            {
              ...check,
              status: going.status === "waiting" ? "waiting" : "queued",
              conclusion: null,
            },
          ];
    });
  });

/**
 * Every check of a commit. A token may read only one of the two kinds: then the answer has
 * that kind and says what is missing. It fails only when neither can be read.
 */
export const read = (call: GitHubWork.Call, slug: string, sha: string) =>
  Effect.gen(function* () {
    const commit = `${GitHubWork.repoPath(slug)}/commits/${sha}`;

    const [runs, statuses] = yield* Effect.all(
      [
        Effect.result(
          pages((page) =>
            GitHubWork.ask(
              call,
              CheckRuns,
              "GET",
              `${commit}/check-runs?per_page=${PAGE}&page=${page}`,
            ).pipe(Effect.map((found) => found.check_runs)),
          ).pipe(
            Effect.flatMap((found) => withoutReplaced(call, slug, found)),
            Effect.map((found) => found.map(ofRun)),
          ),
        ),
        Effect.result(
          pages((page) =>
            GitHubWork.ask(
              call,
              Statuses,
              "GET",
              `${commit}/status?per_page=${PAGE}&page=${page}`,
            ).pipe(Effect.map((found) => found.statuses.map(ofStatus))),
          ),
        ),
      ],
      { concurrency: 2 },
    );

    if (Result.isFailure(runs) && Result.isFailure(statuses)) return yield* runs.failure;

    const checks = [
      ...Result.getOrElse(runs, (): ReadonlyArray<Check> => []),
      ...Result.getOrElse(statuses, (): ReadonlyArray<Check> => []),
    ];

    const problem = Result.isFailure(runs)
      ? `Check runs could not be read. ${runs.failure.message}`
      : Result.isFailure(statuses)
        ? `Commit statuses could not be read. ${statuses.failure.message}`
        : null;

    const ci: CommitCi = { state: sumUp(checks), waits: onlyWaits(checks), checks, problem };

    return ci;
  });
