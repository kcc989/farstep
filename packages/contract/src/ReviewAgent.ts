import * as Schema from "effect/Schema";
import { ModelChoice } from "./Credential.ts";
import { ThreadId } from "./Ids.ts";
import { DiffSide, MAX_REVIEW_COMMENTS, type ReviewComment } from "./Review.ts";
import { Attachment, changeAt, changeKey, type ThreadChange } from "./Thread.ts";

/**
 * Review agents: agents that read a thread's change and report findings. They change
 * no code. A project keeps a list of them; each one reviews every new commit of a
 * change, a change request in Farstep or a thread's own pull request on GitHub.
 *
 * One of them, the verifier, does not read the change but runs it: it plays short scenarios
 * of a person who uses the app, and its result is the change's proof.
 */

export const REVIEW_INSTRUCTIONS_LIMIT = 10_000;
export const REVIEW_AGENT_NAME_LIMIT = 60;
export const MAX_REVIEW_AGENTS = 8;

/** The file with the owner's review rules. It is read from the default branch only. */
export const REVIEW_FILE = "REVIEW.md";

export const ReviewAgent = Schema.Struct({
  id: Schema.String,
  /** "verify": it runs the change, and its result is a proof. Missing: its result is a list of findings. */
  kind: Schema.optionalKey(Schema.Literals(["review", "verify"])),
  name: Schema.String,
  /** What to look for, added to the rules that every reviewer has. */
  instructions: Schema.String,
  /** Reviews each new commit of a change. Off: only when the owner asks. */
  enabled: Schema.Boolean,
  /** Open findings of high severity go back to the thread that made the change. */
  fix: Schema.Boolean,
  /** Only changes with a file that fits one of these patterns; empty: every change. */
  paths: Schema.Array(Schema.String),
  /** Null: the model of the project's threads. */
  model: Schema.NullOr(ModelChoice),
  /**
   * With no `model`: one from another vendor than the model that made the change, when a
   * sign-in has one. Missing: no. Older clients save without it, and the server keeps it then.
   */
  otherVendor: Schema.optionalKey(Schema.Boolean),
  /** It may run commands. Missing: it only reads. The verifier always may. */
  shell: Schema.optionalKey(Schema.Boolean),
  /** How long one run may take. */
  minutes: Schema.optionalKey(Schema.Number),
  /** The file in `repository` that makes this agent (AgentFile.ts). Missing: it is in the settings. */
  file: Schema.optionalKey(Schema.String),
  /** It looks only at changes of this repository. Missing: at those of all. */
  repository: Schema.optionalKey(Schema.String),
  /** The model that its file names. With no sign-in for it, the model of the project's threads. */
  modelName: Schema.optionalKey(Schema.String),
  /** Why its file cannot be used. Changes wait for the owner until the file is right. */
  problem: Schema.optionalKey(Schema.String),
});

export type ReviewAgent = typeof ReviewAgent.Type;

export const CODE_REVIEW = "code-review";

/** Acceptance checks: Markdown files on the default branch, one scenario for each `##` heading. */
export const ACCEPTANCE_DIR = ".farstep/acceptance";

/** Skills with this name say how a project is run and checked, for its people and every agent. */
export const VERIFY_SKILL = "verify";

/** The verifier, which every project has (AgentFile.ts). Older reviews say only with this id what they are. */
export const VERIFIER_ID = "verify";

/** What a project knows about running one of its repositories. */
export const RunNotes = Schema.Struct({
  repository: Schema.String,
  /** How to build, start and use it; empty: nothing is known yet. */
  text: Schema.String,
  /** The owner wrote it, so the verifier does not change it. */
  byOwner: Schema.Boolean,
  updatedAt: Schema.Number,
});

export type RunNotes = typeof RunNotes.Type;

export const RUN_NOTES_LIMIT = 6000;

/** Whether an agent gives a proof: the verifier, and each file that asks for it. */
export const isVerifier = (agent: Pick<ReviewAgent, "kind">) => agent.kind === "verify";

/** Whether it looks at changes: it is on, and its file can be used. */
export const canRun = (agent: Pick<ReviewAgent, "enabled" | "problem">) =>
  agent.enabled && agent.problem === undefined;

/** Whether it looks at the changes of this repository. */
export const covers = (agent: Pick<ReviewAgent, "repository">, slug: string) =>
  agent.repository === undefined || agent.repository.toLowerCase() === slug.toLowerCase();

export const Severity = Schema.Literals(["high", "medium", "low"]);

export type Severity = typeof Severity.Type;

