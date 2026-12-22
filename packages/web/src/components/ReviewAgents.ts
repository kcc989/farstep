import {
  Credential,
  EMPTY_MODEL_SETTINGS,
  ModelSettings,
  pickerModels,
} from "@farstep/contract/Credential";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  type Finding,
  findingComments,
  isRunning,
  MAX_REVIEW_ROUNDS,
  openFindings,
  openHigh,
  type Review,
  REVIEW_FILE,
  ReviewAgent,
  reviewAgentProblem,
  reviewLabel,
  type Severity,
} from "@farstep/contract/ReviewAgent";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteReviewAgent,
  GetModelSettings,
  GetProject,
  ListCredentials,
  ListTeamCredentials,
  ListReviewAgents,
  ListReviews,
  SaveReviewAgent,
  SendReview,
  SetFinding,
  StartReview,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { field, modelName, providerName } from "../ui/View.ts";

/**
 * Review agents in the app. `ReviewFindings` is the part of a change's card that shows
 * what they found; `ReviewAgentsPage` is the project's list of agents in its settings.
 */

/* ---------- What they found, on a change's card ---------- */

const Message = UiSchema.TaggedEnum({
  ClickedFinding: { key: Schema.String },
  ToggledClosed: {},
  ClickedReview: {},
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

const reviewBlock = (
  h: H,
  projectId: string,
  review: Review,
  model: { readonly expanded: string | null; readonly showClosed: boolean },
  now: number,
) => {
  const running = isRunning(review, now);
  const open = openFindings(review);
  const closed = review.findings.filter((finding) => finding.status !== "open");
  const shown = model.showClosed ? [...open, ...closed] : open;

  const glyph = running
    ? spinner(h, 13)
    : icon(h, review.state === "done" && open.length === 0 ? "check" : "forward", 13, 2);

  return h.div
    .key(review.id)
    .class("review-agent")
    .children(
      h.div.class("review-agent-head").children(
        glyph,
        // A skipped change never had a reviewer to look at.
        review.state === "skipped"
          ? h.span.children(review.agentName)
          : h.a
              .attr(
                "href",
                AppRoute.Thread.href({ params: { projectId, threadId: review.reviewerId } }),
              )
              .attr("title", "See what the reviewer read and wrote")
              .children(review.agentName),
        h.span.class("spacer"),
        h.span.class("review-agent-state").children(reviewLabel(review, now)),
      ),
      review.state === "failed" && review.problem !== null
        ? h.p.class("review-agent-note").children(review.problem)
        : null,
      review.state === "done" && open.length === 0 && review.summary !== ""
        ? h.p.class("review-agent-note").children(review.summary)
        : null,
      shown.length === 0
        ? null
        : h.ul
            .class("findings")
            .children(
              shown.map((finding) =>
                findingRow(h, review, finding, model.expanded === `${review.id}/${finding.id}`),
              ),
            ),
    );
};

export const ReviewFindings = Html.component({
  name: "ReviewFindings",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The change is open: it can be reviewed, and the owner can merge it. */
    open: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The open row, as `<review>/<finding>`. */
    expanded: Schema.NullOr(Schema.String),
    showClosed: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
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
    init: () => ({ expanded: null, showClosed: false, notice: null }),
    update: {
      ClickedFinding: ($, { key }) =>
        $.evolve({ expanded: $.model.expanded === key ? null : key, notice: null }),
      ToggledClosed: ($) => $.evolve({ showClosed: !$.model.showClosed }),
      ClickedReview: ($) =>
        $.evolve({ notice: null }).run(
          StartReview.make({ threadId: ThreadId.make($.props.threadId), agentId: null }).pipe(
            finished("The review did not start. Try again."),
          ),
        ),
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

        return finding === undefined
          ? $.model
          : $.evolve({ expanded: null, notice: null }).run(
              SendReview.make({
                threadId: ThreadId.make($.props.threadId),
                requestId: crypto.randomUUID(),
                comments: findingComments([finding]),
                note: "",
              }).pipe(finished("The finding was not sent. Try again.")),
            );
      },
      Finished: ($, { notice }) => $.evolve({ notice }),
    },
    view: (h, model) => {
      const now = Date.now();
      const reviews = AsyncResult.getOrElse(h.queries.reviews, (): ReadonlyArray<Review> => []);

      if (reviews.length === 0 && !h.props.open) return h.div.class("review-agents-none");

      const busy = reviews.some((review) => isRunning(review, now));
      const high = reviews.flatMap(openHigh).length;

      const closed = reviews
        .flatMap((review) => review.findings)
        .filter((finding) => finding.status !== "open").length;

      return h.div.class("review-agents").children(
        reviews.map((review) => reviewBlock(h, h.props.projectId, review, model, now)),
        h.props.open && high > 0
          ? h.p
              .class("review-agent-note")
              .children("Your agent cannot merge while a high finding is open. You still can.")
          : null,
        model.notice === null
          ? null
          : h.p.class("review-agent-note danger").attr("role", "alert").children(model.notice),
        h.div.class("review-agents-foot").children(
          h.props.open && !busy
            ? h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .attr("title", "Review the newest commit now")
                .disabled(h.isRunning(StartReview))
                .on("click", Message.ClickedReview())
                .children(reviews.length === 0 ? "Run a review" : "Review again")
            : null,
          closed === 0
            ? null
            : h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .attr("aria-expanded", model.showClosed ? "true" : "false")
                .on("click", Message.ToggledClosed())
                .children(model.showClosed ? "Hide closed" : `Show ${closed} closed`),
        ),
      );
    },
  })
  .pipe(
    Component.provide([ListReviews.layer, StartReview.layer, SetFinding.layer, SendReview.layer]),
  );

/* ---------- The agents, in the project's settings ---------- */

const Field = Schema.Literals(["name", "instructions", "paths"]);

const PageMessage = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { id: Schema.String },
  ClosedForm: {},
  Changed: { field: Field, value: Schema.String },
  /** `value` is "credentialId|model", or empty for the threads' model. */
  PickedModel: { value: Schema.String },
  ToggledFix: {},
  ToggledOn: { id: Schema.String },
  Submitted: {},
  ClickedDelete: { id: Schema.String },
  Saved: { ok: Schema.Boolean },
});

