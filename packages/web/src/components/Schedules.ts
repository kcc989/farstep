import { ProjectId, ScheduledTaskId } from "@farstep/contract/Ids";
import {
  cronFor,
  describeCron,
  nextRuns,
  Repeat,
  repeatOf,
  type ScheduledTask,
  scheduleProblem,
  WEEKDAYS,
} from "@farstep/contract/Schedule";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteScheduledTask,
  ListScheduledTasks,
  PauseScheduledTask,
  RunScheduledTask,
  SaveScheduledTask,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { ago, field } from "../ui/View.ts";

const FormField = Schema.Literals(["title", "prompt", "time", "custom", "timeZone"]);

const Message = UiSchema.TaggedEnum({
  ClickedNew: {},
  ClickedEdit: { id: Schema.String },
  ClosedForm: {},
  ChangedField: { field: FormField, value: Schema.String },
  PickedRepeat: { value: Schema.String },
  PickedWeekday: { value: Schema.String },
  Submitted: {},
  ClickedPause: { id: Schema.String, paused: Schema.Boolean },
  ClickedRun: { id: Schema.String },
  ClickedDelete: { id: Schema.String },
  Saved: { ok: Schema.Boolean, closeForm: Schema.Boolean },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Form = Schema.Struct({
  /** null: a new task. */
  id: Schema.NullOr(Schema.String),
  title: Schema.String,
  prompt: Schema.String,
  repeat: Repeat,
  time: Schema.String,
  weekday: Schema.Number,
  custom: Schema.String,
  timeZone: Schema.String,
});

type Form = typeof Form.Type;

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const emptyForm = (): Form => ({
  id: null,
  title: "",
  prompt: "",
  repeat: "weekdays",
  time: "09:00",
  weekday: 1,
  custom: "0 9 * * 1-5",
  timeZone: localZone(),
});

const formOf = (task: ScheduledTask): Form => {
  const choice = repeatOf(task.cron);

  return {
    id: task.id,
    title: task.title,
    prompt: task.prompt,
    repeat: choice.repeat,
    time: choice.time,
    weekday: choice.weekday,
    custom: task.cron,
    timeZone: task.timeZone,
  };
};

const cronOfForm = (form: Form) => cronFor(form.repeat, form.time, form.weekday, form.custom);

const repeatLabels: Record<Repeat, string> = {
  hourly: "Every hour",
  daily: "Every day",
  weekdays: "Every weekday",
  weekly: "Every week",
  custom: "Custom cron",
};

/** "Mon, Dec 21, 9:00 AM" in the task's own time zone. */
const when = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at);

const result = (closeForm: boolean) =>
  Command.match({
    onSuccess: () => Message.Saved({ ok: true, closeForm }),
    onFailure: () => Message.Saved({ ok: false, closeForm }),
  });

const row = (h: H, projectId: string, task: ScheduledTask, now: number) => {
  const [next] = nextRuns(task.cron, task.timeZone, now, 1);

  const last =
    task.lastRunAt === null
      ? "Not run yet"
      : task.lastError === null
        ? `Last run ${ago(task.lastRunAt, now)} ago`
        : `Last run failed ${ago(task.lastRunAt, now)} ago`;

  return h.div
    .key(task.id)
    .class("schedule-row", task.paused && "paused")
    .children(
      h.span
        .class("schedule-tile")
        .attr("aria-hidden", "true")
        .children(icon(h, "clock", 16)),
      h.div
        .class("schedule-name")
        .children(
          h.div.class("schedule-title").children(task.title),
          h.div
            .class("schedule-when")
            .children(`${describeCron(task.cron)} · ${task.timeZone.replaceAll("_", " ")}`),
        ),
      h.div.class("schedule-status").children(
        h.div.children(
          task.paused ? "Paused" : next === undefined ? "No next run" : when(next, task.timeZone),
        ),
        task.lastThreadId === null
          ? h.div.class("schedule-last", task.lastError !== null && "failed").children(last)
          : h.a
              .class("schedule-last")
              .attr(
                "href",
                AppRoute.Thread.href({ params: { projectId, threadId: task.lastThreadId } }),
              )
              .children(last),
      ),
      h.div.class("button-row").children(
        h.button
          .class("button")
          .disabled(h.isRunning(RunScheduledTask))
          .on("click", Message.ClickedRun({ id: task.id }))
          .children("Run now"),
        h.button
          .class("button")
          .on("click", Message.ClickedPause({ id: task.id, paused: !task.paused }))
          .children(task.paused ? "Resume" : "Pause"),
        h.button
          .class("button button-quiet")
          .on("click", Message.ClickedEdit({ id: task.id }))
          .children("Edit"),
        h.button
          .class("button button-quiet")
          .on("click", Message.ClickedDelete({ id: task.id }))
          .children("Delete"),
      ),
    );
};

const form = (h: H, draft: Form, notice: string | null, now: number) => {
  const cron = cronOfForm(draft);
  const problem = scheduleProblem(cron, draft.timeZone.trim(), now);
  const upcoming = problem === null ? nextRuns(cron, draft.timeZone.trim(), now, 3) : [];

  return h.form
    .class("schedule-form")
    .on("submit", Message.Submitted(), { preventDefault: true })
    .children(
      field(
        h,
        "Title",
        h.input
          .attr("placeholder", "Triage new issues")
          .value(draft.title)
          .on("input", ({ value }) => Message.ChangedField({ field: "title", value })),
      ),
      field(
        h,
        "Prompt",
        h.textarea
          .attr("rows", "4")
          .attr("placeholder", "What the thread should do on each run")
          .value(draft.prompt)
          .on("input", ({ value }) => Message.ChangedField({ field: "prompt", value })),
        "Each run starts a new thread in this project with this prompt.",
      ),
      h.div.class("field-pair").children(
        field(
          h,
          "Repeat",
          h.select
            .attr("aria-label", "Repeat")
            .on("change", ({ value }) => Message.PickedRepeat({ value }))
            .children(
              Repeat.literals.map((repeat) =>
                h.option
                  .key(repeat)
                  .attr("value", repeat)
                  .selected(repeat === draft.repeat)
                  .children(repeatLabels[repeat]),
              ),
            ),
        ),
        draft.repeat === "custom"
          ? field(
              h,
              "Cron",
              h.input
                .class("mono")
                .attr("placeholder", "0 9 * * 1-5")
                .value(draft.custom)
                .on("input", ({ value }) => Message.ChangedField({ field: "custom", value })),
              "Minute, hour, day, month, weekday.",
            )
          : field(
              h,
              draft.repeat === "hourly" ? "Minute past the hour" : "Time",
              h.input
                .attr("type", "time")
                .value(draft.time)
                .on("input", ({ value }) => Message.ChangedField({ field: "time", value })),
            ),
      ),
      h.div.class("field-pair").children(
        draft.repeat === "weekly"
          ? field(
              h,
              "Day",
              h.select
                .attr("aria-label", "Day")
                .on("change", ({ value }) => Message.PickedWeekday({ value }))
                .children(
                  WEEKDAYS.map((name, index) =>
                    h.option
                      .key(name)
                      .attr("value", String(index))
                      .selected(index === draft.weekday)
                      .children(name),
                  ),
                ),
            )
          : null,
        field(
          h,
          "Time zone",
          h.input
            .class("mono")
            .attr("placeholder", "Europe/London")
            .value(draft.timeZone)
            .on("input", ({ value }) => Message.ChangedField({ field: "timeZone", value })),
        ),
      ),
      h.p
        .class("schedule-preview", problem !== null && "failed")
        .children(
          problem ?? `Next runs: ${upcoming.map((at) => when(at, draft.timeZone)).join(" · ")}`,
        ),
      h.div.class("button-row end").children(
        notice === null ? null : h.span.class("save-notice").children(notice),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClosedForm())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(problem !== null || h.isRunning(SaveScheduledTask))
          .children(draft.id === null ? "Create task" : "Save task"),
      ),
    );
};

