import { ProjectId } from "@farstep/contract/Ids";
import type { Credential } from "@farstep/contract/Credential";
import {
  hueOf,
  iconOf,
  isPinned,
  type PendingMemory,
  type Project,
  ProjectHue,
  ProjectIcon,
} from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { readDraft } from "../client/Drafts.ts";
import {
  DeleteProject,
  GetMe,
  ListCredentials,
  ListPendingMemory,
  ListProjects,
  UpdateProject,
} from "../client/Rpc.ts";
import { FocusField } from "./Focus.ts";
import * as Session from "../client/Session.ts";
import { AppRoute, isAccountSettings, Section } from "../routes.ts";
import { KEYS_KEYS, MOD, NEW_KEYS } from "../client/Shortcuts.ts";
import { icon, mark, type IconName, stateGlyph } from "../ui/Icons.ts";
import { lookPicker } from "../ui/Look.ts";

export const SidebarMessage = UiSchema.TaggedEnum({
  ClickedLink: {},
  ClickedCollapse: {},
  ClickedSearch: {},
  /** A row's own menu: pin it, rename it, and more. */
  ToggledChatMenu: { id: Schema.String },
  ClosedChatMenu: {},
  /** The menu of the person signed in, at the foot of the sidebar. */
  ToggledUserMenu: {},
  ClickedKeys: {},
  ClickedSignOut: {},
  ClickedPin: { id: Schema.String, pinned: Schema.Boolean },
  /** The icon and color of a project, in its menu. */
  AskedLook: {},
  PickedIcon: { id: Schema.String, icon: ProjectIcon },
  PickedHue: { id: Schema.String, hue: ProjectHue },
  ClickedRename: { id: Schema.String, name: Schema.String },
  ChangedName: { name: Schema.String },
  SubmittedName: {},
  CancelledName: {},
  AskedDelete: {},
  ClickedDelete: { id: ProjectId },
  Deleted: { id: Schema.String },
  Saved: {},
  Failed: { reason: Schema.String },
});

export const SidebarEvents = UiSchema.TaggedEnum({
  Navigated: {},
  Collapsed: {},
  Searched: {},
  AskedKeys: {},
});

const Navigation = Router.navigable(AppRoute);

type Msg = typeof SidebarMessage.Type;

type H = Html.H<Msg>;

/** Chats and projects listed under Recents. */
const RECENT_LIMIT = 30;

const DAY = 86_400_000;

/** A credential that stopped, or that the owner must renew within 30 days. */
const needsRenewal = (credential: Credential, now: number) =>
  credential.status === "failed" ||
  credential.status === "expiring" ||
  (credential.expiresAt !== null && credential.expiresAt - now < 30 * DAY);

/** The newest work first. */
const activeAt = (project: Project) => project.activeAt ?? project.createdAt;

const navRow = (
  h: H,
  options: {
    readonly href: string;
    readonly label: string;
    readonly glyph: IconName;
    readonly active: boolean;
    /** Starts a new chat: the shortcut presses this row. */
    readonly fresh?: boolean;
  },
) =>
  h.a
    .class("side-row", options.active && "selected")
    .attr("href", options.href)
    .attr("aria-current", options.active ? "page" : undefined)
    .attr("data-new", options.fresh === true ? "" : undefined)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      h.span.class("side-icon").children(icon(h, options.glyph, 18)),
      h.span.class("side-label").children(options.label),
      options.fresh === true ? h.span.class("side-hint").children(NEW_KEYS) : null,
    );

/** The mark on a project or chat that works, needs the owner or has work to review. */
const rowMark = (h: H, project: Project) => {
  if (project.state === "WaitingOnYou")
    return h.span.class("dot-signal").attr("role", "img").attr("aria-label", "Needs you");

  if (project.state === "Working" || project.state === "Landing")
    return h.span
      .class("side-working")
      .attr("role", "img")
      .attr("aria-label", "Working")
      .children(stateGlyph(h, "Working"));

  if (project.state === "ReadyForReview")
    return h.span
      .class("side-working")
      .attr("role", "img")
      .attr("aria-label", "Ready for review")
      .children(stateGlyph(h, "ReadyForReview"));

  return null;
};

