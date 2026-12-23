import {
  type Action,
  type Check,
  type CheckSummary,
  CI_FILE,
  type LifecycleEvent,
  type Pipeline,
  type PipelineStep,
} from "@farstep/contract/Checks";
import { ProjectId } from "@farstep/contract/Ids";
import { repositoryHost } from "@farstep/contract/Project";
import { Invalid } from "@farstep/contract/Errors";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  CancelPipeline,
  GetPipelineLog,
  GetProject,
  ListActions,
  ListPipelines,
  StartPipeline,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName } from "../ui/Icons.ts";
import { duration } from "../ui/View.ts";

/**
 * Checks and deploys of a repository. `checksBlock` draws the
 * checks of one commit (for a change request); `ChecksPage` lists a
 * repository's pipelines with their steps and logs.
 */

const CHECK_GLYPH: Record<Check["state"], IconName> = {
  success: "check",
  failure: "close",
  pending: "clock",
  neutral: "forward",
};

const SUMMARY_LABEL: Record<CheckSummary["state"], string> = {
  none: "No checks",
  pending: "Checks are running",
  success: "All checks passed",
  failure: "A check failed",
};

const seconds = (value: number | null) => (value === null ? "" : duration(value * 1000));

const CHECK_NOTE: Record<Check["state"], string> = {
  pending: "Running",
  failure: "Failed",
  neutral: "Not run",
  success: "",
};

const checkNote = (check: Check) => CHECK_NOTE[check.state] || seconds(check.seconds);

/** Where a commit's pipeline and its logs are. */
export const checksHref = (projectId: string, summary: CheckSummary) =>
  AppRoute.Checks.href({ params: { projectId, repository: summary.repository } });

/**
 * The checks of one commit: a line that says how they stand, then one row for
 * each check. Draws nothing when no pipeline ran on the commit. The head links
 * to the repository's pipelines, where the logs are.
 */
export const checksBlock = <Msg>(h: Html.H<Msg>, projectId: string, summary: CheckSummary) =>
  summary.state === "none"
    ? null
    : h.div.class("checks-block", `checks-${summary.state}`).children(
        h.a
          .class("checks-head")
          .attr("href", checksHref(projectId, summary))
          .attr("title", "Open the logs")
          .children(
            icon(h, CHECK_GLYPH[summary.state === "pending" ? "pending" : summary.state], 13, 2),
            h.span.children(SUMMARY_LABEL[summary.state]),
          ),
        h.ul.class("pr-checks").children(
          summary.checks.map((check) =>
            h.li
              .key(check.name)
              .class("pr-check", `pr-check-${check.state}`)
              .children(
                icon(h, CHECK_GLYPH[check.state], 13, 2),
                h.span.class("pr-check-name").children(check.name),
                h.span.class("pr-check-note").children(checkNote(check)),
              ),
          ),
        ),
      );

const PIPELINE_GLYPH: Record<Pipeline["state"], IconName> = {
  queued: "clock",
  running: "clock",
  success: "check",
  failure: "failed",
  cancelled: "close",
};

const PIPELINE_LABEL: Record<Pipeline["state"], string> = {
  queued: "Queued",
  running: "Running",
  success: "Passed",
  failure: "Failed",
  cancelled: "Cancelled",
};

const STEP_GLYPH: Record<PipelineStep["state"], IconName> = {
  queued: "clock",
  running: "clock",
  success: "check",
  failure: "close",
  skipped: "forward",
};

const STEP_NOTE: Record<PipelineStep["state"], string> = {
  queued: "Waiting",
  running: "Running",
  success: "",
  failure: "Failed",
  skipped: "Not run",
};

const STARTED: Record<Pipeline["trigger"], string> = {
  push: "Push",
  merge: "Merge",
  manual: "Started by hand",
};

const exactTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const isLive = (pipeline: Pipeline) => pipeline.state === "queued" || pipeline.state === "running";

