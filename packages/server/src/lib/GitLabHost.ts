import type { BranchDiff, DiffFile } from "@farstep/contract/Review";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Diff from "./Diff.ts";
import {
  type EndedPull,
  type Host,
  HostRefused,
  type Pull,
  type PullRow,
  type Remark,
} from "./GitHost.ts";
import { type Check, type CommitCi, runsSince, sumUp } from "./GitHubCi.ts";
import type * as GitHubWork from "./GitHubWork.ts";

/**
 * GitLab behind the interface that every Git host has: GitLab.com, or a GitLab of one's own.
 * A change is a merge request, and its number is the one in the project (`iid`).
 */

const Person = Schema.Struct({
  id: Schema.optional(Schema.Number),
  username: Schema.String,
  bot: Schema.optional(Schema.Boolean),
});

const MergeRequest = Schema.Struct({
  iid: Schema.Number,
  title: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** opened, closed, locked (while it merges) or merged. */
  state: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  /** Null until the branch has a commit that GitLab has read. */
  sha: Schema.NullOr(Schema.String),
  source_branch: Schema.String,
  target_branch: Schema.String,
  source_project_id: Schema.optional(Schema.NullOr(Schema.Number)),
  target_project_id: Schema.optional(Schema.NullOr(Schema.Number)),
  web_url: Schema.String,
  author: Schema.NullOr(Person),
  /** GitLab merges it by itself when it may. */
  merge_when_pipeline_succeeds: Schema.optional(Schema.NullOr(Schema.Boolean)),
  /** A merge leaves one of these two, or with a straight line only `sha` itself. */
  merge_commit_sha: Schema.optional(Schema.NullOr(Schema.String)),
  squash_commit_sha: Schema.optional(Schema.NullOr(Schema.String)),
  merge_user: Schema.optional(Schema.NullOr(Schema.Struct({ username: Schema.String }))),
  detailed_merge_status: Schema.optional(Schema.NullOr(Schema.String)),
  head_pipeline: Schema.optional(
    Schema.NullOr(Schema.Struct({ id: Schema.Number, sha: Schema.optional(Schema.String) })),
  ),
});

type MergeRequest = typeof MergeRequest.Type;

const CommitRequests = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ iid: Schema.Number, state: Schema.String })),
);

const Note = Schema.Struct({
  id: Schema.Number,
  type: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.String,
  author: Schema.NullOr(Person),
  created_at: Schema.String,
  /** GitLab wrote it, about something that a person did. */
  system: Schema.Boolean,
  position: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        new_path: Schema.optional(Schema.NullOr(Schema.String)),
        old_path: Schema.optional(Schema.NullOr(Schema.String)),
        new_line: Schema.optional(Schema.NullOr(Schema.Number)),
        old_line: Schema.optional(Schema.NullOr(Schema.Number)),
      }),
    ),
  ),
});

const FileDiff = Schema.Struct({
  old_path: Schema.String,
  new_path: Schema.String,
  /** Empty for a binary file and for one that is too large. */
  diff: Schema.String,
  new_file: Schema.Boolean,
  renamed_file: Schema.Boolean,
  deleted_file: Schema.Boolean,
});

const Compare = Schema.Struct({
  commit: Schema.NullOr(Schema.Struct({ id: Schema.String })),
  diffs: Schema.Array(FileDiff),
  /** GitLab gave up before it had all files. */
  compare_timeout: Schema.optional(Schema.Boolean),
  web_url: Schema.optional(Schema.NullOr(Schema.String)),
});

const Commit = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  created_at: Schema.String,
});

const TreeRow = Schema.Struct({ path: Schema.String, type: Schema.String });

/** What a job or another service said about a commit. */
const Status = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  target_url: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  allow_failure: Schema.optional(Schema.NullOr(Schema.Boolean)),
  started_at: Schema.optional(Schema.NullOr(Schema.String)),
  finished_at: Schema.optional(Schema.NullOr(Schema.String)),
});