type RowUi = {
  readonly chatMenu: string | null;
  readonly confirmDelete: boolean;
  readonly choosingLook: boolean;
  readonly renaming: { readonly id: string; readonly name: string } | null;
};

const menuItem = (h: H, glyph: IconName, label: string, message: Msg, danger = false) =>
  h.button
    .key(label)
    .class("msg-menu-item", danger && "danger")
    .attr("type", "button")
    .attr("role", "menuitem")
    .on("click", message)
    .children(icon(h, glyph, 15), label);

/** The menu of a row. A chat can be deleted here; a project has more to lose, so its settings do that. */
const rowMenu = (h: H, project: Project, ui: RowUi) => {
  const pinned = isPinned(project);

  if (ui.confirmDelete)
    return [
      h.p
        .class("thread-menu-warn")
        .children("Delete this chat and its files? This cannot be undone."),
      menuItem(h, "trash", "Delete chat", SidebarMessage.ClickedDelete({ id: project.id }), true),
    ];

  if (ui.choosingLook)
    return lookPicker(h, project, {
      hue: (hue) => SidebarMessage.PickedHue({ id: project.id, hue }),
      icon: (name) => SidebarMessage.PickedIcon({ id: project.id, icon: name }),
    });

  return [
    menuItem(
      h,
      "pin",
      pinned ? "Unpin" : "Pin",
      SidebarMessage.ClickedPin({ id: project.id, pinned: !pinned }),
    ),
    menuItem(
      h,
      "pen",
      "Rename",
      SidebarMessage.ClickedRename({ id: project.id, name: project.name }),
    ),
    project.kind === "conversation"
      ? null
      : menuItem(h, iconOf(project), "Icon and color", SidebarMessage.AskedLook()),
    h.a
      .key("people")
      .class("msg-menu-item")
      .attr("role", "menuitem")
      .attr("href", AppRoute.ProjectPeople.href({ params: { projectId: project.id } }))
      .on("click", SidebarMessage.ClickedLink())
      .children(
        icon(h, "people", 15),
        project.sharing === undefined ? "Share with people" : "People",
      ),
    project.kind === "conversation"
      ? menuItem(h, "trash", "Delete", SidebarMessage.AskedDelete(), true)
      : h.a
          .key("settings")
          .class("msg-menu-item")
          .attr("role", "menuitem")
          .attr("href", AppRoute.ProjectSettings.href({ params: { projectId: project.id } }))
          .on("click", SidebarMessage.ClickedLink())
          .children(icon(h, "gear", 15), "Project settings"),
  ];
};

/**
 * One project or chat: its name, what it does now, and on hover a menu. A
 * project's row stays selected on every page of that project.
 */
const projectRow = (
  h: H,
  project: Project,
  at: { readonly projectId: string | null; readonly section: Section },
  ui: RowUi,
) => {
  const chat = project.kind === "conversation";
  const selected = project.id === at.projectId;

  if (ui.renaming?.id === project.id)
    return h.form
      .key(project.id)
      .class("side-rename")
      .on("submit", SidebarMessage.SubmittedName(), { preventDefault: true })
      .children(
        h.input
          .class("input side-rename-input")
          .onMount(FocusField())
          .attr("aria-label", chat ? "Chat name" : "Project name")
          .attr("maxlength", "200")
          .value(ui.renaming.name)
          .on("input", ({ value }) => SidebarMessage.ChangedName({ name: value }))
          .on("blur", SidebarMessage.SubmittedName())
          .on("keydown", ({ key }) =>
            key === "Escape" ? SidebarMessage.CancelledName() : undefined,
          ),
      );

  const open = ui.chatMenu === project.id;
  const draft = !selected && readDraft(project.orchestratorId).trim() !== "";
  const here = at.section === "chat" || at.section === "project" ? "page" : "true";
  const params = { projectId: project.id };

  return h.div
    .key(project.id)
    .class("side-chat", open && "side-chat-open")
    .children(
      h.a
        .class("side-row", selected && "selected")
        .attr("href", chat ? AppRoute.Chat.href({ params }) : AppRoute.Project.href({ params }))
        .attr("aria-current", selected ? here : undefined)
        .on("click", SidebarMessage.ClickedLink())
        .children(
          // A chat is its name alone: the same mark on every row says nothing.
          chat
            ? null
            : h.span
                .class("side-icon", `project-icon hue-${hueOf(project)}`)
                .children(icon(h, iconOf(project), 18)),
          h.span.class("side-label").children(project.name),
          project.sharing === undefined
            ? null
            : h.span
                .class("side-shared")
                .attr("role", "img")
                .attr("aria-label", "Shared")
                .attr("title", "Shared with people")
                .children(icon(h, "people", 13)),
          draft ? h.span.class("side-meta").children("Draft") : null,
          rowMark(h, project),
        ),
      h.button
        .class("side-more")
        .attr("type", "button")
        .attr("aria-label", `More for ${project.name}`)
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", open ? "true" : "false")
        .on("click", SidebarMessage.ToggledChatMenu({ id: project.id }))
        .children(icon(h, "more", 16)),
      open
        ? h.button
            .class("menu-scrim")
            .attr("type", "button")
            .attr("tabindex", "-1")
            .attr("aria-label", "Close menu")
            .on("click", SidebarMessage.ClosedChatMenu())
        : null,
      open
        ? h.div
            .class("msg-menu side-chat-menu")
            .attr("role", "menu")
            .children(rowMenu(h, project, ui))
        : null,
    );
};

