import { CONSENT_PAGE } from "@farstep/contract/OutsideAgent";
import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/** Every page of the app. Build links with `href`, never by hand. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  /** What needs the person, of all projects. */
  Inbox: Route.make("/inbox"),
  Projects: Route.make("/projects"),
  Chat: Route.make("/c/:projectId", { params: { projectId: Schema.String } }),
  NewProject: Route.make("/new"),
  /** Carries this sign-in to another address of the deployment (`?to=<origin>`). */
  SignInOn: Route.make("/sign-in-on"),
  /** An outside agent asks for access to projects, with the query of its OAuth request. */
  ConnectAgent: Route.make(CONSENT_PAGE),
  /** The welcome flow: model, GitHub and Linear, Cloudflare, preferences, first chat. */
  Welcome: Route.make("/welcome"),
  /** Models, by the address that sign-in links and OpenRouter's way back use. */
  Settings: Route.make("/settings"),
  General: Route.make("/settings/general"),
  /** General, by its old address. */
  Device: Route.make("/settings/device"),
  Account: Route.make("/settings/account"),
  Team: Route.make("/settings/team"),
  People: Route.make("/settings/people"),
  Organization: Route.make("/settings/organization"),
  Memory: Route.make("/settings/memory"),
  Controls: Route.make("/settings/controls"),
  /** Plugins, by the addresses it had in the settings: this one, Mcp and Skills. */
  GeneralSkills: Route.make("/settings/skills"),
  Preferences: Route.make("/settings/preferences"),
  Models: Route.make("/settings/models"),
  /** MCP connections, skills and plugins: of the person, or as one project uses them. */
  Plugins: Route.make("/plugins"),
  PluginsTab: Route.make("/plugins/:tab", { params: { tab: Schema.String } }),
  ProjectPlugins: Route.make("/p/:projectId/plugins", { params: { projectId: Schema.String } }),
  ProjectPluginsTab: Route.make("/p/:projectId/plugins/:tab", {
    params: { projectId: Schema.String, tab: Schema.String },
  }),
  Usage: Route.make("/settings/usage"),
  Shortcuts: Route.make("/settings/shortcuts"),
  Runs: Route.make("/settings/runs"),
  Tools: Route.make("/settings/tools"),
  /** Tools and Team, by the addresses of the pages they took in. */
  Integrations: Route.make("/settings/integrations"),
  Project: Route.make("/p/:projectId", { params: { projectId: Schema.String } }),
  ProjectSettings: Route.make("/p/:projectId/settings", { params: { projectId: Schema.String } }),
  /** Who works in the project. */
  ProjectPeople: Route.make("/p/:projectId/people", { params: { projectId: Schema.String } }),
  /** The project's own memory, in its settings. */
  ProjectMemory: Route.make("/p/:projectId/memory", { params: { projectId: Schema.String } }),
  Environment: Route.make("/p/:projectId/environment", {
    params: { projectId: Schema.String },
  }),
  Mcp: Route.make("/p/:projectId/mcp", { params: { projectId: Schema.String } }),
  ProjectControls: Route.make("/p/:projectId/controls", {
    params: { projectId: Schema.String },
  }),
  ReviewAgents: Route.make("/p/:projectId/review-agents", {
    params: { projectId: Schema.String },
  }),
  Deploys: Route.make("/p/:projectId/deploys", { params: { projectId: Schema.String } }),
  Automations: Route.make("/p/:projectId/automations", {
    params: { projectId: Schema.String },
  }),
  /** Automations, by the address from when they were scheduled tasks. */
  Schedules: Route.make("/p/:projectId/schedules", { params: { projectId: Schema.String } }),
  Skills: Route.make("/p/:projectId/skills", { params: { projectId: Schema.String } }),
  Thread: Route.make("/p/:projectId/t/:threadId", {
    params: { projectId: Schema.String, threadId: Schema.String },
  }),
  /** The checks and deploys of one repository stored in Farstep. */
  Checks: Route.make("/p/:projectId/checks/:repository", {
    params: { projectId: Schema.String, repository: Schema.String },
  }),
  /** The run history of one thread. */
  ThreadRuns: Route.make("/p/:projectId/t/:threadId/runs", {
    params: { projectId: Schema.String, threadId: Schema.String },
  }),
  Artifact: Route.make("/p/:projectId/a/:artifactId", {
    params: { projectId: Schema.String, artifactId: Schema.String },
  }),
  /** A read-only shared thread. Opens with no sign-in. */
  Shared: Route.make("/s/:token", { params: { token: Schema.String } }),
  NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