const Job = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  status: Schema.String,
  web_url: Schema.String,
  allow_failure: Schema.optional(Schema.NullOr(Schema.Boolean)),
  started_at: Schema.optional(Schema.NullOr(Schema.String)),
  finished_at: Schema.optional(Schema.NullOr(Schema.String)),
});

/** GitLab puts the reason in `message` (text, a list or fields) or in `error`. */
const Problem = Schema.fromJsonString(
  Schema.Struct({
    message: Schema.optional(Schema.Json),
    error: Schema.optional(Schema.String),
  }),
);

const problemOf = ({ status, text }: GitHubWork.Answer) => {
  const said = Option.match(Schema.decodeUnknownOption(Problem)(text), {
    onNone: () => text.trim(),
    onSome: ({ message, error }) =>
      message === undefined ? (error ?? "") : JSON.stringify(message).replace(/^"|"$/g, ""),
  });

  return `GitLab answered ${status}: ${said.slice(0, 300)}`;
};

const PAGE = 100;

const stateOf = (found: MergeRequest): Pull["state"] =>
  found.state === "merged"
    ? "merged"
    : found.state === "closed"
      ? "closed"
      : found.draft === true
        ? "draft"
        : "open";

const fileOf = (file: typeof FileDiff.Type): DiffFile => {
  const patch = file.diff === "" ? null : file.diff;

  return {
    path: file.new_path,
    previousPath: file.renamed_file ? file.old_path : null,
    status: file.new_file
      ? "added"
      : file.deleted_file
        ? "removed"
        : file.renamed_file
          ? "renamed"
          : "modified",
    additions: patch === null ? 0 : Diff.countOf(patch, "+"),
    deletions: patch === null ? 0 : Diff.countOf(patch, "-"),
    patch,
  };
};

const WAITING = new Set([
  "created",
  "waiting_for_resource",
  "preparing",
  "waiting_for_callback",
  "pending",
  "running",
  "canceling",
  "scheduled",
]);

/** A job that waits for a person or was left out does not stop a merge by itself. */
const checkState = (status: string, mayFail: boolean): Check["state"] => {
  if (status === "success") return "success";

  if (WAITING.has(status)) return "pending";

  return mayFail || status === "manual" || status === "skipped" ? "neutral" : "failure";
};

const secondsOf = (from: string | null | undefined, to: string | null | undefined) =>
  from == null || to == null
    ? null
    : Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));

const JOB_PAGE = /\/-\/(?:jobs|builds)\/(\d+)/;

const checkOf = (status: typeof Status.Type): Check => ({
  name: status.name,
  state: checkState(status.status, status.allow_failure === true),
  result: status.status,
  title: status.description ?? "",
  summary: "",
  url: status.target_url ?? null,
  seconds: secondsOf(status.started_at, status.finished_at),
  ...runsSince(status.status === "running", status.started_at),
  run: null,
  job: JOB_PAGE.exec(status.target_url ?? "")?.[1] ?? null,
});

/** What GitLab writes on a merge request when a person ends a review of it. */
const REVIEWS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^approved this merge request/, "approved"],
  [/^unapproved this merge request/, "unapproved"],
  [/^requested changes/, "changes_requested"],
];

const remarksOf = (
  note: typeof Note.Type,
  team: ReadonlySet<number | undefined>,
): ReadonlyArray<Remark> => {
  const base = {
    who: note.author?.username ?? "someone",
    bot: note.author?.bot === true,
    outside: !team.has(note.author?.id),
    at: note.created_at,
    result: "",
    path: "",
    line: null,
  };

  if (note.system) {
    const result = REVIEWS.find(([words]) => words.test(note.body))?.[1];

    return result === undefined ? [] : [{ ...base, kind: "review", text: "", result }];
  }

  const place = note.type === "DiffNote" ? (note.position ?? null) : null;

  return [
    place === null
      ? { ...base, kind: "talk", text: note.body }
      : {
          ...base,
          kind: "line",
          text: note.body,
          path: place.new_path ?? place.old_path ?? "",
          line: place.new_line ?? place.old_line ?? null,
        },
  ];
};