export const Finding = Schema.Struct({
  id: Schema.String,
  severity: Severity,
  title: Schema.String,
  /** What goes wrong, when, and how to fix it. */
  explanation: Schema.String,
  /** Where: the same as a comment in the review pane. */
  path: Schema.String,
  side: DiffSide,
  line: Schema.Number,
  code: Schema.String,
  status: Schema.Literals(["open", "fixed", "dismissed"]),
  /** Why it was closed, when the reviewer closed it. */
  note: Schema.NullOr(Schema.String),
});

export type Finding = typeof Finding.Type;

/** What happened when the verifier played one scenario. */
export const Proof = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The scenario in plain words: what a person does, and what they must see. */
  text: Schema.String,
  /**
   * project: an acceptance check on the default branch. change: one that the change adds.
   * task: the verifier wrote it from the author's task.
   */
  source: Schema.Literals(["project", "change", "task"]),
  /** blocked: it could not run, which is never a pass. */
  result: Schema.Literals(["passed", "failed", "blocked"]),
  /** What the verifier did and saw, or why it could not run. */
  notes: Schema.String,
  /** Lines of output that show it; empty when there are none. */
  output: Schema.String,
  /** Screenshots and other files, in the project's storage. */
  shots: Schema.Array(Attachment),
});

export type Proof = typeof Proof.Type;

/** One run of a review agent that ended, in short. The reviewer's own thread has all of it. */
export const ReviewRun = Schema.Struct({
  /** The change that it read, as `changeKey` names it. Missing on runs from before this was kept. */
  change: Schema.optionalKey(Schema.String),
  head: Schema.String,
  /** How it ended, in the words that the change shows. */
  label: Schema.String,
  /** passed: all was good. failed: it found a problem. partial: something is open or did not run. */
  result: Schema.Literals(["passed", "failed", "partial"]),
  startedAt: Schema.Number,
  /** Missing: not known, as for runs from before this was kept. */
  endedAt: Schema.optionalKey(Schema.Number),
  /** What its container cost at list prices. Missing: not measured. */
  containerUsd: Schema.optionalKey(Schema.Number),
});

export type ReviewRun = typeof ReviewRun.Type;

/** Older runs than these are left out. */
export const MAX_REVIEW_RUNS = 30;

/** One agent's review of one thread's change: the findings of all its rounds. */
export const Review = Schema.Struct({
  id: Schema.String,
  agentId: Schema.String,
  agentName: Schema.String,
  /** The same as in `ReviewAgent`. Missing on the verifier's reviews from before other agents had it. */
  kind: Schema.optionalKey(Schema.Literals(["review", "verify"])),
  /** The thread that made the change. */
  threadId: ThreadId,
  /** The reviewer's own thread, with what it read and wrote. */
  reviewerId: ThreadId,
  repository: Schema.String,
  /** The commit that was reviewed, or is being reviewed. */
  head: Schema.String,
  state: Schema.Literals(["running", "done", "failed", "skipped"]),
  summary: Schema.String,
  /** Why there is no result, for the states "failed" and "skipped". */
  problem: Schema.NullOr(Schema.String),
  findings: Schema.Array(Finding),
  /** Only for an agent that gives a proof: its last result, one entry for each scenario. */
  proof: Schema.optionalKey(Schema.Array(Proof)),
  /** The commit that `proof` is about; `head` can be newer. */
  proofHead: Schema.optionalKey(Schema.String),
  /**
   * This run saw a scenario fail before it gave its result, and `proof` is what failed so far. While
   * it runs, it goes on with the others.
   */
  failing: Schema.optionalKey(Schema.Boolean),
  /**
   * The verifier chose a smaller check than the app, and `summary` says why. change: the app ran for
   * nothing of this change. newest: it ran for an earlier commit, and not for what is new since then.
   */
  noApp: Schema.optionalKey(Schema.Literals(["change", "newest"])),
  /** Times the findings went back to the thread. */
  rounds: Schema.Number,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  /** What the container of this run cost at list prices. Missing: not measured yet. */
  containerUsd: Schema.optionalKey(Schema.Number),
  /** The change that `head` belongs to, as `changeKey` names it. Missing: not known. */
  change: Schema.optionalKey(Schema.String),
  /** The runs before this one, oldest first; missing when there are none. */
  runs: Schema.optionalKey(Schema.Array(ReviewRun)),
});

export type Review = typeof Review.Type;

/** Times one review may send its findings to the thread before the owner has to look. */
export const MAX_REVIEW_ROUNDS = 3;

/** A review that runs longer than this was lost: it no longer holds anything up. */
export const REVIEW_LOST_MS = 60 * 60_000;

