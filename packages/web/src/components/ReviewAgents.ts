import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  ACCEPTANCE_DIR,
  type Finding,
  findingComments,
  isAbout,
  isOldProof,
  isRunning,
  isVerifier,
  openFindings,
  openHigh,
  openProblems,
  type Proof,
  type Review,
  type ReviewRun,
  ReviewAgent,
  reviewLabel,
  runningText,
  runsAbout,
  type Severity,
  VERIFIER,
  worstResult,
} from "@farstep/contract/ReviewAgent";
import { hasOpenChange } from "@farstep/contract/Issue";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ListReviewAgents,
  ListReviews,
  ListThreads,
  SendReview,
  SetFinding,
  StartReview,
  StopThread,
} from "../client/Rpc.ts";
import { SendWithFiles } from "../client/Attachments.ts";
import { AppRoute, runHash } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { messageAttachments } from "./Attachments.ts";
import { ago } from "../ui/View.ts";

/**
 * Review agents in the app. `ReviewFindings` is the part of a change's card that shows
 * what they found; `ReviewChips` says over the message box which ones work now
 * and how the others ended; `ReviewerBar` stands in place of that box in a reviewer's own thread.
 * The project chat changes the agents (`settings_update`), and InForce.ts shows what holds.
 */

/* ---------- What they found, on a change's card ---------- */