const group = (h: H, label: string, rows: ReadonlyArray<View.Content<Msg, never>>) =>
  rows.length === 0
    ? null
    : h.div
        .key(label)
        .class("side-group")
        .children(h.div.class("side-group-label").children(label), ...rows);

/** A page of the account's settings, from the menu of the person signed in. */
const userMenuLink = (h: H, href: string, glyph: IconName, label: string, meta?: string) =>
  h.a
    .key(label)
    .class("msg-menu-item")
    .attr("role", "menuitem")
    .attr("href", href)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      icon(h, glyph, 15),
      h.span.class("side-label").children(label),
      meta === undefined ? null : h.span.class("side-meta signal").children(meta),
    );

/** Everything that belongs to the person and not to one project. */
const userMenu = (h: H, email: string, renewals: number) =>
  h.div
    .class("msg-menu user-menu")
    .attr("role", "menu")
    .children(
      email === "" ? null : h.div.class("user-menu-email").children(email),
      userMenuLink(
        h,
        AppRoute.Settings.href(),
        "gear",
        "Settings",
        renewals === 0 ? undefined : `${renewals} to renew`,
      ),
      userMenuLink(h, AppRoute.Account.href(), "person", "Profile and sign-in"),
      userMenuLink(h, AppRoute.Usage.href(), "chart", "Usage"),
      userMenuLink(h, AppRoute.Device.href(), "device", "This device"),
      h.button
        .class("msg-menu-item")
        .attr("type", "button")
        .attr("role", "menuitem")
        .on("click", SidebarMessage.ClickedKeys())
        .children(
          icon(h, "menu", 15),
          h.span.class("side-label").children("Keyboard shortcuts"),
          h.span.class("side-meta").children(KEYS_KEYS),
        ),
      h.div.class("user-menu-line").attr("role", "separator"),
      menuItem(h, "logOut", "Sign out", SidebarMessage.ClickedSignOut()),
    );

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