export const isRunning = (review: Pick<Review, "state" | "startedAt">, now: number) =>
  review.state === "running" && now - review.startedAt < REVIEW_LOST_MS;

const RANK: Readonly<Record<Severity, number>> = { high: 0, medium: 1, low: 2 };

/** The findings still open, worst first. */
export const openFindings = (review: Pick<Review, "findings">) =>
  review.findings
    .filter((finding) => finding.status === "open")
    .toSorted((a, b) => RANK[a.severity] - RANK[b.severity]);

const isHigh = (finding: Finding) => finding.severity === "high";

export const openHigh = (review: Pick<Review, "findings">) => openFindings(review).filter(isHigh);

export const failedProof = (review: Pick<Review, "proof">) =>
  (review.proof ?? []).filter((item) => item.result === "failed");

/** What the author has to solve before the change is good. */
export const openProblems = (review: Pick<Review, "findings" | "proof">) =>
  openHigh(review).length + failedProof(review).length;

/** How the scenarios of one run ended, worst first: "1 of 3 failed", "3 passed". */
const proofCount = (proof: ReadonlyArray<Proof>) => {
  const count = (result: Proof["result"]) => proof.filter((item) => item.result === result).length;

  if (count("failed") > 0) return `${count("failed")} of ${proof.length} failed`;

  return count("blocked") > 0
    ? [
        ...(count("passed") > 0 ? [`${count("passed")} passed`] : []),
        `${count("blocked")} not run`,
      ].join(", ")
    : `${proof.length} passed`;
};

/** Whether a review gives a proof, and not a list of findings. */
export const isProof = (review: Pick<Review, "agentId" | "kind">) =>
  review.kind === "verify" || review.agentId === VERIFIER_ID;

type ProofState = "none" | "running" | "old" | "failed" | "incomplete" | "passed";

/** With several agents that give a proof, the first of these that one of them has. */
const WORST: ReadonlyArray<ProofState> = [
  "running",
  "failed",
  "old",
  "none",
  "incomplete",
  "passed",
];

/**
 * What the change to `repository` at `head` can show for itself; a thread can have a change
 * in each of several repositories. Only "passed" is proof, and only a run of the app gives it. "old":
 * the proof is about another commit. "incomplete": a scenario could not run, or the run had no result.
 */
export const proofState = (
  reviews: ReadonlyArray<Review>,
  { repository, head }: { readonly repository: string; readonly head: string },
  now: number,
): ProofState => {
  const states = reviews.flatMap((review) =>
    // Another agent that was skipped says nothing. The verifier's word is always needed.
    isProof(review) &&
    review.repository === repository &&
    (review.agentId === VERIFIER_ID || review.state !== "skipped")
      ? [proofOf(review, head, now)]
      : [],
  );

  return WORST.find((state) => states.includes(state)) ?? "none";
};

const proofOf = (review: Review, head: string, now: number): ProofState => {
  if (review.state === "skipped") return "none";

  if (isRunning(review, now)) return "running";

  if (review.head !== head) return "old";

  if (review.noApp !== undefined && failedProof(review).length === 0) return "none";

  const proof = review.proof ?? [];

  if (review.state !== "done" || review.proofHead !== head || proof.length === 0)
    return "incomplete";

  if (failedProof(review).length > 0) return "failed";

  return proof.every((item) => item.result === "passed") ? "passed" : "incomplete";
};

const NO_APP = { ran: "", change: ", app not run", newest: ", app not run again" } as const;

/** How a review stands, in the words that the change shows. */
export const reviewLabel = (review: Review, now: number) => {
  if (review.failing === true)
    return `${failedProof(review).length} failed, ${isRunning(review, now) ? "still checking" : "the rest not checked"}`;

  if (isProof(review) && isRunning(review, now)) return "Checking";

  if (isRunning(review, now)) return review.rounds === 0 ? "Reviewing" : "Checking the fix";

  if (review.state === "running") return "Did not finish";

  if (review.state === "failed") return "Did not finish";

  if (review.state === "skipped") return review.problem ?? "Skipped: no matching files";

  if (review.proof !== undefined)
    return `${proofCount(review.proof)}${NO_APP[review.noApp ?? "ran"]}`;

  if (review.noApp !== undefined) return "Change read, app not run";

  const open = openFindings(review).length;

  return open === 0 ? "Passed" : `${open} open ${open === 1 ? "finding" : "findings"}`;
};

/** The verifier's result is about another commit than the newest one, `head`. */
export const isOldProof = (review: Pick<Review, "proof" | "proofHead">, head: string | null) =>
  (review.proof ?? []).length > 0 && head !== null && review.proofHead !== head;