const Message = UiSchema.TaggedEnum({
  ClickedReviewer: {
    threadId: Schema.String,
    run: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  },
  ClickedFinding: { key: Schema.String },
  /** Show all of one review, or only its result. */
  ToggledReview: { reviewId: Schema.String },
  ToggledClosed: {},
  ClickedReview: {},
  ClickedVerify: {},
  /** Ask the thread to put a scenario of the verifier into the repository. */
  ClickedKeep: { proofId: Schema.String },
  ClickedDismiss: { reviewId: Schema.String, findingId: Schema.String },
  ClickedReopen: { reviewId: Schema.String, findingId: Schema.String },
  ClickedSend: { reviewId: Schema.String, findingId: Schema.String },
  Finished: { notice: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const SEVERITY: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low" };

/** The mark of a finding's severity: a word, so that it does not depend on color. */
export const severityMark = <M>(h: Html.H<M>, severity: Severity) =>
  h.span.class("finding-severity", `finding-${severity}`).children(SEVERITY[severity]);

const Events = UiSchema.TaggedEnum({
  /** Show this reviewer's thread where the thread of the change is, beside another chat. */
  Opened: {
    threadId: Schema.String,
    /** Of a reviewer: the run to show. */
    run: Schema.NullOr(Schema.Number),
  },
});

const finished = (failure: string) =>
  Command.match({
    onSuccess: () => Message.Finished({ notice: null }),
    onFailure: () => Message.Finished({ notice: failure }),
  });

/** What the owner can do with a finding. A fixed one is history. */
const findingActions = (
  h: H,
  finding: Finding,
  at: { readonly reviewId: string; readonly findingId: string },
) => {
  if (finding.status === "fixed") return null;

  if (finding.status === "dismissed")
    return h.div
      .class("button-row")
      .children(
        h.button
          .class("button button-quiet button-small")
          .attr("type", "button")
          .on("click", Message.ClickedReopen(at))
          .children("Open again"),
      );

  return h.div
    .class("button-row")
    .children(
      h.button
        .class("button button-small")
        .attr("type", "button")
        .attr("title", "Ask the thread's agent to fix this")
        .disabled(h.isRunning(SendReview))
        .on("click", Message.ClickedSend(at))
        .children("Ask for a fix"),
      h.button
        .class("button button-quiet button-small")
        .attr("type", "button")
        .on("click", Message.ClickedDismiss(at))
        .children("Dismiss"),
    );
};

const findingRow = (h: H, review: Review, finding: Finding, expanded: boolean) => {
  const key = `${review.id}/${finding.id}`;
  const at = { reviewId: review.id, findingId: finding.id };

  return h.li
    .key(key)
    .class("finding", finding.status !== "open" && "finding-closed")
    .children(
      h.button
        .class("finding-row")
        .attr("type", "button")
        .attr("aria-expanded", expanded ? "true" : "false")
        .on("click", Message.ClickedFinding({ key }))
        .children(
          severityMark(h, finding.severity),
          h.span.class("finding-text").children(
            h.span.class("finding-title").children(finding.title),
            h.span
              .class("finding-where")
              .attr("title", `${finding.path}:${finding.line}`)
              .children(`${finding.path.split("/").at(-1) ?? finding.path}:${finding.line}`),
          ),
        ),
      expanded
        ? h.div
            .class("finding-detail")
            .children(
              h.p.children(finding.explanation),
              finding.note === null
                ? null
                : h.p
                    .class("muted")
                    .children(
                      `${finding.status === "fixed" ? "Fixed" : "Dismissed"}: ${finding.note}`,
                    ),
              findingActions(h, finding, at),
            )
        : null,
    );
};

/* ---------- What the verifier saw ---------- */

const RESULT: Record<Proof["result"], string> = {
  passed: "Passed",
  failed: "Failed",
  blocked: "Not run",
};

const SOURCE: Record<Proof["source"], string> = {
  project: "Acceptance check",
  change: "Acceptance check, new in this change",
  task: "Written from the task",
};

const proofRow = (
  h: H,
  at: { readonly projectId: string; readonly open: boolean },
  review: Review,
  item: Proof,
  model: { readonly expanded: string | null; readonly kept: ReadonlyArray<string> },
) => {
  const key = `${review.id}/${item.id}`;
  const expanded = model.expanded === key;

  return h.li
    .key(key)
    .class("finding")
    .children(
      h.button
        .class("finding-row")
        .attr("type", "button")
        .attr("aria-expanded", expanded ? "true" : "false")
        .on("click", Message.ClickedFinding({ key }))
        .children(
          h.span.class("finding-severity", `proof-${item.result}`).children(RESULT[item.result]),
          h.span.class("finding-text").children(h.span.class("finding-title").children(item.title)),
        ),
      expanded
        ? h.div.class("finding-detail").children(
            h.p.class("muted").children(item.text),
            h.p.children(item.notes),
            messageAttachments(h, at.projectId, item.shots),
            item.output === "" ? null : h.pre.class("proof-output").children(item.output),
            h.p.class("muted").children(SOURCE[item.source]),
            at.open && item.source === "task" && item.result === "passed"
              ? h.div.class("button-row").children(
                  h.button
                    .class("button button-small")
                    .attr("type", "button")
                    .attr(
                      "title",
                      "Your agent adds it to the repository, so later changes get it too",
                    )
                    .disabled(h.isRunning(SendWithFiles) || model.kept.includes(key))
                    .on("click", Message.ClickedKeep({ proofId: item.id }))
                    .children(model.kept.includes(key) ? "Asked" : "Keep as an acceptance check"),
                )
              : null,
          )
        : null,
    );
};

/** What the thread is asked for "Keep as an acceptance check". */
const keepText = (item: Proof, repository: string) =>
  `Add this scenario to the acceptance checks of the repository ${repository}, in a Markdown file under ${ACCEPTANCE_DIR}, as a "## " heading with the text below it. Put it in the file that fits, or in a new one. Change nothing else.\n\n## ${item.title}\n${item.text}`;

/** Beside another chat, a link opens on its own side; else it works as any other. */
export const staysBeside =
  <M>(beside: boolean, message: M) =>
  (press: Html.PointerPayload) =>
    !beside || press.meta || press.ctrl || press.shift || press.alt ? undefined : message;

/** How many earlier runs a line shows before a press opens it. */
const RUNS_SHOWN = 3;

const RUN_ICON = { passed: "check", failed: "failed", partial: "info" } as const;

/**
 * Runs that ended, one line for each: the commit, how it ended and when it started. A press shows
 * the run in the reviewer's chat.
 */
export const runRows = <M>(
  h: Html.H<M>,
  runs: ReadonlyArray<ReviewRun>,
  now: number,
  to: {
    /** The address of the reviewer's thread. */
    readonly href: string;
    /** The run opens on this page, or on this side: `opens` does it. */
    readonly stays: boolean;
    readonly opens: (run: number) => M;
  },
) =>
  h.ul.class("past-runs").children(
    runs.map((run) =>
      h.li.key(`${run.head}-${run.startedAt}`).children(
        h.a
          .attr("href", `${to.href}${runHash(run.startedAt)}`)
          .on("click", staysBeside(to.stays, to.opens(run.startedAt)), { preventDefault: true })
          .class("past-run", run.result === "failed" && "past-run-failed")
          .attr("title", "See what the reviewer did in this run")
          .children(
            icon(h, RUN_ICON[run.result], 13, 2),
            h.span.class("past-run-commit").children(run.head.slice(0, 7)),
            h.span.class("past-run-label").children(run.label),
            h.span.class("spacer"),
            h.span.class("past-run-time").children(`${ago(run.startedAt, now)} ago`),
          ),
      ),
    ),
  );

/** The scenarios that a person must look at come first. */
const PROOF_ORDER: Record<Proof["result"], number> = { failed: 0, blocked: 1, passed: 2 };

const smallButton = (h: H, text: string, title: string, message: Msg) =>
  h.button
    .class("button button-quiet button-small")
    .attr("type", "button")
    .attr("title", title)
    .disabled(h.isRunning(StartReview))
    .on("click", message)
    .children(text);

const reviewButton = (h: H, text: string) =>
  smallButton(h, text, "Review the newest commit now", Message.ClickedReview());

const verifyButton = (h: H, text: string) =>
  smallButton(
    h,
    text,
    "A separate agent runs the newest commit and uses it like a person",
    Message.ClickedVerify(),
  );

/**
 * One review: a line with its result. Folded, it shows only what stops the merge: failed scenarios
 * and open findings of high severity. A press shows all that the agent wrote.
 */
const reviewBlock = (
  h: H,
  at: {
    readonly projectId: string;
    readonly open: boolean;
    readonly head: string | null;
    readonly change: string;
    readonly reviewer: string | null;
    readonly beside: boolean;
    /** The agent of this review is on and nothing runs, so it can start again. */
    readonly again: boolean;
  },
  review: Review,
  model: {
    readonly expanded: string | null;
    readonly unfolded: ReadonlyArray<string>;
    readonly showClosed: boolean;
    readonly kept: ReadonlyArray<string>;
  },
  now: number,
) => {
  const { projectId } = at;
  /** The chat of this reviewer is on show with the card. */
  const here = review.reviewerId === at.reviewer;
  const running = isRunning(review, now);
  const unfolded = model.unfolded.includes(review.id);
  const open = openFindings(review);
  const closed = review.findings.filter((finding) => finding.status !== "open");
  const proof = review.proof ?? [];
  const old = isOldProof(review, at.head);
  const runs = runsAbout(review, at.change, true, now);
  const lost = !running && (review.state === "failed" || review.state === "running");

  const findings = unfolded
    ? [...open, ...(model.showClosed ? closed : [])]
    : open.filter((finding) => finding.severity === "high");

  const scenarios = unfolded
    ? proof.toSorted((a, b) => PROOF_ORDER[a.result] - PROOF_ORDER[b.result])
    : proof.filter((item) => item.result === "failed");

  const good =
    review.state === "done" &&
    !old &&
    open.length === 0 &&
    proof.every((item) => item.result === "passed");

  const glyph = running
    ? spinner(h, 13)
    : icon(h, good ? "check" : openProblems(review) > 0 ? "failed" : "info", 13, 2);

  return h.div
    .key(review.id)
    .class("review-agent", !running && openProblems(review) > 0 && "review-agent-bad")
    .children(
      h.button
        .class("review-agent-head fold-line")
        .attr("type", "button")
        .attr("aria-expanded", unfolded ? "true" : "false")
        .on("click", Message.ToggledReview({ reviewId: review.id }))
        .children(
          glyph,
          h.span.class("fold-name", here && "review-agent-here").children(review.agentName),
          h.span
            .class("past-run-commit")
            .attr("title", "The commit that this run is about")
            .children(review.head.slice(0, 7)),
          h.span.class("spacer"),
          h.span.class("review-agent-state").children(reviewLabel(review, now)),
          icon(h, "chevronRight", 12, 2),
        ),
      old
        ? h.p
            .class("review-agent-note")
            .children(
              running
                ? `Until this run ends, this is the result for the older commit ${(review.proofHead ?? "").slice(0, 7)}.`
                : `This is for the older commit ${(review.proofHead ?? "").slice(0, 7)}. It says nothing about the newest one.`,
            )
        : null,
      review.state === "failed" && review.problem !== null
        ? h.p.class("review-agent-note").children(review.problem)
        : null,
      unfolded && (review.state === "done" || review.state === "skipped") && review.summary !== ""
        ? h.p.class("review-agent-note").children(review.summary)
        : null,
      findings.length === 0
        ? null
        : h.ul
            .class("findings")
            .children(
              findings.map((finding) =>
                findingRow(h, review, finding, model.expanded === `${review.id}/${finding.id}`),
              ),
            ),
      scenarios.length === 0
        ? null
        : h.ul
            .class("findings", old && "proof-old")
            .children(scenarios.map((item) => proofRow(h, at, review, item, model))),
      runs.length === 0
        ? null
        : h.div.class("runs-before").children(
            h.span
              .class("runs-label")
              .children(`${runs.length} earlier ${runs.length === 1 ? "run" : "runs"}`),
            runRows(h, unfolded ? runs : runs.slice(0, RUNS_SHOWN), now, {
              href: AppRoute.Thread.href({ params: { projectId, threadId: review.reviewerId } }),
              stays: at.beside || here,
              opens: (run) => Message.ClickedReviewer({ threadId: review.reviewerId, run }),
            }),
          ),
      unfolded || old || lost
        ? h.div.class("review-agents-foot").children(
            // A skipped change never had a reviewer to look at.
            !unfolded || here || review.state === "skipped"
              ? null
              : h.a
                  .class("button button-quiet button-small")
                  .attr(
                    "href",
                    AppRoute.Thread.href({ params: { projectId, threadId: review.reviewerId } }),
                  )
                  .attr("title", "See what the reviewer read and wrote")
                  .on(
                    "click",
                    staysBeside(
                      at.beside,
                      Message.ClickedReviewer({ threadId: review.reviewerId }),
                    ),
                    { preventDefault: true },
                  )
                  .children("Open its thread"),
            !at.again
              ? null
              : review.agentId === VERIFIER.id
                ? verifyButton(h, "Check again")
                : reviewButton(h, "Review again"),
            !unfolded || closed.length === 0
              ? null
              : h.button
                  .class("button button-quiet button-small")
                  .attr("type", "button")
                  .attr("aria-expanded", model.showClosed ? "true" : "false")
                  .on("click", Message.ToggledClosed())
                  .children(model.showClosed ? "Hide closed" : `Show ${closed.length} closed`),
          )
        : null,
    );
};

export const ReviewFindings = Html.component({
  name: "ReviewFindings",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The change of a thread with several; null: all of the thread's reviews. */
    repository: Schema.NullOr(Schema.String),
    /** The change is open: it can be reviewed, and the owner can merge it. */
    open: Schema.Boolean,
    /** Which change it is, as `changeKey` names it: the reviews of an earlier one are not here. */
    change: Schema.String,
    /** The newest commit of the change; null when it is not known. */
    head: Schema.NullOr(Schema.String),
    /** The reviewer whose thread is on show with this card; null: the thread of the change is. */
    reviewer: Schema.NullOr(Schema.String),
    /** The card is in a thread beside another chat. */
    beside: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The open row, as `<review>/<finding>`. */
    expanded: Schema.NullOr(Schema.String),
    /** The reviews that show all that they have, by id. */
    unfolded: Schema.Array(Schema.String),
    showClosed: Schema.Boolean,
    /** Scenarios that the thread was asked to keep. */
    kept: Schema.Array(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    reviews: {
      query: ListReviews,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
    agents: {
      query: ListReviewAgents,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ expanded: null, unfolded: [], showClosed: false, kept: [], notice: null }),
    update: {
      ClickedReviewer: ($, { threadId, run = null }) => $.emit(Events.Opened({ threadId, run })),
      ClickedFinding: ($, { key }) =>
        $.evolve({ expanded: $.model.expanded === key ? null : key, notice: null }),
      ToggledReview: ($, { reviewId }) =>
        $.evolve({
          unfolded: (all) =>
            all.includes(reviewId) ? all.filter((id) => id !== reviewId) : [...all, reviewId],
          notice: null,
        }),
      ToggledClosed: ($) => $.evolve({ showClosed: !$.model.showClosed }),
      ClickedReview: ($) =>
        $.evolve({ notice: null }).run(
          StartReview.make({ threadId: ThreadId.make($.props.threadId), agentId: null }).pipe(
            finished("The review did not start. Try again."),
          ),
        ),
      ClickedVerify: ($) =>
        $.evolve({ notice: null }).run(
          StartReview.make({
            threadId: ThreadId.make($.props.threadId),
            agentId: VERIFIER.id,
          }).pipe(finished("The verifier did not start. Try again.")),
        ),
      ClickedKeep: ($, { proofId }) => {
        const { repository } = $.props;

        const review = AsyncResult.getOrElse(
          $.queries.reviews,
          (): ReadonlyArray<Review> => [],
        ).find(
          (item) =>
            item.agentId === VERIFIER.id && (repository === null || item.repository === repository),
        );

        const item = review?.proof?.find((entry) => entry.id === proofId);

        return review === undefined || item === undefined
          ? $.model
          : $.evolve({ kept: (kept) => [...kept, `${review.id}/${proofId}`], notice: null }).run(
              SendWithFiles.make({
                projectId: $.props.projectId,
                threadId: ThreadId.make($.props.threadId),
                text: keepText(item, review.repository),
                files: [],
              }).pipe(
                Command.map(({ ok }) =>
                  Message.Finished({ notice: ok ? null : "The message was not sent. Try again." }),
                ),
              ),
            );
      },
      ClickedDismiss: ($, at) =>
        $.evolve({ notice: null }).run(
          SetFinding.make({
            threadId: ThreadId.make($.props.threadId),
            reviewId: at.reviewId,
            findingId: at.findingId,
            status: "dismissed",
          }).pipe(finished("The finding was not dismissed. Try again.")),
        ),
      ClickedReopen: ($, at) =>
        $.evolve({ notice: null }).run(
          SetFinding.make({
            threadId: ThreadId.make($.props.threadId),
            reviewId: at.reviewId,
            findingId: at.findingId,
            status: "open",
          }).pipe(finished("The finding was not opened again. Try again.")),
        ),
      ClickedSend: ($, at) => {
        const review = AsyncResult.getOrElse(
          $.queries.reviews,
          (): ReadonlyArray<Review> => [],
        ).find((item) => item.id === at.reviewId);

        const finding = review?.findings.find((item) => item.id === at.findingId);

        return review === undefined || finding === undefined
          ? $.model
          : $.evolve({ expanded: null, notice: null }).run(
              SendReview.make({
                threadId: ThreadId.make($.props.threadId),
                requestId: crypto.randomUUID(),
                comments: findingComments([finding]),
                repository: review.repository,
                note: "",
              }).pipe(finished("The finding was not sent. Try again.")),
            );
      },
      Finished: ($, { notice }) => $.evolve({ notice }),
    },
    view: (h, model) => {
      const now = Date.now();
      const { repository } = h.props;

      const reviews = AsyncResult.getOrElse(
        h.queries.reviews,
        (): ReadonlyArray<Review> => [],
      ).filter(
        (review) =>
          (repository === null || review.repository === repository) &&
          isAbout(review, h.props.change, true),
      );

      // Only an agent that is on can be asked for a review.
      const on = AsyncResult.getOrElse(
        h.queries.agents,
        (): ReadonlyArray<ReviewAgent> => [],
      ).filter((agent) => h.props.open && agent.enabled);

      if (reviews.length === 0 && on.length === 0) return h.div.class("review-agents-none");

      const busy = reviews.some((review) => isRunning(review, now));
      const high = reviews.flatMap(openHigh).length;
      const failed = reviews.reduce((sum, review) => sum + openProblems(review), 0) - high;

      // An agent that ran has the way to start again on its own line.
      const ran = (agent: ReviewAgent) => reviews.some((review) => review.agentId === agent.id);
      const canReview = !busy && on.some((agent) => !isVerifier(agent) && !ran(agent));
      const canVerify = !busy && on.some((agent) => isVerifier(agent) && !ran(agent));

      return h.div.class("review-agents").children(
        reviews.map((review) =>
          reviewBlock(
            h,
            {
              projectId: h.props.projectId,
              open: h.props.open,
              head: h.props.head,
              change: h.props.change,
              reviewer: h.props.reviewer,
              beside: h.props.beside,
              again: !busy && on.some((agent) => agent.id === review.agentId),
            },
            review,
            model,
            now,
          ),
        ),
        h.props.open && high + failed > 0
          ? h.div
              .class("review-agent")
              .children(
                h.p
                  .class("review-agent-note")
                  .children(
                    `Your agent cannot merge while ${high > 0 ? "a high finding is open" : "a scenario fails"}. You still can.`,
                  ),
              )
          : null,
        model.notice === null
          ? null
          : h.p.class("review-agent-note danger").attr("role", "alert").children(model.notice),
        canReview || canVerify
          ? h.div
              .class("review-agents-foot")
              .children(
                canReview ? reviewButton(h, "Run a review") : null,
                canVerify ? verifyButton(h, "Check that it works") : null,
              )
          : null,
      );
    },
  })
  .pipe(
    Component.provide([
      ListReviews.layer,
      ListReviewAgents.layer,
      StartReview.layer,
      SetFinding.layer,
      SendReview.layer,
      SendWithFiles.layer,
    ]),
  );

/* ---------- The reviews, over the message box ---------- */

const ChipsMessage = UiSchema.TaggedEnum({
  ClickedResult: {},
  ClickedReviewer: { threadId: Schema.String },
});

const ChipsEvents = UiSchema.TaggedEnum({
  Opened: {},
  /** Show this reviewer's thread where the thread of the change is, beside another chat. */
  OpenedReviewer: { threadId: Schema.String },
});

/**
 * One chip for each review that runs: a merge can wait for these. One more chip has the result to
 * know of first. It opens the tab with the change's card.
 */
export const ReviewChips = Html.component({
  name: "ReviewChips",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The newest commit of each change, where it is known. */
    heads: Schema.Record(Schema.String, Schema.String),
    /** The thread is beside another chat. */
    beside: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: ChipsMessage,
  events: ChipsEvents,
  queries: {
    reviews: {
      query: ListReviews,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {
      ClickedResult: ($) => $.emit(ChipsEvents.Opened()),
      ClickedReviewer: ($, { threadId }) => $.emit(ChipsEvents.OpenedReviewer({ threadId })),
    },
    view: (h) => {
      const now = Date.now();
      const { beside, projectId, heads } = h.props;
      const reviews = AsyncResult.getOrElse(h.queries.reviews, (): ReadonlyArray<Review> => []);
      const result = worstResult(reviews, (repository) => heads[repository] ?? null, now);

      return h.div.class("review-chips").children(
        result === null
          ? null
          : h.button
              .key("result")
              .class("pr-chip review-result")
              .attr("type", "button")
              .attr("title", "Show what the reviews found")
              .on("click", ChipsMessage.ClickedResult())
              .children(
                icon(h, result.good ? "ready" : "info", 15, 2),
                h.span.children(result.name),
                h.span.class("pr-chip-status").children(result.label),
                result.more === 0
                  ? null
                  : h.span
                      .class("pr-chip-status review-result-more")
                      .attr("aria-label", `and ${result.more} more`)
                      .children(`+${result.more}`),
              ),
        reviews
          .filter((review) => isRunning(review, now))
          .map((review) =>
            h.div
              .key(review.id)
              .class("review-chip")
              .children(
                h.a
                  .class("review-chip-open")
                  .attr(
                    "href",
                    AppRoute.Thread.href({ params: { projectId, threadId: review.reviewerId } }),
                  )
                  .attr("title", "Watch the review")
                  .on(
                    "click",
                    staysBeside(
                      beside,
                      ChipsMessage.ClickedReviewer({ threadId: review.reviewerId }),
                    ),
                    { preventDefault: true },
                  )
                  .children(spinner(h, 13), h.span.children(runningText(review))),
              ),
          ),
      );
    },
  })
  .pipe(Component.provide([ListReviews.layer]));

/* ---------- The foot of a reviewer's own thread ---------- */

const BarMessage = UiSchema.TaggedEnum({
  ClickedMain: { threadId: ThreadId },
  ClickedStop: {},
  ClickedAgain: { threadId: ThreadId, agentId: Schema.String },
  Finished: { notice: Schema.NullOr(Schema.String) },
});

const barFinished = (failure: string) =>
  Command.match({
    onSuccess: () => BarMessage.Finished({ notice: null }),
    onFailure: () => BarMessage.Finished({ notice: failure }),
  });

/**
 * A reviewer's thread takes no messages (`takesMessages`), so this stands where the message box is
 * in other threads. It leads to the thread whose agent can change the work.
 */
export const ReviewerBar = Html.component({
  name: "ReviewerBar",
  props: Schema.Struct({
    projectId: Schema.String,
    /** The reviewer's own thread. */
    threadId: Schema.String,
    working: Schema.Boolean,
    /** The thread on show is beside another chat. */
    beside: Schema.Boolean,
  }),
  model: Schema.Struct({ notice: Schema.NullOr(Schema.String) }),
  message: BarMessage,
  events: Events,
  queries: {
    reviews: {
      query: ListReviews,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
    agents: {
      query: ListReviewAgents,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ notice: null }),
    update: {
      ClickedMain: ($, { threadId }) => $.emit(Events.Opened({ threadId, run: null })),
      ClickedStop: ($) =>
        $.evolve({ notice: null }).run(
          StopThread.make({ threadId: ThreadId.make($.props.threadId) }).pipe(
            barFinished("It did not stop. Try again."),
          ),
        ),
      ClickedAgain: ($, { threadId, agentId }) =>
        $.evolve({ notice: null }).run(
          StartReview.make({ threadId, agentId }).pipe(barFinished("It did not start. Try again.")),
        ),
      Finished: ($, { notice }) => $.evolve({ notice }),
    },
    view: (h, model) => {
      const { beside, projectId, threadId, working } = h.props;

      // The other reviews of the change come too.
      const review = AsyncResult.getOrElse(h.queries.reviews, (): ReadonlyArray<Review> => []).find(
        (item) => item.reviewerId === threadId,
      );

      const author = AsyncResult.getOrElse(
        h.queries.threads,
        (): ReadonlyArray<ThreadSummary> => [],
      ).find((thread) => thread.id === review?.threadId);

      const on = AsyncResult.getOrElse(h.queries.agents, (): ReadonlyArray<ReviewAgent> => []).some(
        (agent) => agent.id === review?.agentId && agent.enabled,
      );

      const again =
        !working &&
        on &&
        review !== undefined &&
        !isRunning(review, Date.now()) &&
        author !== undefined &&
        hasOpenChange(author);

      return h.div.class("reviewer-bar").children(
        model.notice === null
          ? h.p.class("reviewer-bar-text").children("This thread is read only.")
          : h.p.class("reviewer-bar-text danger").attr("role", "alert").children(model.notice),
        working
          ? h.button
              .key("stop")
              .class("button button-quiet")
              .attr("type", "button")
              .disabled(h.isRunning(StopThread))
              .on("click", BarMessage.ClickedStop())
              .children("Stop")
          : null,
        again
          ? h.button
              .key("again")
              .class("button button-quiet")
              .attr("type", "button")
              .attr("title", "Check the newest commit now")
              .disabled(h.isRunning(StartReview))
              .on(
                "click",
                BarMessage.ClickedAgain({ threadId: review.threadId, agentId: review.agentId }),
              )
              .children("Run again")
          : null,
        review === undefined
          ? null
          : h.a
              .key("main")
              .class("button button-primary button-small")
              .attr(
                "href",
                AppRoute.Thread.href({ params: { projectId, threadId: review.threadId } }),
              )
              .attr("title", author?.title ?? "The thread whose change this checks")
              .on(
                "click",
                staysBeside(beside, BarMessage.ClickedMain({ threadId: review.threadId })),
                { preventDefault: true },
              )
              .children("Message the main thread"),
      );
    },
  })
  .pipe(
    Component.provide([
      ListReviews.layer,
      ListReviewAgents.layer,
      ListThreads.layer,
      StartReview.layer,
      StopThread.layer,
    ]),
  );
