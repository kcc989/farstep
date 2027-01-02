import * as Schema from "effect/Schema";
import { Effort } from "./Controls.ts";
import { ModelChoice } from "./Credential.ts";
import { EnvironmentId, McpConnectionId, ProjectId, ThreadId } from "./Ids.ts";

/** The six thread states. The Threads panel groups threads by these. */
export const ThreadState = Schema.Literals([
  "Working",
  "WaitingOnYou",
  "ReadyForReview",
  "Landing",
  "Idle",
  "Resolved",
]);

export type ThreadState = typeof ThreadState.Type;

/**
 * Where a repository's code lives: GitHub, or this Farstep's own git storage
 * (Cloudflare Artifacts). Missing on repositories added before the choice: GitHub.
 */
export const RepositoryHost = Schema.Literals(["github", "farstep"]);

export type RepositoryHost = typeof RepositoryHost.Type;

/** A Git host with its own address: GitHub Enterprise Server, GitLab.com or a GitLab of one's own. */
export const GitServer = Schema.Struct({
  kind: Schema.Literals(["github", "gitlab"]),
  /** Its host name, such as gitlab.example.com. */
  address: Schema.String,
});

export type GitServer = typeof GitServer.Type;

export const Repository = Schema.Struct({
  /** owner/name on a Git host (GitLab can have more groups); a plain name when stored in Farstep. */
  slug: Schema.String,
  defaultBranch: Schema.String,
  /** "github" also for the other Git hosts: `server` says which one. */
  host: Schema.optionalKey(RepositoryHost),
  /** The Git host, when it is not github.com. */
  server: Schema.optionalKey(GitServer),
});

export type Repository = typeof Repository.Type;

export const repositoryHost = (repo: Repository): RepositoryHost => repo.host ?? "github";

export const GITHUB: GitServer = { kind: "github", address: "github.com" };

/** The Git host of a repository; null for one that is stored in Farstep. */
export const serverOf = (repo: Repository): GitServer | null =>
  repositoryHost(repo) === "farstep" ? null : (repo.server ?? GITHUB);

/** On github.com, where the GitHub App, its webhooks and its issues are. */
export const isOnGitHub = (repo: Repository) => serverOf(repo)?.address === GITHUB.address;

/** The host workspaces clone and push Farstep-stored repositories at; the proxy answers it. */
export const CODE_HOST = "code.farstep.internal";

const CODE_REPO_NAME = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/** A Farstep-stored repository's name: lower-case letters, digits, `.`, `_` and `-`, at most 64. */
export const isCodeRepoName = (name: string) =>
  CODE_REPO_NAME.test(name) && !name.includes("..") && !name.endsWith(".git");

/** A repository name made from a project's name; "" when nothing in it can be used. */
export const codeRepoNameOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-|-$/g, "");

/** The remote a workspace uses for a Farstep-stored repository. */
export const codeRemote = (name: string) => `http://${CODE_HOST}/${name}.git`;

/**
 * The remote of a thread's own copy (an Artifacts fork) of a Farstep-stored
 * repository. A worker thread commits and pushes there; the project's repository
 * changes only when the owner merges the thread's change.
 */
export const codeForkRemote = (name: string, threadId: string) =>
  `http://${CODE_HOST}/fork/${threadId}/${name}.git`;

/** The name a thread's copy is stored under, from the stored name of the repository. */
export const codeForkStore = (store: string, threadId: string) =>
  `${store}--${threadId.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}`;

/** Short-lived access to a Farstep-stored repository from the owner's own machine. */
export const CodeRepoAccess = Schema.Struct({
  /** The HTTPS remote, without credentials. */
  remote: Schema.String,
  /** The whole token, for `Authorization: Bearer`. */
  token: Schema.String,
  /** Unix milliseconds. */
  expiresAt: Schema.Number,
  scope: Schema.Literals(["read", "write"]),
});

export type CodeRepoAccess = typeof CodeRepoAccess.Type;

/** Tool names cannot contain spaces. Keep the original name on the connection. */
export const mcpServerName = (name: string) => name.replaceAll(" ", "-");

export const isMcpServerName = (name: string) => /^[A-Za-z0-9-]{1,40}$/.test(name);

export const isMcpName = (name: string) =>
  name === name.trim() && isMcpServerName(mcpServerName(name));

