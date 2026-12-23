import {
  type Automation,
  type AutomationDraft,
  type AutomationList,
  automationProblem,
  type AutomationRun,
  DEFAULT_MAX_PER_DAY,
  describeTrigger,
  type EventKind,
  type ProjectEvent,
  type Routine,
  Target,
  TARGET_LABEL,
  Trigger,
} from "@farstep/contract/Automation";
import { AutomationId, ProjectId } from "@farstep/contract/Ids";
import { cronFor, nextRuns, Repeat, repeatOf, WEEKDAYS } from "@farstep/contract/Schedule";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteAutomation,
  GetErrorAddress,
  ListAutomationRuns,
  ListAutomations,
  ListProjectEvents,
  ListRoutines,
  RunAutomation,
  SaveAutomation,
  SetAutomationEnabled,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { toggle } from "../ui/Settings.ts";
import { ago, field } from "../ui/View.ts";

/** The choice of the Starts menu that is not an event. */
const SCHEDULE = "schedule";

const FormField = Schema.Literals([
  "title",
  "prompt",
  "starts",
  "time",
  "custom",
  "timeZone",
  "maxPerDay",
]);

const Message = UiSchema.TaggedEnum({
  ClickedNew: {},
  TurnedOn: { routine: Schema.String },
  ClickedCustomize: { routine: Schema.String },
  ClickedEdit: { id: Schema.String },
  ClosedForm: {},
  ChangedField: { field: FormField, value: Schema.String },
  ChangedFilter: { fact: Schema.String, value: Schema.String },
  PickedRepeat: { value: Schema.String },
  PickedWeekday: { value: Schema.String },
  PickedTarget: { value: Schema.String },
  Submitted: {},
  ToggledOpen: { id: Schema.String },
  ToggledEvents: {},
  ClickedSwitch: { id: Schema.String, enabled: Schema.Boolean },
  ClickedRun: { id: Schema.String },
  ClickedDelete: { id: Schema.String },
  Saved: { problem: Schema.NullOr(Schema.String), closeForm: Schema.Boolean },
  ClickedAddress: { reset: Schema.Boolean },
  GotAddress: { url: Schema.NullOr(Schema.String) },
  ClickedCopy: {},
  Copied: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Form = Schema.Struct({
  /** null: a new automation. */
  id: Schema.NullOr(Schema.String),
  /** The routine that a new one starts from. */
  routine: Schema.optional(Schema.String),
  title: Schema.String,
  prompt: Schema.String,
  /** SCHEDULE, or the name of an event. */
  starts: Schema.String,
  /** What each fact must be like; empty: anything. */
  filters: Schema.Record(Schema.String, Schema.String),
  target: Target,
  maxPerDay: Schema.String,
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
  starts: "issue.opened",
  filters: {},
  target: "thread",
  maxPerDay: String(DEFAULT_MAX_PER_DAY),
  repeat: "weekdays",
  time: "09:00",
  weekday: 1,
  custom: "0 9 * * 1-5",
  timeZone: localZone(),
});

const formOf = (id: string | null, draft: AutomationDraft): Form => {
  const base: Form = {
    ...emptyForm(),
    id,
    title: draft.title,
    prompt: draft.prompt,
    target: draft.target,
    maxPerDay: String(draft.maxPerDay),
  };

  return Trigger.match(draft.on, {
    Schedule: ({ cron, timeZone }): Form => {
      const { repeat, time, weekday } = repeatOf(cron);

      return {
        ...base,
        starts: SCHEDULE,
        repeat,
        time,
        weekday,
        custom: cron,
        // A routine runs in the reader's own time.
        timeZone: id === null ? localZone() : timeZone,
      };
    },
    Event: ({ event, where }): Form => ({
      ...base,
      starts: event,
      filters: Object.fromEntries(where.map((filter) => [filter.fact, filter.like])),
    }),
  });
};

/** A routine as it is turned on in one press: in the reader's own time. */
const ownTime = (draft: AutomationDraft): AutomationDraft => ({
  ...draft,
  on: Trigger.match(draft.on, {
    Schedule: ({ cron }) => Trigger.cases.Schedule.make({ cron, timeZone: localZone() }),
    Event: () => draft.on,
  }),
});

const cronOfForm = (form: Form) => cronFor(form.repeat, form.time, form.weekday, form.custom);

const draftOf = (form: Form): AutomationDraft => ({
  title: form.title,
  prompt: form.prompt,
  on:
    form.starts === SCHEDULE
      ? Trigger.cases.Schedule.make({ cron: cronOfForm(form), timeZone: form.timeZone.trim() })
      : Trigger.cases.Event.make({
          event: form.starts,
          where: Object.entries(form.filters).flatMap(([fact, like]) =>
            like.trim() === "" ? [] : [{ fact, like: like.trim() }],
          ),
        }),
  target: form.target,
  maxPerDay: Number(form.maxPerDay),
});

const repeatLabels: Record<Repeat, string> = {
  hourly: "Every hour",
  daily: "Every day",
  weekdays: "Every weekday",
  weekly: "Every week",
  custom: "Custom cron",
};

/** "Mon, Dec 21, 9:00 AM" in the automation's own time zone. */
const when = (at: number, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(at);

const CopyText = Command.make(
  "farstep/CopyErrorAddress",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const saved = (closeForm: boolean) =>
  Command.match({
    onSuccess: () => Message.Saved({ problem: null, closeForm }),
    onFailure: () => Message.Saved({ problem: "Could not save", closeForm }),
  });

const EMPTY: AutomationList = { automations: [], events: [], ideas: [] };

const outcomeWords: Record<AutomationRun["outcome"], string> = {
  started: "Started",
  skipped: "Skipped",
  failed: "Failed",
};

const runRow = (h: H, projectId: string, run: AutomationRun, now: number) =>
  h.li
    .key(run.id)
    .class("auto-run", run.outcome)
    .children(
      h.span.class("auto-run-outcome").children(outcomeWords[run.outcome]),
      h.span
        .class("auto-run-cause")
        .children(
          run.threadId === null
            ? run.cause
            : h.a
                .attr(
                  "href",
                  AppRoute.Thread.href({ params: { projectId, threadId: run.threadId } }),
                )
                .children(run.cause),
          run.reason === null ? null : h.span.class("auto-run-reason").children(run.reason),
        ),
      h.span.class("auto-run-at").children(`${ago(run.at, now)} ago`),
    );

const byWords: Record<Automation["by"], string | null> = {
  person: null,
  agent: "Made by an agent",
  farstep: "Comes with Farstep",
};

const details = (
  h: H,
  projectId: string,
  automation: Automation,
  runs: ReadonlyArray<AutomationRun> | null,
  now: number,
) =>
  h.div.class("auto-details").children(
    h.p.class("auto-prompt").children(automation.prompt),
    h.div
      .class("auto-runs-title")
      .children(
        runs === null
          ? "Loading runs"
          : runs.length === 0
            ? "It has not run yet."
            : `Last ${runs.length === 1 ? "run" : `${runs.length} runs`}`,
      ),
    runs === null || runs.length === 0
      ? null
      : h.ul.class("auto-runs").children(runs.map((run) => runRow(h, projectId, run, now))),
    h.div.class("button-row").children(
      h.button
        .class("button")
        .disabled(h.isRunning(RunAutomation))
        .on("click", Message.ClickedRun({ id: automation.id }))
        .children("Run now"),
      h.button
        .class("button button-quiet")
        .on("click", Message.ClickedEdit({ id: automation.id }))
        .children("Edit"),
      h.button
        .class("button button-quiet")
        .on("click", Message.ClickedDelete({ id: automation.id }))
        .children("Delete"),
      h.span
        .class("auto-by")
        .children(
          [
            byWords[automation.by],
            Trigger.guards.Event(automation.on)
              ? `At most ${automation.maxPerDay} runs in 24 hours`
              : null,
          ]
            .filter((part) => part !== null)
            .join(" · "),
        ),
    ),
  );

/** The next time of a schedule; null for an event, which has none. */
const nextOf = (automation: Automation, now: number) =>
  Trigger.match(automation.on, {
    Schedule: ({ cron, timeZone }) => {
      const [next] = nextRuns(cron, timeZone, now, 1);

      return next === undefined ? "No next run" : `Next ${when(next, timeZone)}`;
    },
    Event: () => null,
  });

const row = (
  h: H,
  projectId: string,
  automation: Automation,
  open: boolean,
  runs: ReadonlyArray<AutomationRun> | null,
  now: number,
) => {
  const last =
    automation.lastRunAt === null
      ? "Not run yet"
      : automation.lastError === null
        ? `Last run ${ago(automation.lastRunAt, now)} ago`
        : `Last run failed ${ago(automation.lastRunAt, now)} ago`;

  const next = automation.enabled ? nextOf(automation, now) : null;

  return h.div
    .key(automation.id)
    .class("auto-item", !automation.enabled && "off")
    .children(
      h.div.class("auto-row").children(
        h.button
          .class("auto-open")
          .attr("type", "button")
          .attr("aria-expanded", open ? "true" : "false")
          .on("click", Message.ToggledOpen({ id: automation.id }))
          .children(
            h.span
              .class("schedule-tile")
              .attr("aria-hidden", "true")
              .children(icon(h, Trigger.guards.Schedule(automation.on) ? "clock" : "bolt", 16)),
            h.span
              .class("auto-name")
              .children(
                h.span.class("auto-title").children(automation.title),
                h.span
                  .class("auto-when")
                  .children(
                    `${describeTrigger(automation.on)} · ${TARGET_LABEL[automation.target]}`,
                  ),
              ),
            h.span
              .class("auto-status")
              .children(
                next === null ? null : h.span.children(next),
                h.span.class("auto-last", automation.lastError !== null && "failed").children(last),
              ),
          ),
        toggle(
          h,
          automation.title,
          automation.enabled,
          Message.ClickedSwitch({ id: automation.id, enabled: !automation.enabled }),
        ),
      ),
      open ? details(h, projectId, automation, runs, now) : null,
    );
};

const factHints = new Map([
  ["title", "*crash*"],
  ["branch", "main"],
  ["repository", "owner/name"],
  ["outcome", "failed"],
  ["trigger", "merge"],
  ["from", "team or outside"],
  ["reviewer", "Security"],
  ["source", "sentry"],
  ["reason", "*limit*"],
]);

const filterFields = (h: H, draft: Form, kind: EventKind) =>
  h.div.class("auto-filters").children(
    kind.facts.map((fact) =>
      field(
        h,
        `Only when ${fact} is`,
        h.input
          .attr("placeholder", `Any, or ${factHints.get(fact) ?? "a text"}`)
          .value(draft.filters[fact] ?? "")
          .on("input", ({ value }) => Message.ChangedFilter({ fact, value })),
      ),
    ),
  );

const errorAddress = (h: H, address: string | null) =>
  h.div.class("auto-address").children(
    h.p.children(
      "Let your error tracker, your alerts or your app send errors to this address, as a POST with JSON or text. The address is a secret.",
    ),
    address === null
      ? h.button
          .class("button")
          .attr("type", "button")
          .disabled(h.isRunning(GetErrorAddress))
          .on("click", Message.ClickedAddress({ reset: false }))
          .children("Show the address")
      : h.div.class("auto-address-row").children(
          h.input
            .class("mono")
            .attr("readonly", "true")
            .attr("aria-label", "Address")
            .value(address),
          h.button
            .class("button")
            .attr("type", "button")
            .on("click", Message.ClickedCopy())
            .children("Copy"),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .on("click", Message.ClickedAddress({ reset: true }))
            .children("Make a new one"),
        ),
  );

const scheduleFields = (h: H, draft: Form) => [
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
];

const form = (
  h: H,
  draft: Form,
  { events }: AutomationList,
  notice: string | null,
  address: string | null,
  now: number,
) => {
  const isSchedule = draft.starts === SCHEDULE;
  const kind = events.find((item) => item.name === draft.starts);
  const zone = draft.timeZone.trim();
  const words = draftOf(draft);

  // What is empty yet is said on Create, not while the form is filled in.
  const problem = automationProblem({ ...words, title: "x", prompt: "x" }, now);
  const upcoming = isSchedule && problem === null ? nextRuns(cronOfForm(draft), zone, now, 3) : [];

  return h.form
    .class("schedule-form")
    .on("submit", Message.Submitted(), { preventDefault: true })
    .children(
      field(
        h,
        "Title",
        h.input
          .attr("placeholder", "Reproduce new bugs")
          .value(draft.title)
          .on("input", ({ value }) => Message.ChangedField({ field: "title", value })),
      ),
      field(
        h,
        "Starts when",
        h.select
          .attr("aria-label", "Starts when")
          .on("change", ({ value }) => Message.ChangedField({ field: "starts", value }))
          .children(
            h.option
              .attr("value", SCHEDULE)
              .selected(isSchedule)
              .children("It is time (a schedule)"),
            events.map((item) =>
              h.option
                .key(item.name)
                .attr("value", item.name)
                .selected(item.name === draft.starts)
                .children(item.label),
            ),
          ),
      ),
      isSchedule ? scheduleFields(h, draft) : null,
      kind === undefined ? null : filterFields(h, draft, kind),
      kind?.facts.includes("from") === true
        ? h.p
            .class("field-hint")
            .children(
              "Work from people outside the repository's team starts nothing, unless you fill in from.",
            )
        : null,
      draft.starts === "production.error" ? errorAddress(h, address) : null,
      field(
        h,
        "Prompt",
        h.textarea
          .attr("rows", "4")
          .attr("placeholder", "What the agent should do each time")
          .value(draft.prompt)
          .on("input", ({ value }) => Message.ChangedField({ field: "prompt", value })),
        isSchedule ? undefined : "The agent also gets the details of the event.",
      ),
      h.div.class("field-pair").children(
        field(
          h,
          "Then",
          h.select
            .attr("aria-label", "Then")
            .on("change", ({ value }) => Message.PickedTarget({ value }))
            .children(
              Target.literals
                .filter((target) => target !== "same" || !isSchedule)
                .map((target) =>
                  h.option
                    .key(target)
                    .attr("value", target)
                    .selected(target === draft.target)
                    .children(TARGET_LABEL[target]),
                ),
            ),
        ),
        isSchedule
          ? null
          : field(
              h,
              "Runs in 24 hours, at most",
              h.input
                .attr("type", "number")
                .attr("min", "1")
                .value(draft.maxPerDay)
                .on("input", ({ value }) => Message.ChangedField({ field: "maxPerDay", value })),
            ),
      ),
      problem !== null
        ? h.p.class("schedule-preview failed").children(problem)
        : isSchedule
          ? h.p
              .class("schedule-preview")
              .children(`Next runs: ${upcoming.map((at) => when(at, zone)).join(" · ")}`)
          : null,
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
          .disabled(problem !== null || h.isRunning(SaveAutomation))
          .children(draft.id === null ? "Create automation" : "Save automation"),
      ),
    );
};

const routineRow = (h: H, { id, about, draft, needsSetup }: Routine) => {
  const set = Message.ClickedCustomize({ routine: id });
  const saving = h.isRunning(SaveAutomation);

  return h.div
    .key(id)
    .class("auto-routine")
    .children(
      h.span
        .class("schedule-tile")
        .attr("aria-hidden", "true")
        .children(icon(h, Trigger.guards.Schedule(draft.on) ? "clock" : "bolt", 16)),
      h.span
        .class("auto-name")
        .children(
          h.span.class("auto-title").children(draft.title),
          h.span.class("auto-about").children(about),
          h.span.class("auto-when").children(describeTrigger(ownTime(draft).on)),
        ),
      h.span.class("auto-routine-buttons").children(
        needsSetup
          ? null
          : h.button
              .class("button button-small button-quiet")
              .attr("type", "button")
              .attr("aria-label", `Customize ${draft.title}`)
              .on("click", set)
              .children("Customize"),
        h.button
          .class("button button-small")
          .attr("type", "button")
          .attr("aria-label", `${needsSetup ? "Set up" : "Turn on"} ${draft.title}`)
          .disabled(saving)
          .on("click", needsSetup ? set : Message.TurnedOn({ routine: id }))
          .children(needsSetup ? "Set up" : "Turn on"),
      ),
    );
};

/** Ready-made automations that fit the project's code. */
const routineList = (h: H, routines: ReadonlyArray<Routine>) =>
  routines.length === 0
    ? null
    : h.div
        .class("auto-routines")
        .children(
          h.h2.class("setting-title").children("Ready-made routines"),
          h.p
            .class("setting-sub")
            .children(
              "Upkeep that fits this project's code. Nothing runs until you turn it on. What an agent changes follows this project's merge rule.",
            ),
          h.div.class("schedule-list").children(routines.map((routine) => routineRow(h, routine))),
        );

const eventLog = (
  h: H,
  projectId: string,
  events: ReadonlyArray<ProjectEvent>,
  open: boolean,
  now: number,
) =>
  h.div.class("auto-log").children(
    h.button
      .class("auto-log-head")
      .attr("type", "button")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", Message.ToggledEvents())
      .children(icon(h, "chevronRight", 14), "What happened lately"),
    !open
      ? null
      : events.length === 0
        ? h.p.class("field-hint").children("Nothing yet.")
        : h.ul.class("auto-runs").children(
            events.slice(0, 50).map((event) =>
              h.li
                .key(event.id)
                .class("auto-run event")
                .children(
                  h.span.class("auto-run-cause").children(
                    event.threadId === null
                      ? event.title
                      : h.a
                          .attr(
                            "href",
                            AppRoute.Thread.href({
                              params: { projectId, threadId: event.threadId },
                            }),
                          )
                          .children(event.title),
                  ),
                  h.span.class("auto-run-at").children(`${ago(event.at, now)} ago`),
                ),
            ),
          ),
  );

const routineIn = (
  routines: AsyncResult.AsyncResult<ReadonlyArray<Routine>, unknown>,
  id: string,
) => AsyncResult.getOrElse(routines, () => []).find((item) => item.id === id);

export const AutomationsPage = Html.component({
  name: "AutomationsPage",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({
    /** null: closed. */
    form: Schema.NullOr(Form),
    notice: Schema.NullOr(Schema.String),
    /** The automation whose runs are shown. */
    shown: Schema.NullOr(Schema.String),
    events: Schema.Boolean,
    address: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    list: {
      query: ListAutomations,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    runs: {
      query: ListAutomationRuns,
      args: ({ props, model }) =>
        model.shown === null
          ? undefined
          : {
              projectId: ProjectId.make(props.projectId),
              automationId: AutomationId.make(model.shown),
            },
    },
    routines: {
      query: ListRoutines,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    events: {
      query: ListProjectEvents,
      args: ({ props, model }) =>
        model.events ? { projectId: ProjectId.make(props.projectId) } : undefined,
    },
  },
})
  .make({
    init: () => ({ form: null, notice: null, shown: null, events: false, address: null }),
    update: {
      ClickedNew: ($) => $.evolve({ form: emptyForm(), notice: null }),
      ClickedCustomize: ($, { routine }) => {
        const found = routineIn($.queries.routines, routine);

        return found === undefined
          ? $
          : $.evolve({ form: { ...formOf(null, found.draft), routine }, notice: null });
      },
      TurnedOn: ($, { routine }) => {
        const found = routineIn($.queries.routines, routine);

        return found === undefined
          ? $
          : $.evolve({ notice: null }).run(
              SaveAutomation.make({
                projectId: ProjectId.make($.props.projectId),
                automationId: null,
                draft: ownTime(found.draft),
                routine,
              }).pipe(saved(false)),
            );
      },
      ClickedEdit: ($, { id }) => {
        const found = AsyncResult.getOrElse($.queries.list, () => EMPTY).automations.find(
          (item) => item.id === id,
        );

        return found === undefined ? $ : $.evolve({ form: formOf(id, found), notice: null });
      },
      ClosedForm: ($) => $.evolve({ form: null, notice: null }),
      ChangedField: ($, { field: name, value }) =>
        $.evolve({
          form: (draft) =>
            draft === null
              ? null
              : name === "starts"
                ? {
                    ...draft,
                    starts: value,
                    // The facts of another event are other ones.
                    filters: {},
                    target: value === SCHEDULE && draft.target === "same" ? "thread" : draft.target,
                  }
                : { ...draft, [name]: value },
        }),
      ChangedFilter: ($, { fact, value }) =>
        $.evolve({
          form: (draft) =>
            draft === null ? null : { ...draft, filters: { ...draft.filters, [fact]: value } },
        }),
      PickedRepeat: ($, { value }) =>
        Option.match(Schema.decodeUnknownOption(Repeat)(value), {
          onNone: () => $,
          onSome: (repeat) =>
            $.evolve({
              form: (draft) =>
                draft === null
                  ? null
                  : {
                      ...draft,
                      repeat,
                      custom: repeat === "custom" ? cronOfForm(draft) : draft.custom,
                    },
            }),
        }),
      PickedWeekday: ($, { value }) =>
        $.evolve({
          form: (draft) => (draft === null ? null : { ...draft, weekday: Number(value) }),
        }),
      PickedTarget: ($, { value }) =>
        Option.match(Schema.decodeUnknownOption(Target)(value), {
          onNone: () => $,
          onSome: (target) =>
            $.evolve({ form: (draft) => (draft === null ? null : { ...draft, target }) }),
        }),
      Submitted: ($) => {
        const { form: current } = $.model;

        if (current === null) return $;

        const draft = draftOf(current);
        const problem = automationProblem(draft, Date.now());

        if (problem !== null) return $.evolve({ notice: problem });

        return $.evolve({ notice: null }).run(
          SaveAutomation.make({
            projectId: ProjectId.make($.props.projectId),
            automationId: current.id === null ? null : AutomationId.make(current.id),
            draft,
            routine: current.id === null ? current.routine : undefined,
          }).pipe(saved(true)),
        );
      },
      ToggledOpen: ($, { id }) => $.evolve({ shown: (shown) => (shown === id ? null : id) }),
      ToggledEvents: ($) => $.evolve({ events: (open) => !open }),
      ClickedSwitch: ($, { id, enabled }) =>
        $.run(
          SetAutomationEnabled.make({
            projectId: ProjectId.make($.props.projectId),
            automationId: AutomationId.make(id),
            enabled,
          }).pipe(saved(false)),
        ),
      ClickedRun: ($, { id }) =>
        $.run(
          RunAutomation.make({
            projectId: ProjectId.make($.props.projectId),
            automationId: AutomationId.make(id),
          }).pipe(saved(false)),
        ),
      ClickedDelete: ($, { id }) =>
        $.evolve({ shown: null }).run(
          DeleteAutomation.make({
            projectId: ProjectId.make($.props.projectId),
            automationId: AutomationId.make(id),
          }).pipe(saved(false)),
        ),
      Saved: ($, { problem, closeForm }) =>
        problem === null && closeForm
          ? $.evolve({ form: null, notice: null })
          : $.evolve({ notice: problem }),
      ClickedAddress: ($, { reset }) =>
        $.run(
          GetErrorAddress.make({ projectId: ProjectId.make($.props.projectId), reset }).pipe(
            Command.match({
              onSuccess: ({ url }) => Message.GotAddress({ url }),
              onFailure: () => Message.GotAddress({ url: null }),
            }),
          ),
        ),
      GotAddress: ($, { url }) =>
        $.evolve({ address: url, notice: url === null ? "Could not get the address" : null }),
      ClickedCopy: ($) =>
        $.model.address === null
          ? $
          : $.run(
              CopyText.make({ text: $.model.address }).pipe(Command.map(() => Message.Copied())),
            ),
      Copied: ($) => $.evolve({ notice: "Copied" }),
    },
    view: (h, model) => {
      const now = Date.now();
      const { projectId } = h.props;
      const list = AsyncResult.getOrElse(h.queries.list, () => EMPTY);
      const runs = AsyncResult.getOrElse(h.queries.runs, () => null);
      const events = AsyncResult.getOrElse(h.queries.events, () => []);

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Automations"),
                h.p
                  .class("page-sub")
                  .children(
                    "Work that agents start by themselves, at a time or when something happens in this project.",
                  ),
              ),
            model.form !== null
              ? null
              : h.button
                  .class("button button-primary")
                  .on("click", Message.ClickedNew())
                  .children("New automation"),
          ),
        model.form === null ? null : form(h, model.form, list, model.notice, model.address, now),
        model.form === null && model.notice !== null
          ? h.p.class("save-notice").children(model.notice)
          : null,
        list.automations.length === 0
          ? model.form !== null
            ? null
            : h.div
                .class("empty")
                .children(
                  h.h2.children("No automations yet"),
                  h.p.children(
                    "Let an agent reproduce each new bug, look into errors from production, or update the dependencies every week.",
                  ),
                )
          : h.div
              .class("schedule-list")
              .children(
                list.automations.map((automation) =>
                  row(h, projectId, automation, automation.id === model.shown, runs, now),
                ),
              ),
        model.form === null
          ? routineList(
              h,
              AsyncResult.getOrElse(h.queries.routines, () => []),
            )
          : null,
        eventLog(h, projectId, events, model.events, now),
      );
    },
  })
  .pipe(
    Component.provide([
      ListAutomations.layer,
      ListRoutines.layer,
      ListAutomationRuns.layer,
      ListProjectEvents.layer,
      SaveAutomation.layer,
      SetAutomationEnabled.layer,
      DeleteAutomation.layer,
      RunAutomation.layer,
      GetErrorAddress.layer,
    ]),
  );
