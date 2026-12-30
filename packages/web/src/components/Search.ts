import { threadStatus } from "@farstep/contract/ChangeStatus";
import type { Project } from "@farstep/contract/Project";
import type { ThreadStatus, ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ListAllThreads, ListProjects } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName, stateGlyph } from "../ui/Icons.ts";
import { groupState } from "../ui/View.ts";

const Navigation = Router.navigable(AppRoute);

const SearchInput = Html.ref("SearchInput", "input");

/** Where a result goes. */
const Target = Schema.TaggedUnion({
  Thread: { projectId: Schema.String, threadId: Schema.String },
  Chat: { projectId: Schema.String },
  Conversation: { projectId: Schema.String },
  ProjectSettings: { projectId: Schema.String },
  Credentials: {},
  NewProject: {},
  Welcome: {},
});

type Target = typeof Target.Type;

const Message = UiSchema.TaggedEnum({
  ChangedQuery: { value: Schema.String },
  PressedKey: { key: Schema.String },
  Picked: { target: Target },
  ClickedScrim: {},
  Navigated: {},
  Focused: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

type Result = {
  readonly key: string;
  readonly label: string;
  readonly meta: string;
  readonly icon: IconName;
  /** Null: it is no thread. */
  readonly status: ThreadStatus | null;
  readonly signIn: boolean;
  readonly target: Target;
};

const go = (target: Target) =>
  Target.match(target, {
    Thread: ({ projectId, threadId }) =>
      Navigation.Thread.push({ params: { projectId, threadId } }),
    Chat: ({ projectId }) => Navigation.Project.push({ params: { projectId } }),
    Conversation: ({ projectId }) => Navigation.Chat.push({ params: { projectId } }),
    ProjectSettings: ({ projectId }) => Navigation.ProjectSettings.push({ params: { projectId } }),
    Credentials: () => Navigation.Settings.push({}),
    NewProject: () => Navigation.NewProject.push({}),
    Welcome: () => Navigation.Welcome.push({}),
  });

const matches = (query: string, text: string) =>
  query === "" || text.toLowerCase().includes(query.toLowerCase());

const RESULT_LIMIT = 12;

/** Threads leave room for the projects and pages that match too. */
const THREAD_LIMIT = 8;

const resultsOf = (
  query: string,
  projectId: string | null,
  projects: ReadonlyArray<Project>,
  threads: ReadonlyArray<ThreadSummary>,
): ReadonlyArray<Result> => {
  const results: Array<Result> = [];

  const current = projects.find(
    (project) => project.id === projectId && project.kind !== "conversation",
  );

  // With no words yet: the threads of the open project. Then those of all, its own first.
  const found = threads
    .filter(
      (thread) =>
        thread.kind === "worker" &&
        matches(query, thread.title) &&
        (query !== "" || thread.projectId === projectId),
    )
    .toSorted(
      (a, b) =>
        Number(b.projectId === projectId) - Number(a.projectId === projectId) ||
        b.updatedAt - a.updatedAt,
    )
    .slice(0, THREAD_LIMIT);

  for (const thread of found) {
    const elsewhere = projects.find(
      ({ id }) => id === thread.projectId && thread.projectId !== projectId,
    );

    // An older deployment does not send it: then all that is known is the thread itself.
    const status = thread.status ?? threadStatus(thread, [], [], [], Date.now());

    results.push({
      key: thread.id,
      label: thread.title,
      meta: elsewhere === undefined ? status.text : `${elsewhere.name} · ${status.text}`,
      icon: "chat",
      status,
      signIn: status.group === "waiting" && thread.reauthUrl !== null,
      target: Target.cases.Thread.make({ projectId: thread.projectId, threadId: thread.id }),
    });
  }

  if (current !== undefined) {
    const pages: ReadonlyArray<readonly [string, IconName, Target]> = [
      [`${current.name} chat`, "chat", Target.cases.Chat.make({ projectId: current.id })],
      ["Project settings", "gear", Target.cases.ProjectSettings.make({ projectId: current.id })],
    ];

    for (const [label, glyph, target] of pages)
      if (matches(query, label))
        results.push({
          key: `page-${label}`,
          label,
          meta: "Page",
          icon: glyph,
          status: null,
          signIn: false,
          target,
        });
  }

  for (const project of projects)
    if (project.id !== projectId && matches(query, project.name))
      results.push({
        key: project.id,
        label: project.name,
        meta: project.kind === "conversation" ? "Chat" : "Project",
        icon: "chat",
        status: null,
        signIn: false,
        target:
          project.kind === "conversation"
            ? Target.cases.Conversation.make({ projectId: project.id })
            : Target.cases.Chat.make({ projectId: project.id }),
      });

  if (matches(query, "Credentials"))
    results.push({
      key: "credentials",
      label: "Credentials",
      meta: "Settings",
      icon: "key",
      status: null,
      signIn: false,
      target: Target.cases.Credentials.make({}),
    });

  if (matches(query, "New project"))
    results.push({
      key: "new-project",
      label: "New project",
      meta: "Action",
      icon: "plus",
      status: null,
      signIn: false,
      target: Target.cases.NewProject.make({}),
    });

  if (matches(query, "Set up Farstep") || matches(query, "Welcome"))
    results.push({
      key: "welcome",
      label: "Set up Farstep",
      meta: "Getting started",
      icon: "check",
      status: null,
      signIn: false,
      target: Target.cases.Welcome.make({}),
    });

  return results.slice(0, RESULT_LIMIT);
};

const resultRow = (h: H, result: Result, selected: boolean) =>
  h.button
    .key(result.key)
    .class("search-row", selected && "selected")
    .attr("role", "option")
    .attr("aria-selected", selected ? "true" : "false")
    .on("click", Message.Picked({ target: result.target }))
    .children(
      h.span
        .class("search-glyph")
        .children(
          result.status === null
            ? icon(h, result.icon, 16)
            : stateGlyph(h, groupState[result.status.group], result.signIn),
        ),
      h.span.class("search-label").children(result.label),
      h.span.class("search-meta").children(result.meta),
    );

/** ⌘K: jump to a thread, a page or a project. */
export const SearchPalette = Html.component({
  name: "SearchPalette",
  props: Schema.Struct({ projectId: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({ query: Schema.String, index: Schema.Number }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: ListProjects, args: () => ({}) },
    threads: { query: ListAllThreads, args: () => ({}) },
  },
})
  .make({
    init: ($) =>
      $.set({ query: "", index: 0 }).run(HtmlCommand.focus(SearchInput, () => Message.Focused())),
    update: {
      ChangedQuery: ($, { value }) => $.evolve({ query: value, index: 0 }),
      PressedKey: ($, { key }) => {
        if (key === "Escape") return $.emit(Events.Closed());

        const results = resultsOf(
          $.model.query,
          $.props.projectId,
          AsyncResult.getOrElse($.queries.projects, (): ReadonlyArray<Project> => []),
          AsyncResult.getOrElse($.queries.threads, (): ReadonlyArray<ThreadSummary> => []),
        );

        if (key === "ArrowDown")
          return $.evolve({ index: Math.min(results.length - 1, $.model.index + 1) });

        if (key === "ArrowUp") return $.evolve({ index: Math.max(0, $.model.index - 1) });

        const picked = results[$.model.index];

        if (key !== "Enter" || picked === undefined) return $.model;

        return $.run(go(picked.target).pipe(Command.map(() => Message.Navigated())));
      },
      Picked: ($, { target }) => $.run(go(target).pipe(Command.map(() => Message.Navigated()))),
      ClickedScrim: ($) => $.emit(Events.Closed()),
      Navigated: ($) => $.emit(Events.Closed()),
      Focused: ($) => $.model,
    },
    view: (h, model) => {
      const results = resultsOf(
        model.query,
        h.props.projectId,
        AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []),
        AsyncResult.getOrElse(h.queries.threads, (): ReadonlyArray<ThreadSummary> => []),
      );

      return h.div.class("search-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("aria-label", "Close search")
          .on("click", Message.ClickedScrim()),
        h.div
          .class("search-panel")
          .attr("role", "dialog")
          .attr("aria-modal", "true")
          .attr("aria-label", "Search")
          .children(
            h.div.class("search-field").children(
              icon(h, "search", 17),
              h.input
                .ref(SearchInput)
                .class("search-input")
                .attr("placeholder", "Search threads, pages and projects")
                .attr("aria-label", "Search")
                .attr("role", "combobox")
                .attr("aria-expanded", "true")
                .value(model.query)
                .on("input", ({ value }) => Message.ChangedQuery({ value }))
                .on("keydown", ({ key }) =>
                  key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === "Escape"
                    ? Message.PressedKey({ key })
                    : undefined,
                ),
              h.kbd.class("search-kbd").children("esc"),
            ),
            results.length === 0
              ? h.p
                  .class("search-empty")
                  .children(
                    AsyncResult.isInitial(h.queries.threads) ? "Searching" : "Nothing matches.",
                  )
              : h.div
                  .class("search-results")
                  .attr("role", "listbox")
                  .children(
                    results.map((result, index) => resultRow(h, result, index === model.index)),
                  ),
          ),
      );
    },
  })
  .pipe(Component.provide([ListProjects.layer, ListAllThreads.layer]));
