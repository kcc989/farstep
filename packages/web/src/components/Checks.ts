import {
  type Check,
  type CheckSummary,
  CI_FILE,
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
  ClickedRun: { deploy: Schema.Boolean },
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
        step.kind === "deploy" && step.name !== "deploy"
          ? h.span.class("repo-host").children("deploy")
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
                    pipeline.trigger === "manual" ? "Started by you" : "Push",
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
                  "Live at ",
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
      ClickedRun: ($, { deploy }) =>
        $.evolve({ notice: null }).run(
          StartPipeline.make({
            projectId: ProjectId.make($.props.projectId),
            repository: $.props.repository,
            deploy,
          }).pipe(
            Command.match({
              onSuccess: (pipeline) => Message.Started({ id: pipeline.id }),
              onFailure: (error) =>
                Message.Failed({
                  error:
                    error instanceof Invalid ? error.message : "The checks could not be started.",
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
      const deploys = (project?.deploy ?? "off") !== "off";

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
                  ? "The deploys of this repository. Its checks on pull requests stay on GitHub."
                  : `Every push that goes through Farstep runs this repository's checks: a thread's branch, and each merge. The steps come from ${CI_FILE}, or from the lint, typecheck, test and build scripts in package.json. A deploy step runs after a merge when every check passed.`,
              ),
          ),
          h.div.class("page-head-actions").children(
            h.button
              .class("button")
              .attr("type", "button")
              .attr("title", "Run the checks on the tip of the default branch")
              .disabled(h.isRunning(StartPipeline))
              .on("click", Message.ClickedRun({ deploy: false }))
              .children("Run checks"),
            deploys
              ? h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .attr("title", "Run the checks, then deploy the tip of the default branch")
                  .disabled(h.isRunning(StartPipeline))
                  .on("click", Message.ClickedRun({ deploy: true }))
                  .children("Deploy")
              : null,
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
                      ? "A pipeline starts when you press Deploy, or after each merge when the project is set to that."
                      : "A pipeline starts when a thread pushes its branch or a change is merged. A push from your own machine does not start one yet: use Run checks.",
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
      ListPipelines.layer,
      StartPipeline.layer,
      CancelPipeline.layer,
    ]),
  );
