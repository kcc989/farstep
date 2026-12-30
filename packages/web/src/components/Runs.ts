import type { Credential } from "@farstep/contract/Credential";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Project } from "@farstep/contract/Project";
import {
  type MessageSource,
  type Run,
  RUNS_LIMIT,
  RUNS_PAGE,
  type RunTrigger,
} from "@farstep/contract/Run";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListCredentials, ListProjects, ListRuns } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { duration, modelName, money, providerName, tokenCount } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({ ClickedMore: {} });

type H = Html.H<typeof Message.Type>;

const SOURCE: Record<MessageSource, string> = {
  person: "Your message",
  linear: "Linear",
  github: "GitHub comment",
  route: "Project chat",
  thread: "Another thread",
  schedule: "Scheduled task",
  event: "MCP event",
  issue: "Issue",
  "auto-fix": "Auto-fix",
  conflict: "Merge conflict",
  review: "Review agent",
  checks: "Checks",
  reminder: "Reminder",
  approval: "Tool approval",
  answer: "Answer to a question",
  reaction: "Reaction",
  "tool-result": "Late tool result",
  app: "MCP App",
  outside: "Outside agent",
};

/** For runs from before the source was kept. */
const TRIGGER: Record<RunTrigger, string> = {
  message: "Your message",
  route: "Project chat",
  thread: "Another thread",
  schedule: "Scheduled task",
  event: "MCP event",
  linear: "Linear",
  "auto-fix": "Auto-fix",
  approval: "Tool approval",
  "tool-result": "Late tool result",
};

const OUTCOME: Record<Run["outcome"], string> = {
  completed: "Completed",
  stopped: "Stopped",
  interrupted: "Interrupted",
  failed: "Failed",
};

const startedBy = (run: Run) =>
  run.source === undefined ? TRIGGER[run.trigger] : SOURCE[run.source];

const dayOf = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const exactTime = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

const toolCalls = (run: Run) => run.tools.reduce((sum, tool) => sum + tool.count, 0);

const inputOf = (run: Run) => run.inputTokens + run.cacheReadTokens + run.cacheWriteTokens;

/** A run with tokens and no cost: its CLI does not report one. */
const costOf = (run: Run) =>
  run.costUsd === 0 && inputOf(run) + run.outputTokens > 0
    ? "No cost reported"
    : money(run.costUsd);

const fact = (h: H, key: string, value: string) =>
  h.div.key(key).class("run-fact").children(h.dt.children(key), h.dd.children(value));

interface Lookup {
  readonly projects: ReadonlyArray<Project>;
  readonly credentials: ReadonlyArray<Credential>;
  /** One thread's history: rows leave the thread's name out. */
  readonly scoped: boolean;
}

const threadHref = (run: Run, lookup: Lookup) =>
  lookup.projects.find((project) => project.id === run.projectId)?.kind === "conversation"
    ? AppRoute.Chat.href({ params: { projectId: run.projectId } })
    : AppRoute.Thread.href({ params: { projectId: run.projectId, threadId: run.threadId } });

/** A chat's thread is named by its project; a worker or a reviewer by its own title. */
const titleOf = (run: Run, lookup: Lookup) =>
  run.threadKind !== "orchestrator"
    ? run.threadTitle
    : (lookup.projects.find((project) => project.id === run.projectId)?.name ?? run.threadTitle);