type PageMsg = typeof PageMessage.Type;

type PageH = Html.H<PageMsg>;

const Form = Schema.Struct({ agent: ReviewAgent, paths: Schema.String, isNew: Schema.Boolean });

type Form = typeof Form.Type;

const pathsOf = (text: string) =>
  text
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item !== "");

const saved = Command.match({
  onSuccess: () => PageMessage.Saved({ ok: true }),
  onFailure: () => PageMessage.Saved({ ok: false }),
});

const switchOf = (h: PageH, on: boolean, label: string, message: PageMsg) =>
  h.button
    .class("switch", on && "on")
    .attr("type", "button")
    .attr("role", "switch")
    .attr("aria-checked", on ? "true" : "false")
    .attr("aria-label", label)
    .on("click", message)
    .children(h.span.class("switch-knob"));

const agentForm = (
  h: PageH,
  form: Form,
  notice: string | null,
  credentials: ReadonlyArray<Credential>,
  modelSettings: ModelSettings,
) => {
  const { agent } = form;

  return h.form
    .key("form")
    .class("review-agent-form")
    .on("submit", PageMessage.Submitted(), { preventDefault: true })
    .children(
      field(
        h,
        "Name",
        h.input
          .attr("placeholder", "Such as Accessibility")
          .attr("aria-label", "Name of the review agent")
          .value(agent.name)
          .on("input", ({ value }) => PageMessage.Changed({ field: "name", value })),
      ),
      field(
        h,
        "What to look for",
        h.textarea
          .attr("rows", "6")
          .attr("placeholder", "The faults it must find, and what it must leave alone.")
          .attr("aria-label", "What to look for")
          .value(agent.instructions)
          .on("input", ({ value }) => PageMessage.Changed({ field: "instructions", value })),
      ),
      field(
        h,
        "Only changes with these files (optional)",
        h.input
          .class("mono")
          .attr("placeholder", "packages/web/**, *.css")
          .attr("aria-label", "Only changes with these files")
          .value(form.paths)
          .on("input", ({ value }) => PageMessage.Changed({ field: "paths", value })),
      ),
      field(
        h,
        "Model",
        h.select
          .attr("aria-label", "Model")
          .on("change", ({ value }) => PageMessage.PickedModel({ value }))
          .children(
            h.option
              .attr("value", "")
              .selected(agent.model === null)
              .children("The model of the project's threads"),
            credentials.map((item) => {
              const offered = pickerModels(modelSettings, item.provider);

              const models =
                agent.model === null ||
                item.id !== agent.model.credentialId ||
                offered.includes(agent.model.model)
                  ? offered
                  : [agent.model.model, ...offered];

              return h.optgroup
                .key(item.id)
                .attr("label", item.label || providerName[item.provider])
                .children(
                  models.map((name) =>
                    h.option
                      .key(name)
                      .attr("value", `${item.id}|${name}`)
                      .selected(item.id === agent.model?.credentialId && name === agent.model.model)
                      .children(modelName(name)),
                  ),
                );
            }),
          ),
      ),
      h.div
        .class("review-agent-fix")
        .children(
          h.div.children(
            h.span.class("setting-title").children("Fix high findings"),
            h.p
              .class("setting-sub")
              .children(
                `Sends open high findings to the thread's agent, then reviews the fix. At most ${MAX_REVIEW_ROUNDS} rounds.`,
              ),
          ),
          switchOf(h, agent.fix, "Fix high findings", PageMessage.ToggledFix()),
        ),
      h.div.class("button-row end").children(
        notice === null ? null : h.span.class("save-notice").children(notice),
        form.isNew
          ? null
          : h.button
              .class("button button-quiet")
              .attr("type", "button")
              .on("click", PageMessage.ClickedDelete({ id: agent.id }))
              .children("Delete"),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", PageMessage.ClosedForm())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(h.isRunning(SaveReviewAgent))
          .children(form.isNew ? "Add agent" : "Save"),
      ),
    );
};