/** What stays of a review when its next run starts. Null: it did not run. */
export const runOf = (review: Review, now: number): ReviewRun | null => {
  if (review.state === "skipped") return null;

  const good =
    review.state === "done" &&
    openFindings(review).length === 0 &&
    (review.proof ?? []).every((item) => item.result === "passed");

  // The findings and the proof of a run with no result are those of the run before it.
  const failed = (review.state === "done" || review.failing === true) && openProblems(review) > 0;

  // A run that still goes on ends now, for the next one. When a lost run ended, nobody knows.
  const endedAt = isRunning(review, now) ? now : review.endedAt;

  return {
    ...(review.change === undefined ? undefined : { change: review.change }),
    head: review.head,
    label: isRunning(review, now) ? "Stopped for newer work" : reviewLabel(review, now),
    result: failed ? "failed" : good ? "passed" : "partial",
    startedAt: review.startedAt,
    ...(endedAt === null ? undefined : { endedAt }),
    ...(review.containerUsd === undefined ? undefined : { containerUsd: review.containerUsd }),
  };
};

/**
 * Whether a review or a run is about the change that `key` names. Nobody knows which change one
 * from before this was kept read, so it stays with the `newest`.
 */
export const isAbout = (run: { readonly change?: string }, key: string, newest: boolean) =>
  run.change === undefined ? newest : run.change === key;

/** The runs of a review that ended and are about one change, newest first. */
export const runsAbout = (
  review: Review,
  key: string,
  newest: boolean,
  now: number,
): ReadonlyArray<ReviewRun> => {
  // On the card of an earlier change, the last run is one of those before.
  const last = newest || !isAbout(review, key, newest) ? null : runOf(review, now);

  return [
    ...(review.runs ?? []).filter((run) => isAbout(run, key, newest)),
    ...(last === null ? [] : [last]),
  ].toReversed();
};

/** One run in the chat of a reviewer. It starts with the task that Farstep gave. */
export interface ChatRun {
  /** The entry with the task. */
  readonly id: string;
  /** Its place among the runs of this chat, from 1. */
  readonly number: number;
  readonly at: number;
  /** The start of the commit's name. Null: the task does not say it. */
  readonly head: string | null;
  /** The change that it read, as `changeKey` names it. Null: not known. */
  readonly change: string | null;
  /** How it stands or ended. Null: not known, for a run from before this was kept. */
  readonly label: string | null;
  /** The `startedAt` of the run in the review. */
  readonly startedAt: number | null;
}

/** `runRequest` and `request` on the server write this in each task. */
const TASK_COMMIT = /^The commit ([0-9a-f]{7,64}) is checked out/m;

/** The clocks of two servers differ by less than this. */
const CLOCKS_MS = 5000;

/** Whether the run had started at this time, which another server's clock gave. */
export const wasBy = (run: { readonly startedAt: number }, at: number) =>
  run.startedAt <= at + CLOCKS_MS;

/** The runs in a reviewer's chat, oldest first: `tasks` are the messages that Farstep sent there. */
export const chatRuns = (
  tasks: ReadonlyArray<{ readonly id: string; readonly at: number; readonly text: string }>,
  review: Review | undefined,
  /** All changes of the thread that made them. */
  changes: ReadonlyArray<Pick<ThreadChange, "head" | "number" | "url">>,
  now: number,
): ReadonlyArray<ChatRun> => {
  const last = review === undefined ? null : runOf(review, now);

  const known = [
    ...(review?.runs ?? []),
    ...(review === undefined || last === null
      ? []
      : [{ ...last, label: reviewLabel(review, now) }]),
  ];

  return tasks.map(({ id, at, text }, index) => {
    const head = TASK_COMMIT.exec(text)?.[1] ?? null;
    const same = known.filter((run) => head !== null && run.head.startsWith(head));
    // One commit can have several runs. A task that was sent again came before its start.
    const run = same.findLast((item) => wasBy(item, at)) ?? same[0];

    const change = changes.find((item) => head !== null && item.head?.startsWith(head) === true);

    return {
      id,
      number: index + 1,
      at,
      head,
      change: run?.change ?? (change === undefined ? null : changeKey(change) || null),
      label: run?.label ?? null,
      startedAt: run?.startedAt ?? null,
    };
  });
};

/**
 * The run that `wanted` names: an entry in it, or its `startedAt`. Null, or one that is not here: the
 * newest. `entries` are those of that run only.
 */