export const SchedulesPage = Html.component({
  name: "SchedulesPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    open: Schema.Boolean,
    form: Form,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    tasks: {
      query: ListScheduledTasks,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ open: false, form: emptyForm(), notice: null }),
    update: {
      ClickedNew: ($) => $.evolve({ open: true, form: emptyForm(), notice: null }),
      ClickedEdit: ($, { id }) => {
        const tasks = AsyncResult.getOrElse(
          $.queries.tasks,
          (): ReadonlyArray<ScheduledTask> => [],
        );

        const task = tasks.find((item) => item.id === id);

        return task === undefined ? $ : $.evolve({ open: true, form: formOf(task), notice: null });
      },
      ClosedForm: ($) => $.evolve({ open: false, notice: null }),
      ChangedField: ($, { field: name, value }) =>
        $.evolve({ form: (draft) => ({ ...draft, [name]: value }) }),
      PickedRepeat: ($, { value }) =>
        Option.match(Schema.decodeUnknownOption(Repeat)(value), {
          onNone: () => $,
          onSome: (repeat) =>
            $.evolve({
              form: (draft) => ({
                ...draft,
                repeat,
                custom: repeat === "custom" ? cronOfForm(draft) : draft.custom,
              }),
            }),
        }),
      PickedWeekday: ($, { value }) =>
        $.evolve({ form: (draft) => ({ ...draft, weekday: Number(value) }) }),
      Submitted: ($) => {
        const draft = $.model.form;

        if (draft.title.trim() === "" || draft.prompt.trim() === "")
          return $.evolve({ notice: "Give the task a title and a prompt." });

        return $.evolve({ notice: null }).run(
          SaveScheduledTask.make({
            projectId: ProjectId.make($.props.projectId),
            taskId: draft.id === null ? null : ScheduledTaskId.make(draft.id),
            title: draft.title,
            prompt: draft.prompt,
            cron: cronOfForm(draft),
            timeZone: draft.timeZone,
          }).pipe(result(true)),
        );
      },
      ClickedPause: ($, { id, paused }) =>
        $.run(
          PauseScheduledTask.make({
            projectId: ProjectId.make($.props.projectId),
            taskId: ScheduledTaskId.make(id),
            paused,
          }).pipe(result(false)),
        ),
      ClickedRun: ($, { id }) =>
        $.run(
          RunScheduledTask.make({
            projectId: ProjectId.make($.props.projectId),
            taskId: ScheduledTaskId.make(id),
          }).pipe(result(false)),
        ),
      ClickedDelete: ($, { id }) =>
        $.run(
          DeleteScheduledTask.make({
            projectId: ProjectId.make($.props.projectId),
            taskId: ScheduledTaskId.make(id),
          }).pipe(result(false)),
        ),
      Saved: ($, { ok, closeForm }) =>
        ok
          ? closeForm
            ? $.evolve({ open: false, form: emptyForm(), notice: null })
            : $.evolve({ notice: null })
          : $.evolve({ notice: "Could not save" }),
    },
    view: (h, model) => {
      const now = Date.now();

      const tasks = AsyncResult.match(h.queries.tasks, {
        onInitial: (): ReadonlyArray<ScheduledTask> => [],
        onFailure: (): ReadonlyArray<ScheduledTask> => [],
        onSuccess: ({ value }) => value,
      });

      return h.section
        .class("page settings-page")
        .children(
          h.div
            .class("page-head")
            .children(
              h.div
                .class("page-head-text")
                .children(
                  h.h1.class("page-title").children("Scheduled tasks"),
                  h.p
                    .class("page-sub")
                    .children("Prompts that start a thread in this project on a schedule."),
                ),
              model.open
                ? null
                : h.button
                    .class("button button-primary")
                    .on("click", Message.ClickedNew())
                    .children("New task"),
            ),
          model.open ? form(h, model.form, model.notice, now) : null,
          !model.open && model.notice !== null
            ? h.p.class("save-notice").children(model.notice)
            : null,
          tasks.length === 0
            ? model.open
              ? null
              : h.div
                  .class("empty")
                  .children(
                    h.h2.children("No scheduled tasks yet"),
                    h.p.children(
                      "Run a prompt every morning, every weekday or once a week, such as a dependency update or an issue triage.",
                    ),
                  )
            : h.div
                .class("schedule-list")
                .children(tasks.map((task) => row(h, h.props.projectId, task, now))),
        );
    },
  })
  .pipe(
    Component.provide([
      ListScheduledTasks.layer,
      SaveScheduledTask.layer,
      PauseScheduledTask.layer,
      DeleteScheduledTask.layer,
      RunScheduledTask.layer,
    ]),
  );