/** After the address of a thread: its changes are open beside the chat. */
export const CHANGES_HASH = "#changes";

/** After the address of a thread: the attempts at its task are open in place of the chat. */
export const ATTEMPTS_HASH = "#attempts";

/** Which changes of a thread are open. */
export interface ChangesPlace {
  /** Of a thread that changed several repositories: this one. Null: its main change. */
  readonly repository: string | null;
  /** One that newer work replaced, as `changeKey` names it. Null: the newest. */
  readonly change: string | null;
}

/** `CHANGES_HASH` with the changes that it opens. */
export const changesHash = ({ change, repository }: ChangesPlace) =>
  `${CHANGES_HASH}${repository === null ? "" : `=${encodeURIComponent(repository)}`}${change === null ? "" : `&change=${encodeURIComponent(change)}`}`;

/** After the address of a reviewer's thread: the run that is on show, by its `startedAt`. */
export const runHash = (run: number) => `#run=${run}`;

export const runIn = (hash: string) => {
  const run = /^#run=(\d+)$/.exec(hash)?.[1];

  return run === undefined ? null : Number(run);
};

/** Which changes a hash opens; null when it opens none. */
export const changesIn = (hash: string): ChangesPlace | null => {
  const found = /^#changes(?:=([^&]*))?(?:&change=(.*))?$/.exec(hash);

  if (found === null) return null;

  try {
    const [, repository, change] = found.map((part) =>
      part === undefined ? null : decodeURIComponent(part),
    );

    return { repository: repository ?? null, change: change ?? null };
  } catch {
    // A person can cut an address in the middle of a sign.
    return { repository: null, change: null };
  }
};

/**
 * The parts of a project's settings. The window has an address for each one, and stands over the
 * page it was opened on. Keep them few: what a person can say in the project chat needs no control.
 */
export const ProjectSection = Schema.Literals([
  "general",
  "projectPeople",
  "projectMemory",
  "environment",
  "plugins",
]);

export type ProjectSection = typeof ProjectSection.Type;

/** The ones that the window lists at the left, in order. */
export const PROJECT_TABS = ProjectSection.literals;

/** The project settings a route shows, or null on every other page. */
export const projectSettingsOf = (
  route: AppRoute,
): { readonly projectId: string; readonly section: ProjectSection } | null => {
  const { projectId, section } = focusOf(route);

  return projectId !== null && Schema.is(ProjectSection)(section) ? { projectId, section } : null;
};

/** The pages of the account's settings, in the order the window lists them. */
export const SettingsSection = Schema.Literals([
  "general",
  "preferences",
  "models",
  "tools",
  "shortcuts",
  "account",
  "usage",
  "team",
]);

export type SettingsSection = typeof SettingsSection.Type;

/** A page that opens from a section and has a way back to it. */
export const SettingsPart = Schema.Literals(["memory"]);

export type SettingsPart = typeof SettingsPart.Type;

export interface SettingsPlace {
  readonly section: SettingsSection;
  readonly part: SettingsPart | null;
}

const place = (section: SettingsSection, part: SettingsPart | null = null): SettingsPlace => ({
  section,
  part,
});

const { guards } = AppRoute;

const settingsPlaces: ReadonlyArray<
  readonly [is: (route: AppRoute) => boolean, place: SettingsPlace]
> = [
  [guards.General, place("general")],
  [guards.Device, place("general")],
  [guards.Preferences, place("preferences")],
  [guards.Memory, place("preferences", "memory")],
  [guards.Settings, place("models")],
  [guards.Models, place("models")],
  [guards.Tools, place("tools")],
  [guards.Integrations, place("tools")],
  [guards.Controls, place("tools")],
  [guards.Shortcuts, place("shortcuts")],
  [guards.Account, place("account")],
  [guards.Usage, place("usage")],
  [guards.Team, place("team")],
  [guards.People, place("team")],
  [guards.Organization, place("team")],
];

/** The account settings a route shows, or null on every other page. */
export const accountSettingsOf = (route: AppRoute): SettingsPlace | null =>
  settingsPlaces.find(([is]) => is(route))?.[1] ?? null;

