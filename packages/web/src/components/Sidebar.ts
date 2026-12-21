import { ProjectId } from "@farstep/contract/Ids";
import type { PendingMemory, Project } from "@farstep/contract/Project";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMe, ListPendingMemory, ListProjects, ListThreads } from "../client/Rpc.ts";
import { AppRoute, Section } from "../routes.ts";
import { seenAt } from "./Notifications.ts";
import { MOD, NEW_KEYS } from "../client/Shortcuts.ts";
import { icon, type IconName, stateGlyph } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";

export const SidebarMessage = UiSchema.TaggedEnum({
  ToggledMenu: {},
  ClickedLink: {},
  ClickedCollapse: {},
  ClickedSearch: {},
});

export const SidebarEvents = UiSchema.TaggedEnum({ Navigated: {}, Collapsed: {}, Searched: {} });

type Msg = typeof SidebarMessage.Type;

type H = Html.H<Msg>;

const RECENT_LIMIT = 8;

/** Chats listed under Recents on the home sidebar. */
const CHAT_LIMIT = 30;

const navRow = (
  h: H,
  options: {
    readonly href: string;
    readonly label: string;
    readonly glyph: IconName;
    readonly active: boolean;
    /** Starts a new chat or thread: the shortcut presses this row. */
    readonly fresh?: boolean;
    readonly count?: number;
  },
) =>
  h.a
    .class("side-row", options.active && "selected")
    .attr("href", options.href)
    .attr("aria-current", options.active ? "page" : undefined)
    .attr("data-new", options.fresh === true ? "" : undefined)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      h.span.class("side-icon").children(icon(h, options.glyph)),
      h.span.class("side-label").children(options.label),
      options.fresh === true ? h.span.class("side-hint").children(NEW_KEYS) : null,
      options.count === undefined || options.count === 0
        ? null
        : h.span.class("side-count").children(h.span.class("dot-signal"), String(options.count)),
    );

const threadRow = (h: H, thread: ThreadSummary, selected: boolean, now: number) => {
  const signIn = thread.state === "WaitingOnYou" && thread.reauthUrl !== null;

  return h.a
    .key(thread.id)
    .class("side-row", selected && "selected")
    .attr(
      "href",
      AppRoute.Thread.href({ params: { projectId: thread.projectId, threadId: thread.id } }),
    )
    .attr("aria-current", selected ? "page" : undefined)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      h.span.class("side-icon").children(stateGlyph(h, thread.state, signIn)),
      h.span.class("side-label").children(thread.title),
      signIn
        ? h.span.class("side-meta signal").children("Sign in")
        : h.span.class("side-meta").children(ago(thread.updatedAt, now)),
    );
};

const group = (h: H, label: string, rows: ReadonlyArray<View.Content<Msg, never>>) =>
  rows.length === 0
    ? null
    : h.div
        .key(label)
        .class("side-group")
        .children(h.div.class("side-group-label").children(label), ...rows);

const settingsRow = (
  h: H,
  href: string,
  label: string,
  active: boolean,
  meta?: { readonly text: string; readonly signal: boolean },
) =>
  h.a
    .class("side-row", active && "selected")
    .attr("href", href)
    .attr("aria-current", active ? "page" : undefined)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      h.span.class("side-label").children(label),
      meta === undefined
        ? null
        : h.span.class("side-meta", meta.signal && "signal").children(meta.text),
    );

const settingsSections: ReadonlyArray<Section> = [
  "general",
  "environment",
  "mcp",
  "skills",
  "schedules",
  "credentials",
  "device",
  "account",
  "people",
  "memory",
  "controls",
  "projectControls",
  "generalSkills",
  "preferences",
  "models",
  "usage",
  "runs",
  "integrations",
];

