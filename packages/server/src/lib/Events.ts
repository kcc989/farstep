import { type EventDraft, OUTSIDE } from "@farstep/contract/Automation";
import type { WorkflowRun } from "@farstep/contract/Workflow";
import type { Issue } from "@farstep/contract/Issue";
import { openProblems, type Review } from "@farstep/contract/ReviewAgent";
import { changesOf, type ThreadChange, type ThreadSummary } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { deployed } from "./Checks.ts";
import { isTeam } from "./GitHubWork.ts";
import type { Ended } from "./Lifecycle.ts";
import { failureText, isPreviewFailure, nameOf } from "./Lifecycle.ts";

/**
 * What happened, read from what Farstep and GitHub know: the steps of a thread, the end of
 * a pipeline or a review, a GitHub webhook, an error report. Nothing here starts work;
 * `Automations` does, for the automations that listen.
 */

/** Characters of an event's details that an agent gets. */
export const TEXT_LIMIT = 6000;

const cut = (text: string) => text.trim().slice(0, TEXT_LIMIT);

/* ---------- workflows ---------- */

export const workflowFinished = (run: WorkflowRun): EventDraft => ({
  name: "workflow.finished",
  key: run.id,
  threadId: run.by,
  url: null,
  title: `The workflow ${run.name} ended`,
  text: cut(run.result),
  facts: { title: run.name, outcome: run.state, from: "team" },
});

/* ---------- threads and their changes ---------- */

/** One change of a thread, on either kind of host. `line` names it for as long as it lives. */
const stateOf = (change: ThreadChange) => ({
  open: change.state === "open",
  merged: change.state === "merged",
  closed: change.state === "closed",
  conflict: change.state === "open" && change.baseState === "conflict",
  head: change.head ?? "",
  line: change.url ?? `${change.repository}:${change.branch}`,
});

/** What happened to one change of a thread. */
const ofChange = (
  previous: ThreadSummary | null,
  next: ThreadSummary,
  change: ThreadChange,
): ReadonlyArray<EventDraft> => {
  const out: Array<EventDraft> = [];
  const before = previous === null ? [] : changesOf(previous);
  const known = before.find((item) => item.repository === change.repository);
  const was = known === undefined ? null : stateOf(known);
  const now = stateOf(change);

  const event = (name: EventDraft["name"], key: string, title: string): EventDraft => ({
    threadId: next.id,
    url: change.url,
    name,
    key,
    title,
    text: cut(next.report?.summary ?? ""),
    facts: {
      title: next.title,
      repository: change.repository,
      branch: change.branch,
      commit: now.head,
      from: "team",
    },
  });

  const same = was !== null && was.line === now.line;

  // A Git host can say this too, with a webhook: the key is the same.
  if (now.open && same && was.closed)
    out.push(
      event("change.opened", `${now.line}@${now.head}:again`, `Change opened again: ${next.title}`),
    );
  // The same change can open again under its name, so its first commit is in the key.
  else if (now.open && !(same && was.open))
    out.push(
      event(
        "change.opened",
        change.url ?? `${now.line}@${now.head}`,
        `Change opened: ${next.title}`,
      ),
    );
  else if (now.open && was?.head !== now.head && now.head !== "")
    out.push(event("change.updated", `${now.line}@${now.head}`, `New commits on: ${next.title}`));

  if (now.conflict && was?.conflict !== true)
    out.push(
      event(
        "change.conflict",
        `${now.line}@${now.head}:${next.id}:${next.updatedAt}`,
        `Cannot merge: ${next.title}`,
      ),
    );

  // The same for these two.
  if (now.merged && !(same && was.merged))
    out.push(event("change.merged", `${now.line}@${now.head}`, `Merged: ${next.title}`));

  if (now.closed && !(same && was.closed))
    out.push(event("change.closed", `${now.line}@${now.head}`, `Closed: ${next.title}`));

  // A stored change has no close button: resolving its thread lets it go.
  if (
    now.open &&
    change.url === null &&
    next.state === "Resolved" &&
    previous?.state !== "Resolved"
  )
    out.push(event("change.closed", `${now.line}@${now.head}`, `Closed: ${next.title}`));

  return out;
};

/** The newest commit of an open change, for what was not there when it came. */
export const newCommit = (thread: ThreadSummary, change: ThreadChange): EventDraft => ({
  name: "change.updated",
  key: `${stateOf(change).line}@${change.head ?? ""}`,
  title: `New commits on: ${thread.title}`,
  text: cut(thread.report?.summary ?? ""),
  url: change.url,
  threadId: thread.id,
  facts: {
    title: thread.title,
    repository: change.repository,
    branch: change.branch,
    commit: change.head ?? "",
    from: "team",
  },
});

