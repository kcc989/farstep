import {
  cleanGoal,
  type Goal,
  GoalAction,
  type GoalCriterion,
  type GoalDraft,
  goalProblem,
  goalStatus,
  type GoalWork,
  phaseLabel,
} from "@farstep/contract/Goal";
import { GoalId, ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ActOnGoal, GetGoal, SaveGoal } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner, workingDots } from "../ui/Icons.ts";
import { duration, field, money } from "../ui/View.ts";

const HOUR_MS = 3_600_000;

/** What the person types: the criteria one on each line, and the limits as text. */
const Form = Schema.Struct({
  outcome: Schema.String,
  criteria: Schema.String,
  costUsd: Schema.String,
  hours: Schema.String,
  threads: Schema.String,
});

type Form = typeof Form.Type;

const Message = UiSchema.TaggedEnum({
  /** `at` names the state of the goal that the press was for. */
  Toggled: { at: Schema.String },
  ClickedEdit: {},
  ClosedForm: {},
  ChangedField: {
    field: Schema.Literals(["outcome", "criteria", "costUsd", "hours", "threads"]),
    value: Schema.String,
  },
  ClickedSave: { start: Schema.Boolean },
  ClickedStart: {},
  Acted: { action: GoalAction },
  AskedStop: {},
  Saved: { ok: Schema.Boolean },
  ClickedThread: { threadId: Schema.String },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/** Opened: the person picked a thread; the page shows it beside the chat. */
const Events = UiSchema.TaggedEnum({ Opened: { threadId: Schema.String } });

const result = Command.match({
  onSuccess: () => Message.Saved({ ok: true }),
  onFailure: () => Message.Saved({ ok: false }),
});

const formOf = (goal: Goal): Form => ({
  outcome: goal.outcome,
  criteria: goal.criteria.map((item) => item.text).join("\n"),
  costUsd: String(goal.limits.costUsd),
  hours: String(goal.limits.hours),
  threads: String(goal.limits.threads),
});

const draftOf = (form: Form): GoalDraft =>
  cleanGoal({
    outcome: form.outcome,
    criteria: form.criteria.split("\n"),
    limits: {
      costUsd: Number(form.costUsd),
      hours: Number(form.hours),
      threads: Number(form.threads),
    },
  });

const stateKey = (goal: Goal) => `${goal.id}:${goal.state}`;

/** It opens by itself when the person has to decide. A press turns that around. */
const isOpen = (goal: Goal, toggled: string | null) =>
  (goal.state === "proposed" || goal.state === "paused") !== (toggled === stateKey(goal));

const atLimit = (goal: Goal) =>
  goal.spentUsd >= goal.limits.costUsd || goal.workedMs >= goal.limits.hours * HOUR_MS;

const hours = (count: number) => `${count} ${count === 1 ? "hour" : "hours"}`;

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** A plain press opens the thread beside the chat, where there is room; else the link works. */
const opens = (threadId: string) => (press: Html.PointerPayload) =>
  press.meta ||
  press.ctrl ||
  press.shift ||
  press.alt ||
  !globalThis.matchMedia("(min-width: 1100px) and (hover: hover)").matches
    ? undefined
    : Message.ClickedThread({ threadId });

const headGlyph = (h: H, goal: Goal) => {
  if (goal.state === "done") return icon(h, "check", 14, 2.2);

  if (goal.state === "stopped") return h.span.class("glyph-idle");

  const asks =
    goal.state !== "active" ||
    (!goal.work.some((item) => item.phase === "running") &&
      goal.work.some((item) => item.phase === "waiting" || item.phase === "review"));

  return asks ? h.span.class("dot-signal") : workingDots(h);
};

const markOf = (h: H, item: GoalCriterion) => {
  switch (item.result) {
    case "open":
      return null;
    case "passed":
      return icon(h, "check", 13, 2.4);
    case "failed":
      return icon(h, "close", 13, 2.2);
    case "blocked":
      return icon(h, "failed", 13, 2.2);
  }
};

const resultLabel: Record<GoalCriterion["result"], string> = {
  open: "Not checked yet",
  passed: "Met",
  failed: "Not met",
  blocked: "Could not be checked",
};

const criterionRow = (h: H, item: GoalCriterion) =>
  h.li
    .key(item.id)
    .class("goal-criterion", `goal-${item.result}`)
    .children(
      h.span
        .class("goal-mark")
        .attr("role", "img")
        .attr("aria-label", resultLabel[item.result])
        .attr("title", resultLabel[item.result])
        .children(markOf(h, item)),
      h.span
        .class("goal-criterion-text")
        .children(
          item.text,
          item.evidence === "" ? null : h.span.class("goal-evidence").children(item.evidence),
        ),
    );

const workGlyph = (h: H, { phase }: GoalWork) => {
  switch (phase) {
    case "running":
      return spinner(h, 13);
    case "done":
      return icon(h, "check", 13, 2.2);
    case "waiting":
    case "review":
      return h.span.class("dot-signal");
    case "stuck":
    case "ready":
    case "blocked":
      return h.span.class("glyph-idle");
  }
};

const workRow = (h: H, projectId: string, item: GoalWork) => {
  const parts = [
    h.span.class("glyph goal-work-glyph").children(workGlyph(h, item)),
    h.span
      .class("goal-work-title")
      .children(h.span.class("issue-number").children(`#${item.number}`), item.title),
    h.span
      .class("goal-work-phase", (item.phase === "waiting" || item.phase === "review") && "signal")
      .children(phaseLabel(item)),
  ];

  return h.li.key(item.issueId).children(
    item.threadId === null
      ? h.span.class("goal-work").children(parts)
      : h.a
          .class("goal-work goal-work-link")
          .attr(
            "href",
            AppRoute.Thread.href({
              params: { projectId: ProjectId.make(projectId), threadId: item.threadId },
            }),
          )
          .on("click", opens(item.threadId), { preventDefault: true })
          .children(parts),
  );
};

const button = (h: H, label: string, press: Msg, kind: "primary" | "plain" | "quiet") =>
  h.button
    .key(label)
    .class(
      "button button-small",
      kind === "primary" && "button-primary",
      kind === "quiet" && "button-quiet",
    )
    .attr("type", "button")
    .disabled(h.isRunning(SaveGoal) || h.isRunning(ActOnGoal))
    .on("click", press)
    .children(label);

const act = (action: GoalAction) => Message.Acted({ action });

const buttons = (h: H, goal: Goal, stopping: boolean) => {
  const stop = stopping
    ? button(h, "Stop for good", act("stop"), "plain")
    : button(h, "Stop", Message.AskedStop(), "quiet");

  const asksAgain =
    goal.merges === true ? button(h, "Ask before merges", act("ask"), "quiet") : null;

  switch (goal.state) {
    case "proposed":
      return [
        button(h, "Start", Message.ClickedStart(), "primary"),
        button(h, "Edit", Message.ClickedEdit(), "plain"),
        button(h, "Decline", act("dismiss"), "quiet"),
      ];
    case "active":
      return [
        button(h, "Pause", act("pause"), "plain"),
        button(h, "Edit", Message.ClickedEdit(), "quiet"),
        asksAgain,
        stop,
      ];
    case "paused":
      return [
        atLimit(goal)
          ? button(h, "Raise the limits", Message.ClickedEdit(), "primary")
          : button(h, "Resume", act("resume"), "primary"),
        atLimit(goal) ? null : button(h, "Edit", Message.ClickedEdit(), "plain"),
        button(h, "Mark as met", act("finish"), "quiet"),
        asksAgain,
        stop,
      ];
    case "done":
    case "stopped":
      return [button(h, "Close", act("dismiss"), "plain")];
  }
};

const usage = (goal: Goal) => {
  const { limits } = goal;

  return goal.state === "proposed"
    ? `Uses up to ${money(limits.costUsd)} and ${hours(limits.hours)} of work, with ${threads(limits.threads)} at once.`
    : `${money(goal.spentUsd)} of ${money(limits.costUsd)} · ${duration(goal.workedMs)} of ${hours(limits.hours)} · up to ${threads(limits.threads)} at once`;
};

/** What a person allowed on the card of one of its merges. */
const MERGES =
  "Finished changes of this goal merge without asking you while it is active. Files that always ask still ask.";

const details = (h: H, projectId: string, goal: Goal, stopping: boolean, notice: string | null) =>
  h.div
    .class("goal-body")
    .children(
      goal.reason === null ? null : h.p.class("goal-reason").children(goal.reason),
      h.p.class("goal-outcome").children(goal.outcome),
      h.div.class("goal-label").children("Done when"),
      h.ul.class("goal-list").children(goal.criteria.map((item) => criterionRow(h, item))),
      goal.work.length === 0 ? null : h.div.class("goal-label").children("Issues"),
      goal.work.length === 0
        ? null
        : h.ul.class("goal-list").children(goal.work.map((item) => workRow(h, projectId, item))),
      h.p.class("goal-usage").children(usage(goal)),
      goal.merges === true && (goal.state === "active" || goal.state === "paused")
        ? h.p.class("goal-usage").children(MERGES)
        : null,
      notice === null ? null : h.p.class("save-notice").children(notice),
      h.div.class("button-row").children(buttons(h, goal, stopping)),
    );

/** The card stands in the message form. Its fields belong to no form, so Enter sends nothing. */
const NO_FORM = "goal-form";

const limitField = (
  h: H,
  label: string,
  name: "costUsd" | "hours" | "threads",
  value: string,
  step: string,
) =>
  field(
    h,
    label,
    h.input
      .attr("type", "number")
      .attr("form", NO_FORM)
      .attr("min", step)
      .attr("step", step)
      .attr("aria-label", label)
      .value(value)
      .on("input", (event) => Message.ChangedField({ field: name, value: event.value })),
  );

const editor = (h: H, goal: Goal, form: Form, notice: string | null) =>
  h.div.class("goal-body goal-form").children(
    field(
      h,
      "Goal",
      h.textarea
        .attr("rows", "2")
        .attr("form", NO_FORM)
        .attr("aria-label", "Goal")
        .value(form.outcome)
        .on("input", ({ value }) => Message.ChangedField({ field: "outcome", value })),
    ),
    field(
      h,
      "Done when",
      h.textarea
        .attr("rows", "5")
        .attr("form", NO_FORM)
        .attr("aria-label", "Done when")
        .value(form.criteria)
        .on("input", ({ value }) => Message.ChangedField({ field: "criteria", value })),
      "One on each line. A separate agent checks every one.",
    ),
    h.div
      .class("goal-limits")
      .children(
        limitField(h, "Most to spend ($)", "costUsd", form.costUsd, "1"),
        limitField(h, "Hours of work", "hours", form.hours, "0.5"),
        limitField(h, "Threads at once", "threads", form.threads, "1"),
      ),
    notice === null ? null : h.p.class("save-notice").children(notice),
    h.div
      .class("button-row")
      .children(
        goal.state === "active"
          ? null
          : button(
              h,
              goal.state === "paused" ? "Save and resume" : "Save and start",
              Message.ClickedSave({ start: true }),
              "primary",
            ),
        button(
          h,
          "Save",
          Message.ClickedSave({ start: false }),
          goal.state === "active" ? "primary" : "plain",
        ),
        button(h, "Cancel", Message.ClosedForm(), "quiet"),
      ),
  );

/**
 * The project's goal, over the message box of its chat: what must be true, what runs, what
 * waits, what it used, and the controls that only a person has.
 */
export const GoalCard = Html.component({
  name: "GoalCard",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    /** The state of the goal in which the person opened or closed the card. */
    toggled: Schema.NullOr(Schema.String),
    form: Schema.NullOr(Form),
    /** The person pressed Stop once: the next press stops it. */
    stopping: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    goal: {
      query: GetGoal,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ toggled: null, form: null, stopping: false, notice: null }),
    update: {
      Toggled: ($, { at }) =>
        $.evolve({
          toggled: $.model.toggled === at ? null : at,
          form: null,
          stopping: false,
          notice: null,
        }),
      ClickedEdit: ($) => {
        const goal = AsyncResult.getOrElse($.queries.goal, () => null);

        return goal === null
          ? $.model
          : $.evolve({ form: formOf(goal), stopping: false, notice: null });
      },
      ClosedForm: ($) => $.evolve({ form: null, notice: null }),
      ChangedField: ($, { field: name, value }) =>
        $.evolve({ form: (form) => (form === null ? null : { ...form, [name]: value }) }),
      ClickedSave: ($, { start }) => {
        const goal = AsyncResult.getOrElse($.queries.goal, () => null);
        const form = $.model.form;

        if (goal === null || form === null) return $.model;

        const draft = draftOf(form);
        const problem = goalProblem(draft);

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          SaveGoal.make({
            projectId: ProjectId.make($.props.projectId),
            goalId: GoalId.make(goal.id),
            ...draft,
            start,
          }).pipe(result),
        );
      },
      ClickedStart: ($) => {
        const goal = AsyncResult.getOrElse($.queries.goal, () => null);

        return goal === null
          ? $.model
          : $.evolve({ notice: null }).run(
              SaveGoal.make({
                projectId: ProjectId.make($.props.projectId),
                goalId: GoalId.make(goal.id),
                outcome: goal.outcome,
                criteria: goal.criteria.map((item) => item.text),
                limits: goal.limits,
                start: true,
              }).pipe(result),
            );
      },
      AskedStop: ($) => $.evolve({ stopping: true }),
      Acted: ($, { action }) => {
        const goal = AsyncResult.getOrElse($.queries.goal, () => null);

        return goal === null
          ? $.model
          : $.evolve({ notice: null, stopping: false }).run(
              ActOnGoal.make({
                projectId: ProjectId.make($.props.projectId),
                goalId: GoalId.make(goal.id),
                action,
              }).pipe(result),
            );
      },
      Saved: ($, { ok }) =>
        ok
          ? $.evolve({ form: null, notice: null })
          : $.evolve({ notice: "Could not save. Try again." }),
      ClickedThread: ($, { threadId }) => $.emit(Events.Opened({ threadId })),
    },
    view: (h, model) => {
      const goal = AsyncResult.getOrElse(h.queries.goal, () => null);

      if (goal === null) return h.div.class("goal-none").attr("hidden", "");

      const open = isOpen(goal, model.toggled);
      const met = goal.criteria.filter((item) => item.result === "passed").length;

      return h.section
        .class("goal", open && "goal-open")
        .attr("aria-label", "Goal")
        .children(
          h.button
            .class("goal-head")
            .attr("type", "button")
            .attr("aria-expanded", open ? "true" : "false")
            .on("click", Message.Toggled({ at: stateKey(goal) }))
            .children(
              h.span.class("glyph goal-glyph").children(headGlyph(h, goal)),
              h.span
                .class("goal-title")
                .children(
                  h.span
                    .class("goal-name")
                    .children(goal.state === "proposed" ? "Proposed goal" : "Goal"),
                  open ? null : goal.outcome,
                ),
              h.span
                .class("goal-meta")
                .children(
                  goal.state === "proposed"
                    ? null
                    : `${goalStatus(goal)} · ${met}/${goal.criteria.length} met`,
                ),
              icon(h, "chevronUp", 14, 2),
            ),
          !open
            ? null
            : model.form === null
              ? details(h, h.props.projectId, goal, model.stopping, model.notice)
              : editor(h, goal, model.form, model.notice),
        );
    },
  })
  .pipe(Component.provide([GetGoal.layer, SaveGoal.layer, ActOnGoal.layer]));