export const pickRun = <E extends { readonly id: string }>(
  runs: ReadonlyArray<ChatRun>,
  entries: ReadonlyArray<E>,
  wanted: string | number | null,
) => {
  const starts = runs.map((run) => entries.findIndex(({ id }) => id === run.id));
  const at = entries.findIndex(({ id }) => id === wanted);

  const found =
    at !== -1
      ? Math.max(
          0,
          starts.findLastIndex((start) => start <= at),
        )
      : runs.findLastIndex(({ startedAt }) => wanted !== null && startedAt === wanted);

  const index = found === -1 ? runs.length - 1 : found;

  return {
    run: runs[index] ?? null,
    newest: index === runs.length - 1,
    entries: entries.slice(index < 1 ? 0 : starts[index], starts[index + 1]),
  };
};

/** A run in one line: "Run 2 · #12 · 4f9c2d1 · 3 passed". */
export const runName = ({ change, head, label, number }: ChatRun) => {
  const at = change === null ? null : changeAt(change);

  return [`Run ${number}`, at === null ? change : `#${at.number}`, head?.slice(0, 7) ?? null, label]
    .filter((part) => part !== null)
    .join(" · ");
};

/** The task that Farstep gives a reviewer, as people read it. */
export interface Brief {
  /** What the reviewer does, in one line. */
  readonly title: string;
  /** Markdown, each part on its own: a code block that one leaves open does not reach the next. */
  readonly parts: ReadonlyArray<{ readonly heading: string | null; readonly text: string }>;
}

const OPENS = /^<([a-z][a-z-]*)>$/;

/**
 * Takes the message that starts a reviewer apart. The agent needs its tags, which Markdown would
 * hide with the text after them: a line "Name:" with a tag under it becomes a heading here.
 */
export const briefOf = (message: string): Brief => {
  const [first = "", ...rest] = message.trim().split("\n\n");
  const parts: Array<{ heading: string | null; text: string }> = [];
  let lines: Array<string> = [];
  let heading: string | null = null;
  let tag: string | null = null;

  const end = () => {
    const text = lines.join("\n").trim();

    if (text !== "") parts.push({ heading, text });

    lines = [];
    heading = null;
  };

  for (const line of rest.join("\n\n").split("\n")) {
    const opened: string | undefined = tag === null ? OPENS.exec(line)?.[1] : undefined;
    const name = lines.at(-1);

    if (opened !== undefined && name?.endsWith(":") === true) {
      lines.pop();
      end();
      heading = name.slice(0, -1);
      tag = opened;
    } else if (tag !== null && line === `</${tag}>`) {
      end();
      tag = null;
    } else lines.push(line);
  }

  end();

  // The id says nothing to a person.
  return { title: first.replace(/ of the thread thr_\w+/, ""), parts };
};

/** Findings as line comments, to show in the review pane or to send to an agent. */
export const findingComments = (findings: ReadonlyArray<Finding>): ReadonlyArray<ReviewComment> =>
  findings.slice(0, MAX_REVIEW_COMMENTS).map((finding) => ({
    path: finding.path,
    side: finding.side,
    line: finding.line,
    code: finding.code,
    text: `${finding.title}\n${finding.explanation}`.slice(0, 4000),
  }));

/**
 * Why an agent may not merge this change now, or null. The owner always may. A review that still
 * runs is no reason: the merge queue waits for it.
 */
export const mergeProblem = (reviews: ReadonlyArray<Review>): string | null => {
  const high = reviews.flatMap((review) =>
    openHigh(review).map((finding) => `- ${finding.path}:${finding.line} ${finding.title}`),
  );

  if (high.length > 0)
    return `These review findings of high severity are open:\n${high.join("\n")}\nFix them, or say in your answer why one is wrong; the reviewer then looks again. The owner can still merge in the app.`;

  const failed = reviews.flatMap((review) => failedProof(review).map((item) => `- ${item.title}`));

  return failed.length > 0
    ? `These scenarios failed when the change was run:\n${failed.join("\n")}\nFix the change and end your turn; the verifier then runs them again. The owner can still merge in the app.`
    : null;
};

/** Why an agent cannot be saved, or null. */
export const reviewAgentProblem = (agent: Pick<ReviewAgent, "name" | "instructions">) =>
  agent.name.trim() === ""
    ? "Give the agent a name."
    : agent.name.trim().length > REVIEW_AGENT_NAME_LIMIT
      ? `Keep the name under ${REVIEW_AGENT_NAME_LIMIT} characters.`
      : agent.instructions.trim() === ""
        ? "Say what the agent must look for."
        : agent.instructions.length > REVIEW_INSTRUCTIONS_LIMIT
          ? `Keep the instructions under ${REVIEW_INSTRUCTIONS_LIMIT} characters.`
          : null;
