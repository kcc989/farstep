/**
 * Auto-fix for a worker thread's own changes. It is on until the owner turns it off. A
 * thread runs a turn when the checks of its newest commit fail. It looks at a pull request every
 * few minutes, also for review comments; the end of a pipeline in Farstep comes by itself
 * (Lifecycle.ts). This file holds the pure decision for both.
 */
import { onlyWaits } from "@farstep/contract/Checks";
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
  /** Newest comment time (ISO) already handed to a turn, or the time auto-fix began. */
  since: Schema.String,
  /** Head commit whose CI failure already got a turn. */
  failedSha: Schema.NullOr(Schema.String),
  /** CI fix turns in a row without a commit on which all passed. */
  rounds: Schema.Number,
  /**
   * `since` is a time when a comment was sent. Without this, an older version wrote it, which
   * took the time when the comment was drafted.
   */
  bySent: Schema.optionalKey(Schema.Boolean),
  /** After a restore: checks that failed already at the first look start no turn. */
  restored: Schema.optionalKey(Schema.Literal(true)),
  /** The last commit on which something passed and nothing failed so far. */
  passedSha: Schema.optionalKey(Schema.String),
});

export type Seen = typeof Seen.Type;

export const fresh = (now: number): Seen => ({
  since: new Date(now).toISOString(),
  failedSha: null,
  rounds: 0,
  bySent: true,
});

const newest = (times: ReadonlyArray<string>, first: string) =>
  times.reduce((last, at) => (Date.parse(at) > Date.parse(last) ? at : last), first);

/**
 * After a restore the thread looks again, from now on: no agent starts for what is there already.
 * `head`: the commit of a change that Farstep stores. The host of a pull request can have a newer one.
 */
export const afterRestore = (now: number, head: string | null): Seen =>
  head === null ? { ...fresh(now), restored: true } : { ...fresh(now), failedSha: head };

export type Input = {
  readonly pull: Pick<Pull, "state" | "head">;
  readonly checks: ReadonlyArray<Check>;
  readonly remarks: ReadonlyArray<Remark>;
};

export type Decision = Data.TaggedEnum<{
  /** The pull request merged or closed: stop looking. */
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

interface AfterChecks {
  readonly step: "wait" | "fix" | "giveUp";
  readonly seen: Seen;
}

/**
 * What a thread does about the checks of one commit: one turn for each commit that failed, and
 * MAX_CI_ROUNDS of them in a row at most.
 *
 * Several sources tell of one commit, in any order: a pipeline, an action on an event, the Git
 * host. So one that passed does not say that the commit is good. The count starts again at the first
 * failure of a later commit, when nothing failed on the one that passed.
 */
export const afterChecks = (
  seen: Seen,
  sha: string,
  state: "success" | "failure" | "pending",
): AfterChecks => {
  if (state === "pending" || seen.failedSha === sha) return { step: "wait", seen };

  if (state === "success")
    return { step: "wait", seen: { ...seen, failedSha: null, passedSha: sha } };

  const { passedSha = sha, ...rest } = seen;
  const rounds = passedSha === sha ? seen.rounds : 0;
  const next: Seen = { ...rest, failedSha: sha };

  return rounds >= MAX_CI_ROUNDS
    ? { step: "giveUp", seen: { ...next, rounds } }
    : { step: "fix", seen: { ...next, rounds: rounds + 1 } };
};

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
export const decide = (input: Input, before: Seen, url: string): Decision => {
  if (input.pull.state === "merged" || input.pull.state === "closed")
    return Decision.Stop({ reason: input.pull.state });

  // What an older version handled must not come again with its later time: this look compares as
  // that version did, and all that is there now is then behind it.
  const current: Seen =
    before.bySent === true
      ? before
      : {
          ...before,
          bySent: true,
          since: newest(
            input.remarks.map(({ at }) => at),
            before.since,
          ),
        };

  const timeOf = ({ at, draftedAt }: Remark) =>
    Date.parse(before.bySent === true ? at : (draftedAt ?? at));

  const sha = input.pull.head;

  const failed = input.checks.filter((check) => check.state === "failure");
  const { restored, ...known } = current;
  const seen = restored === true && failed.length > 0 ? { ...known, failedSha: sha } : known;

  const ci = afterChecks(
    seen,
    sha,
    input.checks.length === 0 ||
      (input.checks.some((check) => check.state === "pending") &&
        !(failed.length > 0 && onlyWaits(input.checks)))
      ? "pending"
      : failed.length > 0
        ? "failure"
        : "success",
  );

  const since = Date.parse(before.since);

  const comments = input.remarks
    .filter(
      (remark) =>
        timeOf(remark) > since &&
        remark.text.trim() !== "" &&
        !remark.text.includes(MARKER) &&
        // Anyone can write on a public repository, and what they write must not steer an agent.
        !remark.outside &&
        // Bots post deploy previews and the like in the conversation; only people count there.
        !(remark.kind === "talk" && remark.bot),
    )
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));

  if (comments.length === 0 && ci.step !== "fix")
    return ci.step === "giveUp"
      ? Decision.GiveUp({ seen: ci.seen })
      : Decision.Wait({ seen: ci.seen });

  const fixCi = ci.step === "fix";

  const next: Seen = {
    // The comments get their turn first. The next look then gives up on the checks.
    ...(ci.step === "giveUp" ? seen : ci.seen),
    since: newest(
      comments.map(({ at }) => at),
      seen.since,
    ),
  };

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
      "Make the changes the comments ask for when they are right. If one is unclear, wrong or larger than this pull request, do not change the code for it; reply to it to say why.",
    );
  }

  parts.push(
    `Commit on this branch; your changes are pushed when the turn ends. Do not merge. End every comment you post there with ${MARKER} on its own line. If you still need something from the owner, say it again in your report.`,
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