export const ReviewAgentsPage = Html.component({
  name: "ReviewAgentsPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    form: Schema.NullOr(Form),
    notice: Schema.NullOr(Schema.String),
  }),
  message: PageMessage,
  queries: {
    agents: {
      query: ListReviewAgents,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
    teamCredentials: {
      query: ListTeamCredentials,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.project, () => null)?.sharing === undefined ? undefined : {},
    },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
  },
})
  .make({
    init: () => ({ form: null, notice: null }),
    update: {
      ClickedNew: ($) =>
        $.evolve({
          notice: null,
          form: {
            isNew: true,
            paths: "",
            agent: {
              id: `agent-${crypto.randomUUID().slice(0, 8)}`,
              name: "",
              instructions: "",
              enabled: true,
              fix: true,
              paths: [],
              model: null,
            },
          },
        }),
      ClickedEdit: ($, { id }) => {
        const agent = AsyncResult.getOrElse(
          $.queries.agents,
          (): ReadonlyArray<ReviewAgent> => [],
        ).find((item) => item.id === id);

        return agent === undefined
          ? $.model
          : $.evolve({
              notice: null,
              form: { isNew: false, paths: agent.paths.join(", "), agent },
            });
      },
      ClosedForm: ($) => $.evolve({ form: null, notice: null }),
      Changed: ($, { field: name, value }) =>
        $.evolve({
          form: (form) =>
            form === null
              ? null
              : name === "paths"
                ? { ...form, paths: value }
                : { ...form, agent: { ...form.agent, [name]: value } },
        }),
      PickedModel: ($, { value }) => {
        const at = value.indexOf("|");

        const model =
          at < 1
            ? null
            : { credentialId: CredentialId.make(value.slice(0, at)), model: value.slice(at + 1) };

        return $.evolve({
          form: (form) => (form === null ? null : { ...form, agent: { ...form.agent, model } }),
        });
      },
      ToggledFix: ($) =>
        $.evolve({
          form: (form) =>
            form === null ? null : { ...form, agent: { ...form.agent, fix: !form.agent.fix } },
        }),
      ToggledOn: ($, { id }) => {
        const agent = AsyncResult.getOrElse(
          $.queries.agents,
          (): ReadonlyArray<ReviewAgent> => [],
        ).find((item) => item.id === id);

        return agent === undefined
          ? $.model
          : $.evolve({ notice: null }).run(
              SaveReviewAgent.make({
                projectId: ProjectId.make($.props.projectId),
                agent: { ...agent, enabled: !agent.enabled },
              }).pipe(saved),
            );
      },
      Submitted: ($) => {
        const form = $.model.form;

        if (form === null) return $.model;

        const problem = reviewAgentProblem(form.agent);

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          SaveReviewAgent.make({
            projectId: ProjectId.make($.props.projectId),
            agent: { ...form.agent, paths: pathsOf(form.paths) },
          }).pipe(saved),
        );
      },
      ClickedDelete: ($, { id }) =>
        $.evolve({ notice: null }).run(
          DeleteReviewAgent.make({
            projectId: ProjectId.make($.props.projectId),
            agentId: id,
          }).pipe(saved),
        ),
      Saved: ($, { ok }) =>
        ok
          ? $.evolve({ form: null, notice: null })
          : $.evolve({ notice: "Could not save. Try again." }),
    },
    view: (h, model) => {
      const agents = AsyncResult.getOrElse(h.queries.agents, (): ReadonlyArray<ReviewAgent> => []);

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Review agents"),
                h.p
                  .class("page-sub")
                  .children(
                    `Agents that read each new commit of a thread's change and report what is wrong. They cannot change code. Put rules for all of them in ${REVIEW_FILE} on the default branch.`,
                  ),
              ),
            h.div
              .class("button-row")
              .children(
                model.form === null
                  ? h.button
                      .class("button")
                      .on("click", PageMessage.ClickedNew())
                      .children("Add agent")
                  : null,
              ),
          ),
        model.form === null && model.notice !== null
          ? h.p.class("save-notice").attr("role", "alert").children(model.notice)
          : null,
        model.form === null
          ? AsyncResult.isInitial(h.queries.agents)
            ? h.p.class("muted").children("Loading")
            : h.div.class("set-list").children(
                agents.length === 0
                  ? h.p.class("setting-sub").children("No review agents.")
                  : agents.map((agent) =>
                      h.div
                        .key(agent.id)
                        .class("set-row review-agent-row")
                        .children(
                          h.span.class("set-row-icon").children(icon(h, "search", 16)),
                          h.div
                            .class("review-agent-row-text")
                            .children(
                              h.span.class("set-row-name").children(agent.name),
                              h.span
                                .class("review-agent-row-sub")
                                .children(
                                  agent.enabled
                                    ? agent.paths.length === 0
                                      ? "Reviews every change"
                                      : `Reviews changes in ${agent.paths.join(", ")}`
                                    : "Off",
                                ),
                            ),
                          h.button
                            .class("button button-quiet button-small")
                            .attr("type", "button")
                            .on("click", PageMessage.ClickedEdit({ id: agent.id }))
                            .children("Edit"),
                          switchOf(
                            h,
                            agent.enabled,
                            agent.name,
                            PageMessage.ToggledOn({ id: agent.id }),
                          ),
                        ),
                    ),
              )
          : agentForm(
              h,
              model.form,
              model.notice,
              AsyncResult.getOrElse(
                AsyncResult.getOrElse(h.queries.project, () => null)?.sharing === undefined
                  ? h.queries.credentials
                  : h.queries.teamCredentials,
                (): ReadonlyArray<Credential> => [],
              ),
              AsyncResult.getOrElse(h.queries.modelSettings, () => EMPTY_MODEL_SETTINGS),
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListReviewAgents.layer,
      SaveReviewAgent.layer,
      DeleteReviewAgent.layer,
      GetProject.layer,
      ListCredentials.layer,
      ListTeamCredentials.layer,
      GetModelSettings.layer,
    ]),
  );
