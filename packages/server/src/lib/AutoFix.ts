/**
 * Auto-fix for a worker thread's own pull request, as in Claude Code's "auto-fix":
 * while it is on, the thread looks at the PR every few minutes and runs a turn
 * when CI fails on the newest commit or a reviewer leaves a comment. This file
 * holds the GitHub shapes and the pure decision; Thread.ts does the requests.
 */
import * as Data from "effect/Data";
import * as Schema from "effect/Schema";

/** How often the thread looks at its PR while auto-fix is on. */
export const INTERVAL = "2 minutes";

/** CI fix turns in a row on a failing PR before the thread stops and asks the owner. */
export const MAX_CI_ROUNDS = 3;

/**
 * Comments that carry this marker came from the agent itself (it posts with the owner's
 * token), so they never wake the thread.
 */
export const MARKER = "<!-- farstep -->";

const User = Schema.Struct({ login: Schema.String, type: Schema.String });

export const Pull = Schema.Struct({
  state: Schema.String,
  merged: Schema.Boolean,
  head: Schema.Struct({ sha: Schema.String }),
});

export const CheckRun = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  html_url: Schema.NullOr(Schema.String),
  output: Schema.Struct({
    title: Schema.NullOr(Schema.String),
    summary: Schema.NullOr(Schema.String),
  }),
});

export const CheckRuns = Schema.Struct({ check_runs: Schema.Array(CheckRun) });

export const ReviewComment = Schema.Struct({
  user: Schema.NullOr(User),
  body: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  created_at: Schema.String,
});

export const IssueComment = Schema.Struct({
  user: Schema.NullOr(User),
  body: Schema.String,
  created_at: Schema.String,
});

