import { GITHUB } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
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
import * as GitHubCi from "./GitHubCi.ts";
import * as GitHubWork from "./GitHubWork.ts";
import * as MergeMethod from "./MergeMethod.ts";

/** GitHub behind the interface that every Git host has. `call` carries who is asking. */

const PR_PATH = /^\/([^/]+\/[^/]+)\/pull\/(\d+)/;

const Person = Schema.NullOr(
  Schema.Struct({ login: Schema.String, type: Schema.optional(Schema.String) }),
);

const PullAnswer = Schema.Struct({
  number: Schema.Number,
  node_id: Schema.String,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  merged: Schema.Boolean,
  /** Before the merge it is a commit that GitHub made to try it. */
  merge_commit_sha: Schema.optional(Schema.NullOr(Schema.String)),
  merged_by: Schema.optional(Person),
  draft: Schema.optional(Schema.Boolean),
  html_url: Schema.String,
  user: Person,
  head: Schema.Struct({
    sha: Schema.String,
    ref: Schema.String,
    /** Null when the fork that the branch is in was deleted. */
    repo: Schema.optional(Schema.NullOr(Schema.Struct({ full_name: Schema.String }))),
  }),
  base: Schema.Struct({ ref: Schema.String }),
  /** Set while GitHub waits to merge it by itself. */
  auto_merge: Schema.optional(Schema.NullOr(Schema.Unknown)),
});

const Row = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  draft: Schema.optional(Schema.Boolean),
  html_url: Schema.String,
});

const FolderRows = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ type: Schema.String, path: Schema.String, sha: Schema.String })),
);

const EndedRow = Schema.Struct({
  html_url: Schema.String,
  merged_at: Schema.optional(Schema.NullOr(Schema.String)),
  head: Schema.Struct({ sha: Schema.String }),
  base: Schema.Struct({ ref: Schema.String }),
});

const Review = Schema.Struct({
  id: Schema.Number,
  user: Person,
  author_association: Schema.optional(Schema.String),
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  /** Missing on a review that its author did not send yet. */
  submitted_at: Schema.optional(Schema.NullOr(Schema.String)),
});

const Comment = Schema.Struct({
  user: Person,
  author_association: Schema.optional(Schema.String),
  body: Schema.String,
  created_at: Schema.String,
});

const LineComment = Schema.Struct({
  ...Comment.fields,
  pull_request_review_id: Schema.optional(Schema.NullOr(Schema.Number)),
  path: Schema.String,
  line: Schema.optional(Schema.NullOr(Schema.Number)),
});

const Commit = Schema.Struct({
  sha: Schema.String,
  commit: Schema.Struct({
    message: Schema.String,
    committer: Schema.NullOr(Schema.Struct({ date: Schema.String })),
  }),
});

const Made = Schema.Struct({ id: Schema.Number });

const Visible = Schema.Struct({ private: Schema.Boolean });

const Page = Schema.Struct({ html_url: Schema.String });

const Mutation = Schema.fromJsonString(
  Schema.Struct({
    errors: Schema.optional(Schema.Array(Schema.Struct({ message: Schema.String }))),
  }),
);

const AUTO_MERGE = `mutation($pull: ID!, $method: PullRequestMergeMethod!, $head: GitObjectID) {
  enablePullRequestAutoMerge(input: { pullRequestId: $pull, mergeMethod: $method, expectedHeadOid: $head }) { clientMutationId }
}`;

const NO_AUTO_MERGE = `mutation($pull: ID!) {
  disablePullRequestAutoMerge(input: { pullRequestId: $pull }) { clientMutationId }
}`;

const remarkOf = (
  kind: Remark["kind"],
  {
    user,
    author_association,
  }: Pick<typeof Comment.Type | typeof Review.Type, "user" | "author_association">,
  text: string,
  at: string,
): Remark => ({
  kind,
  who: user?.login ?? "someone",
  bot: user?.type === "Bot",
  // An app can write only where the team installed it.
  outside: user?.type !== "Bot" && !GitHubWork.isTeam(author_association),
  text,
  at,
  result: "",
  path: "",
  line: null,
});

const stateOf = (pull: Pick<typeof PullAnswer.Type, "state" | "merged" | "draft">) =>
  pull.merged
    ? "merged"
    : pull.state !== "open"
      ? "closed"
      : pull.draft === true
        ? "draft"
        : "open";