export const mcpNameProblem =
  "Use 1 to 40 letters (A–Z or a–z), digits, spaces or hyphens for the name.";

export const McpConnection = Schema.Struct({
  id: McpConnectionId,
  name: Schema.String,
  url: Schema.String,
  /** pending: added, sign-in not done yet. expired: the server rejected its token. */
  status: Schema.Literals(["active", "expired", "pending"]),
  /** How the gateway signs requests. Missing on connections made before OAuth: token. */
  auth: Schema.optional(Schema.Literals(["none", "token", "oauth"])),
  /** Signs in as an app of its own (client credentials): nobody has to sign in. */
  app: Schema.optional(Schema.Boolean),
  /** Tool names from the last check. */
  tools: Schema.optional(Schema.Array(Schema.String)),
  /** Why the last check failed, or null when it passed. */
  error: Schema.optional(Schema.NullOr(Schema.String)),
  checkedAt: Schema.optional(Schema.Number),
});

export type McpConnection = typeof McpConnection.Type;

/** One connection that a project's gateway lets through. */
export const McpGatewayServer = Schema.Struct({
  connectionId: McpConnectionId,
  /** What the project calls it, when that is not the connection's own name. */
  name: Schema.optional(Schema.String),
  /** The tools that agents may use. Null: every tool, also ones the server adds later. */
  tools: Schema.NullOr(Schema.Array(Schema.String)),
  /** In a shared project: the id of the person whose connection and sign-in it is. */
  userId: Schema.optional(Schema.String),
});

export type McpGatewayServer = typeof McpGatewayServer.Type;

/** What a project may use of the MCP connections of its people. Anything not listed is off. */
export const McpGateway = Schema.Struct({ servers: Schema.Array(McpGatewayServer) });

export type McpGateway = typeof McpGateway.Type;

/** One argument of an MCP event, as a form asks for it. A person fills in text for every kind. */
export const McpEventField = Schema.Struct({
  name: Schema.String,
  /** What the text becomes. `json`: any JSON, for arguments that are lists or objects. */
  kind: Schema.Literals(["text", "number", "boolean", "json"]),
  about: Schema.String,
  required: Schema.Boolean,
  /** The values to choose from; empty: any. */
  options: Schema.Array(Schema.String),
});

export type McpEventField = typeof McpEventField.Type;

/** An event type from an MCP server (Events extension). */
export const McpEventType = Schema.Struct({
  name: Schema.String,
  title: Schema.NullOr(Schema.String),
  description: Schema.String,
  delivery: Schema.Array(Schema.Literals(["poll", "push", "webhook"])),
  /** The subscription arguments' JSON Schema, as JSON. */
  inputSchema: Schema.String,
  /** The same arguments for a form. */
  fields: Schema.optionalKey(Schema.Array(McpEventField)),
});

export type McpEventType = typeof McpEventType.Type;

/** A subscription from before MCP events were a trigger of automations. */
export const McpEventSubscription = Schema.Struct({
  id: Schema.String,
  connectionId: McpConnectionId,
  server: Schema.String,
  event: Schema.String,
  argumentsJson: Schema.String,
  instructions: Schema.String,
  delivery: Schema.Literals(["poll", "webhook"]),
  lastEventAt: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
});

export type McpEventSubscription = typeof McpEventSubscription.Type;

/** The ways to put a change into the default branch, the one to use first when all are allowed. */
export const MergeMethods = Schema.Literals(["squash", "merge", "rebase"]);

export type MergeWay = typeof MergeMethods.Type;

/** What a project prefers. "auto" leaves it to the settings of each repository. */
export const MergeMethod = Schema.Literals(["auto", ...MergeMethods.literals]);

export type MergeMethod = typeof MergeMethod.Type;

/** Standing context plus the orchestrator thread. */
/** A project holds repositories and threads; a conversation is a plain chat with no project. */
export const ProjectKind = Schema.Literals(["project", "conversation"]);

export type ProjectKind = typeof ProjectKind.Type;

/** The color of a project: its icon, and the owner's messages in it. */
export const ProjectHue = Schema.Literals([
  "violet",
  "blue",
  "teal",
  "green",
  "orange",
  "pink",
  "gray",
]);

export type ProjectHue = typeof ProjectHue.Type;

