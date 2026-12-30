import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId, type ThreadId } from "@farstep/contract/Ids";
import {
  type SavedWorkflow,
  type WorkflowAgent,
  type WorkflowList,
  workflowProgress,
  type WorkflowRun,
  WorkflowStart,
} from "@farstep/contract/Workflow";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema, type View } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  DeleteWorkflow,
  ListWorkflows,
  RunWorkflow,
  SaveWorkflow,
  StopWorkflow,
} from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { ago, field } from "../ui/View.ts";
import { pictureLinks } from "./Picture.ts";

const Message = UiSchema.TaggedEnum({
  ClickedRun: { id: Schema.String },
  ClickedSaved: { name: Schema.String },
  ChangedArgs: { value: Schema.String },
  Started: { start: WorkflowStart },
  ClickedStop: { runId: Schema.String },
  ClickedSave: { runId: Schema.String },
  ClickedDelete: { name: Schema.String },
  Ran: { runId: Schema.String },
  Ended: { problem: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

type Content = View.Content<Msg, never>;

/** The server's own words when it refused; else that the call did not get there. */
const failed = (error: ApiError | UiRpc.UiRpcError) =>
  Message.Ended({
    problem: error instanceof Invalid ? error.message : "That did not work. Try again.",
  });

const ended = Command.match({
  onSuccess: () => Message.Ended({ problem: null }),
  onFailure: failed,
});

/** The runs of a list that could be read. An older server has none. */
export const workflowsOf = (list: AsyncResult.AsyncResult<WorkflowList, unknown>): WorkflowList =>
  AsyncResult.getOrElse(list, () => ({ saved: [], runs: [] }));

/** How a run or an agent stands. */
const glyph = (h: H, state: WorkflowRun["state"] | WorkflowAgent["state"]) => {
  switch (state) {
    case "running":
      return spinner(h, 15);
    case "queued":
      return h.span.class("glyph issue-open-dot");
    case "waiting":
      return h.span.class("glyph signal").children(icon(h, "waiting", 15, 2));
    case "done":
      return h.span.class("glyph").children(icon(h, "check", 15, 2));
    case "failed":
      return h.span.class("glyph danger").children(icon(h, "failed", 15, 2));
    case "stopped":
      return h.span.class("glyph").children(icon(h, "close", 15, 2));
  }
};

const runWords = (run: WorkflowRun) => {
  const { all, ended: over } = workflowProgress(run);

  switch (run.state) {
    case "running":
      return all === 0 ? "Starting" : `${over} of ${all} agents`;
    case "failed":
      return "Failed";
    case "stopped":
      return "Stopped";
    case "done":
      return `${all} ${all === 1 ? "agent" : "agents"}`;
  }
};

const agentWords = ({ reused, state }: WorkflowAgent) =>
  reused
    ? "From the run before"
    : state === "waiting"
      ? "Waiting on you"
      : state === "queued"
        ? "Not started"
        : null;

const agentRow = (h: H, projectId: string, agent: WorkflowAgent) => {
  const words = agentWords(agent);

  const content = [
    h.span.class("rail-thread-glyph").children(glyph(h, agent.state)),
    h.span
      .class("issue-row-text")
      .children(
        h.span.class("issue-row-title").children(agent.label),
        agent.text === "" ? null : h.span.class("workflow-agent-text").children(agent.text),
      ),
    words === null
      ? null
      : h.span.class("rail-thread-meta", agent.state === "waiting" && "signal").children(words),
  ];

  return agent.threadId === null
    ? h.div.key(String(agent.id)).class("issue-row workflow-agent").children(content)
    : h.a
        .key(String(agent.id))
        .class("issue-row workflow-agent")
        .attr("href", threadHref(projectId, agent.threadId))
        .attr("title", "Open the chat of this agent")
        .children(content);
};

const threadHref = (projectId: string, threadId: ThreadId) =>
  AppRoute.Thread.href({ params: { projectId, threadId } });

/** The agents under the step that they belong to, in the order of the steps. */
const steps = ({ agents, phases }: WorkflowRun) =>
  [null, ...phases].flatMap((phase) => {
    const own = agents.filter((agent) => agent.phase === phase);

    return phase === null && own.length === 0 ? [] : [{ phase, agents: own }];
  });

const markdown = (h: H, text: string) =>
  h.div.class("issue-body prose").children(
    Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
      views: pictureLinks(),
    }),
  );

const action = (h: H, text: string, message: Msg, look = "") =>
  h.button
    .class("button button-small", look)
    .attr("type", "button")
    .on("click", message)
    .children(text);

const runDetail = (h: H, projectId: string, run: WorkflowRun) => {
  const { Again } = WorkflowStart.cases;
  const over = run.state !== "running";
  const kept = run.agents.some(({ state }) => state === "done");

  return h.div.class("issue-detail workflow-detail").children(
    run.description === "" ? null : h.p.class("issue-body muted").children(run.description),
    ...steps(run).map(({ agents, phase }) =>
      h.div
        .key(phase ?? "")
        .class("workflow-step")
        .children(
          phase === null ? null : h.span.class("workflow-step-name").children(phase),
          ...agents.map((agent) => agentRow(h, projectId, agent)),
        ),
    ),
    run.log.length === 0
      ? null
      : h.div
          .class("workflow-log")
          .children(run.log.map((line, index) => h.p.key(String(index)).children(line))),
    run.result === ""
      ? null
      : run.state === "failed"
        ? h.p.class("issue-body danger").children(run.result)
        : markdown(h, run.result),
    h.div
      .class("button-row")
      .children(
        over ? null : action(h, "Stop", Message.ClickedStop({ runId: run.id })),
        over && run.state !== "done" && kept
          ? action(
              h,
              "Continue",
              Message.Started({ start: Again.make({ runId: run.id, keep: true }) }),
              "button-primary",
            ).attr("title", "Run it again, but keep the results of the agents that are done")
          : null,
        over
          ? action(
              h,
              "Run again",
              Message.Started({ start: Again.make({ runId: run.id, keep: false }) }),
            )
          : null,
        run.saved
          ? null
          : action(h, "Save", Message.ClickedSave({ runId: run.id }), "button-quiet").attr(
              "title",
              "Keep this workflow under its name, to run it again later",
            ),
      ),
  );
};

/** A row that opens what is under it. */
const row = (
  h: H,
  {
    expanded,
    key,
    message,
    parts,
    under,
  }: {
    readonly key: string;
    readonly expanded: boolean;
    readonly message: Msg;
    readonly parts: ReadonlyArray<Content>;
    readonly under: () => Content;
  },
) =>
  h.div
    .key(key)
    .class("issue", expanded && "issue-on")
    .children(
      h.button
        .class("issue-row")
        .attr("type", "button")
        .attr("aria-expanded", expanded ? "true" : "false")
        .on("click", message)
        .children(parts),
      expanded ? under() : null,
    );

const runRow = (h: H, projectId: string, run: WorkflowRun, expanded: boolean, now: number) =>
  row(h, {
    key: run.id,
    expanded,
    message: Message.ClickedRun({ id: run.id }),
    parts: [
      h.span.class("rail-thread-glyph").children(glyph(h, run.state)),
      h.span.class("issue-row-text").children(h.span.class("issue-row-title").children(run.name)),
      h.span.class("rail-thread-meta").children(runWords(run)),
      h.span.class("rail-thread-meta").children(ago(run.endedAt ?? run.startedAt, now)),
    ],
    under: () => runDetail(h, projectId, run),
  });

const savedRow = (h: H, workflow: SavedWorkflow, expanded: boolean, args: string) =>
  row(h, {
    key: workflow.name,
    expanded,
    message: Message.ClickedSaved({ name: workflow.name }),
    parts: [
      h.span.class("rail-thread-glyph").children(icon(h, "numberList", 15)),
      h.span
        .class("issue-row-text")
        .children(h.span.class("issue-row-title").children(workflow.name)),
    ],
    under: () =>
      h.div.class("issue-detail").children(
        workflow.description === ""
          ? null
          : h.p.class("issue-body muted").children(workflow.description),
        workflow.file === undefined ? null : h.p.class("workflow-file").children(workflow.file),
        field(
          h,
          "Input",
          h.input
            .attr("placeholder", "Optional. Text, or JSON.")
            .attr("aria-label", "Input of the workflow")
            .value(args)
            .on("input", ({ value }) => Message.ChangedArgs({ value })),
        ),
        h.div.class("button-row").children(
          action(
            h,
            "Run",
            Message.Started({
              start: WorkflowStart.cases.Saved.make({ name: workflow.name, args }),
            }),
            "button-primary",
          ).disabled(h.isRunning(RunWorkflow)),
          workflow.file === undefined
            ? action(h, "Delete", Message.ClickedDelete({ name: workflow.name }), "button-quiet")
            : null,
        ),
      ),
  });

/**
 * The project chat's Workflows panel: the runs with their steps and agents, and the workflows that
 * can run again. Agents write them, so there is no form for a new one.
 */
export const WorkflowsPanel = Html.component({
  name: "WorkflowsPanel",
  props: Schema.Struct({ projectId: Schema.String, now: Schema.Number }),
  model: Schema.Struct({
    /** The id of the open run. */
    run: Schema.NullOr(Schema.String),
    /** The name of the open saved workflow. */
    saved: Schema.NullOr(Schema.String),
    /** The person picked a run, so none opens by itself. */
    touched: Schema.Boolean,
    args: Schema.String,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    workflows: {
      query: ListWorkflows,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ run: null, saved: null, touched: false, args: "", notice: null }),
    update: {
      ClickedRun: ($, { id }) =>
        $.evolve({
          run: openRun($.model, workflowsOf($.queries.workflows).runs) === id ? null : id,
          touched: true,
          notice: null,
        }),
      ClickedSaved: ($, { name }) =>
        $.evolve({ saved: $.model.saved === name ? null : name, args: "", notice: null }),
      ChangedArgs: ($, { value }) => $.evolve({ args: value }),
      Started: ($, { start }) =>
        $.evolve({ notice: null }).run(
          RunWorkflow.make({ projectId: ProjectId.make($.props.projectId), start }).pipe(
            Command.match({ onSuccess: ({ id }) => Message.Ran({ runId: id }), onFailure: failed }),
          ),
        ),
      // The new run is on show, with its agents as they come.
      Ran: ($, { runId }) =>
        $.evolve({ run: runId, touched: true, saved: null, args: "", notice: null }),
      ClickedStop: ($, { runId }) =>
        $.evolve({ notice: null }).run(
          StopWorkflow.make({ projectId: ProjectId.make($.props.projectId), runId }).pipe(ended),
        ),
      ClickedSave: ($, { runId }) =>
        $.evolve({ notice: null }).run(
          SaveWorkflow.make({ projectId: ProjectId.make($.props.projectId), runId }).pipe(ended),
        ),
      ClickedDelete: ($, { name }) =>
        $.evolve({ saved: null, notice: null }).run(
          DeleteWorkflow.make({ projectId: ProjectId.make($.props.projectId), name }).pipe(ended),
        ),
      Ended: ($, { problem }) => $.evolve({ notice: problem }),
    },
    view: (h, model) => {
      const { projectId, now } = h.props;
      const { runs, saved } = workflowsOf(h.queries.workflows);
      const open = openRun(model, runs);

      const section = (name: string, rows: ReadonlyArray<Content>) =>
        rows.length === 0
          ? null
          : h.section
              .key(name)
              .class("issues-section")
              .children(
                h.div
                  .class("issues-head")
                  .children(h.h2.class("rail-label issues-label").children(name)),
                h.div.class("issues-list").children(rows),
              );

      return h.div.class("issues").children(
        model.notice === null ? null : h.p.class("save-notice").children(model.notice),
        section(
          "Runs",
          runs.map((run) => runRow(h, projectId, run, open === run.id, now)),
        ),
        section(
          "Saved workflows",
          saved.map((workflow) => savedRow(h, workflow, model.saved === workflow.name, model.args)),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListWorkflows.layer,
      RunWorkflow.layer,
      StopWorkflow.layer,
      SaveWorkflow.layer,
      DeleteWorkflow.layer,
    ]),
  );

/** Until the person picks a row, the newest run that works is open. */
const openRun = (
  model: { readonly run: string | null; readonly touched: boolean },
  runs: ReadonlyArray<WorkflowRun>,
) => (model.touched ? model.run : (runs.find(({ state }) => state === "running")?.id ?? null));
