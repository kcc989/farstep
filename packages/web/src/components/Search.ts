import { threadStatus } from "@farstep/contract/ChangeStatus";
import type { Project } from "@farstep/contract/Project";
import type { ThreadStatus, ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ListAllThreads, ListProjects } from "../client/Rpc.ts";
import { HandWords, NEW_CHAT } from "../client/Words.ts";
import { AppRoute } from "../routes.ts";
import { icon, type IconName, stateGlyph } from "../ui/Icons.ts";
import { groupState } from "../ui/View.ts";
import { LayerFocus } from "./LayerFocus.ts";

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
  /** A new chat with these words in its message box. */
  Ask: { text: Schema.String },
  /** The project's chat with them. */
  AskProject: { projectId: Schema.String, chatId: Schema.String, text: Schema.String },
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
    Ask: () => Navigation.Home.push({}),
    AskProject: ({ projectId }) => Navigation.Project.push({ params: { projectId } }),
  });

const open = (target: Target) => go(target).pipe(Command.map(() => Message.Navigated()));

/** Puts the words of a target in the message box that it opens. Most targets have none. */
const handOver = (target: Target) =>
  HandWords.make({
    words: Target.guards.Ask(target)
      ? { to: NEW_CHAT, text: target.text }
      : Target.guards.AskProject(target)
        ? { to: target.chatId, text: target.text }
        : null,
  }).pipe(Command.asNoop);

const matches = (query: string, text: string) =>
  query === "" || text.toLowerCase().includes(query.toLowerCase());

const RESULT_LIMIT = 12;

/** Threads leave room for the projects and pages that match too. */
const THREAD_LIMIT = 8;

/** The open project. A conversation is none. */
const currentOf = (projectId: string | null, projects: ReadonlyArray<Project>) =>
  projects.find((project) => project.id === projectId && project.kind !== "conversation");

const isAsk = ({ target }: Result) => Target.guards.Ask(target) || Target.guards.AskProject(target);

/**
 * What to do with the words when they are no name of anything: ask them. These rows stand last, so
 * that Enter opens what was found.
 */
const asksOf = (text: string, project: Project | undefined): ReadonlyArray<Result> => {
  if (text === "") return [];

  const ask: Result = {
    key: "ask",
    label: `Ask Farstep: ${text}`,
    meta: "New chat",
    icon: "pen",
    status: null,
    signIn: false,
    target: Target.cases.Ask.make({ text }),
  };

  return project === undefined
    ? [ask]
    : [
        ask,
        {
          key: "ask-project",
          label: `Ask in the ${project.name} project: ${text}`,
          meta: "Project chat",
          icon: "chat",
          status: null,
          signIn: false,
          target: Target.cases.AskProject.make({
            projectId: project.id,
            chatId: project.orchestratorId,
            text,
          }),
        },
      ];
};

const namedOf = (
  query: string,
  projectId: string | null,
  projects: ReadonlyArray<Project>,
  threads: ReadonlyArray<ThreadSummary>,
): ReadonlyArray<Result> => {
  const results: Array<Result> = [];

  const current = currentOf(projectId, projects);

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

  return results;
};

interface Lists {
  readonly projects: AsyncResult.AsyncResult<ReadonlyArray<Project>, unknown>;
  readonly threads: AsyncResult.AsyncResult<ReadonlyArray<ThreadSummary>, unknown>;
}

/** Until both lists are there, nobody knows that nothing matches. */
const isSearching = ({ projects, threads }: Lists) =>
  AsyncResult.isInitial(projects) || AsyncResult.isInitial(threads);

const resultsOf = (typed: string, projectId: string | null, lists: Lists) => {
  const query = typed.trim();
  const projects = AsyncResult.getOrElse(lists.projects, (): ReadonlyArray<Project> => []);
  const threads = AsyncResult.getOrElse(lists.threads, (): ReadonlyArray<ThreadSummary> => []);
  // While more can come, Enter must not take the words away from a result that is on its way.
  const asks = isSearching(lists) ? [] : asksOf(query, currentOf(projectId, projects));
  const named = namedOf(query, projectId, projects, threads);

  return [...named.slice(0, RESULT_LIMIT - asks.length), ...asks];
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
        const results = resultsOf($.model.query, $.props.projectId, $.queries);

        if (key === "ArrowDown")
          return $.evolve({ index: Math.min(results.length - 1, $.model.index + 1) });

        if (key === "ArrowUp") return $.evolve({ index: Math.max(0, $.model.index - 1) });

        const picked = results[$.model.index];

        if (key !== "Enter" || picked === undefined) return $.model;

        return $.run(handOver(picked.target)).run(open(picked.target));
      },
      Picked: ($, { target }) => $.run(handOver(target)).run(open(target)),
      ClickedScrim: ($) => $.emit(Events.Closed()),
      Navigated: ($) => $.emit(Events.Closed()),
      Focused: ($) => $.model,
    },
    view: (h, model) => {
      const results = resultsOf(model.query, h.props.projectId, h.queries);
      const named = results.filter((result) => !isAsk(result));
      const asks = results.filter(isAsk);

      return h.div.class("search-layer").children(
        h.button
          .class("sheet-scrim")
          .attr("aria-label", "Close search")
          .on("click", Message.ClickedScrim()),
        h.div
          .class("search-panel")
          .onMount(LayerFocus())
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
                .on("keydown", ({ composing, key }) =>
                  !composing && (key === "ArrowDown" || key === "ArrowUp" || key === "Enter")
                    ? Message.PressedKey({ key })
                    : undefined,
                ),
              h.kbd.class("search-kbd").children("esc"),
            ),
            named.length === 0
              ? h.p
                  .class("search-empty")
                  .children(isSearching(h.queries) ? "Searching" : "Nothing matches.")
              : null,
            results.length === 0
              ? null
              : h.div
                  .class("search-list")
                  .attr("role", "listbox")
                  .children(
                    named.length === 0
                      ? null
                      : h.div
                          .class("search-results")
                          .children(
                            named.map((result, index) =>
                              resultRow(h, result, index === model.index),
                            ),
                          ),
                    asks.length === 0
                      ? null
                      : h.div
                          .class("search-asks")
                          .children(
                            asks.map((result, index) =>
                              resultRow(h, result, named.length + index === model.index),
                            ),
                          ),
                  ),
          ),
      );
    },
  })
  .pipe(Component.provide([ListProjects.layer, ListAllThreads.layer]));