/** The icon of a project in the sidebar and over its chat. */
export const ProjectIcon = Schema.Literals([
  "folder",
  "terminal",
  "keyboard",
  "database",
  "globe",
  "chart",
  "briefcase",
  "cart",
  "home",
  "heart",
  "book",
  "flask",
  "rocket",
  "camera",
  "music",
  "star",
]);

export type ProjectIcon = typeof ProjectIcon.Type;

/** Another project of the same person, as a message or a question about it shows it. */
export const ProjectRef = Schema.Struct({
  id: ProjectId,
  name: Schema.String,
  icon: ProjectIcon,
  hue: ProjectHue,
});

export type ProjectRef = typeof ProjectRef.Type;

/** An artifact that stands as a tab in the project's side panel, for everyone in the project. */
export const ProjectTab = Schema.Struct({
  artifactId: Schema.String,
  name: Schema.String,
  icon: ProjectIcon,
});

export type ProjectTab = typeof ProjectTab.Type;

/** The most tabs one project may add to its side panel. */
export const PROJECT_TAB_LIMIT = 5;

export const PROJECT_TAB_NAME_LIMIT = 24;

/** A tab's name on one line, cut to fit. "" when nothing is left. */
export const tabNameOf = (text: string) =>
  text.replace(/\s+/g, " ").trim().slice(0, PROJECT_TAB_NAME_LIMIT).trim();

/**
 * A screen of an installed extension: a page in a sandboxed frame. It stands as a tab in the side
 * panel, or shows files of a type that Farstep has no preview for, or both.
 */
export const ProjectScreen = Schema.Struct({
  /** `owner/name/file`, unique in the project. */
  id: Schema.String,
  name: Schema.String,
  /** The extension that it is from, as `owner/name`. */
  extension: Schema.String,
  tab: Schema.optionalKey(Schema.Struct({ name: Schema.String, icon: ProjectIcon })),
  /** The file types that it opens, in lower case and with no dot: `glb`. */
  opens: Schema.Array(Schema.String),
});

export type ProjectScreen = typeof ProjectScreen.Type;

/** The screen that shows a file, or undefined. The extension that was installed first goes first. */
export const viewerOf = (screens: ReadonlyArray<ProjectScreen> | undefined, path: string) => {
  const type = fileTypeOf(path);

  return type === "" ? undefined : screens?.find(({ opens }) => opens.includes(type));
};

/** `glb` for `models/Chair.GLB`; "" for a name with no type. */
export const fileTypeOf = (path: string) => /[^/]\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

/** A button over the message box of the project chat: a press sends its message there. */
export const ProjectButton = Schema.Struct({
  label: Schema.String,
  message: Schema.String,
});

export type ProjectButton = typeof ProjectButton.Type;

/** The most buttons one project may have. */
export const PROJECT_BUTTON_LIMIT = 6;

export const BUTTON_MESSAGE_LIMIT = 2000;

/** When Farstep answers in a shared project's chat: when a message is for it, or only on @Farstep. */
export const SharedReplies = Schema.Literals(["auto", "mention"]);

export type SharedReplies = typeof SharedReplies.Type;

/**
 * Who works in a shared project. Everyone in it can do the same things. It runs on the
 * organization's keys, never on one person's sign-ins.
 */
export const ProjectSharing = Schema.Struct({
  /** Everyone on this Farstep, or only the people in `members`. */
  access: Schema.Literals(["everyone", "members"]),
  /** Ids of the people added by name. */
  members: Schema.Array(Schema.String),
  /** The id of the person who shared it. */
  sharedBy: Schema.String,
  replies: SharedReplies,
});

export type ProjectSharing = typeof ProjectSharing.Type;

/** Whether a person may open a shared project. */
export const mayOpen = (sharing: ProjectSharing, userId: string) =>
  sharing.access === "everyone" || sharing.members.includes(userId);