const runRow = (h: H, run: Run, lookup: Lookup) => {
  const credential = lookup.credentials.find((item) => item.id === run.credentialId);
  const calls = toolCalls(run);
  const bad = run.outcome === "failed";

  return h.details
    .key(`${run.endedAt}-${run.id}`)
    .class("run", bad && "run-failed")
    .children(
      h.summary.class("run-row").children(
        h.span
          .class("run-mark", bad && "danger")
          .attr("title", OUTCOME[run.outcome])
          .children(
            icon(h, bad ? "failed" : run.outcome === "completed" ? "check" : "close", 14, 2.2),
          ),
        h.div
          .class("run-main")
          .children(
            h.div
              .class("run-title")
              .children(
                lookup.scoped ? null : h.span.class("run-thread").children(titleOf(run, lookup)),
                h.span.class("run-prompt").children(run.prompt === "" ? "No text" : run.prompt),
              ),
            h.div
              .class("run-meta")
              .children(
                [
                  timeOf(run.startedAt),
                  run.author === undefined ? startedBy(run) : run.author.name,
                  modelName(run.model),
                  duration(run.endedAt - run.startedAt),
                  count(calls, "tool call", "tool calls"),
                  run.outcome === "completed" ? null : OUTCOME[run.outcome],
                ]
                  .filter((part) => part !== null)
                  .join(" · "),
              ),
          ),
        h.span.class("run-cost").children(costOf(run)),
        icon(h, "chevronRight", 12, 2.4),
      ),
      h.div.class("run-detail").children(
        run.error === null ? null : h.p.class("run-error").children(run.error),
        h.dl
          .class("run-facts")
          .children(
            fact(h, "Outcome", OUTCOME[run.outcome]),
            fact(
              h,
              "Started by",
              run.author === undefined ? startedBy(run) : `${run.author.name} (${startedBy(run)})`,
            ),
            fact(h, "Started", exactTime(run.startedAt)),
            fact(h, "Ended", exactTime(run.endedAt)),
            fact(h, "Model", run.model),
            fact(
              h,
              "Credential",
              credential === undefined
                ? "Removed or not known"
                : `${providerName[credential.provider]}${credential.label === "" ? "" : ` · ${credential.label}`}`,
            ),
            fact(h, "Input tokens", inputOf(run).toLocaleString()),
            fact(
              h,
              "From cache",
              `${run.cacheReadTokens.toLocaleString()} read, ${run.cacheWriteTokens.toLocaleString()} written`,
            ),
            fact(h, "Output tokens", run.outputTokens.toLocaleString()),
            run.containerUsd === undefined
              ? null
              : fact(
                  h,
                  "Container",
                  `${money(run.containerUsd)}, ${duration((run.containerCpuSeconds ?? 0) * 1000)} of processor time`,
                ),
            fact(h, "Usage reports", String(run.calls)),
            fact(h, "Tool errors", String(run.toolErrors)),
            run.resumes === 0 ? null : fact(h, "Resumed", count(run.resumes, "time", "times")),
          ),
        calls === 0
          ? h.p.class("run-none").children("This run called no tools.")
          : h.div
              .class("run-tools")
              .attr("aria-label", "Tools this run called")
              .children(
                run.tools.map((tool) =>
                  h.span
                    .key(tool.name)
                    .class("run-tool")
                    .children(
                      h.span.class("run-tool-name").children(tool.name),
                      h.span.class("run-tool-count").children(String(tool.count)),
                    ),
                ),
              ),
        h.a
          .class("run-open")
          .attr("href", threadHref(run, lookup))
          .children(
            `Open the thread (entries ${run.firstEntryId} to ${run.lastEntryId})`,
            icon(h, "arrowRight", 13, 2),
          ),
      ),
    );
};

/** Runs grouped by the local day they started on, in the order given. */
const byDay = (runs: ReadonlyArray<Run>) => {
  const days: Array<{ readonly day: string; readonly runs: Array<Run> }> = [];

  for (const run of runs) {
    const day = dayOf(run.startedAt);
    const last = days.at(-1);

    if (last?.day === day) last.runs.push(run);
    else days.push({ day, runs: [run] });
  }

  return days;
};

/**
 * Run history: every finished agent run, newest first, with what started it,
 * what it called and what it cost. For all threads, or for one.
 */