/** What a thread's new summary says has happened since the one before it. */
export const ofThread = (
  previous: ThreadSummary | null,
  next: ThreadSummary,
): ReadonlyArray<EventDraft> => {
  if (next.kind !== "worker") return [];

  const out: Array<EventDraft> = [];
  const at = `${next.id}:${next.updatedAt}`;
  const about = { threadId: next.id, url: next.prUrl };

  if (
    next.report !== null &&
    next.state !== "Working" &&
    JSON.stringify(previous?.report ?? null) !== JSON.stringify(next.report)
  ) {
    const outcome = next.report.missing === true ? "no report" : next.report.outcome;

    out.push({
      ...about,
      name: "thread.finished",
      key: at,
      title: `"${next.title}" reported: ${outcome}`,
      text: cut([next.report.summary, next.report.failureCause ?? ""].join("\n\n")),
      facts: { title: next.title, outcome },
    });
  }

  if (next.state === "WaitingOnYou" && previous?.state !== "WaitingOnYou")
    out.push({
      ...about,
      name: "thread.waiting",
      key: at,
      title: `"${next.title}" waits for the owner`,
      text: cut(next.waitingReason ?? ""),
      facts: { title: next.title },
    });

  out.push(...changesOf(next).flatMap((change) => ofChange(previous, next, change)));

  return out;
};

export const threadStarted = (thread: ThreadSummary): EventDraft => ({
  name: "thread.started",
  key: thread.id,
  title: `"${thread.title}" started`,
  text: "",
  url: null,
  threadId: thread.id,
  facts: { title: thread.title },
});

export const ofIssue = (issue: Issue): EventDraft => ({
  name: issue.state === "open" ? "issue.opened" : "issue.closed",
  // An issue can close and open again.
  key: `${issue.id}:${issue.state}:${issue.updatedAt}`,
  title: `Issue #${issue.number} ${issue.state === "open" ? "opened" : "closed"}: ${issue.title}`,
  text: cut(issue.body),
  url: null,
  threadId: issue.threadId,
  facts: {
    title: issue.title,
    number: String(issue.number),
    repository: "",
    // Its words are those of people outside.
    from: issue.feedback === undefined ? "team" : OUTSIDE,
  },
});

/* ---------- pipelines and reviews ---------- */

/** `threadId`: the thread whose change the pipeline ran for. */
export const ofPipeline = (
  ended: Ended,
  threadId: EventDraft["threadId"],
): ReadonlyArray<EventDraft> => {
  const { pipeline } = ended;

  if (pipeline.state !== "success" && pipeline.state !== "failure") return [];

  const short = `${pipeline.repository} at ${pipeline.sha.slice(0, 7)}`;
  const preview = pipeline.steps.findLast((step) => step.kind === "preview");
  const live = pipeline.addresses?.join(", ") ?? "";

  const event = (name: EventDraft["name"], title: string, text: string): EventDraft => ({
    name,
    key: pipeline.id,
    title,
    text: cut(text),
    url: null,
    threadId,
    facts: {
      repository: pipeline.repository,
      branch: pipeline.branch,
      trigger: pipeline.trigger,
      commit: pipeline.sha,
    },
  });

  if (pipeline.state === "failure") {
    const step = nameOf(pipeline);

    if (isPreviewFailure(pipeline))
      return [event("preview.failed", `Preview of ${short} failed (${step})`, failureText(ended))];

    return pipeline.steps.some(({ kind, state }) => kind === "deploy" && state === "failure")
      ? [event("deploy.failed", `Deploy of ${short} failed (${step})`, failureText(ended))]
      : [event("checks.failed", `Checks of ${short} failed (${step})`, failureText(ended))];
  }

  return [
    ...(pipeline.steps.some((step) => step.kind === "check")
      ? [event("checks.passed", `Checks of ${short} passed`, "")]
      : []),
    ...(deployed(pipeline) === true
      ? [event("deploy.finished", `Deployed ${short}`, live === "" ? "" : `Live at ${live}`)]
      : []),
    ...(preview?.state === "success" && live !== ""
      ? [
          {
            ...event("preview.ready", `Preview of ${short} is ready`, `It runs at ${live}`),
            url: pipeline.addresses?.[0] ?? null,
          },
        ]
      : []),
  ];
};

export const ofReview = (review: Review, author: ThreadSummary): EventDraft => {
  const open = openProblems(review);
  // A scenario that could not run proves nothing, so the change is not clear.
  const unproved = (review.proof ?? []).some((item) => item.result === "blocked");

  const outcome =
    review.state !== "done" || (open === 0 && unproved)
      ? "no result"
      : open === 0
        ? "clear"
        : "findings";

  return {
    name: "review.finished",
    key: `${review.id}:${review.head}:${review.startedAt}`,
    title: `${review.agentName} on "${author.title}": ${
      outcome === "findings"
        ? review.proof === undefined
          ? `${open} open of high severity`
          : `${open} failed`
        : outcome
    }`,
    text: cut(
      [
        review.summary,
        ...review.findings.map(
          (finding) =>
            `- [${finding.severity}, ${finding.status}] ${finding.path}:${finding.line} ${finding.title}`,
        ),
        ...(review.proof ?? []).map((item) => `- [${item.result}] ${item.title}`),
      ].join("\n"),
    ),
    url: changesOf(author).find((change) => change.repository === review.repository)?.url ?? null,
    threadId: author.id,
    facts: {
      title: author.title,
      repository: review.repository,
      reviewer: review.agentName,
      outcome,
      commit: review.head,
    },
  };
};

