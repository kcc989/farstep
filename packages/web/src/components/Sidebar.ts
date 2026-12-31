import { ProjectId } from "@farstep/contract/Ids";
import { type Inbox, inboxCount } from "@farstep/contract/Inbox";
import type { Credential } from "@farstep/contract/Credential";
import {
  hueOf,
  iconOf,
  isPinned,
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
  GetInbox,
  GetMe,
  ListCredentials,
  ListProjects,
  UpdateProject,
} from "../client/Rpc.ts";
import { UpdateLine } from "./DeploymentUpdate.ts";
import { FocusField } from "./Focus.ts";
import * as Session from "../client/Session.ts";
import { Trail, Way } from "../client/Trail.ts";
import { AppRoute, Section } from "../routes.ts";
import { KEYS_KEYS, MOD, NEW_KEYS } from "../client/Shortcuts.ts";
import { arrows } from "../ui/Arrows.ts";
import { icon, mark, type IconName, stateGlyph } from "../ui/Icons.ts";
import { lookPicker } from "../ui/Look.ts";
import { LayerFocus } from "./LayerFocus.ts";

export const SidebarMessage = UiSchema.TaggedEnum({
  ClickedLink: {},
  ClickedCollapse: {},
  ClickedArrow: { way: Way },
  ClickedSearch: {},
  /** A row's own menu: pin it, rename it, and more. */
  ToggledChatMenu: { id: Schema.String },
  ClosedChatMenu: {},
  /** The menu of the person signed in, at the foot of the sidebar. */
  ToggledUserMenu: {},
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
  Traveled: { way: Way },
  Searched: {},
});

const Navigation = Router.navigable(AppRoute);

type Msg = typeof SidebarMessage.Type;

type H = Html.H<Msg>;

/** Chats and projects listed under Recents. */
const RECENT_LIMIT = 30;

const DAY = 86_400_000;