/** "Deployed", "3 of 4 checks passed": what a finished pipeline did. */
const outcome = (pipeline: Pipeline) => {
  const checks = pipeline.steps.filter((step) => step.kind === "check");
  const passed = checks.filter((step) => step.state === "success").length;
  const deploy = pipeline.steps.find((step) => step.kind === "deploy");

  if (pipeline.steps.length === 0) return pipeline.state === "success" ? "No checks set up" : null;

  if (deploy?.state === "success") return "Deployed";

  if (deploy?.state === "failure") return "Deploy failed";

  if (pipeline.steps.some((step) => step.kind === "preview" && step.state === "success"))
    return "Preview deployed";

  return checks.length === 0
    ? null
    : `${passed} of ${checks.length} ${checks.length === 1 ? "check" : "checks"} passed`;
};

/** The step whose log a pipeline opens on: the first that failed, else the one running, else the last that ran. */
const firstStep = (pipeline: Pipeline) => {
  const failed = pipeline.steps.findIndex((step) => step.state === "failure");

  if (failed !== -1) return failed;

  const running = pipeline.steps.findIndex((step) => step.state === "running");

  if (running !== -1) return running;

  const ran = pipeline.steps.findLastIndex((step) => step.state === "success");

  return ran === -1 ? null : ran;
};