export const RunsPage = Html.component({
  name: "RunsPage",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ limit: Schema.Number }),
  message: Message,
  queries: {
    runs: {
      query: ListRuns,
      args: ({ props, model }) =>
        props.projectId === null || props.threadId === null
          ? { limit: model.limit }
          : {
              projectId: ProjectId.make(props.projectId),
              threadId: ThreadId.make(props.threadId),
              limit: model.limit,
            },
    },
    projects: { query: ListProjects, args: () => ({}) },
    credentials: { query: ListCredentials, args: () => ({}) },
  },
})
  .make({
    init: () => ({ limit: RUNS_PAGE }),
    update: {
      ClickedMore: ($) => $.evolve({ limit: Math.min(RUNS_LIMIT, $.model.limit + RUNS_PAGE) }),
    },
    head: ({ props, queries }) => {
      const first = AsyncResult.getOrElse(queries.runs, (): ReadonlyArray<Run> => [])[0];

      // A project's own chat goes by the project's name, which can come later.
      const name =
        first?.threadKind === "orchestrator"
          ? AsyncResult.getOrElse(queries.projects, (): ReadonlyArray<Project> => []).find(
              (project) => project.id === first.projectId,
            )?.name
          : first?.threadTitle;

      return [
        Head.title(
          props.threadId === null || name === undefined ? "Run history" : `Run history · ${name}`,
        ),
      ];
    },
    view: (h, model) => {
      const runs = AsyncResult.getOrElse(h.queries.runs, (): ReadonlyArray<Run> => []);
      const loading = AsyncResult.isInitial(h.queries.runs);
      const scoped = h.props.threadId !== null;

      const lookup: Lookup = {
        projects: AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []),
        credentials: AsyncResult.getOrElse(
          h.queries.credentials,
          (): ReadonlyArray<Credential> => [],
        ),
        scoped,
      };

      const first = runs[0];
      const cost = runs.reduce((sum, run) => sum + run.costUsd, 0);
      const containers = runs.reduce((sum, run) => sum + (run.containerUsd ?? 0), 0);
      const input = runs.reduce((sum, run) => sum + inputOf(run), 0);
      const output = runs.reduce((sum, run) => sum + run.outputTokens, 0);

      return h.section.class("page settings-page").children(
        h.div.class("page-head").children(
          h.div.class("page-head-text").children(
            scoped && first !== undefined
              ? h.a
                  .class("runs-back")
                  .attr("href", threadHref(first, lookup))
                  .children(icon(h, "back", 13, 2), titleOf(first, lookup))
              : null,
            h.h1.class("page-title").children("Run history"),
            h.p
              .class("page-sub")
              .children(
                scoped
                  ? "Every finished run of this thread: what started it, the tools it called and what it cost. A record is written once, when the run ends."
                  : "Every finished agent run: what started it, the tools it called and what it cost. A record is written once, when the run ends. For a subscription the cost is what the same calls would cost on the API.",
              ),
          ),
          scoped
            ? h.div
                .class("page-head-actions")
                .children(
                  h.a
                    .class("button button-quiet")
                    .attr("href", AppRoute.Runs.href())
                    .children("All threads"),
                )
            : null,
        ),
        runs.length === 0
          ? null
          : h.div.class("usage-tiles").children(
              [
                ["Runs shown", String(runs.length)],
                ["Cost", money(cost)],
                ["Containers", money(containers)],
                ["Input tokens", tokenCount(input)],
                ["Output tokens", tokenCount(output)],
              ].map(([label = "", value = ""]) =>
                h.div
                  .key(label)
                  .class("usage-tile")
                  .children(
                    h.span.class("usage-tile-label").children(label),
                    h.span.class("usage-tile-value").children(value),
                  ),
              ),
            ),
        loading
          ? h.p.class("plan-note").children("Reading the run history…")
          : runs.length === 0
            ? h.div
                .class("empty")
                .children(
                  h.h2.children("No runs yet"),
                  h.p.children(
                    scoped
                      ? "A run appears here when it ends. Runs from before this view are not listed."
                      : "A run appears here when it ends: after an agent replies, fails or is stopped.",
                  ),
                )
            : byDay(runs).map((group) =>
                h.div
                  .key(group.day)
                  .class("setting runs-day")
                  .children(
                    h.h2.class("setting-title").children(group.day),
                    h.div.class("runs").children(group.runs.map((run) => runRow(h, run, lookup))),
                  ),
              ),
        runs.length >= model.limit && model.limit < RUNS_LIMIT
          ? h.button
              .class("button button-quiet runs-more")
              .attr("type", "button")
              .on("click", Message.ClickedMore())
              .children("Show older runs")
          : null,
      );
    },
  })
  .pipe(Component.provide([ListRuns.layer, ListProjects.layer, ListCredentials.layer]));