/** A page to go back to: no window over a page, and no step of a sign-in. */
export const isPlace = (route: AppRoute) =>
  focusOf(route).section !== "none" &&
  !guards.NewProject(route) &&
  projectSettingsOf(route) === null;

/** The parts of the Plugins page. */
export const PluginsTab = Schema.Literals(["connections", "skills", "plugins", "changes"]);

export type PluginsTab = typeof PluginsTab.Type;

/** What Plugins shows for a route: a page, or a project's in its settings. Else null. */
export const pluginsOf = (
  route: AppRoute,
): { readonly projectId: string | null; readonly tab: PluginsTab } | null => {
  const { projectId, section } = focusOf(route);

  if (section !== "plugins") return null;

  if (guards.Skills(route) || guards.GeneralSkills(route)) return { projectId, tab: "skills" };

  const named =
    guards.PluginsTab(route) || guards.ProjectPluginsTab(route) ? route.params.tab : "connections";

  return { projectId, tab: Schema.is(PluginsTab)(named) ? named : "connections" };
};

/** Which part of the app a route belongs to: picks the sidebar's mode and its selected row. */
export const Section = Schema.Literals([
  "home",
  "inbox",
  "projects",
  "chat",
  "newProject",
  "project",
  "thread",
  "general",
  "projectPeople",
  "projectMemory",
  "environment",
  "plugins",
  "runs",
  "artifact",
  "none",
]);

export type Section = typeof Section.Type;

const nowhere = { projectId: null, threadId: null, section: "none" as const };

/** The project, thread and section a route points at. */
export const focusOf = (
  route: AppRoute,
): { projectId: string | null; threadId: string | null; section: Section } =>
  AppRoute.match(route, {
    Home: () => ({ projectId: null, threadId: null, section: "home" as const }),
    Inbox: () => ({ projectId: null, threadId: null, section: "inbox" as const }),
    Projects: () => ({ projectId: null, threadId: null, section: "projects" as const }),
    Chat: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "chat" as const,
    }),
    NewProject: () => ({ projectId: null, threadId: null, section: "newProject" as const }),
    SignInOn: () => nowhere,
    ConnectAgent: () => nowhere,
    Welcome: () => ({ projectId: null, threadId: null, section: "none" as const }),
    // The account's settings are a window: the page under it has the focus.
    Settings: () => nowhere,
    General: () => nowhere,
    Tools: () => nowhere,
    Team: () => nowhere,
    Device: () => nowhere,
    Account: () => nowhere,
    People: () => nowhere,
    Organization: () => nowhere,
    Memory: () => nowhere,
    Controls: () => nowhere,
    // The pages of these are gone. An old address opens General, which shows what holds.
    ProjectControls: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    GeneralSkills: () => ({ projectId: null, threadId: null, section: "plugins" as const }),
    Plugins: () => ({ projectId: null, threadId: null, section: "plugins" as const }),
    PluginsTab: () => ({ projectId: null, threadId: null, section: "plugins" as const }),
    ProjectPlugins: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "plugins" as const,
    }),
    ProjectPluginsTab: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "plugins" as const,
    }),
    Preferences: () => nowhere,
    Models: () => nowhere,
    Usage: () => nowhere,
    Shortcuts: () => nowhere,
    Runs: () => ({ projectId: null, threadId: null, section: "runs" as const }),
    Integrations: () => nowhere,
    NotFound: () => ({ projectId: null, threadId: null, section: "none" as const }),
    Shared: () => ({ projectId: null, threadId: null, section: "none" as const }),
    Project: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "project" as const,
    }),
    ProjectSettings: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    ProjectPeople: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "projectPeople" as const,
    }),
    ProjectMemory: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "projectMemory" as const,
    }),
    Environment: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "environment" as const,
    }),
    Mcp: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "plugins" as const,
    }),
    Skills: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "plugins" as const,
    }),
    ReviewAgents: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    Deploys: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    Automations: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    Schedules: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "general" as const,
    }),
    Thread: ({ params }) => ({
      projectId: params.projectId,
      threadId: params.threadId,
      section: "thread" as const,
    }),
    Checks: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "project" as const,
    }),
    ThreadRuns: ({ params }) => ({
      projectId: params.projectId,
      threadId: params.threadId,
      section: "thread" as const,
    }),
    Artifact: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "artifact" as const,
    }),
  });