export const Project = Schema.Struct({
  id: ProjectId,
  name: Schema.String,
  instructions: Schema.String,
  repositories: Schema.Array(Repository),
  environmentId: Schema.NullOr(EnvironmentId),
  /** The model threads start on, and the orchestrator's too until it has its own. */
  model: Schema.NullOr(ModelChoice),
  /** The orchestrator's own model. Missing until the owner chooses: see `modelOf`. */
  orchestratorModel: Schema.optional(Schema.NullOr(ModelChoice)),
  /** Not used since the model chooses how hard it thinks in a project chat. Older apps send it. */
  orchestratorEffort: Schema.optional(Schema.NullOr(Effort)),
  /** The effort of the threads. Null: the one from Settings, or the model's usual level. */
  threadEffort: Schema.optional(Schema.NullOr(Effort)),
  orchestratorId: ThreadId,
  /**
   * The connections this project may use, by the names it knows them under. They belong to a
   * person: this list is read with the project, never stored.
   */
  mcp: Schema.Array(McpConnection),
  /**
   * Null: the project uses all connections of its owner. Missing: a project from before
   * connections belonged to a person, which still has to hand them over.
   */
  gateway: Schema.optional(Schema.NullOr(McpGateway)),
  createdAt: Schema.Number,
  /** Missing on projects made before conversations existed: those are projects. */
  kind: Schema.optional(ProjectKind),
  /** Pinned in the sidebar, or not. Missing until the owner chooses: see `isPinned`. */
  pinned: Schema.optional(Schema.Boolean),
  /**
   * Its icon: the one a small model picked from the name of a new project, or the person's own
   * choice. Missing: see `iconOf`.
   */
  icon: Schema.optional(ProjectIcon),
  /** The person's color. Missing until they choose: see `hueOf`. */
  hue: Schema.optional(ProjectHue),
  /** Its deploy steps use the Cloudflare account connected to this Farstep. Missing: no. */
  deploys: Schema.optional(Schema.Boolean),
  /** How its changes are merged, where the repository allows it. Missing: "auto". */
  mergeMethod: Schema.optional(MergeMethod),
  /** Whether it and the person's other projects may message each other. Missing: yes. */
  projectMessages: Schema.optional(Schema.Boolean),
  /**
   * Whether everyone who may push to one of its GitHub repositories can start work with a comment
   * there. Missing: only the account that made the GitHub App.
   */
  githubComments: Schema.optional(Schema.Boolean),
  /** How many threads work at the same time (`threadLimitOf`). Null: no limit. */
  threadLimit: Schema.optional(Schema.NullOr(Schema.Number)),
  /** Artifacts in the side panel, after the built-in tabs, in this order. Missing: none. */
  tabs: Schema.optional(Schema.Array(ProjectTab)),
  /** The screens of its extensions. Read with the project, never stored. Missing: none. */
  screens: Schema.optional(Schema.Array(ProjectScreen)),
  /** Buttons in the project chat, in this order. Missing: none. */
  buttons: Schema.optional(Schema.Array(ProjectButton)),
  /** Missing on a project of one person. */
  sharing: Schema.optional(ProjectSharing),
  /** What its agents do now, a thread that needs the owner first. Read with the project, never stored. */
  state: Schema.optional(ThreadState),
  /** When one of its threads last changed. Read with the project, never stored. */
  activeAt: Schema.optional(Schema.Number),
});

export type Project = typeof Project.Type;

/** Enough for the parts of one large request, and less than the threads that it can start. */
export const DEFAULT_THREAD_LIMIT = 10;

/** The most that a project can ask for. More is "no limit". */
export const MAX_THREAD_LIMIT = 100;

/** How many threads of the project work at the same time; null for no limit. */
export const threadLimitOf = (project: Pick<Project, "threadLimit">) =>
  project.threadLimit === undefined ? DEFAULT_THREAD_LIMIT : project.threadLimit;

/** Why a project cannot have this limit, or null. */
export const threadLimitProblem = (limit: number | null) =>
  limit === null || (Number.isInteger(limit) && limit >= 1 && limit <= MAX_THREAD_LIMIT)
    ? null
    : `The limit is a whole number from 1 to ${MAX_THREAD_LIMIT}, or no limit.`;

/** The limit in words, when a person changed it. Null: it is the usual one. */
export const threadLimitText = (project: Pick<Project, "threadLimit">) => {
  const limit = threadLimitOf(project);

  if (limit === DEFAULT_THREAD_LIMIT) return null;

  return limit === null
    ? "All threads work at the same time, with no limit."
    : `${limit === 1 ? "One thread works" : `Up to ${limit} threads work`} at the same time. The others wait for a place.`;
};