/** GitLab still works out whether a new merge request can merge. */
const UNDECIDED = new Set(["checking", "unchecked", "preparing", "approvals_syncing"]);

/** GitLab says no now, but can merge by itself later. */
const LATER = new Set([
  "ci_must_pass",
  "ci_still_running",
  "discussions_not_resolved",
  "not_approved",
  "requested_changes",
  "external_status_checks",
  "status_checks_must_pass",
  "security_policy_pipeline_check",
]);

const LOOKS = 5;

const LINK_MODE = "120000";

const FolderRows = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String,
      path: Schema.String,
      mode: Schema.String,
    }),
  ),
);

const root = (slug: string) => `/projects/${encodeURIComponent(slug)}`;

const at = (slug: string, number: number) => `${root(slug)}/merge_requests/${number}`;

export const make = (call: GitHubWork.Call, address: string): Host => {
  const origin = `https://${address}`;

  const ask = <S extends Schema.Top>(
    schema: S,
    method: GitHubWork.Method,
    path: string,
    body: Schema.JsonObject | null = null,
  ) =>
    Effect.gen(function* () {
      const answer = yield* call(method, path, body);

      if (answer.status < 200 || answer.status >= 300)
        return yield* new HostRefused({ message: problemOf(answer) });

      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(answer.text).pipe(
        Effect.mapError(
          () => new HostRefused({ message: "GitLab sent an answer that cannot be read." }),
        ),
      );
    });

  /** Pages in groups, until one is not full. */
  const pages = <S extends Schema.Top>(schema: S, path: string, most: number, group = 1) =>
    Effect.gen(function* () {
      const all: Array<S["Type"]> = [];

      for (let first = 1; first <= most; first += group) {
        const read = yield* Effect.forEach(
          Array.from({ length: Math.min(group, most - first + 1) }, (_, index) => first + index),
          (page) => ask(Schema.Array(schema), "GET", `${path}per_page=${PAGE}&page=${page}`),
          { concurrency: group },
        );

        all.push(...read.flat());

        if ((read.at(-1)?.length ?? 0) < PAGE) break;
      }

      return all;
    });

  const read = (slug: string, number: number) => ask(MergeRequest, "GET", at(slug, number));

  const rows = (slug: string, query: string) =>
    ask(
      Schema.Array(MergeRequest),
      "GET",
      `${root(slug)}/merge_requests?state=opened&${query}`,
    ).pipe(
      Effect.map((found) =>
        found.map((row): PullRow => ({
          number: row.iid,
          title: row.title,
          state: row.draft === true ? "draft" : "open",
          url: row.web_url,
        })),
      ),
    );

  /** The jobs of the pipeline that the open merge request of a commit names. */
  const headJobs = (slug: string, sha: string, commit: string) =>
    Effect.gen(function* () {
      const answer = yield* call("GET", `${commit}/merge_requests`, null);

      // A project can have merge requests turned off.
      if (answer.status === 403 || answer.status === 404) return [];

      if (answer.status !== 200) return yield* new HostRefused({ message: problemOf(answer) });

      const found = yield* Schema.decodeUnknownEffect(CommitRequests)(answer.text).pipe(
        Effect.mapError(
          () => new HostRefused({ message: "GitLab sent an answer that cannot be read." }),
        ),
      );

      const open = found.find((item) => item.state === "opened");
      const request = open === undefined ? null : yield* read(slug, open.iid);
      const pipeline = request?.sha === sha ? (request.head_pipeline ?? null) : null;

      // The jobs of a pipeline on the commit itself are among its statuses.
      if (pipeline === null || pipeline.sha === sha) return [];

      const jobs = yield* pages(Job, `${root(slug)}/pipelines/${pipeline.id}/jobs?`, 10);

      return jobs.map((job): Check => ({
        ...checkOf({ ...job, target_url: job.web_url }),
        job: String(job.id),
      }));
    });

  /**
   * The checks of a commit. GitLab can test a merge request as it would be after the merge:
   * that pipeline belongs to another commit, so the merge request names it. The commit can have
   * statuses of its own beside it, such as those of another service.
   */
  const ci = (slug: string, sha: string) =>
    Effect.gen(function* () {
      const commit = `${root(slug)}/repository/commits/${encodeURIComponent(sha)}`;
      const statuses = yield* pages(Status, `${commit}/statuses?`, 10);

      const own: ReadonlyArray<Check> = statuses.map(checkOf);
      const known = new Set(own.map(({ job }) => job));
      const jobs = yield* headJobs(slug, sha, commit);
      const all = [...own, ...jobs.filter(({ job }) => !known.has(job))];

      const summary: CommitCi = { state: sumUp(all), checks: all, problem: null };

      return summary;
    });

  /** The merge request, after GitLab has worked out whether it can merge. */
  const settled = (slug: string, number: number) =>
    Effect.gen(function* () {
      let found = yield* read(slug, number);

      for (let look = 1; look < LOOKS && UNDECIDED.has(found.detailed_merge_status ?? ""); look++) {
        yield* Effect.sleep("2 seconds");

        found = yield* read(slug, number);
      }

      return found;
    });

  return {
    name: "GitLab",
    noun: "merge request",
    urlOf: (slug, number) => `${origin}/${slug}/-/merge_requests/${number}`,
    parse: (url) => {
      if (!url.startsWith(`${origin}/`)) return null;

      const [, slug = "", number = ""] =
        /^\/(.+?)\/-\/merge_requests\/(\d+)/.exec(url.slice(origin.length)) ?? [];

      return slug === "" ? null : { slug, number: Number(number) };
    },

    pull: (slug, number) =>
      read(slug, number).pipe(
        Effect.map((found): Pull => ({
          slug,
          number: found.iid,
          title: found.title,
          body: found.description ?? "",
          state: stateOf(found),
          url: found.web_url,
          author: found.author?.username ?? "someone",
          branch: found.source_branch,
          head: found.sha ?? "",
          base: found.target_branch,
          mergeCommit:
            found.state === "merged"
              ? (found.merge_commit_sha ?? found.squash_commit_sha ?? found.sha)
              : null,
          mergedBy: found.merge_user?.username ?? null,
        })),
      ),

    openPulls: (slug) => rows(slug, `per_page=${PAGE}`),

    find: (slug, branch) =>
      rows(slug, `source_branch=${encodeURIComponent(branch)}&per_page=1`).pipe(
        Effect.map(([row]) => row ?? null),
      ),

    ended: (slug, branch) =>
      ask(
        Schema.Array(MergeRequest),
        "GET",
        `${root(slug)}/merge_requests?state=all&source_branch=${encodeURIComponent(branch)}&order_by=created_at&sort=asc&per_page=${PAGE}`,
      ).pipe(
        Effect.map((found) =>
          found.flatMap((row): ReadonlyArray<EndedPull> => {
            const state = stateOf(row);

            return state === "merged" || state === "closed"
              ? [{ url: row.web_url, state, head: row.sha ?? "", base: row.target_branch }]
              : [];
          }),
        ),
      ),

    openPull: (slug, { title, body, branch, base }) =>
      ask(Schema.Struct({ web_url: Schema.String }), "POST", `${root(slug)}/merge_requests`, {
        title,
        description: body,
        source_branch: branch,
        target_branch: base,
        remove_source_branch: true,
      }).pipe(Effect.map((made) => ({ url: made.web_url }))),

    close: (slug, number) =>
      ask(Schema.Struct({ iid: Schema.Number }), "PUT", at(slug, number), {
        state_event: "close",
      }).pipe(Effect.asVoid),

    // The newest ones first: GitLab cannot leave out the older ones by itself.
    remarks: (slug, number, since) =>
      Effect.gen(function* () {
        const notes = yield* ask(
          Schema.Array(Note),
          "GET",
          `${at(slug, number)}/notes?order_by=created_at&sort=desc&per_page=${PAGE}`,
        );

        const after = since === null ? 0 : Date.parse(since);

        const authors = new Set(
          notes.flatMap(({ author, created_at, system }) =>
            system || author?.id === undefined || Date.parse(created_at) <= after
              ? []
              : [author.id],
          ),
        );

        const team = yield* Effect.filter(
          [...authors],
          (id) =>
            call("GET", `${root(slug)}/members/all/${id}`, null).pipe(
              Effect.map(({ status }) => status === 200),
            ),
          { concurrency: 4 },
        );

        return notes.toReversed().flatMap((note) => remarksOf(note, new Set(team)));
      }),

    remark: (slug, number, text) =>
      ask(Schema.Struct({ id: Schema.Number }), "POST", `${at(slug, number)}/notes`, {
        body: text,
      }).pipe(Effect.map(({ id }) => `${origin}/${slug}/-/merge_requests/${number}#note_${id}`)),

    addComment: (slug, number, text) =>
      ask(Schema.Struct({ id: Schema.Number }), "POST", `${at(slug, number)}/notes`, {
        body: text,
      }).pipe(Effect.map(({ id }) => id)),

    editComment: (slug, number, id, text) =>
      ask(Schema.Struct({ id: Schema.Number }), "PUT", `${at(slug, number)}/notes/${id}`, {
        body: text,
      }),

    // With "internal", everybody with an account on the server can read it.
    isPublic: (slug) =>
      ask(Schema.Struct({ visibility: Schema.optional(Schema.String) }), "GET", root(slug)).pipe(
        Effect.map(({ visibility }) => visibility !== "private"),
      ),

    pullDiff: (slug, number) =>
      Effect.gen(function* () {
        const [found, files] = yield* Effect.all(
          [
            read(slug, number),
            pages(FileDiff, `${at(slug, number)}/diffs?`, Diff.MAX_PAGES, Diff.MAX_PAGES),
          ],
          { concurrency: 2 },
        );

        const diff: BranchDiff = {
          repository: slug,
          base: found.target_branch,
          head: found.source_branch,
          headSha: found.sha,
          files: files.map(fileOf),
          truncated: files.length >= PAGE * Diff.MAX_PAGES,
          url: `${found.web_url}/diffs`,
        };

        return diff;
      }),

    // GitLab has the newest first.
    commits: (slug, number) =>
      pages(Commit, `${at(slug, number)}/commits?`, 1).pipe(
        Effect.map((found) =>
          found
            .toReversed()
            .map(({ id, title, created_at }) => ({ sha: id, title, at: Date.parse(created_at) })),
        ),
      ),

    branchDiff: (slug, base, branch) => {
      const compare = (from: string) =>
        ask(
          Compare,
          "GET",
          `${root(slug)}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(branch)}`,
        );

      return compare(base).pipe(
        // The repository may not have the saved branch; HEAD is its default.
        Effect.catch(() => compare("HEAD")),
        Effect.map((found): BranchDiff => ({
          repository: slug,
          base,
          head: branch,
          headSha: found.commit?.id ?? null,
          files: found.diffs.map(fileOf),
          truncated: false,
          url: found.web_url ?? null,
        })),
      );
    },

    changedFiles: (slug, from, to) =>
      ask(
        Compare,
        "GET",
        `${root(slug)}/repository/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&straight=true`,
      ).pipe(
        Effect.map((found) =>
          found.compare_timeout === true ? null : Diff.pathsOf(found.diffs.map(fileOf)),
        ),
      ),

    files: (slug, ref) =>
      pages(
        TreeRow,
        `${root(slug)}/repository/tree?recursive=true&ref=${encodeURIComponent(ref)}&`,
        50,
        10,
      ).pipe(Effect.map((tree) => Diff.filesOfTree({ tree }))),

    folder: (slug, ref, path) =>
      Effect.gen(function* () {
        const where = `${root(slug)}/repository/tree?path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref)}&per_page=${PAGE}`;
        const answer = yield* call("GET", where, null);

        // The same answer as for a project that this caller cannot see, which is no empty folder.
        if (answer.status === 404) {
          yield* ask(Schema.Struct({ id: Schema.Number }), "GET", root(slug));

          return [];
        }

        if (answer.status !== 200) return yield* new HostRefused({ message: problemOf(answer) });

        const found = yield* Schema.decodeUnknownEffect(FolderRows)(answer.text).pipe(
          Effect.mapError(() => new HostRefused({ message: `${path} is not a folder.` })),
        );

        // A link has the type "blob" too.
        return found.flatMap((row) =>
          row.type === "blob" && row.mode !== LINK_MODE ? [{ path: row.path, hash: row.id }] : [],
        );
      }),

    text: (slug, ref, path) =>
      call(
        "GET",
        `${root(slug)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`,
        null,
      ).pipe(
        Effect.flatMap((answer) =>
          answer.status === 200
            ? Effect.succeed(answer.text)
            : Effect.fail(new HostRefused({ message: problemOf(answer) })),
        ),
      ),

    ci,

    jobLog: (slug, job) =>
      call("GET", `${root(slug)}/jobs/${encodeURIComponent(job)}/trace`, null).pipe(
        Effect.map((answer) => (answer.status === 200 ? answer.text : null)),
      ),

    rerun: (slug, checks) =>
      Effect.gen(function* () {
        const jobs = checks.flatMap((check) =>
          check.state === "failure" && check.job !== null ? [check.job] : [],
        );

        for (const job of jobs) {
          const answer = yield* call("POST", `${root(slug)}/jobs/${job}/retry`, null);

          if (answer.status >= 300) return yield* new HostRefused({ message: problemOf(answer) });
        }

        return jobs.length > 0;
      }),

    merge: ({ slug, number }, wanted, head, atOnce = false) =>
      Effect.gen(function* () {
        const found = yield* settled(slug, number);

        if (found.state === "merged") return "merged" as const;

        const sha = head ?? found.sha;

        if (sha === null)
          return yield* new HostRefused({ message: "GitLab has not read the branch yet." });

        const answer = {
          sha,
          // The branch of a fork is not ours to delete.
          should_remove_source_branch: found.source_project_id === found.target_project_id,
        };

        // With no choice the merge request keeps what its project says about squash. Merge
        // commit or straight line is the project's setting: GitLab takes no word on it here.
        const body: Schema.JsonObject =
          wanted === "auto" ? answer : { ...answer, squash: wanted === "squash" };

        const now = yield* call("PUT", `${at(slug, number)}/merge`, body);

        if (now.status === 200) {
          const after = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MergeRequest))(
            now.text,
          ).pipe(Effect.orElseSucceed(() => null));

          return after?.state === "opened" ? ("waiting" as const) : ("merged" as const);
        }

        const again = yield* read(slug, number);

        // Another merge can win the race, and GitLab may be waiting already.
        if (again.state === "merged") return "merged" as const;

        // A merge of a commit that is not the newest one any more must not wait either.
        const moved = head !== null && again.sha !== head;

        if (!moved && again.merge_when_pipeline_succeeds === true) return "waiting" as const;

        const stands = again.detailed_merge_status ?? "";

        const later =
          !moved && !atOnce && LATER.has(stands)
            ? yield* call("PUT", `${at(slug, number)}/merge`, {
                ...body,
                auto_merge: true,
                // The name before GitLab 17.11.
                merge_when_pipeline_succeeds: true,
              })
            : null;

        if (later?.status === 200) return "waiting" as const;

        return yield* new HostRefused({
          message: `${problemOf(now)}${stands === "" ? "" : ` (${stands.replaceAll("_", " ")})`}${later === null ? "" : ` It cannot merge later by itself either: ${problemOf(later)}`}`,
        });
      }),

    notLater: (slug, number) =>
      Effect.gen(function* () {
        const found = yield* read(slug, number);

        if (found.state !== "opened" || found.merge_when_pipeline_succeeds !== true) return;

        // GitLab has a newer name for this, which older servers do not know.
        const answer = yield* call(
          "POST",
          `${at(slug, number)}/cancel_merge_when_pipeline_succeeds`,
          null,
        );

        const after = yield* read(slug, number);

        if (after.state === "opened" && after.merge_when_pipeline_succeeds === true)
          return yield* new HostRefused({ message: problemOf(answer) });
      }),
  };
};
