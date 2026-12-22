import * as Schema from "effect/Schema";
import { Route } from "effect/ui";

/** Every page of the app. Build links with `href`, never by hand. */
export const AppRoute = Route.union({
  Home: Route.make("/"),
  Projects: Route.make("/projects"),
  Chat: Route.make("/c/:projectId", { params: { projectId: Schema.String } }),
  NewProject: Route.make("/new"),
  /** The welcome flow: model, GitHub and Linear, Cloudflare, preferences, first chat. */
  Welcome: Route.make("/welcome"),
  Settings: Route.make("/settings"),
  Device: Route.make("/settings/device"),
  Account: Route.make("/settings/account"),
  People: Route.make("/settings/people"),
  Organization: Route.make("/settings/organization"),
  Memory: Route.make("/settings/memory"),
  Controls: Route.make("/settings/controls"),
  GeneralSkills: Route.make("/settings/skills"),
  Preferences: Route.make("/settings/preferences"),
  Models: Route.make("/settings/models"),
  Usage: Route.make("/settings/usage"),
  Runs: Route.make("/settings/runs"),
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

/**
 * The parts of a project's settings, in the order the window lists them. The window has an
 * address for each one, and stands over the page it was opened on.
 */
export const ProjectSection = Schema.Literals([
  "general",
  "projectPeople",
  "projectMemory",
  "environment",
  "mcp",
  "skills",
  "projectControls",
  "reviewAgents",
  "deploys",
  "schedules",
]);

export type ProjectSection = typeof ProjectSection.Type;

/** The project settings a route shows, or null on every other page. */
export const projectSettingsOf = (
  route: AppRoute,
): { readonly projectId: string; readonly section: ProjectSection } | null => {
  const { projectId, section } = focusOf(route);

  return projectId !== null && Schema.is(ProjectSection)(section) ? { projectId, section } : null;
};

/** The pages of the account's settings, which have a sidebar of their own. */
const accountSections: ReadonlyArray<Section> = [
  "credentials",
  "device",
  "account",
  "people",
  "organization",
  "memory",
  "controls",
  "generalSkills",
  "preferences",
  "models",
  "usage",
  "runs",
  "integrations",
];

export const isAccountSettings = (section: Section) => accountSections.includes(section);

/** Which part of the app a route belongs to: picks the sidebar's mode and its selected row. */
export const Section = Schema.Literals([
  "home",
  "projects",
  "chat",
  "newProject",
  "project",
  "thread",
  "general",
  "projectPeople",
  "projectMemory",
  "environment",
  "mcp",
  "skills",
  "reviewAgents",
  "deploys",
  "schedules",
  "credentials",
  "device",
  "account",
  "people",
  "organization",
  "memory",
  "controls",
  "projectControls",
  "generalSkills",
  "preferences",
  "models",
  "usage",
  "runs",
  "integrations",
  "artifact",
  "none",
]);

export type Section = typeof Section.Type;

/** The project, thread and section a route points at. */
export const focusOf = (
  route: AppRoute,
): { projectId: string | null; threadId: string | null; section: Section } =>
  AppRoute.match(route, {
    Home: () => ({ projectId: null, threadId: null, section: "home" as const }),
    Projects: () => ({ projectId: null, threadId: null, section: "projects" as const }),
    Chat: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "chat" as const,
    }),
    NewProject: () => ({ projectId: null, threadId: null, section: "newProject" as const }),
    Welcome: () => ({ projectId: null, threadId: null, section: "none" as const }),
    Settings: () => ({ projectId: null, threadId: null, section: "credentials" as const }),
    Device: () => ({ projectId: null, threadId: null, section: "device" as const }),
    Account: () => ({ projectId: null, threadId: null, section: "account" as const }),
    People: () => ({ projectId: null, threadId: null, section: "people" as const }),
    Organization: () => ({ projectId: null, threadId: null, section: "organization" as const }),
    Memory: () => ({ projectId: null, threadId: null, section: "memory" as const }),
    Controls: () => ({ projectId: null, threadId: null, section: "controls" as const }),
    ProjectControls: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "projectControls" as const,
    }),
    GeneralSkills: () => ({ projectId: null, threadId: null, section: "generalSkills" as const }),
    Preferences: () => ({ projectId: null, threadId: null, section: "preferences" as const }),
    Models: () => ({ projectId: null, threadId: null, section: "models" as const }),
    Usage: () => ({ projectId: null, threadId: null, section: "usage" as const }),
    Runs: () => ({ projectId: null, threadId: null, section: "runs" as const }),
    Integrations: () => ({ projectId: null, threadId: null, section: "integrations" as const }),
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
      section: "mcp" as const,
    }),
    Skills: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "skills" as const,
    }),
    ReviewAgents: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "reviewAgents" as const,
    }),
    Deploys: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "deploys" as const,
    }),
    Schedules: ({ params }) => ({
      projectId: params.projectId,
      threadId: null,
      section: "schedules" as const,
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