const StepLog = Html.component({
  name: "PipelineStepLog",
  props: Schema.Struct({
    projectId: Schema.String,
    repository: Schema.String,
    pipelineId: Schema.String,
    step: Schema.Number,
  }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Noop: {} }),
  queries: {
    log: {
      query: GetPipelineLog,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        repository: props.repository,
        pipelineId: props.pipelineId,
        step: props.step,
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: { Noop: ($) => $.model },
    view: (h) => {
      const log = AsyncResult.getOrElse(h.queries.log, () => ({ text: "", truncated: false }));

      return AsyncResult.isInitial(h.queries.log)
        ? h.p.class("plan-note").children("Reading the log…")
        : h.div
            .class("pipe-log-wrap")
            .children(
              log.truncated
                ? h.p.class("plan-note").children("Only the end of the output is kept.")
                : null,
              h.pre.class("pipe-log").children(log.text === "" ? "No output yet." : log.text),
            );
    },
  })
  .pipe(Component.provide([GetPipelineLog.layer]));

const Message = UiSchema.TaggedEnum({
  ClickedPipeline: { id: Schema.String },
  ClickedStep: { id: Schema.String, step: Schema.Number },
  ClickedRun: { action: Schema.String },
  ClickedCancel: { id: Schema.String },
  Started: { id: Schema.String },
  Cancelled: {},
  Failed: { error: Schema.String },
});

type H = Html.H<typeof Message.Type>;

const stepRow = (h: H, pipeline: Pipeline, step: PipelineStep, index: number, shown: boolean) =>
  h.li.key(String(index)).children(
    h.button
      .class("pipe-step", `pr-check-${step.state}`, shown && "selected")
      .attr("type", "button")
      .attr("aria-pressed", shown ? "true" : "false")
      .attr("title", step.command)
      .on("click", Message.ClickedStep({ id: pipeline.id, step: index }))
      .children(
        icon(h, STEP_GLYPH[step.state], 13, 2),
        h.span.class("pr-check-name").children(step.name),
        step.kind === "preview" || (step.kind === "deploy" && step.name !== "deploy")
          ? h.span.class("repo-host").children(step.kind)
          : null,
        h.span
          .class("pr-check-note")
          .children(
            step.startedAt !== null && step.endedAt !== null
              ? [STEP_NOTE[step.state], duration(step.endedAt - step.startedAt)]
                  .filter((part) => part !== "")
                  .join(" · ")
              : STEP_NOTE[step.state],
          ),
      ),
  );

const pipelineRow = (
  h: H,
  projectId: string,
  pipeline: Pipeline,
  open: boolean,
  picked: number | null,
) => {
  const bad = pipeline.state === "failure";
  const step = picked ?? firstStep(pipeline);

  return h.div
    .key(pipeline.id)
    .class("run", open && "pipe-open")
    .children(
      h.button
        .class("run-row pipe-row")
        .attr("type", "button")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", Message.ClickedPipeline({ id: pipeline.id }))
        .children(
          h.span
            .class("run-mark", bad && "danger")
            .attr("title", PIPELINE_LABEL[pipeline.state])
            .children(icon(h, PIPELINE_GLYPH[pipeline.state], 14, 2.2)),
          h.div
            .class("run-main")
            .children(
              h.div
                .class("run-title")
                .children(
                  h.span.class("run-thread").children(pipeline.branch),
                  h.span
                    .class("run-prompt mono")
                    .children(pipeline.sha === "" ? "branch tip" : pipeline.sha.slice(0, 7)),
                ),
              h.div
                .class("run-meta")
                .children(
                  [
                    exactTime(pipeline.createdAt),
                    STARTED[pipeline.trigger],
                    pipeline.action ?? null,
                    pipeline.startedAt !== null && pipeline.endedAt !== null
                      ? duration(pipeline.endedAt - pipeline.startedAt)
                      : null,
                    outcome(pipeline),
                  ]
                    .filter((part) => part !== null)
                    .join(" · "),
                ),
            ),
          h.span.class("run-cost").children(PIPELINE_LABEL[pipeline.state]),
          icon(h, "chevronRight", 12, 2.4),
        ),
      open
        ? h.div.class("run-detail").children(
            pipeline.note === null
              ? null
              : h.p.class(bad ? "run-error" : "plan-note").children(pipeline.note),
            pipeline.addresses === undefined
              ? null
              : h.p.class("deploy-live").children(
                  pipeline.steps.some((item) => item.kind === "preview")
                    ? "Preview at "
                    : "Live at ",
                  pipeline.addresses.map((address) =>
                    h.a
                      .key(address)
                      .class("deploy-address")
                      .attr("href", address)
                      .attr("target", "_blank")
                      .attr("rel", "noreferrer")
                      .children(address.replace("https://", ""), icon(h, "external", 12)),
                  ),
                ),
            pipeline.steps.length === 0
              ? null
              : h.ul
                  .class("pr-checks pipe-steps")
                  .children(
                    pipeline.steps.map((item, index) =>
                      stepRow(h, pipeline, item, index, index === step),
                    ),
                  ),
            step === null || pipeline.steps[step] === undefined
              ? null
              : StepLog(h, {
                  key: `log-${pipeline.id}-${step}`,
                  props: {
                    projectId,
                    repository: pipeline.repository,
                    pipelineId: pipeline.id,
                    step,
                  },
                }),
            isLive(pipeline)
              ? h.div.class("pr-card-actions").children(
                  h.button
                    .class("button button-quiet button-small")
                    .attr("type", "button")
                    .disabled(h.isRunning(CancelPipeline))
                    .on("click", Message.ClickedCancel({ id: pipeline.id }))
                    .children("Cancel"),
                )
              : null,
          )
        : null,
    );
};

const EVENT_LABEL: Record<LifecycleEvent, string> = {
  push: "each push",
  merge: "each merge",
};

/** When an action runs by itself, as a sentence. */
export const whenOf = (action: Action) =>
  action.on.length === 0
    ? "Runs only by hand."
    : `Runs after ${action.on.map((event) => EVENT_LABEL[event]).join(" and ")}.`;

/** The pipelines of one repository, newest first, with steps and logs. */
export const ChecksPage = Html.component({
  name: "ChecksPage",
  props: Schema.Struct({ projectId: Schema.String, repository: Schema.String }),
  model: Schema.Struct({
    /** The open pipeline; null opens the newest one. An empty id closes all. */
    open: Schema.NullOr(Schema.String),
    /** The step whose log shows; null picks one (see firstStep). */
    step: Schema.NullOr(Schema.Number),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    actions: {
      query: ListActions,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        repository: props.repository,
      }),
    },
    pipelines: {
      query: ListPipelines,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        repository: props.repository,
      }),
    },
  },
})
  .make({
    init: () => ({ open: null, step: null, notice: null }),
    update: {
      ClickedPipeline: ($, { id }) =>
        $.evolve({ open: (open) => (open === id ? "" : id), step: null }),
      ClickedStep: ($, { id, step }) => $.evolve({ open: id, step }),
      ClickedRun: ($, { action }) =>
        $.evolve({ notice: null }).run(
          StartPipeline.make({
            projectId: ProjectId.make($.props.projectId),
            repository: $.props.repository,
            action,
          }).pipe(
            Command.match({
              onSuccess: (pipeline) => Message.Started({ id: pipeline.id }),
              onFailure: (error) =>
                Message.Failed({
                  error:
                    error instanceof Invalid ? error.message : "The action could not be started.",
                }),
            }),
          ),
        ),
      ClickedCancel: ($, { id }) =>
        $.evolve({ notice: null }).run(
          CancelPipeline.make({
            projectId: ProjectId.make($.props.projectId),
            repository: $.props.repository,
            pipelineId: id,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Cancelled(),
              onFailure: () => Message.Failed({ error: "The pipeline could not be cancelled." }),
            }),
          ),
        ),
      Cancelled: ($) => $.model,
      Started: ($, { id }) => $.evolve({ open: id, step: null }),
      Failed: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const pipelines = AsyncResult.getOrElse(
        h.queries.pipelines,
        (): ReadonlyArray<Pipeline> => [],
      );

      const loading = AsyncResult.isInitial(h.queries.pipelines);
      const open = model.open ?? pipelines[0]?.id ?? "";
      const project = AsyncResult.getOrElse(h.queries.project, () => null);
      const repo = project?.repositories.find((item) => item.slug === h.props.repository);
      const onGithub = repo !== undefined && repositoryHost(repo) === "github";
      const actions = AsyncResult.getOrElse(h.queries.actions, (): ReadonlyArray<Action> => []);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div.class("page-head-text").children(
            h.a
              .class("runs-back")
              .attr("href", AppRoute.Project.href({ params: { projectId: h.props.projectId } }))
              .children(icon(h, "back", 13, 2), "Project"),
            h.h1.class("page-title").children(`Checks: ${h.props.repository}`),
            h.p
              .class("page-sub")
              .children(
                onGithub
                  ? `The actions of ${CI_FILE}, or else the scripts in package.json. They run after each merge on GitHub when deploys are on for this project. Checks on pull requests stay on GitHub.`
                  : `The actions of ${CI_FILE} run on the events they listen to: each push of a thread's branch, and each merge. Without that file, the lint, typecheck, test and build scripts in package.json run on each push.`,
              ),
          ),
          h.div.class("page-head-actions").children(
            actions.map((action) =>
              h.button
                .key(action.name)
                .class("button")
                .attr("type", "button")
                .attr("title", `${whenOf(action)} Press to run it now on the default branch.`)
                .disabled(h.isRunning(StartPipeline))
                .on("click", Message.ClickedRun({ action: action.name }))
                .children(`Run ${action.name}`),
            ),
          ),
        ),
        model.notice === null ? null : h.p.class("run-error").children(model.notice),
        loading
          ? h.p.class("plan-note").children("Reading the pipelines…")
          : pipelines.length === 0
            ? h.div
                .class("empty")
                .children(
                  h.h2.children("No pipelines yet"),
                  h.p.children(
                    onGithub
                      ? "A pipeline starts when you run an action, or after a merge when deploys are on for this project."
                      : "A pipeline starts when a thread pushes its branch or a change is merged. A push from your own machine does not start one yet: run an action by hand.",
                  ),
                )
            : h.div
                .class("runs")
                .children(
                  pipelines.map((pipeline) =>
                    pipelineRow(
                      h,
                      h.props.projectId,
                      pipeline,
                      pipeline.id === open,
                      pipeline.id === open ? model.step : null,
                    ),
                  ),
                ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetProject.layer,
      ListActions.layer,
      ListPipelines.layer,
      StartPipeline.layer,
      CancelPipeline.layer,
    ]),
  );