/** A credential that stopped, or that the owner must renew within 30 days. */
export const needsRenewal = (credential: Credential, now: number) =>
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
    /** How many things in it need the person or are there to read. */
    readonly count?: number;
    /** Also in the bar of a phone (`PhoneBar.ts`), so the menu there does without it. */
    readonly inBar?: boolean;
  },
) =>
  h.a
    .class("side-row", options.active && "selected", options.inBar === true && "side-in-bar")
    .attr("href", options.href)
    .attr("aria-current", options.active ? "page" : undefined)
    .attr("data-new", options.fresh === true ? "" : undefined)
    .on("click", SidebarMessage.ClickedLink())
    .children(
      h.span.class("side-icon").children(icon(h, options.glyph, 18)),
      h.span.class("side-label").children(options.label),
      options.fresh === true ? h.span.class("side-hint").children(NEW_KEYS) : null,
      options.count === undefined || options.count === 0
        ? null
        : h.span
            .class("side-count")
            .attr("aria-label", `${options.count} need you or are unread`)
            .children(String(options.count)),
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
  inbox: Inbox | null | undefined,
) => {
  const chat = project.kind === "conversation";
  const selected = project.id === at.projectId;

  // The chat on show is read a moment after its answer comes. A project has its threads for this.
  const unread =
    chat &&
    !selected &&
    inbox?.unread?.some(({ threadId }) => threadId === project.orchestratorId) === true;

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
          rowMark(h, project) ??
            (unread
              ? h.span.class("dot-signal").attr("role", "img").attr("aria-label", "Unread")
              : null),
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
            .onMount(LayerFocus())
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
const userMenuLink = (
  h: H,
  href: string,
  glyph: IconName,
  label: string,
  meta: View.Input<Msg, never> = null,
) =>
  h.a
    .key(label)
    .class("msg-menu-item")
    .attr("role", "menuitem")
    .attr("href", href)
    .on("click", SidebarMessage.ClickedLink())
    .children(icon(h, glyph, 15), h.span.class("side-label").children(label), meta);

/** Everything that belongs to the person and not to one project. */
const userMenu = (h: H, email: string, renewals: number) =>
  h.div
    .class("msg-menu user-menu")
    .onMount(LayerFocus())
    .attr("role", "menu")
    .children(
      email === "" ? null : h.div.class("user-menu-email").children(email),
      userMenuLink(
        h,
        // A sign-in to renew is what the person comes for.
        renewals === 0 ? AppRoute.General.href() : AppRoute.Models.href(),
        "gear",
        "Settings",
        renewals === 0 ? null : h.span.class("side-meta signal").children(`${renewals} to renew`),
      ),
      userMenuLink(h, AppRoute.Usage.href(), "chart", "Usage"),
      userMenuLink(
        h,
        AppRoute.Shortcuts.href(),
        "keyboard",
        "Keyboard shortcuts",
        h.span.class("side-meta").children(KEYS_KEYS),
      ),
      h.div.class("user-menu-line").attr("role", "separator"),
      menuItem(h, "logOut", "Sign out", SidebarMessage.ClickedSignOut()),
    );

export const SidebarNoDeps = Html.component({
  name: "Sidebar",
  props: Schema.Struct({
    projectId: Schema.NullOr(Schema.String),
    threadId: Schema.NullOr(Schema.String),
    section: Section,
    trail: Schema.NullOr(Trail),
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
    inbox: { query: GetInbox, args: () => ({}) },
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
    ClickedArrow: ($, { way }) => $.emit(SidebarEvents.Traveled({ way })),
    ClickedSearch: ($) => $.emit(SidebarEvents.Searched()),
  },
  view: (h, model) => {
    const projects = AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []);
    const section = h.props.section;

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
    );

    const bar = h.div
      .class("side-bar")
      .children(
        h.button
          .class("icon-button side-collapse")
          .attr("aria-label", "Collapse sidebar")
          .on("click", SidebarMessage.ClickedCollapse())
          .children(icon(h, "panel")),
        h.div
          .class("side-arrows")
          .children(arrows(h, h.props.trail, (way) => SidebarMessage.ClickedArrow({ way }))),
      );

    const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;
    const admin = me?.role === "admin";
    const myName = me?.name ?? "";

    const inbox = AsyncResult.getOrElse(h.queries.inbox, () => null);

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
            .class("side-account-who")
            .children(
              h.span.class("side-account-name").children(myName),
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

    return h.div.class("sidebar-inner").children(
      bar,
      brand,
      h.div.class("side-nav").children(
        navRow(h, {
          href: AppRoute.Home.href(),
          label: "New chat",
          glyph: "pen",
          active: section === "home",
          fresh: true,
          inBar: true,
        }),
        h.button
          .class("side-row side-in-bar")
          .on("click", SidebarMessage.ClickedSearch())
          .children(
            h.span.class("side-icon").children(icon(h, "search", 18)),
            h.span.class("side-label").children("Search"),
            h.span.class("side-hint").children(`${MOD}K`),
          ),
        navRow(h, {
          href: AppRoute.Inbox.href(),
          label: "Inbox",
          glyph: "inbox",
          active: section === "inbox",
          inBar: true,
          count: inbox === null || inbox === undefined ? 0 : inboxCount(inbox),
        }),
        navRow(h, {
          href: AppRoute.Projects.href(),
          label: "Projects",
          glyph: "projects",
          active: section === "projects" || section === "newProject",
          inBar: true,
        }),
        navRow(h, {
          href: AppRoute.Plugins.href(),
          label: "Plugins",
          glyph: "plug",
          active: section === "plugins" && h.props.projectId === null,
        }),
      ),
      h.nav
        .class("side-scroll")
        .attr("aria-label", "Projects and chats")
        .children(
          group(
            h,
            "Pinned",
            pinned.map((project) => projectRow(h, project, h.props, model, inbox)),
          ),
          group(
            h,
            "Recents",
            recents.map((project) => projectRow(h, project, h.props, model, inbox)),
          ),
          model.error === null
            ? null
            : h.div.class("side-error").attr("role", "alert").children(model.error),
        ),
      UpdateLine(h, {
        key: "update",
        onEmit: { Navigated: () => SidebarMessage.ClickedLink() },
      }),
      account,
    );
  },
});

export const Sidebar = SidebarNoDeps.pipe(
  Component.provide([
    UpdateProject.layer,
    DeleteProject.layer,
    ListProjects.layer,
    GetInbox.layer,
    ListCredentials.layer,
    GetMe.layer,
  ]),
);