/** The model a project gives its orchestrator, or its other threads. */
export const modelOf = (
  project: Pick<Project, "model" | "orchestratorModel">,
  kind: "orchestrator" | "worker" | "reviewer",
): ModelChoice | null =>
  kind === "orchestrator" ? (project.orchestratorModel ?? project.model) : project.model;

/** Projects start pinned and chats do not; the owner's choice goes first. */
export const isPinned = (project: Project) => project.pinned ?? project.kind !== "conversation";

/** The hues a new project gets. Gray is only for an owner who asks for it. */
const STARTING_HUES: ReadonlyArray<ProjectHue> = [
  "violet",
  "blue",
  "teal",
  "green",
  "orange",
  "pink",
];

/** A project starts with a color from its id, so it is the same on every device. */
export const hueOf = (project: Pick<Project, "id" | "hue">): ProjectHue =>
  project.hue ??
  STARTING_HUES[
    [...project.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % STARTING_HUES.length
  ] ??
  "gray";

/** The tab an artifact has in the project's side panel, or undefined. */
export const tabOf = (project: Pick<Project, "tabs">, artifactId: string) =>
  project.tabs?.find((tab) => tab.artifactId === artifactId);

/**
 * The project's tabs after one artifact gets a tab, or loses it (null). A tab
 * that is there already keeps its place.
 */
export const withTab = (
  tabs: ReadonlyArray<ProjectTab>,
  artifactId: string,
  tab: Omit<ProjectTab, "artifactId"> | null,
): ReadonlyArray<ProjectTab> =>
  tab === null
    ? tabs.filter((item) => item.artifactId !== artifactId)
    : tabs.some((item) => item.artifactId === artifactId)
      ? tabs.map((item) => (item.artifactId === artifactId ? { artifactId, ...tab } : item))
      : [...tabs, { artifactId, ...tab }];

export const iconOf = (project: Pick<Project, "icon">): ProjectIcon => project.icon ?? "folder";

/** How long the icon of a new project can take. After that it keeps the folder. */
export const ICON_WITHIN_MS = 20_000;

/** Whether the icon of a new project can still come, so an app looks again soon. */
export const awaitsIcon = (project: Pick<Project, "icon" | "kind" | "createdAt">, now: number) =>
  project.icon === undefined &&
  project.kind !== "conversation" &&
  now - project.createdAt < ICON_WITHIN_MS;

export const refOf = (project: Pick<Project, "id" | "name" | "icon" | "hue">): ProjectRef => ({
  id: project.id,
  name: project.name,
  icon: iconOf(project),
  hue: hueOf(project),
});

/**
 * Whether a project can message others at all: one of a single person. In a shared one, people
 * would read projects that they may not open.
 */
export const hasMessages = (project: Pick<Project, "kind" | "sharing">) =>
  project.kind !== "conversation" && project.sharing === undefined;

/**
 * Whether a comment on GitHub can start work in it: a project of a single person with a repository
 * there. In a shared one, nobody would be the one whose work it is.
 */
export const hasGitHubComments = (project: Pick<Project, "kind" | "sharing" | "repositories">) =>
  hasMessages(project) && project.repositories.some(isOnGitHub);

/** Whether it can, and its person did not turn it off. */
export const takesMessages = (project: Pick<Project, "kind" | "sharing" | "projectMessages">) =>
  hasMessages(project) && project.projectMessages !== false;

/** The states a project shows for its threads, the most urgent first. */
const URGENCY: ReadonlyArray<ThreadState> = [
  "WaitingOnYou",
  "Working",
  "Landing",
  "ReadyForReview",
];

/** What a project's row shows, from all its threads. */
export const activityOf = (
  threads: ReadonlyArray<{ readonly state: ThreadState; readonly updatedAt: number }>,
): Pick<Project, "state" | "activeAt"> =>
  threads.length === 0
    ? {}
    : {
        state: URGENCY.find((state) => threads.some((thread) => thread.state === state)) ?? "Idle",
        activeAt: Math.max(...threads.map((thread) => thread.updatedAt)),
      };

/**
 * A chat's first title: its first line, cut to fit the sidebar. A small model
 * writes a better one after the first message; this stays when none can.
 */
export const fallbackChatTitle = (text: string) => {
  const line = text.trim().split("\n")[0]?.trim() ?? "";

  return line.length > 48 ? `${line.slice(0, 45)}...` : line || "New chat";
};

/** One project memory file. `MEMORY.md` is the index. */
export const MemoryFile = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});