export const Review = Schema.Struct({
  user: Schema.NullOr(User),
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  submitted_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

/** What the thread remembers between looks. */
export const Seen = Schema.Struct({
  /** Newest comment time (ISO) already handed to a turn, or the time auto-fix turned on. */
  since: Schema.String,
  /** Head commit whose CI failure already got a turn. */
  failedSha: Schema.NullOr(Schema.String),
  /** CI fix turns in a row without a green run. */
  rounds: Schema.Number,
});

export type Seen = typeof Seen.Type;

export const fresh = (now: number): Seen => ({
  since: new Date(now).toISOString(),
  failedSha: null,
  rounds: 0,
});

const FAILED = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

export type Input = {
  readonly pull: typeof Pull.Type;
  readonly runs: ReadonlyArray<typeof CheckRun.Type>;
  readonly reviewComments: ReadonlyArray<typeof ReviewComment.Type>;
  readonly issueComments: ReadonlyArray<typeof IssueComment.Type>;
  readonly reviews: ReadonlyArray<typeof Review.Type>;
};

export type Decision = Data.TaggedEnum<{
  /** The PR merged or closed: stop looking. */
  Stop: { readonly reason: "merged" | "closed" };
  /** Nothing to do now; keep looking. */
  Wait: { readonly seen: Seen };
  /** CI kept failing after MAX_CI_ROUNDS fixes; the owner must look. */
  GiveUp: { readonly seen: Seen };
  /** Run a turn with this prompt. */
  Fix: {
    readonly seen: Seen;
    readonly requestId: string;
    readonly prompt: string;
    readonly notice: string;
  };
}>;

export const Decision = Data.taggedEnum<Decision>();

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…` : text.trim();

const own = (body: string | null) => body !== null && body.includes(MARKER);

/** Decide what to do after one look at the PR. */
export const decide = (input: Input, seen: Seen, url: string): Decision => {
  if (input.pull.merged) return Decision.Stop({ reason: "merged" });

  if (input.pull.state !== "open") return Decision.Stop({ reason: "closed" });

  const sha = input.pull.head.sha;

  const pending = input.runs.some((run) => run.status !== "completed");

  const failed = input.runs.filter(
    (run) => run.status === "completed" && FAILED.has(run.conclusion ?? ""),
  );

  const green = input.runs.length > 0 && !pending && failed.length === 0;

  let next: Seen = green ? { ...seen, rounds: 0, failedSha: null } : seen;

  const since = Date.parse(seen.since);
  const after = (at: string | null | undefined) => at != null && Date.parse(at) > since;

  const comments = [
    ...input.reviewComments
      .filter((comment) => after(comment.created_at) && !own(comment.body))
      .map((comment) => ({
        at: comment.created_at,
        text: `${comment.user?.login ?? "someone"} on ${comment.path}${comment.line === null ? "" : `:${comment.line}`}: ${clip(comment.body, 2000)}`,
      })),
    ...input.reviews
      .filter(
        (review) =>
          after(review.submitted_at) &&
          review.body !== null &&
          review.body.trim() !== "" &&
          !own(review.body),
      )
      .map((review) => ({
        at: review.submitted_at ?? "",
        text: `${review.user?.login ?? "someone"} (review, ${review.state.toLowerCase()}): ${clip(review.body ?? "", 2000)}`,
      })),
    // Bots post deploy previews and the like in the conversation; only people count there.
    ...input.issueComments
      .filter(
        (comment) =>
          after(comment.created_at) && comment.user?.type !== "Bot" && !own(comment.body),
      )
      .map((comment) => ({
        at: comment.created_at,
        text: `${comment.user?.login ?? "someone"}: ${clip(comment.body, 2000)}`,
      })),
  ].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const newCi = !pending && failed.length > 0 && seen.failedSha !== sha;

  if (newCi && seen.rounds >= MAX_CI_ROUNDS && comments.length === 0)
    return Decision.GiveUp({ seen: { ...next, failedSha: sha } });

  const fixCi = newCi && seen.rounds < MAX_CI_ROUNDS;

  if (!fixCi && comments.length === 0) return Decision.Wait({ seen: next });

  if (comments.length > 0) next = { ...next, since: comments.at(-1)?.at ?? next.since };

  if (fixCi) next = { ...next, failedSha: sha, rounds: next.rounds + 1 };

  const parts = [`Auto-fix for your pull request ${url}.`];

  if (fixCi) {
    parts.push(
      `CI failed on the newest commit (${sha.slice(0, 7)}):`,
      ...failed.map(
        (run) =>
          `- ${run.name}: ${run.conclusion}${run.output.title === null ? "" : `, ${clip(run.output.title, 200)}`}${run.output.summary === null ? "" : `\n  ${clip(run.output.summary, 1500).replaceAll("\n", "\n  ")}`}${run.html_url === null ? "" : `\n  ${run.html_url}`}`,
      ),
      "Read the failing logs (for GitHub Actions: `gh run view <run id> --log-failed`), find the cause and fix it. Never skip, disable or weaken a test to make CI pass.",
    );
  }

  if (comments.length > 0) {
    parts.push(
      "New review comments:",
      ...comments.map((comment) => `- ${comment.text}`),
      "Make the changes the comments ask for when they are right. If one is unclear, wrong or larger than this pull request, do not change the code for it; reply on GitHub to say why.",
    );
  }

  parts.push(
    `Commit on this branch; your changes are pushed when the turn ends. Do not merge. End every comment you post on GitHub with ${MARKER} on its own line.`,
  );

  const notice = [
    fixCi ? `CI failed (${failed.map((run) => run.name).join(", ")})` : null,
    comments.length > 0
      ? `${comments.length} new review comment${comments.length === 1 ? "" : "s"}`
      : null,
  ]
    .filter((part) => part !== null)
    .join(" and ");

  return Decision.Fix({
    seen: next,
    requestId: `autofix:${fixCi ? sha : "-"}:${next.since}`,
    prompt: parts.join("\n"),
    notice: `Auto-fix: ${notice}. Working on it.`,
  });
};