/**
 * GitHub answers a request for a job's log with a link to other storage, so `call` alone
 * cannot read one: a caller that shows logs gives this.
 */
export type ReadLog = (
  slug: string,
  job: string,
) => Effect.Effect<string | null, never, RuntimeContext>;

/** GitHub wants the owner of the branch ahead of its name. */
const headOf = (slug: string, branch: string) =>
  `head=${encodeURIComponent(`${slug.split("/")[0] ?? ""}:${branch}`)}`;

/** `address` is github.com, or the host name of a GitHub Enterprise Server. */
export const make = (
  call: GitHubWork.Call,
  address: string = GITHUB.address,
  readLog: ReadLog = () => Effect.succeed(null),
): Host => {
  const origin = `https://${address}`;
  const root = GitHubWork.repoPath;

  const answerOf = (slug: string, number: number) =>
    GitHubWork.ask(call, PullAnswer, "GET", `${root(slug)}/pulls/${number}`);

  const rows = (slug: string, query: string) =>
    GitHubWork.ask(call, Schema.Array(Row), "GET", `${root(slug)}/pulls?state=open&${query}`).pipe(
      Effect.map((found) =>
        found.map((row): PullRow => ({
          number: row.number,
          title: row.title,
          state: row.draft === true ? "draft" : "open",
          url: row.html_url,
        })),
      ),
    );

  const all = <S extends Schema.Top>(schema: S, path: string) =>
    GitHubCi.pages((page) =>
      GitHubWork.ask(call, Schema.Array(schema), "GET", `${path}per_page=100&page=${page}`),
    );

  /** Null when GitHub did it. A string is why it did not. */
  const mutate = (query: string, variables: Schema.JsonObject) =>
    Effect.gen(function* () {
      const answer = yield* call("POST", "/graphql", { query, variables });

      const said = yield* Schema.decodeUnknownEffect(Mutation)(answer.text).pipe(
        Effect.orElseSucceed(() => ({
          errors: [{ message: `GitHub answered ${answer.status}.` }],
        })),
      );

      return said.errors === undefined || said.errors.length === 0
        ? null
        : said.errors.map((error) => error.message).join(" ");
    });

  /** GitHub merges it when its checks and reviews allow. A string is why it does not. */
  const mergeLater = (id: string, way: string, head: string | null) =>
    mutate(AUTO_MERGE, { pull: id, method: way.toUpperCase(), head });

  return {
    name: "GitHub",
    noun: "pull request",
    urlOf: (slug, number) => `${origin}/${slug}/pull/${number}`,
    parse: (url) => {
      if (!url.startsWith(`${origin}/`)) return null;

      const [, slug = "", number = ""] = PR_PATH.exec(url.slice(origin.length)) ?? [];

      return slug === "" ? null : { slug, number: Number(number) };
    },

    pull: (slug, number) =>
      answerOf(slug, number).pipe(
        Effect.map((pull): Pull => ({
          slug,
          number: pull.number,
          title: pull.title,
          body: pull.body ?? "",
          state: stateOf(pull),
          url: pull.html_url,
          author: pull.user?.login ?? "someone",
          branch: pull.head.ref,
          head: pull.head.sha,
          base: pull.base.ref,
          mergeCommit: pull.merged ? (pull.merge_commit_sha ?? null) : null,
          mergedBy: pull.merged_by?.login ?? null,
        })),
      ),

    openPulls: (slug) => rows(slug, "per_page=100"),

    find: (slug, branch) =>
      rows(slug, `${headOf(slug, branch)}&per_page=1`).pipe(Effect.map(([row]) => row ?? null)),

    ended: (slug, branch) =>
      GitHubWork.ask(
        call,
        Schema.Array(EndedRow),
        "GET",
        `${root(slug)}/pulls?state=closed&${headOf(slug, branch)}&sort=created&direction=asc&per_page=100`,
      ).pipe(
        Effect.map((found) =>
          found.map((row): EndedPull => ({
            url: row.html_url,
            state: (row.merged_at ?? null) === null ? "closed" : "merged",
            head: row.head.sha,
            base: row.base.ref,
          })),
        ),
      ),

    openPull: (slug, { title, body, branch, base }) =>
      GitHubWork.ask(call, Page, "POST", `${root(slug)}/pulls`, {
        title,
        body,
        head: branch,
        base,
      }).pipe(Effect.map((made) => ({ url: made.html_url }))),

    close: (slug, number) =>
      GitHubWork.ask(call, Page, "PATCH", `${root(slug)}/pulls/${number}`, {
        state: "closed",
      }).pipe(Effect.asVoid),

    remarks: (slug, number, since) =>
      Effect.gen(function* () {
        const pull = `${root(slug)}/pulls/${number}`;

        // One after the other: a review that ends between two of these requests is then left for
        // the next look as a whole, and nothing newer than it is in this answer.
        const talk = yield* all(
          Comment,
          `${root(slug)}/issues/${number}/comments?${since === null ? "" : `since=${encodeURIComponent(since)}&`}`,
        );

        const reviews = yield* all(Review, `${pull}/reviews?`);

        // With no `since`: GitHub compares it with the last update, which can be before the review ended.
        const lines = yield* all(LineComment, `${pull}/comments?`);

        const sentAt = new Map(reviews.map((review) => [review.id, review.submitted_at ?? null]));

        return [
          ...reviews.map((item) => ({
            ...remarkOf("review", item, item.body ?? "", item.submitted_at ?? ""),
            result: item.state.toLowerCase(),
          })),
          ...lines.flatMap((item) => {
            const review = item.pull_request_review_id ?? null;
            const at = review === null ? item.created_at : (sentAt.get(review) ?? null);

            return at === null
              ? []
              : [
                  {
                    ...remarkOf("line", item, item.body, at),
                    draftedAt: item.created_at,
                    path: item.path,
                    line: item.line ?? null,
                  },
                ];
          }),
          ...talk.map((item) => remarkOf("talk", item, item.body, item.created_at)),
        ];
      }),

    remark: (slug, number, text) =>
      GitHubWork.ask(call, Page, "POST", `${root(slug)}/issues/${number}/comments`, {
        body: text,
      }).pipe(Effect.map((made) => made.html_url)),

    addComment: (slug, number, text) =>
      GitHubWork.ask(call, Made, "POST", `${root(slug)}/issues/${number}/comments`, {
        body: text,
      }).pipe(Effect.map((made) => made.id)),

    editComment: (slug, _number, id, text) =>
      GitHubWork.ask(call, Made, "PATCH", `${root(slug)}/issues/comments/${id}`, { body: text }),

    isPublic: (slug) =>
      GitHubWork.ask(call, Visible, "GET", root(slug)).pipe(Effect.map((repo) => !repo.private)),

    pullDiff: (slug, number) =>
      Effect.gen(function* () {
        const at = `${root(slug)}/pulls/${number}`;

        const [pull, ...pages] = yield* Effect.all(
          [
            GitHubWork.ask(call, Diff.GitHubPull, "GET", at),
            ...Array.from({ length: Diff.MAX_PAGES }, (_, index) =>
              GitHubWork.ask(
                call,
                Schema.Array(Diff.GitHubFile),
                "GET",
                `${at}/files?per_page=${Diff.PAGE}&page=${index + 1}`,
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );

        return Diff.ofPull(slug, pull, pages.flat());
      }),

    commits: (slug, number) =>
      GitHubWork.ask(
        call,
        Schema.Array(Commit),
        "GET",
        `${root(slug)}/pulls/${number}/commits?per_page=100`,
      ).pipe(
        Effect.map((found) =>
          found.map(({ sha, commit }) => ({
            sha,
            title: commit.message.split("\n")[0] ?? "",
            at: commit.committer === null ? 0 : Date.parse(commit.committer.date),
          })),
        ),
      ),

    branchDiff: (slug, base, branch) => {
      const compare = (from: string) =>
        GitHubWork.ask(
          call,
          Diff.GitHubCompare,
          "GET",
          `${root(slug)}/compare/${from}...${Diff.refPath(branch)}`,
        );

      return compare(Diff.refPath(base)).pipe(
        // The repository may not have the saved branch; HEAD is its default.
        Effect.catch(() => compare("HEAD")),
        Effect.map((found) => Diff.ofCompare(slug, base, branch, found)),
      );
    },

    changedFiles: (slug, from, to) =>
      GitHubWork.ask(
        call,
        Diff.GitHubCompare,
        "GET",
        `${root(slug)}/compare/${Diff.refPath(from)}...${Diff.refPath(to)}`,
      ).pipe(
        Effect.map((found) => {
          const { files, truncated } = Diff.ofCompare(slug, from, to, found);

          // After a rebase GitHub compares with an older commit, which hides what was taken back.
          return truncated || (found.status !== "ahead" && found.status !== "identical")
            ? null
            : Diff.pathsOf(files);
        }),
      ),

    files: (slug, ref) =>
      GitHubWork.ask(
        call,
        Diff.GitHubTree,
        "GET",
        `${root(slug)}/git/trees/${Diff.refPath(ref)}?recursive=1`,
      ).pipe(Effect.map(Diff.filesOfTree)),

    folder: (slug, ref, path) =>
      Effect.gen(function* () {
        const at = `${root(slug)}/contents/${path}?ref=${encodeURIComponent(ref)}`;
        const answer = yield* call("GET", at, null);

        // GitHub says the same for a repository that this caller cannot see. That is no empty folder.
        if (answer.status === 404) {
          yield* GitHubWork.ask(call, Schema.Struct({ id: Schema.Number }), "GET", root(slug));

          return [];
        }

        if (answer.status !== 200)
          return yield* new HostRefused({ message: GitHubWork.problemOf(answer) });

        const found = yield* Schema.decodeUnknownEffect(FolderRows)(answer.text).pipe(
          Effect.mapError(() => new HostRefused({ message: `${path} is not a folder.` })),
        );

        return found.flatMap((row) =>
          row.type === "file" ? [{ path: row.path, hash: row.sha }] : [],
        );
      }),

    text: (slug, ref, path) => GitHubWork.fileText(call, slug, ref, path),

    ci: (slug, sha) => GitHubCi.read(call, slug, sha),

    jobLog: readLog,

    rerun: (slug, checks) =>
      Effect.gen(function* () {
        const runs = new Set(
          checks.flatMap((check) =>
            check.state === "failure" && check.run !== null ? [check.run] : [],
          ),
        );

        for (const run of runs) {
          const answer = yield* call(
            "POST",
            `${root(slug)}/actions/runs/${run}/rerun-failed-jobs`,
            null,
          );

          if (answer.status === 403)
            return yield* new HostRefused({
              message:
                "GitHub refused. This chat's controls may turn GitHub changes off, or Farstep's GitHub App may lack \"Actions: write\", which the owner can add in the App's settings on GitHub. A new push also starts CI.",
            });

          if (answer.status >= 300)
            return yield* new HostRefused({
              message: `GitHub answered ${answer.status} for run ${run}.`,
            });
        }

        return runs.size > 0;
      }),

    merge: (pull, wanted, head, now = false) =>
      Effect.gen(function* () {
        const { slug, number } = pull;
        const way = yield* MergeMethod.forGitHub(call, slug, pull.base, wanted);
        const only = head === null ? {} : { sha: head };

        const merged = yield* call("PUT", `${root(slug)}/pulls/${number}/merge`, {
          merge_method: way,
          ...only,
        });

        const found = yield* answerOf(slug, number);

        if (merged.status === 200) {
          // The branch of a fork is not ours to delete, and GitHub may have deleted this one.
          if (found.head.repo?.full_name.toLowerCase() === slug.toLowerCase())
            yield* call(
              "DELETE",
              `${root(slug)}/git/refs/heads/${Diff.refPath(pull.branch)}`,
              null,
            );

          return "merged" as const;
        }

        // Another merge can win the race, and GitHub may be waiting already.
        if (found.merged) return "merged" as const;

        // A merge of a commit that is not the newest one any more must not wait either.
        const moved = head !== null && found.head.sha !== head;

        if (!moved && found.auto_merge != null) return "waiting" as const;

        const problem = moved || now ? "" : yield* mergeLater(found.node_id, way, head);

        if (problem === null) return "waiting" as const;

        return yield* new HostRefused({
          message: `${GitHubWork.problemOf(merged)}${problem === "" ? "" : ` It cannot merge later by itself either: ${problem}`}`,
        });
      }),

    notLater: (slug, number) =>
      Effect.gen(function* () {
        const found = yield* answerOf(slug, number);

        if (found.state !== "open" || found.auto_merge == null) return;

        const problem = yield* mutate(NO_AUTO_MERGE, { pull: found.node_id });

        if (problem !== null) return yield* new HostRefused({ message: problem });
      }),
  };
};