export type MemoryFile = typeof MemoryFile.Type;

/** One commit in a memory repository. */
export const MemoryVersion = Schema.Struct({
  commit: Schema.String,
  at: Schema.Number,
  /** "Owner", or the title of the thread that made the change. */
  author: Schema.String,
  message: Schema.String,
});

export type MemoryVersion = typeof MemoryVersion.Type;

/**
 * A change a worker thread asked to make to general memory. General memory reaches
 * every project, so a worker's change waits for the owner: a worker reads untrusted
 * text (repositories, web pages, tool output) and must not be able to steer them all.
 */
export const PendingMemory = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  /** The file as it will be after the change; null deletes it. */
  content: Schema.NullOr(Schema.String),
  /** The file when the change was asked for; null if it did not exist. */
  previous: Schema.NullOr(Schema.String),
  message: Schema.String,
  projectId: Schema.String,
  threadId: Schema.String,
  threadTitle: Schema.String,
  at: Schema.Number,
});

export type PendingMemory = typeof PendingMemory.Type;

/** One file in project storage. Agents read it at any time; a pinned file is in every prompt. */
export const ProjectFile = Schema.Struct({
  /** Relative path, such as `notes/plan.md`. Folders are path prefixes. */
  path: Schema.String,
  size: Schema.Number,
  contentType: Schema.String,
  pinned: Schema.Boolean,
  updatedAt: Schema.Number,
});

export type ProjectFile = typeof ProjectFile.Type;

/** Project storage: the files and how much of the quota they use. */
export const ProjectStorage = Schema.Struct({
  files: Schema.Array(ProjectFile),
  usedBytes: Schema.Number,
  quotaBytes: Schema.Number,
});

export type ProjectStorage = typeof ProjectStorage.Type;

/** What an app needs to show a screen of an extension. */
export const ScreenView = Schema.Struct({
  html: Schema.String,
  /** The addresses that it may load code from. */
  sources: Schema.Array(Schema.String),
  /** The project files that it may read, besides one that the person opens with it. */
  files: Schema.Array(ProjectFile),
});

export type ScreenView = typeof ScreenView.Type;

/** Each project may store this much. */
export const STORAGE_QUOTA_BYTES = 10_000_000_000;

/** One upload may be this large: Cloudflare refuses a larger request body. */
export const MAX_FILE_BYTES = 100_000_000;

/** A pinned text file goes into the prompt only up to this size. */
export const PINNED_TEXT_LIMIT = 100_000;

/** The host agents use, from inside their workspace, to read and save project files. */
export const CONTEXT_HOST = "context.farstep.internal";

const TEXT_EXTENSIONS = new Set([
  "md",
  "markdown",
  "txt",
  "json",
  "yaml",
  "yml",
  "toml",
  "csv",
  "tsv",
  "xml",
  "html",
  "css",
  "js",
  "ts",
  "tsx",
  "jsx",
  "py",
  "rs",
  "go",
  "sh",
  "sql",
  "ini",
  "env",
]);

/** Whether a file can go into a prompt as text. */
export const isTextFile = (path: string, contentType: string) => {
  const type = contentType.toLowerCase();

  if (type.startsWith("text/") || /json|xml|yaml|toml|javascript|typescript/.test(type))
    return true;

  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";

  return path.includes(".") && TEXT_EXTENSIONS.has(extension);
};

/**
 * A storage path is relative, has no empty, `.` or `..` part, and has no control
 * characters. Returns the path without a leading or trailing slash, or null.
 */
export const normalizeFilePath = (raw: string): string | null => {
  const path = raw.trim().replace(/^\/+|\/+$/g, "");

  if (path === "" || path.length > 512) return null;

  // oxlint-disable-next-line no-control-regex -- control characters are what this rejects
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null;

  const parts = path.split("/");

  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;

  return path;
};

const MEMORY_PATH = /^[\w-]+(?:\/[\w.-]+)*\.md$/;

/** A relative Markdown path such as `MEMORY.md` or `people/casey.md`, at most 120 characters. */
export const isMemoryPath = (path: string) =>
  path.length <= 120 && MEMORY_PATH.test(path) && !path.split("/").includes("..");