export const SidebarNoDeps = Html.component({
  name: "Sidebar",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
    section: Section,
    unread: Schema.Number,
  }),
  model: Schema.Struct({ menu: Schema.Boolean }),
  message: SidebarMessage,
  events: SidebarEvents,
  queries: {
    projects: { query: ListProjects, args: () => ({}) },
    pendingMemory: { query: ListPendingMemory, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
    threads: {
      query: ListThreads,
      args: ({ props }) =>
        props.projectId === null ? undefined : { projectId: ProjectId.make(props.projectId) },
    },
  },
}).make({
  init: () => ({ menu: false }),
  update: {
    ToggledMenu: ($) => $.evolve({ menu: (open) => !open }),
    ClickedLink: ($) => $.evolve({ menu: false }).emit(SidebarEvents.Navigated()),
    ClickedCollapse: ($) => $.emit(SidebarEvents.Collapsed()),
    ClickedSearch: ($) => $.evolve({ menu: false }).emit(SidebarEvents.Searched()),
  },
  view: (h, model) => {
    const projects = AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []);
    const section = h.props.section;
    const inSettings = settingsSections.includes(section);

    const pendingMemory = AsyncResult.getOrElse(
      h.queries.pendingMemory,
      (): ReadonlyArray<PendingMemory> => [],
    ).length;

    const workProjects = projects.filter((project) => project.kind !== "conversation");

    const chats = projects
      .filter((project) => project.kind === "conversation")
      .toSorted((a, b) => b.createdAt - a.createdAt)
      .slice(0, CHAT_LIMIT);

    /* Account settings have no project in the URL: keep the first project in reach. */
    const current =
      workProjects.find((project) => project.id === h.props.projectId) ??
      (inSettings ? (workProjects[0] ?? null) : null);

    const now = Date.now();

    const threads = AsyncResult.getOrElse(
      h.queries.threads,
      (): ReadonlyArray<ThreadSummary> => [],
    );

    const workers = threads.filter((thread) => thread.kind === "worker");
    const needsYou = workers.filter((thread) => thread.state === "WaitingOnYou");

    /* Unread: threads that changed to need the owner since the inbox was last read. */
    const seen = seenAt();

    const unread = Math.max(
      h.props.unread,
      threads.filter(
        (thread) =>
          (thread.state === "WaitingOnYou" || thread.state === "ReadyForReview") &&
          thread.updatedAt > seen,
      ).length,
    );

    const starred = workers
      .filter((thread) => thread.starred === true && thread.state !== "WaitingOnYou")
      .toSorted((a, b) => b.updatedAt - a.updatedAt);

    const recent = workers
      .filter(
        (thread) =>
          thread.state !== "WaitingOnYou" && thread.state !== "Resolved" && thread.starred !== true,
      )
      .toSorted((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, RECENT_LIMIT);

    const brand = h.div.class("side-brand").children(
      h.button
        .class("brand-button")
        .attr("aria-expanded", model.menu ? "true" : "false")
        .attr("aria-label", "Switch project")
        .on("click", SidebarMessage.ToggledMenu())
        .children(
          h.span.class("brand-tile").attr("aria-hidden", "true").children("F"),
          h.span.class("brand-name").children("Farstep"),
          h.span.class("brand-updown").children(icon(h, "updown", 14, 2)),
        ),
      h.button
        .class("icon-button side-collapse")
        .attr("aria-label", "Collapse sidebar")
        .on("click", SidebarMessage.ClickedCollapse())
        .children(icon(h, "panel")),
      model.menu
        ? h.div.class("menu project-menu").children(
            h.a
              .class("menu-item")
              .attr("href", AppRoute.Home.href())
              .on("click", SidebarMessage.ClickedLink())
              .children(
                icon(h, "pen", 14, 2),
                h.span.class("menu-item-label").children("New chat"),
              ),
            h.div.class("menu-divider"),
            h.div.class("menu-label").children("Projects"),
            ...workProjects.map((project) =>
              h.a
                .key(project.id)
                .class("menu-item", project.id === h.props.projectId && "selected")
                .attr("href", AppRoute.Project.href({ params: { projectId: project.id } }))
                .on("click", SidebarMessage.ClickedLink())
                .children(
                  h.span.class("menu-item-label").children(project.name),
                  project.id === h.props.projectId ? icon(h, "check", 14, 2) : null,
                ),
            ),
            h.div.class("menu-divider"),
            h.a
              .class("menu-item")
              .attr("href", AppRoute.NewProject.href())
              .on("click", SidebarMessage.ClickedLink())
              .children(
                icon(h, "plus", 14, 2),
                h.span.class("menu-item-label").children("New project"),
              ),
          )
        : null,
    );

    const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
    const admin = me?.role === "admin";
    const myName = me?.name ?? "";

    const account = h.a
      .class("side-account")
      .attr("href", AppRoute.Account.href())
      .children(
        h.span.class("avatar").children((myName.trim()[0] ?? "·").toUpperCase()),
        h.span.class("side-account-name").children(myName),
        h.span.class("side-account-meta").children(admin ? "Admin" : "Member"),
      );

    if (inSettings) {
      const expired = current?.mcp.filter((connection) => connection.status === "expired") ?? [];

      return h.div.class("sidebar-inner").children(
        brand,
        h.div.class("side-nav").children(
          navRow(h, {
            href:
              current === null
                ? AppRoute.Home.href()
                : AppRoute.Project.href({ params: { projectId: current.id } }),
            label: "Back to threads",
            glyph: "back",
            active: false,
          }),
        ),
        h.nav
          .class("side-scroll")
          .attr("aria-label", "Settings")
          .children(
            current === null
              ? null
              : group(h, "Project", [
                  settingsRow(
                    h,
                    AppRoute.ProjectSettings.href({ params: { projectId: current.id } }),
                    "General",
                    section === "general",
                  ),
                  settingsRow(
                    h,
                    AppRoute.Environment.href({ params: { projectId: current.id } }),
                    "Environment",
                    section === "environment",
                  ),
                  settingsRow(
                    h,
                    AppRoute.Mcp.href({ params: { projectId: current.id } }),
                    "MCP connections",
                    section === "mcp",
                    expired.length === 0
                      ? undefined
                      : { text: `${expired.length} needs you`, signal: true },
                  ),
                  settingsRow(
                    h,
                    AppRoute.Skills.href({ params: { projectId: current.id } }),
                    "Skills and plugins",
                    section === "skills",
                  ),
                  settingsRow(
                    h,
                    AppRoute.ProjectControls.href({ params: { projectId: current.id } }),
                    "Agent controls",
                    section === "projectControls",
                  ),
                  settingsRow(
                    h,
                    AppRoute.Schedules.href({ params: { projectId: current.id } }),
                    "Scheduled tasks",
                    section === "schedules",
                  ),
                ]),
            group(h, "Account", [
              settingsRow(h, AppRoute.Account.href(), "Profile and sign-in", section === "account"),
              settingsRow(h, AppRoute.Settings.href(), "Credentials", section === "credentials"),
              settingsRow(h, AppRoute.Models.href(), "Models", section === "models"),
              settingsRow(h, AppRoute.Preferences.href(), "Preferences", section === "preferences"),
              settingsRow(
                h,
                AppRoute.Memory.href(),
                "Memory",
                section === "memory",
                pendingMemory === 0
                  ? undefined
                  : { text: `${pendingMemory} to review`, signal: true },
              ),
              settingsRow(h, AppRoute.Controls.href(), "Agent controls", section === "controls"),
              settingsRow(
                h,
                AppRoute.GeneralSkills.href(),
                "Skills and plugins",
                section === "generalSkills",
              ),
              settingsRow(
                h,
                AppRoute.Integrations.href(),
                "Integrations",
                section === "integrations",
              ),
              settingsRow(h, AppRoute.Usage.href(), "Usage", section === "usage"),
              settingsRow(h, AppRoute.Runs.href(), "Run history", section === "runs"),
              settingsRow(h, AppRoute.Device.href(), "This device", section === "device"),
            ]),
            admin
              ? group(h, "Deployment", [
                  settingsRow(h, AppRoute.People.href(), "People", section === "people"),
                ])
              : null,
          ),
        account,
      );
    }

    if (current === null) {
      return h.div.class("sidebar-inner").children(
        brand,
        h.div.class("side-nav").children(
          navRow(h, {
            href: AppRoute.Home.href(),
            label: "New chat",
            glyph: "pen",
            active: section === "home",
            fresh: true,
          }),
          h.button
            .class("side-row")
            .on("click", SidebarMessage.ClickedSearch())
            .children(
              h.span.class("side-icon").children(icon(h, "search")),
              h.span.class("side-label").children("Search"),
              h.span.class("side-hint").children(`${MOD}K`),
            ),
          navRow(h, {
            href: AppRoute.Projects.href(),
            label: "Projects",
            glyph: "overview",
            active: section === "projects" || section === "newProject",
          }),
          navRow(h, {
            href: AppRoute.Settings.href(),
            label: "Settings",
            glyph: "sliders",
            active: false,
          }),
        ),
        h.nav
          .class("side-scroll")
          .attr("aria-label", "Chats and projects")
          .children(
            group(
              h,
              "Projects",
              workProjects.map((project) =>
                h.a
                  .key(project.id)
                  .class("side-row")
                  .attr("href", AppRoute.Project.href({ params: { projectId: project.id } }))
                  .on("click", SidebarMessage.ClickedLink())
                  .children(
                    h.span.class("side-icon").children(icon(h, "chat")),
                    h.span.class("side-label").children(project.name),
                  ),
              ),
            ),
            group(
              h,
              "Recents",
              chats.map((chat) =>
                h.a
                  .key(chat.id)
                  .class("side-row", chat.id === h.props.projectId && "selected")
                  .attr("href", AppRoute.Chat.href({ params: { projectId: chat.id } }))
                  .attr("aria-current", chat.id === h.props.projectId ? "page" : undefined)
                  .on("click", SidebarMessage.ClickedLink())
                  .children(h.span.class("side-label").children(chat.name)),
              ),
            ),
          ),
        account,
      );
    }

    const projectId = current.id;

    return h.div.class("sidebar-inner").children(
      brand,
      h.div.class("side-nav").children(
        navRow(h, {
          href: AppRoute.Project.href({ params: { projectId } }),
          label: "New thread",
          glyph: "pen",
          active: false,
          fresh: true,
        }),
        h.button
          .class("side-row")
          .on("click", SidebarMessage.ClickedSearch())
          .children(
            h.span.class("side-icon").children(icon(h, "search")),
            h.span.class("side-label").children("Search"),
            h.span.class("side-hint").children(`${MOD}K`),
          ),
        navRow(h, {
          href: AppRoute.Overview.href({ params: { projectId } }),
          label: "Overview",
          glyph: "overview",
          active: section === "overview",
        }),
        navRow(h, {
          href: AppRoute.Notifications.href({ params: { projectId } }),
          label: "Notifications",
          glyph: "bell",
          active: section === "notifications",
          count: unread,
        }),
        navRow(h, {
          href: AppRoute.ProjectContext.href({ params: { projectId } }),
          label: "Context",
          glyph: "book",
          active: section === "context",
        }),
        navRow(h, {
          href: AppRoute.ProjectSettings.href({ params: { projectId } }),
          label: "Settings",
          glyph: "sliders",
          active: false,
        }),
      ),
      h.nav
        .class("side-scroll")
        .attr("aria-label", "Threads")
        .children(
          h.a
            .class("side-row side-project", section === "project" && "selected")
            .attr("href", AppRoute.Project.href({ params: { projectId } }))
            .attr("aria-current", section === "project" ? "page" : undefined)
            .on("click", SidebarMessage.ClickedLink())
            .children(
              h.span.class("side-icon").children(icon(h, "chat")),
              h.span.class("side-label").children(current.name),
            ),
          group(
            h,
            "Needs you",
            needsYou.map((thread) => threadRow(h, thread, thread.id === h.props.threadId, now)),
          ),
          group(
            h,
            "Starred",
            starred.map((thread) => threadRow(h, thread, thread.id === h.props.threadId, now)),
          ),
          group(
            h,
            "Recent",
            recent.map((thread) => threadRow(h, thread, thread.id === h.props.threadId, now)),
          ),
          h.a
            .class("side-row side-all")
            .attr("href", AppRoute.Overview.href({ params: { projectId } }))
            .on("click", SidebarMessage.ClickedLink())
            .children("All threads in Overview"),
        ),
      account,
    );
  },
});

export const Sidebar = SidebarNoDeps.pipe(
  Component.provide([ListProjects.layer, ListThreads.layer, ListPendingMemory.layer, GetMe.layer]),
);