/* ---------- GitHub ---------- */

const Repo = Schema.Struct({ full_name: Schema.String });

const IssueHook = Schema.Struct({
  action: Schema.Literals(["opened", "reopened", "closed"]),
  issue: Schema.Struct({
    number: Schema.Number,
    title: Schema.String,
    body: Schema.optionalKey(Schema.NullOr(Schema.String)),
    html_url: Schema.String,
    updated_at: Schema.String,
    author_association: Schema.optionalKey(Schema.String),
  }),
  repository: Repo,
});

const PullHook = Schema.Struct({
  action: Schema.Literals(["opened", "reopened", "synchronize", "closed"]),
  pull_request: Schema.Struct({
    title: Schema.String,
    body: Schema.optionalKey(Schema.NullOr(Schema.String)),
    html_url: Schema.String,
    merged: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
    author_association: Schema.optionalKey(Schema.String),
    head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
  }),
  repository: Repo,
});

const fromOf = (association: string | undefined) => (isTeam(association) ? "team" : OUTSIDE);

/** What a GitHub webhook tells of, for the projects with its repository. */
export const ofGithub = (
  event: string,
  body: string,
): { readonly slug: string; readonly draft: EventDraft } | null => {
  if (event === "issues") {
    const hook = Option.getOrNull(
      Schema.decodeUnknownOption(Schema.fromJsonString(IssueHook))(body),
    );

    if (hook === null) return null;

    const { issue, repository } = hook;
    const closed = hook.action === "closed";
    const slug = repository.full_name;

    return {
      slug,
      draft: {
        name: closed ? "issue.closed" : "issue.opened",
        key: `${issue.html_url}:${hook.action}:${issue.updated_at}`,
        title: `Issue ${slug}#${issue.number} ${closed ? "closed" : "opened"}: ${issue.title}`,
        text: cut(issue.body ?? ""),
        url: issue.html_url,
        threadId: null,
        facts: {
          title: issue.title,
          number: String(issue.number),
          repository: slug,
          from: fromOf(issue.author_association),
        },
      },
    };
  }

  if (event !== "pull_request") return null;

  const hook = Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(PullHook))(body));

  if (hook === null) return null;

  const { pull_request: pull, action } = hook;
  const slug = hook.repository.full_name;
  const at = `${pull.html_url}@${pull.head.sha}`;

  // The keys of an opened and an updated change are those of `ofThread`: a thread tells it too.
  const [name, key, verb] = {
    opened: ["change.opened", pull.html_url, "Change opened"] as const,
    reopened: ["change.opened", `${at}:again`, "Change opened again"] as const,
    synchronize: ["change.updated", at, "New commits on"] as const,
    closed:
      pull.merged === true
        ? (["change.merged", at, "Merged"] as const)
        : (["change.closed", at, "Closed"] as const),
  }[action];

  return {
    slug,
    draft: {
      name,
      key,
      title: `${verb}: ${pull.title}`,
      text: cut(pull.body ?? ""),
      url: pull.html_url,
      threadId: null,
      facts: {
        title: pull.title,
        repository: slug,
        branch: pull.head.ref,
        commit: pull.head.sha,
        from: fromOf(pull.author_association),
      },
    },
  };
};

/* ---------- errors in production ---------- */

/** The same error again within this time is one event. */
const SAME_ERROR_MS = 6 * 3_600_000;

const TITLE_KEYS = ["title", "message", "error", "name", "text", "alert_name", "culprit"];
const INNER_KEYS = ["data", "event", "error", "issue", "alert", "payload"];

/** The first text that can name the error, near the top of what the service sent. */
const titleIn = (value: Schema.Json, depth: number): string | null => {
  if (!Schema.is(Schema.Record(Schema.String, Schema.Json))(value)) return null;

  for (const key of TITLE_KEYS) {
    const found = value[key];

    if (Schema.is(Schema.String)(found) && found.trim() !== "") return found.trim();
  }

  if (depth === 0) return null;

  for (const key of INNER_KEYS) {
    const inner = value[key];
    const found = inner === undefined ? null : titleIn(inner, depth - 1);

    if (found !== null) return found;
  }

  return null;
};

/** An error report that a service posted: JSON of any form, or plain text. */
export const ofError = (body: string, source: string, now: number): EventDraft => {
  const json = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))(body);
  const found = Option.isSome(json) ? titleIn(json.value, 3) : null;
  const line = (found ?? body.trim().split("\n")[0] ?? "").slice(0, 200) || "Error";
  // Numbers and ids differ between two reports of one error.
  const kind = line.toLowerCase().replace(/[0-9a-f-]*\d[0-9a-f-]*/g, "#");

  return {
    name: "production.error",
    key: `${source}:${kind}:${Math.floor(now / SAME_ERROR_MS)}`,
    title: `Error in production: ${line}`,
    text: cut(Option.isSome(json) ? JSON.stringify(json.value, null, 2) : body),
    url: null,
    threadId: null,
    facts: { title: line, source },
  };
};