export const SidebarNoDeps = Html.component({
  name: "Sidebar",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
    section: Section,
    /** Where "Back to app" goes from the account's settings. */
    back: Schema.String,
  }),
  model: Schema.Struct({
    /** The chat or project whose menu is open, and if it asks to confirm a delete. */
    chatMenu: Schema.NullOr(Schema.String),
    userMenu: Schema.Boolean,
    confirmDelete: Schema.Boolean,
    choosingLook: Schema.Boolean,
    /** The chat or project being renamed, with the name typed so far. */
    renaming: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
    error: Schema.NullOr(Schema.String),
  }),
  message: SidebarMessage,
  events: SidebarEvents,
  queries: {
    projects: { query: ListProjects, args: () => ({}) },
    pendingMemory: { query: ListPendingMemory, args: () => ({}) },
    me: { query: GetMe, args: () => ({}) },
    credentials: { query: ListCredentials, args: () => ({}) },
  },
}).make({
  init: () => ({
    chatMenu: null,
    userMenu: false,
    confirmDelete: false,
    choosingLook: false,
    renaming: null,
    error: null,
  }),
  update: {
    ToggledChatMenu: ($, { id }) =>
      $.evolve({
        chatMenu: $.model.chatMenu === id ? null : id,
        confirmDelete: false,
        choosingLook: false,
        error: null,
      }),
    ClosedChatMenu: ($) => $.evolve({ chatMenu: null, confirmDelete: false }),
    ToggledUserMenu: ($) => $.evolve({ userMenu: (open) => !open, chatMenu: null }),
    ClickedKeys: ($) => $.evolve({ userMenu: false }).emit(SidebarEvents.AskedKeys()),
    ClickedSignOut: ($) =>
      $.evolve({ userMenu: false }).run(Session.SignOut.make().pipe(Command.asNoop)),
    ClickedPin: ($, { id, pinned }) =>
      $.evolve({ chatMenu: null, error: null }).run(
        UpdateProject.make({ projectId: ProjectId.make(id), pinned }).pipe(
          Command.match({
            onSuccess: () => SidebarMessage.Saved(),
            onFailure: () =>
              SidebarMessage.Failed({
                reason: pinned ? "Could not pin it." : "Could not unpin it.",
              }),
          }),
        ),
      ),
    AskedLook: ($) => $.evolve({ choosingLook: true }),
    PickedIcon: ($, { id, icon: name }) =>
      $.run(
        UpdateProject.make({ projectId: ProjectId.make(id), icon: name }).pipe(
          Command.match({
            onSuccess: () => SidebarMessage.Saved(),
            onFailure: () => SidebarMessage.Failed({ reason: "Could not save the icon." }),
          }),
        ),
      ),
    PickedHue: ($, { id, hue }) =>
      $.run(
        UpdateProject.make({ projectId: ProjectId.make(id), hue }).pipe(
          Command.match({
            onSuccess: () => SidebarMessage.Saved(),
            onFailure: () => SidebarMessage.Failed({ reason: "Could not save the color." }),
          }),
        ),
      ),
    ClickedRename: ($, { id, name }) => $.evolve({ chatMenu: null, renaming: { id, name } }),
    ChangedName: ($, { name }) =>
      $.model.renaming === null
        ? $.model
        : $.evolve({ renaming: { id: $.model.renaming.id, name } }),
    CancelledName: ($) => $.evolve({ renaming: null }),
    SubmittedName: ($) => {
      const { renaming } = $.model;
      const closed = $.evolve({ renaming: null });

      if (renaming === null || renaming.name.trim() === "") return closed;

      return closed.run(
        UpdateProject.make({
          projectId: ProjectId.make(renaming.id),
          name: renaming.name.trim(),
        }).pipe(
          Command.match({
            onSuccess: () => SidebarMessage.Saved(),
            onFailure: () => SidebarMessage.Failed({ reason: "Could not save the name." }),
          }),
        ),
      );
    },
    AskedDelete: ($) => $.evolve({ confirmDelete: true }),
    ClickedDelete: ($, { id }) =>
      $.evolve({ chatMenu: null, confirmDelete: false }).run(
        DeleteProject.make({ projectId: id }).pipe(
          Command.match({
            onSuccess: () => SidebarMessage.Deleted({ id }),
            onFailure: () => SidebarMessage.Failed({ reason: "Could not delete the chat." }),
          }),
        ),
      ),
    // The page of a chat that is gone has nothing to show.
    Deleted: ($, { id }) =>
      $.props.projectId === id
        ? $.run(Navigation.Home.push({}).pipe(Command.map(() => SidebarMessage.Saved())))
        : $.model,
    Saved: ($) => $.model,
    Failed: ($, { reason }) => $.evolve({ error: reason }),
    ClickedLink: ($) =>
      $.evolve({ chatMenu: null, userMenu: false }).emit(SidebarEvents.Navigated()),
    ClickedCollapse: ($) => $.emit(SidebarEvents.Collapsed()),
    ClickedSearch: ($) => $.emit(SidebarEvents.Searched()),
  },
  view: (h, model) => {
    const projects = AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []);
    const section = h.props.section;
    const inSettings = isAccountSettings(section);

    const pendingMemory = AsyncResult.getOrElse(
      h.queries.pendingMemory,
      (): ReadonlyArray<PendingMemory> => [],
    ).length;

    const pinned = projects.filter(isPinned).toSorted((a, b) => b.createdAt - a.createdAt);

    /* The page on show keeps its row, however old it is. */
    const recents = projects
      .filter((project) => !isPinned(project))
      .toSorted((a, b) => activeAt(b) - activeAt(a))
      .filter((project, index) => index < RECENT_LIMIT || project.id === h.props.projectId);

    const now = Date.now();

    const renewals = AsyncResult.getOrElse(
      h.queries.credentials,
      (): ReadonlyArray<Credential> => [],
    ).filter((credential) => needsRenewal(credential, now)).length;

    const brand = h.div.class("side-brand").children(
      h.a
        .class("brand-link")
        .attr("href", AppRoute.Home.href())
        .on("click", SidebarMessage.ClickedLink())
        .children(
          h.span.class("brand-mark").attr("aria-hidden", "true").children(mark(h, 26)),
          h.span.class("brand-name").children("Farstep"),
        ),
      h.button
        .class("icon-button side-collapse")
        .attr("aria-label", "Collapse sidebar")
        .on("click", SidebarMessage.ClickedCollapse())
        .children(icon(h, "panel")),
    );

    const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
    const admin = me?.role === "admin";
    const myName = me?.name ?? "";

    const account = h.div.class("side-account").children(
      h.button
        .class("side-account-button", model.userMenu && "open")
        .attr("type", "button")
        .attr("aria-label", renewals === 0 ? "Your menu" : `Your menu, ${renewals} to renew`)
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", model.userMenu ? "true" : "false")
        .on("click", SidebarMessage.ToggledUserMenu())
        .children(
          h.span.class("avatar").children((myName.trim()[0] ?? "·").toUpperCase()),
          h.span
            .class("side-account-name")
            .children(
              myName,
              h.span.class("side-account-meta").children(` · ${admin ? "Admin" : "Member"}`),
            ),
          renewals === 0 ? icon(h, "updown", 14) : h.span.class("dot-signal"),
        ),
      model.userMenu
        ? h.button
            .class("menu-scrim")
            .attr("type", "button")
            .attr("tabindex", "-1")
            .attr("aria-label", "Close menu")
            .on("click", SidebarMessage.ToggledUserMenu())
        : null,
      model.userMenu ? userMenu(h, me?.email ?? "", renewals) : null,
    );

    if (inSettings) {
      return h.div.class("sidebar-inner").children(
        brand,
        h.div.class("side-nav").children(
          navRow(h, {
            href: h.props.back,
            label: "Back to app",
            glyph: "back",
            active: false,
          }),
        ),
        h.nav
          .class("side-scroll")
          .attr("aria-label", "Settings")
          .children(
            group(h, "Account", [
              settingsRow(h, AppRoute.Account.href(), "Profile and sign-in", section === "account"),
              settingsRow(
                h,
                AppRoute.Settings.href(),
                "Credentials",
                section === "credentials",
                renewals === 0 ? undefined : { text: `${renewals} to renew`, signal: true },
              ),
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
                  settingsRow(
                    h,
                    AppRoute.Organization.href(),
                    "Organization",
                    section === "organization",
                  ),
                ])
              : null,
          ),
        account,
      );
    }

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
            h.span.class("side-icon").children(icon(h, "search", 18)),
            h.span.class("side-label").children("Search"),
            h.span.class("side-hint").children(`${MOD}K`),
          ),
        navRow(h, {
          href: AppRoute.Projects.href(),
          label: "Projects",
          glyph: "projects",
          active: section === "projects" || section === "newProject",
        }),
      ),
      h.nav
        .class("side-scroll")
        .attr("aria-label", "Projects and chats")
        .children(
          group(
            h,
            "Pinned",
            pinned.map((project) => projectRow(h, project, h.props, model)),
          ),
          group(
            h,
            "Recents",
            recents.map((project) => projectRow(h, project, h.props, model)),
          ),
          model.error === null
            ? null
            : h.div.class("side-error").attr("role", "alert").children(model.error),
        ),
      account,
    );
  },
});

export const Sidebar = SidebarNoDeps.pipe(
  Component.provide([
    UpdateProject.layer,
    DeleteProject.layer,
    ListProjects.layer,
    ListCredentials.layer,
    ListPendingMemory.layer,
    GetMe.layer,
  ]),
);
