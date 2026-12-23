/**
 * Auto-fix for a worker thread's own pull request, as in Claude Code's "auto-fix":
 * while it is on, the thread looks at the PR every few minutes and runs a turn
 * when CI fails on the newest commit or a reviewer leaves a comment. This file
 * holds the pure decision; Thread.ts asks the Git host.
 */
import * as Data from "effect/Data";
import * as Schema from "effect/Schema";
import type { Pull, Remark } from "./GitHost.ts";
import type { Check } from "./GitHubCi.ts";

/** How often the thread looks at its PR while auto-fix is on. */
export const INTERVAL = "2 minutes";

/** CI fix turns in a row on a failing PR before the thread stops and asks the owner. */
export const MAX_CI_ROUNDS = 3;

/**
 * Comments that carry this marker came from the agent itself (it posts with the owner's
 * token), so they never wake the thread.
 */
export const MARKER = "<!-- farstep -->";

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

export type Input = {
  readonly pull: Pick<Pull, "state" | "head">;
  readonly checks: ReadonlyArray<Check>;
  readonly remarks: ReadonlyArray<Remark>;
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

const describe = (remark: Remark) => {
  const text = clip(remark.text, 2000);

  switch (remark.kind) {
    case "review":
      return `${remark.who} (review, ${remark.result}): ${text}`;
    case "line":
      return `${remark.who} on ${remark.path}${remark.line === null ? "" : `:${remark.line}`}: ${text}`;
    case "talk":
      return `${remark.who}: ${text}`;
  }
};

/** Decide what to do after one look at the PR. */
export const decide = (input: Input, seen: Seen, url: string): Decision => {
  if (input.pull.state === "merged" || input.pull.state === "closed")
    return Decision.Stop({ reason: input.pull.state });

  const sha = input.pull.head;

  const pending = input.checks.some((check) => check.state === "pending");
  const failed = input.checks.filter((check) => check.state === "failure");
  const green = input.checks.length > 0 && !pending && failed.length === 0;

  let next: Seen = green ? { ...seen, rounds: 0, failedSha: null } : seen;

  const since = Date.parse(seen.since);

  const comments = input.remarks
    .filter(
      (remark) =>
        Date.parse(remark.at) > since &&
        remark.text.trim() !== "" &&
        !remark.text.includes(MARKER) &&
        // Bots post deploy previews and the like in the conversation; only people count there.
        !(remark.kind === "talk" && remark.bot),
    )
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));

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
      ...failed.map((check) =>
        [
          `- ${check.name}: ${check.result}${check.title === "" ? "" : `, ${clip(check.title, 200)}`}`,
          ...(check.summary === "" ? [] : [clip(check.summary, 1500).replaceAll("\n", "\n  ")]),
          ...(check.url === null ? [] : [check.url]),
        ].join("\n  "),
      ),
      "Read the failing logs (for GitHub Actions: `gh run view <run id> --log-failed`), find the cause and fix it. Never skip, disable or weaken a test to make CI pass.",
    );
  }

  if (comments.length > 0) {
    parts.push(
      "New review comments:",
      ...comments.map((comment) => `- ${describe(comment)}`),
      "Make the changes the comments ask for when they are right. If one is unclear, wrong or larger than this pull request, do not change the code for it; reply on GitHub to say why.",
    );
  }

  parts.push(
    `Commit on this branch; your changes are pushed when the turn ends. Do not merge. End every comment you post on GitHub with ${MARKER} on its own line.`,
  );

  const notice = [
    fixCi ? `CI failed (${failed.map((check) => check.name).join(", ")})` : null,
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
