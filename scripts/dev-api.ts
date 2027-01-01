/**
 * A local stand-in for the Api Worker, for client development and
 * screenshots: the same RPC contract, served from memory with sample data.
 * It runs no agents; a message to a thread gets a canned reply.
 *
 *   bun scripts/dev-api.ts            # listens on :8787
 *   FARSTEP_DEV_FRESH=1 bun scripts/dev-api.ts   # no model and no chat: the welcome flow
 *   FARSTEP_DEV_LONG=1 bun scripts/dev-api.ts    # names that are too long for their places
 *   token "<owner token>:u2" is Ana, a second person, to look at shared projects
 *   VITE_API_URL=http://localhost:8787 bun run --cwd packages/web vite
 */
import { inspectionOf } from "./dev-inspect.ts";
import { longAnswer, shortRequest } from "./dev-long.ts";
import { agentOfFile, REVIEW_PRESETS, VERIFIER } from "@farstep/contract/AgentFile";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";
import {
  asksOf,
  buttonsIn,
  buttonsText,
  patchOf,
  titled,
} from "../packages/server/src/lib/AgentEdits.ts";
import { lostSignIn } from "../packages/server/src/lib/McpConnections.ts";
import { waitTitle } from "../packages/server/src/lib/Places.ts";
import * as Replies from "../packages/server/src/lib/Replies.ts";
import * as Sent from "../packages/server/src/lib/SentComments.ts";
import type { AskCard, AskChoice } from "@farstep/contract/Ask";
import {
  type ChangeAbout,
  type DiffFile,
  reviewMessage,
  sentFromReview,
} from "@farstep/contract/Review";
import { type Review, type RunNotes, type ReviewAgent } from "@farstep/contract/ReviewAgent";
import { DEFAULT_PREFERENCES, type Preferences } from "@farstep/contract/Preferences";
import {
  DEFAULT_MERGE_RULE,
  EMPTY_MERGES,
  MergeAllowed,
  type Merges,
  withMerged,
} from "@farstep/contract/Merge";
import { addressIn, addressProblem, type GitHostInfo } from "@farstep/contract/GitHosts";
import type { GitHubRepository, GitHubStatus } from "@farstep/contract/GitHub";
import type { LinearStatus } from "@farstep/contract/Linear";
import {
  EMPTY_SETTINGS,
  kindOf,
  parseCustomization,
  parseSettings,
} from "@farstep/contract/Customization";
import { type AgentEdit, BUTTONS_TARGET, INSTRUCTIONS_TARGET } from "@farstep/contract/AgentEdit";
import { Api, type AsideTurn, BindingApi, MainApi, WorkflowApi } from "@farstep/contract/Api";
import {
  type Action,
  CHECKS_ACTION,
  DEPLOY_ACTION,
  type Pipeline,
  type PipelineStep,
} from "@farstep/contract/Checks";
import {
  CloudflareConnected,
  type CloudflareCost,
  type CloudflareStatus,
  type DeploymentSecret,
  type PreviewKey,
} from "@farstep/contract/Cloudflare";
import { billOf, type Usage } from "@farstep/server/lib/CloudflareCost";
import { entryOf } from "../packages/server/src/lib/Changelog.ts";
import { newPushKey } from "../packages/server/src/lib/WebPush.ts";
import { defaultsOf } from "../packages/server/src/lib/DefaultModels.ts";
import { catalog } from "../packages/server/src/lib/ProviderModels.ts";
import { noChecks, summaryOf } from "../packages/server/src/lib/Checks.ts";
import { helpTask, helpTitle } from "../packages/server/src/lib/Lifecycle.ts";
import * as PreviewKeys from "../packages/server/src/lib/PreviewKeys.ts";
import { type Controls, MESSAGE_PROJECT, patchControls } from "@farstep/contract/Controls";
import {
  ArtifactId,
  type ArtifactSummary,
  type ArtifactTool,
  type ArtifactVersion,
  type DocumentComment,
  commentsMessage,
  sentFromDocument,
  waitingComments,
  type PageChecks,
} from "@farstep/contract/Artifact";
import {
  AuthStep,
  type Credential,
  EMPTY_MODEL_SETTINGS,
  knownModels,
  type ModelSettings,
} from "@farstep/contract/Credential";
import { type Environment, type NetworkSecret, parseEnv } from "@farstep/contract/Environment";
import { hostProblem, secretProblem } from "@farstep/contract/Secrets";
import { Invalid, NotFound } from "@farstep/contract/Errors";
import type { ThreadFolder } from "@farstep/contract/Folder";
import {
  AuthSessionId,
  CredentialId,
  EnvironmentId,
  McpConnectionId,
  ProjectId,
  AutomationId,
  IssueId,
  ThreadId,
} from "@farstep/contract/Ids";
import { formatSearch } from "@farstep/contract/Web";
import { DEFAULT_EXPLAIN, type Explanation } from "@farstep/contract/Explain";
import * as ApprovalCards from "../packages/server/src/lib/ApprovalCards.ts";
import * as Screens from "../packages/server/src/lib/Screens.ts";
import { sampleModel, sampleSound } from "./dev-media.ts";
import {
  type SavedWorkflow,
  type WorkflowAgent,
  type WorkflowRun,
  WorkflowStart,
} from "@farstep/contract/Workflow";
import * as Asks from "../packages/server/src/lib/Asks.ts";
import * as Fault from "../packages/server/src/lib/Fault.ts";
import { storedCommits, threadStatus } from "@farstep/contract/ChangeStatus";
import * as Inbox from "../packages/server/src/lib/Inbox.ts";
import { Card, formatCard } from "@farstep/contract/Card";
import * as Reactions from "../packages/server/src/lib/Reactions.ts";
import { answerTo, monthOf, teamModel } from "../packages/server/src/lib/Team.ts";
import { allLevels } from "../packages/server/src/lib/ModelEfforts.ts";
import { refresh, scoresCard, weatherCard } from "../packages/server/src/lib/Cards.ts";
import type { DeploymentUpdate, UpdateSignIn } from "@farstep/contract/Update";
import { VERSION_HEADER } from "@farstep/contract/Version";
import { type ConsentAnswer, OUTSIDE_PATHS } from "@farstep/contract/OutsideAgent";
import type {
  AccessLogin,
  AuthSettings,
  Device,
  Member,
  OAuthProvider,
  Passkey,
} from "@farstep/contract/User";

import {
  type BrowserElement,
  type BrowserFrame,
  browserMessage,
  sentFromApp,
  type BrowserState,
} from "@farstep/contract/Browser";
import { MCP_SANDBOX_HTML, MCP_SANDBOX_PATH } from "@farstep/contract/McpSandbox";
import {
  STORAGE_QUOTA_BYTES,
  activityOf,
  type McpConnection,
  mayOpen,
  modelOf,
  normalizeFilePath,
  type MemoryFile,
  type MemoryVersion,
  type PendingMemory,
  type Project,
  type ProjectFile,
  tabNameOf,
  withTab,
} from "@farstep/contract/Project";
import * as SelfWake from "../packages/server/src/lib/SelfWake.ts";
import * as Routines from "../packages/server/src/lib/Routines.ts";
import { tabRefusal } from "../packages/server/src/lib/Artifacts.ts";
import * as Documents from "../packages/server/src/lib/Documents.ts";
import { inherit, reach, withOwn } from "../packages/server/src/lib/McpGateway.ts";
import { checkable, checksOf, pageProject } from "../packages/server/src/lib/PageProject.ts";
import type { Run } from "@farstep/contract/Run";
import {
  type Automation,
  automationProblem,
  type AutomationRun,
  MCP_EVENT,
  EVENT_KINDS,
  type ProjectEvent,
  Trigger,
} from "@farstep/contract/Automation";
import type { AutoNotice } from "@farstep/contract/AutoNotice";
import type { Principles } from "@farstep/contract/Principles";
import { type Issue, issueProblem, issueTask, sortIssues } from "@farstep/contract/Issue";
import {
  asRead,
  type Attachment,
  attemptsWith,
  attemptTitle,
  taskTitle,
  BEAT_EVERY_MS,
  Entry,
  RESUMED_NOTICE,
  type Notification,
  sharedEntriesOf,
  shellCommand,
  partStart,
  ThreadEvent,
  type ThreadShare,
  type ThreadSummary,
  type WaitingMessage,
  changesOf,
  withChanges,
  mcpAppMessage,
  takesMessages,
  taskFrom,
  PUSH_PATH,
} from "@farstep/contract/Thread";
import { BACKUP_PATH, RESTORING_HEADER } from "@farstep/contract/Backup";
import { askBackups, isRestoring } from "./dev-backups.ts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

/** What the paste-a-key sign-ins ask for. */
const KEY_PROMPTS: Partial<Record<Credential["provider"], string>> = {
  "openrouter-key": "OpenRouter API key",
  "anthropic-key": "Paste your Anthropic API key",
};

const DEV_API = "https://api.farstep.example";

const NO_GITHUB: GitHubStatus = {
  app: null,
  installations: [],
  checkedAt: null,
  lastEventAt: null,
  apiUrl: DEV_API,
  appApiUrl: null,
};

let devGithub: GitHubStatus = NO_GITHUB;

const devRepo = (
  slug: string,
  hours: number,
  description: string | null,
  isPrivate = true,
  defaultBranch = "main",
): GitHubRepository => ({
  slug,
  defaultBranch,
  private: isPrivate,
  description,
  pushedAt: Date.now() - hours * 3_600_000,
});

let devHosts: ReadonlyArray<GitHostInfo> = [];

const DEV_HOSTED: GitHubRepository = {
  slug: "platform/web/storefront",
  defaultBranch: "main",
  private: true,
  description: "The shop",
  pushedAt: Date.now() - 3 * 60 * 60_000,
};

const DEV_REPOS: ReadonlyArray<GitHubRepository> = [
  devRepo("kcc989/farstep", 1, "Cloud agents on your own Cloudflare account", false),
  devRepo("kcc989/field-notes", 20, "Notes from the greenhouse sensors"),
  devRepo("kcc989/lamp-log", 75, "When the lamps go on, and why", true, "trunk"),
  devRepo("kcc989/recipes", 400, null),
  devRepo("kcc989/tide-table", 900, "Tide times for the harbor", false),
  devRepo("kcc989/dotfiles", 2400, null, false),
  devRepo("kcc989/weather-station", 5000, "Firmware for the roof station"),
];

const devNamed = (list: ReadonlyArray<GitHubRepository>, slug: string) =>
  list.find((repo) => repo.slug.toLowerCase() === slug.toLowerCase());

/** Public repositories the App is not installed on: a lookup by name finds them. */
const DEV_PUBLIC: ReadonlyArray<GitHubRepository> = [
  devRepo("eligrey/FileSaver.js", 9000, "An HTML5 saveAs() implementation", false, "master"),
];

const DEV_LINEAR: LinearStatus = {
  clientId: null,
  webhooks: false,
  workspace: null,
  projectId: null,
  lastEventAt: null,
  callbackUrl: "https://api.farstep.example/linear/callback",
  webhookUrl: "https://api.farstep.example/linear/webhook",
  appWebhookUrl: null,
};

let devLinear: LinearStatus = DEV_LINEAR;

const now = Date.now();
const MINUTE = 60_000;
let seq = 0;
const id = (prefix: string) => `${prefix}_${(++seq).toString(36)}${now.toString(36).slice(-4)}`;

/* ---------- Sample data ---------- */

/** What sign-in pages sent with AuthInput: the open sign-in takes the next one. */
const authInputs = Effect.runSync(Queue.unbounded<string>());

const credentials: Array<Credential> = [
  {
    id: CredentialId.make("cred_claude"),
    provider: "claude-subscription",
    label: "Claude Max",
    status: "active",
    expiresAt: now + 340 * 24 * 60 * MINUTE,
    createdAt: now - 25 * 24 * 60 * MINUTE,
  },
  {
    id: CredentialId.make("cred_or"),
    provider: "openrouter-key",
    label: "OpenRouter",
    status: "expiring",
    expiresAt: now + 12 * 24 * 60 * MINUTE,
    createdAt: now - 3 * 24 * 60 * MINUTE,
  },
  // The same models as the subscription: the pickers must still show each one once.
  {
    id: CredentialId.make("cred_key"),
    provider: "anthropic-key",
    label: "Anthropic API key",
    status: "active",
    expiresAt: null,
    createdAt: now - 2 * 24 * 60 * MINUTE,
  },
];

/** The organization's keys, which shared projects run on. */
const teamCredentials: Array<Credential> = [];

let teamLimit: number | null = 200;

const environments: Array<Environment> = [
  {
    id: EnvironmentId.make("env_default"),
    name: "Default",
    image: "farstep/workspace",
    size: "standard-1",
    setupScript: "bun install",
    envVars: "NODE_ENV=development\nLOG_LEVEL=debug",
    network: "limited",
    packageManagers: true,
    webPages: true,
    allowedHosts: ["api.openai.com"],
    secrets: [
      {
        name: "GITHUB_TOKEN",
        host: "github.com",
        header: "authorization",
        template: "Basic {basic:x-access-token}",
      },
      {
        name: "HUGGING_FACE_TOKEN",
        host: "huggingface.co",
        otherHosts: ["*.hf.co"],
        header: "Authorization",
        template: "Bearer {secret}",
      },
      {
        name: "SEARCH_KEY",
        host: "api.search.example",
        paths: ["/v1/"],
        header: "X-API-Key",
        template: "{secret}",
        moreHeaders: [{ header: "X-App-Id", template: "{secret}", key: "SEARCH_KEY/2" }],
      },
    ],
  },
];

let preferences: Preferences = DEFAULT_PREFERENCES;
let modelSettings: ModelSettings = EMPTY_MODEL_SETTINGS;

const projectId = ProjectId.make("proj_farstep");
const orchestratorId = ThreadId.make("thr_orch");

const projects: Array<Project> = [
  {
    id: projectId,
    name: "Farstep",
    icon: "keyboard",
    hue: "violet",
    instructions: "Keep changes small. Open one pull request per task.",
    repositories: [
      { slug: "kcc989/farstep", defaultBranch: "main" },
      { slug: "field-notes", defaultBranch: "main", host: "farstep" },
    ],
    environmentId: EnvironmentId.make("env_default"),
    model: { credentialId: CredentialId.make("cred_claude"), model: "claude-opus-5-5" },
    orchestratorId,
    mcp: [],
    gateway: {
      servers: [
        {
          connectionId: McpConnectionId.make("mcp_sentry"),
          tools: ["search_issues", "get_issue"],
        },
        { connectionId: McpConnectionId.make("mcp_notion"), tools: null },
      ],
    },
    createdAt: now - 2 * 24 * 60 * MINUTE,
    tabs: [{ artifactId: "release", name: "Release", icon: "rocket" }],
    buttons: [
      {
        label: "Fix failed checks",
        message: "Look at every open change with a failed check and fix it.",
      },
    ],
  },
  ...[
    { key: "proj_notes", name: "Field notes", icon: "book" as const, hue: "teal" as const },
    { key: "proj_reports", name: "Reports app", icon: "chart" as const, hue: "orange" as const },
    { key: "proj_server", name: "Home server", icon: "terminal" as const, hue: "pink" as const },
  ].map(({ key, ...look }, index) => ({
    ...look,
    id: ProjectId.make(key),
    instructions: "",
    repositories: [],
    environmentId: null,
    model: null,
    orchestratorId: ThreadId.make(`thr_${key}`),
    mcp: [],
    createdAt: now - (3 + index) * 24 * 60 * MINUTE,
  })),
  // A standalone chat whose answer used the web: its steps show under the question.
  {
    id: ProjectId.make("chat_safari"),
    name: "What changed in Safari 18 downloads?",
    instructions: "",
    repositories: [],
    environmentId: null,
    model: null,
    orchestratorId: ThreadId.make("thr_chat_safari"),
    mcp: [],
    createdAt: now - 30 * MINUTE,
    kind: "conversation",
  },
  // Standalone chats whose answers carry a card: a forecast, a scoreboard, a map.
  {
    id: ProjectId.make("chat_weather"),
    name: "Boston weather next week",
    instructions: "",
    repositories: [],
    environmentId: null,
    model: null,
    orchestratorId: ThreadId.make("thr_chat_weather"),
    mcp: [],
    createdAt: now - 12 * MINUTE,
    kind: "conversation",
  },
  {
    id: ProjectId.make("chat_scores"),
    name: "NBA scores tonight",
    instructions: "",
    repositories: [],
    environmentId: null,
    model: null,
    orchestratorId: ThreadId.make("thr_chat_scores"),
    mcp: [],
    createdAt: now - 9 * MINUTE,
    kind: "conversation",
  },
  {
    id: ProjectId.make("chat_map"),
    name: "Where to eat near Fenway",
    instructions: "",
    repositories: [],
    environmentId: null,
    model: null,
    orchestratorId: ThreadId.make("thr_chat_map"),
    mcp: [],
    createdAt: now - 6 * MINUTE,
    kind: "conversation",
  },
];

// FARSTEP_DEV_FRESH=1: a deployment just claimed, with no model and no chat (the welcome flow).
if (process.env["FARSTEP_DEV_FRESH"] === "1") {
  credentials.length = 0;
  projects.length = 0;
}

/** The key of general memory in the dev store. */
const GENERAL = "general";

/** Dev history: commits per scope, newest first, each with the file's content then. */
/** The memory scopes that do not learn from threads. */
const memoryLearningOff = new Set<string>();

const memoryHistory = new Map<
  string,
  Array<MemoryVersion & { readonly path: string; readonly content: string | null }>
>();

const recordMemory = (
  key: string,
  path: string,
  content: string | null,
  author: string,
  at = Date.now(),
  verb = content === null ? "delete" : "write",
) => {
  memoryHistory.set(key, [
    {
      commit: crypto.randomUUID().replaceAll("-", ""),
      at,
      author,
      message: `${verb} ${path}`,
      path,
      content,
    },
    ...(memoryHistory.get(key) ?? []),
  ]);
};

const pendingMemory: Array<PendingMemory> = [
  {
    id: "pm_dev1",
    path: "tools.md",
    content:
      "# Tools\n\nMacBook Pro, Ghostty, Zed. Bun over npm. Cloudflare for everything that runs in production.\nRuns Linear for issues; link issue ids in pull requests.\n",
    previous:
      "# Tools\n\nMacBook Pro, Ghostty, Zed. Bun over npm. Cloudflare for everything that runs in production.\n",
    message: "append to tools.md",
    projectId,
    threadId: "thr_login",
    threadTitle: "Fix sign-in redirect",
    at: Date.now() - 20 * 60_000,
  },
];

const setMemory = (key: string, path: string, content: string | null, author: string) => {
  const files = (memory.get(key) ?? []).filter((item) => item.path !== path);

  memory.set(
    key,
    (content === null ? files : [...files, { path, content }]).toSorted((a, b) =>
      a.path.localeCompare(b.path),
    ),
  );
  recordMemory(key, path, content, author);
};

const HOUR = 3_600_000;

const generalSeed: ReadonlyArray<MemoryFile> = [
  {
    path: "MEMORY.md",
    content:
      "# Memory index\n\n- [preferences.md](preferences.md): how Casey likes work done\n- [writing-style.md](writing-style.md): tone and format of replies\n- [design-taste.md](design-taste.md): visual likes and dislikes\n- [git-workflow.md](git-workflow.md): branches, pull requests, merges\n- [tools.md](tools.md): editors, shells and services Casey uses\n",
  },
  {
    path: "preferences.md",
    content:
      "---\nname: Preferences\ndescription: How Casey likes work done: autonomy, check-ins and approvals\n---\n- Work on your own; ask only for steps that cannot be undone.\n- Split unrelated asks into parallel threads.\n- Keep CI fast and cheap. Minimal unit tests.\n",
  },
  {
    path: "writing-style.md",
    content:
      "# Writing style\n\nConcise replies in **Simplified Technical English**. Lead with the result, then what it depends on.\n\n- Full sentences, no fragments or arrow chains.\n- No emoji. Sentence case for titles.\n- Times in Casey's time zone (US Eastern).\n",
  },
  {
    path: "design-taste.md",
    content:
      "# Design taste\n\n- Sans-serif only. Figtree for everything; never a serif face.\n- Close to Claude: flat, little depth, one accent color for things that need attention.\n- Real provider logos instead of monograms.\n- Do not run design iterations without being asked.\n",
  },
  {
    path: "git-workflow.md",
    content:
      "# Git workflow\n\n- Squash-merge pull requests once CI is green.\n- Branch names start with `claude/`.\n- Pin exact dependency versions.\n",
  },
  {
    path: "tools.md",
    content:
      "# Tools\n\nMacBook Pro, Ghostty, Zed. Bun over npm. Cloudflare for everything that runs in production.\n",
  },
];

const memory = new Map<string, Array<MemoryFile>>([
  [GENERAL, [...generalSeed]],
  [
    projectId,
    [
      { path: "MEMORY.md", content: "# Memory\n\n- [stack.md](stack.md): versions and tools\n" },
      { path: "stack.md", content: "Bun 1.4, Effect 4.2, Alchemy 2 beta.\n" },
    ],
  ],
]);

const generalHistory: ReadonlyArray<readonly [string, string, number, string?]> = [
  ["MEMORY.md", "Owner", 30],
  ["tools.md", "Set up the Mac app", 26],
  ["writing-style.md", "Owner", 20],
  ["design-taste.md", "Redesign the home page", 9, "edit"],
  ["preferences.md", "Build Farstep cloud-agent platform", 6, "append"],
  ["git-workflow.md", "Fix sign-in redirect (approved by owner)", 2.5, "append"],
  ["writing-style.md", "Usage page thread", 0.4, "edit"],
];

for (const [path, author, hoursAgo, verb] of generalHistory)
  recordMemory(
    GENERAL,
    path,
    generalSeed.find((file) => file.path === path)?.content ?? null,
    author,
    Date.now() - hoursAgo * HOUR,
    verb,
  );

for (const file of memory.get(projectId) ?? [])
  recordMemory(projectId, file.path, file.content, "Owner");

recordMemory(
  projectId,
  "stack.md",
  "Bun 1.4, Effect 4.2, Alchemy 2 beta.\n",
  "Pin exact dependency versions",
);

/* The sample artifacts, written as the agents' guide says (scripts/dev-artifacts). */
const sampleArtifact = (name: string) =>
  readFileSync(new URL(`./dev-artifacts/${name}.html`, import.meta.url), "utf8");

const timingPage = (seconds: ReadonlyArray<number>) =>
  sampleArtifact("timing").replace("__DATA__", JSON.stringify(seconds));

const artifactVersions = new Map<string, Array<ArtifactVersion>>();

const artifactSummaries = new Map<string, ArtifactSummary>();

const saveArtifact = (
  key: string,
  title: string,
  html: string,
  threadId: string,
  at: number,
  tools: ReadonlyArray<ArtifactTool> = [],
  document: Pick<ArtifactVersion, "markdown" | "edited"> = {},
) => {
  const list = artifactVersions.get(key) ?? [];
  const version = list.length + 1;
  const artifactId = ArtifactId.make(key);

  artifactVersions.set(key, [
    ...list,
    { artifactId, version, title, html, ...document, threadId: ThreadId.make(threadId), at },
  ]);
  artifactSummaries.set(key, {
    id: artifactId,
    projectId,
    title,
    ...(document.markdown === undefined ? undefined : { format: "markdown" as const }),
    tools,
    version,
    threadId: ThreadId.make(threadId),
    createdAt: artifactSummaries.get(key)?.createdAt ?? at,
    updatedAt: at,
  });
};

saveArtifact(
  "export-timing",
  "Export timing",
  timingPage([1.2, 0.8, 4.1, 0.9]),
  "thr_safari",
  now - 5 * MINUTE,
);

saveArtifact(
  "export-timing",
  "Export timing after the fix",
  timingPage([1.1, 0.8, 0.9, 0.9]),
  "thr_safari",
  now - 3 * MINUTE,
);

/* A page that keeps data, and one that also calls an MCP tool. The tool only pretends. */
saveArtifact("books", "Books", sampleArtifact("books"), "thr_safari", now - 2 * MINUTE);

saveArtifact(
  "release-tracker",
  "Release tracker",
  sampleArtifact("release"),
  "thr_safari",
  now - 2 * MINUTE,
  [{ server: "sentry", tool: "list_issues" }],
);

/* A document, with a comment that the agent answered and one that waits to be sent. */
const saveDocument = (
  key: string,
  title: string,
  markdown: string,
  threadId: string,
  at: number,
  edited?: ArtifactVersion["edited"],
) =>
  saveArtifact(key, title, Documents.plainPage(title, markdown), threadId, at, [], {
    markdown,
    ...(edited === undefined ? undefined : { edited }),
  });

const syncPlan = readFileSync(new URL("./dev-artifacts/sync-plan.md", import.meta.url), "utf8");

saveDocument(
  "sync-plan",
  "Offline notes plan",
  syncPlan.replace("1 week |", "2 weeks |"),
  "thr_safari",
  now - 9 * MINUTE,
);

saveDocument("sync-plan", "Offline notes plan", syncPlan, "thr_safari", now - 2 * MINUTE);

const documentComments = new Map<string, ReadonlyArray<DocumentComment>>([
  [
    "sync-plan",
    [
      {
        id: "a1",
        quote: "1 week",
        nth: 0,
        text: "Is this with the tests? You said two weeks before.",
        version: 1,
        at: now - 6 * MINUTE,
        replies: [
          {
            by: "agent",
            text: "Yes, with the tests. The queue already exists for drafts, so I took the second week out.",
            at: now - 2 * MINUTE,
          },
        ],
        waiting: false,
        resolved: false,
      },
      {
        id: "a2",
        quote: "the last edit wins today",
        nth: 0,
        text: "Keep both texts in this case. Losing a note is worse than a double one.",
        version: 2,
        at: now - 1 * MINUTE,
        replies: [],
        waiting: true,
        resolved: false,
      },
    ],
  ],
]);

/* A page an agent put in the side panel. It reads the project's threads, issues and checks. */
saveArtifact("release", "Release board", sampleArtifact("board"), "thr_orch", now - 1 * MINUTE);

const sampleData = (values: ReadonlyArray<Schema.Json>, prefix: string) =>
  new Map(values.map((value, at) => [`${prefix}/${at}`, { json: JSON.stringify(value), at: now }]));

/** Saved data by artifact, and the tools the owner always allows. */
const artifactData = new Map<string, Map<string, { readonly json: string; readonly at: number }>>([
  [
    "books",
    sampleData(
      [
        { title: "Piranesi", author: "Susanna Clarke", rating: 5 },
        { title: "The Overstory", author: "Richard Powers", rating: 4 },
        { title: "Dune", author: "Frank Herbert", rating: 5 },
        { title: "Klara and the Sun", author: "Kazuo Ishiguro", rating: 3 },
      ],
      "book",
    ),
  ],
  [
    "release-tracker",
    sampleData(
      [
        { name: "Freeze the branch", done: true },
        { name: "Write the release notes", done: true },
        { name: "Test sign-in on Safari", done: false },
        { name: "Cut the build", done: false },
      ],
      "task",
    ),
  ],
]);

const artifactGrants = new Set<string>();

/** Project files: index and bytes, in memory. */
const files = new Map<string, Map<string, { file: ProjectFile; bytes: Uint8Array }>>([
  [
    projectId,
    new Map(
      (
        [
          [
            "design/farstep-design-v2.md",
            "# Farstep design v2\n\nInk, paper and one signal.\n",
            true,
          ],
          ["design/tools/render-boards.cjs", "// renders the design boards\n", false],
          ["farstep-ui/v2/thread-light.png", "png", false],
          ["acceptance-notes.md", "Run the probe first.\n", false],
          [
            ".claude/skills/review-pr/SKILL.md",
            '---\nname: review-pr\ndescription: "Review a pull request for bugs and style."\n---\n\nRead the diff, then list bugs first.\n',
            false,
          ],
          [
            ".claude/commands/ship.md",
            '---\ndescription: "Merge the current PR when CI is green."\nargument-hint: "[pr]"\n---\n\nMerge $ARGUMENTS on green.\n',
            false,
          ],
          [
            ".claude/settings.json",
            '{"enabledPlugins":{"commit-commands@claude-plugins":true},"hooks":{"Stop":[]}}\n',
            false,
          ],
        ] as const
      ).map(([path, text, pinned], index) => [
        path,
        {
          file: {
            path,
            size: new TextEncoder().encode(text).byteLength * (path.endsWith(".png") ? 40_000 : 1),
            contentType: path.endsWith(".png") ? "image/png" : "text/markdown",
            pinned,
            updatedAt: now - (index + 1) * 90 * MINUTE,
          },
          bytes: new TextEncoder().encode(text),
        },
      ]),
    ),
  ],
]);

const filesOf = (key: string) => {
  const existing = files.get(key);

  if (existing !== undefined) return existing;

  const fresh = new Map<string, { file: ProjectFile; bytes: Uint8Array }>();

  files.set(key, fresh);

  return fresh;
};

/** The picture that the thread `thr_safari` shows with `share_files`. */
const SHARED_SHOT = {
  path: "attachments/thr_safari/5d1e0c77-export.png",
  name: "export.png",
  contentType: "image/png",
  size: 48_200,
};

const putFile = (key: string, rawPath: string, bytes: Uint8Array, contentType: string) => {
  const path = normalizeFilePath(rawPath);

  if (path === null) return null;

  const store = filesOf(key);

  const file: ProjectFile = {
    path,
    size: bytes.byteLength,
    contentType,
    pinned: store.get(path)?.file.pinned ?? false,
    updatedAt: Date.now(),
  };

  store.set(path, { file, bytes });

  return file;
};

putFile(
  projectId,
  SHARED_SHOT.path,
  readFileSync(new URL("../native/mac/assets/dmg/background@2x.png", import.meta.url)),
  SHARED_SHOT.contentType,
);

/** The media extension of this repository, installed. Only on request: its tab moves the others. */
const devScreens =
  process.env["FARSTEP_DEV_EXTENSION"] === "1"
    ? Screens.screensOf({
        source: "kcc989/farstep/extensions/media",
        commit: "dev",
        files: ["media.html"].map((name) => ({
          path: `${Screens.SCREEN_DIR}/${name}`,
          hash: "",
          text: readFileSync(
            new URL(`../extensions/media/${Screens.SCREEN_DIR}/${name}`, import.meta.url),
            "utf8",
          ),
        })),
      }).screens
    : [];

const devScreen = (wanted: string) => devScreens.find((screen) => screen.id === wanted);

if (devScreens.length > 0) {
  putFile(projectId, "assets/models/crate.glb", sampleModel(), "application/octet-stream");
  putFile(projectId, "assets/sounds/pickup.wav", sampleSound(), "audio/wav");
}

const madeBefore = {
  target: "thread" as const,
  maxPerDay: 20,
  lastThreadId: null,
  lastError: null,
};

const workflowAgent = (
  number: number,
  phase: string,
  label: string,
  state: WorkflowAgent["state"],
  text = "",
): WorkflowAgent => ({
  id: number,
  label,
  phase,
  state,
  threadId: state === "queued" ? null : ThreadId.make("thr_land_review"),
  change: phase === "Fix",
  reused: false,
  startedAt: state === "queued" ? null : now - (20 - number) * MINUTE,
  endedAt: state === "done" || state === "failed" ? now - (16 - number) * MINUTE : null,
  text,
});

const savedWorkflows: Array<SavedWorkflow> = [
  {
    name: "audit-routes",
    description: "Find route handlers with no sign-in check, and check each one twice",
  },
  {
    name: "release-notes",
    description: "Read each merged change since the last release and write the notes",
    file: "acme/app/.farstep/workflows/release-notes.js",
  },
];

const workflowRuns: Array<WorkflowRun> = [
  {
    id: "wfr_now",
    name: "audit-routes",
    description: "Find route handlers with no sign-in check, and check each one twice",
    state: "running",
    phases: ["Find", "Check", "Fix"],
    phase: "Check",
    log: ["5 files with route handlers"],
    agents: [
      workflowAgent(1, "Find", "List the route files", "done", "5 files under src/routes."),
      workflowAgent(
        2,
        "Check",
        "src/routes/orders.ts",
        "done",
        "Every handler checks the session.",
      ),
      workflowAgent(3, "Check", "src/routes/export.ts", "running"),
      workflowAgent(4, "Check", "src/routes/admin.ts", "running"),
      workflowAgent(5, "Check", "src/routes/billing.ts", "failed", "It gave no result."),
      workflowAgent(6, "Check", "src/routes/users.ts", "queued"),
    ],
    args: "",
    startedAt: now - 19 * MINUTE,
    endedAt: null,
    result: "",
    by: orchestratorId,
    saved: true,
  },
  {
    id: "wfr_before",
    name: "compare-csv-parsers",
    description: "Compare three CSV parsers and check each claim",
    state: "done",
    phases: ["Read", "Check"],
    phase: "Check",
    log: [],
    agents: [
      workflowAgent(1, "Read", "papaparse", "done", "Streams, 0 dependencies."),
      workflowAgent(2, "Read", "csv-parse", "done", "Streams, part of a larger set."),
      workflowAgent(3, "Check", "Check the claims", "done", "All claims hold."),
    ],
    args: '{"rows":100000}',
    startedAt: now - 26 * 60 * MINUTE,
    endedAt: now - 26 * 60 * MINUTE + 9 * MINUTE,
    result:
      "**papaparse** is the best fit: it streams, has no dependencies and reads 100,000 rows in the browser without a pause.",
    by: null,
    saved: false,
  },
];

const setRun = (runId: string, patch: Partial<WorkflowRun>) =>
  Effect.sync(() => {
    const index = workflowRuns.findIndex((run) => run.id === runId);
    const run = workflowRuns[index];

    if (run !== undefined) workflowRuns[index] = { ...run, ...patch };
  });

const automations: Array<Automation> = [
  {
    ...madeBefore,
    id: AutomationId.make("preset-failed-deploy"),
    title: "Look into failed deploys",
    prompt: "Tell the owner what failed. If the fix is clear, start a thread to fix it.",
    on: Trigger.cases.Event.make({
      event: "deploy.failed",
      where: [{ fact: "trigger", like: "merge" }],
    }),
    target: "chat",
    enabled: true,
    by: "farstep",
    createdAt: now - 12 * 24 * 60 * MINUTE,
    runs: 2,
    lastRunAt: now - 26 * 60 * MINUTE,
  },
  {
    ...madeBefore,
    id: AutomationId.make("preset-feedback"),
    title: "Sort feedback",
    prompt: "Join feedback that says the same, and open an issue for what is new.",
    on: Trigger.cases.Event.make({
      event: "feedback.received",
      where: [{ fact: "from", like: "*" }],
    }),
    target: "chat",
    enabled: true,
    by: "farstep",
    createdAt: now - 12 * 24 * 60 * MINUTE,
    runs: 4,
    lastRunAt: now - 30 * MINUTE,
  },
  {
    ...madeBefore,
    id: AutomationId.make("auto_bugs"),
    title: "Reproduce new bugs",
    prompt: "Write a failing test for the bug. If you cannot reproduce it, say what is missing.",
    on: Trigger.cases.Event.make({
      event: "issue.opened",
      where: [{ fact: "title", like: "*bug*" }],
    }),
    enabled: true,
    by: "agent",
    createdAt: now - 4 * 24 * 60 * MINUTE,
    runs: 5,
    lastRunAt: now - 42 * MINUTE,
    lastThreadId: ThreadId.make("thr_retry"),
  },
  {
    ...madeBefore,
    id: AutomationId.make("code:kcc989/farstep:size:change.updated"),
    title: "size",
    prompt: 'The action "size" of .farstep/ci.ts in kcc989/farstep.',
    on: Trigger.cases.Event.make({ event: "change.updated", where: [] }),
    enabled: true,
    by: "agent",
    createdAt: now - 2 * 24 * 60 * MINUTE,
    runs: 9,
    lastRunAt: now - 18 * MINUTE,
    file: ".farstep/ci.ts",
    repository: "kcc989/farstep",
  },
  {
    ...madeBefore,
    id: AutomationId.make("auto_sentry"),
    title: "Look into new Sentry issues",
    prompt: "Find the cause in the code. If the fix is clear, open a change.",
    on: Trigger.cases.Event.make({
      event: MCP_EVENT,
      where: [],
      mcp: {
        connectionId: McpConnectionId.make("mcp_sentry"),
        server: "sentry",
        event: "issue.created",
        argumentsJson: '{"project":"shop","level":"error"}',
      },
    }),
    enabled: true,
    by: "person",
    createdAt: now - 3.5 * 24 * 60 * MINUTE,
    runs: 3,
    lastRunAt: now - 95 * MINUTE,
    problem: "The server skipped some events before 2026-12-24 06:10 UTC.",
  },
  {
    ...madeBefore,
    id: AutomationId.make("sch_triage"),
    title: "Triage new issues",
    prompt: "Read issues opened since the last run, label them and reply to the clear ones.",
    on: Trigger.cases.Schedule.make({ cron: "0 9 * * 1-5", timeZone: "America/New_York" }),
    enabled: true,
    by: "person",
    createdAt: now - 3 * 24 * 60 * MINUTE,
    runs: 6,
    lastRunAt: now - 6 * 60 * MINUTE,
  },
  {
    ...madeBefore,
    id: AutomationId.make("sch_deps"),
    title: "Update dependencies",
    prompt: "Bump patch versions, run the checks, open one pull request.",
    on: Trigger.cases.Schedule.make({ cron: "0 7 * * 1", timeZone: "UTC" }),
    enabled: false,
    by: "person",
    createdAt: now - 2 * 24 * 60 * MINUTE,
    runs: 1,
    lastRunAt: now - 6 * 24 * 60 * MINUTE,
  },
];

const automationRuns: Array<AutomationRun> = [
  {
    id: "run_3",
    automationId: AutomationId.make("auto_bugs"),
    at: now - 12 * MINUTE,
    cause: "Issue #15 opened: Bug: the retry test waits for real time",
    outcome: "skipped",
    reason:
      "Its own work led to this event. It did not run again, so that it does not go in circles.",
    threadId: null,
  },
  {
    id: "run_2",
    automationId: AutomationId.make("auto_bugs"),
    at: now - 42 * MINUTE,
    cause: "Issue #14 opened: Bug: a call is not tried again after a timeout",
    outcome: "started",
    reason: null,
    threadId: ThreadId.make("thr_retry"),
  },
  {
    id: "run_1",
    automationId: AutomationId.make("auto_bugs"),
    at: now - 27 * 60 * MINUTE,
    cause: "Issue #11 opened: Bug: search is empty after a rename",
    outcome: "failed",
    reason: "Could not start the run",
    threadId: null,
  },
];

const projectEvents: ReadonlyArray<ProjectEvent> = [
  ["issue.opened", "Issue #15 opened: Bug: the retry test waits for real time", 12],
  ["checks.passed", "Checks of notes at 4f1c2aa passed", 31],
  ["change.opened", "Change opened: Retry calls that time out", 33],
  ["thread.finished", '"Retry calls that time out" reported: done', 33],
  ["issue.opened", "Issue #14 opened: Bug: a call is not tried again after a timeout", 42],
  ["deploy.finished", "Deployed notes at 91be0d3", 190],
].map(([name, title, ago]) => ({
  id: `event_${ago}_${name}`,
  name: String(name),
  title: String(title),
  text: "",
  url: null,
  threadId: null,
  facts: {},
  at: now - Number(ago) * MINUTE,
  chain: [],
}));

const NO_NOTICE: AutoNotice = { tools: [], everywhere: false };

let autoNotice: AutoNotice =
  process.env["FARSTEP_DEV_AUTO_NOTICE"] === "show"
    ? { tools: ["Run shell commands", "linear: create_issue"], everywhere: true }
    : NO_NOTICE;

let principles: Principles = {
  offer: process.env["FARSTEP_DEV_PRINCIPLES"] === "offer",
  threadId: null,
};

const automationOf = (automationId: string) =>
  Effect.suspend(() => {
    const found = automations.find((item) => item.id === automationId);

    return found === undefined
      ? Effect.fail(new NotFound({ what: "automation", id: automationId }))
      : Effect.succeed(found);
  });

const replaceAutomation = (next: Automation) => {
  const index = automations.findIndex((item) => item.id === next.id);

  if (index === -1) automations.push(next);
  else automations.splice(index, 1, next);

  return next;
};

const issues: Array<Issue> = [
  {
    id: IssueId.make("iss_csv"),
    number: 1,
    title: "Import notes from a CSV file",
    body: "One note for each line: title, then the text.",
    state: "open",
    threadId: ThreadId.make("thr_csv"),
    createdAt: now - 50 * MINUTE,
    updatedAt: now - 6 * MINUTE,
  },
  {
    id: IssueId.make("iss_dark"),
    number: 2,
    title: "Dark theme flashes white on load",
    body: "The page is white for a moment before the theme applies. Seen on Safari and Chrome.",
    state: "open",
    threadId: null,
    createdAt: now - 30 * MINUTE,
    updatedAt: now - 30 * MINUTE,
    feedback: {
      count: 3,
      latest: [
        {
          text: "At night the white flash hurts my eyes each time I open the app.",
          from: "Noor",
          source: "form",
          url: null,
          at: now - 32 * MINUTE,
        },
        {
          text: "White flash on load in dark mode\n\nChrome 144 on Windows.",
          from: "",
          source: "GitHub",
          url: "https://github.com/kcc989/farstep/issues/41",
          at: now - 5 * 60 * MINUTE,
        },
      ],
    },
  },
  {
    id: IssueId.make("iss_readme"),
    number: 3,
    title: "README does not say how to run the tests",
    body: "",
    state: "closed",
    threadId: null,
    createdAt: now - 3 * 24 * 60 * MINUTE,
    updatedAt: now - 24 * 60 * MINUTE,
  },
];

const issueOf = (issueId: string) => {
  const issue = issues.find((item) => item.id === issueId);

  return issue === undefined
    ? Effect.fail(new NotFound({ what: "issue", id: issueId }))
    : Effect.succeed(issue);
};

const replaceIssue = (next: Issue) => {
  const index = issues.findIndex((item) => item.id === next.id);

  if (index === -1) issues.push(next);
  else issues.splice(index, 1, next);

  return next;
};

const summary = (
  threadId: string,
  title: string,
  state: ThreadSummary["state"],
  minutesAgo: number,
  extra: Partial<ThreadSummary> = {},
): ThreadSummary => ({
  id: ThreadId.make(threadId),
  projectId,
  kind: "worker",
  title,
  state,
  waitingReason: null,
  reauthUrl: null,
  branch: `farstep/${title.toLowerCase().replaceAll(" ", "-")}`,
  prUrl: null,
  model: null,
  report: null,
  context: { usedTokens: 168_000, windowTokens: 200_000 },
  updatedAt: now - minutesAgo * MINUTE,
  ...extra,
});

const threads = new Map<string, { summary: ThreadSummary; entries: Array<Entry> }>();

/** Read-only links, by thread id. */
const shares = new Map<string, ThreadShare>();

/** Sample run history: newest first, a few runs per sample thread. */
const sampleRuns: Array<Run> = [];

const sampleRunKinds: ReadonlyArray<
  Pick<Run, "trigger" | "prompt" | "outcome" | "error" | "tools"> & {
    readonly minutes: number;
    readonly cost: number;
  }
> = [
  {
    trigger: "route",
    prompt: "Reproduce the bug in WebKit, fix it, and open a pull request.",
    outcome: "completed",
    error: null,
    minutes: 6,
    cost: 0.84,
    tools: [
      { name: "bash", count: 14 },
      { name: "edit", count: 6 },
      { name: "read", count: 9 },
      { name: "mcp__github__create_pull_request", count: 1 },
    ],
  },
  {
    trigger: "message",
    prompt: "Also check iOS Safari, and add a test for the download attribute.",
    outcome: "completed",
    error: null,
    minutes: 3,
    cost: 0.31,
    tools: [
      { name: "bash", count: 5 },
      { name: "edit", count: 2 },
    ],
  },
  {
    trigger: "auto-fix",
    prompt: "CI failed on the pull request: the lint job. Fix it and push.",
    outcome: "failed",
    error: "The container stopped 5 times in a row.",
    minutes: 2,
    cost: 0.12,
    tools: [{ name: "bash", count: 3 }],
  },
  {
    trigger: "schedule",
    prompt: 'Scheduled task "Dependency check" (every day at 09:00).',
    outcome: "stopped",
    error: null,
    minutes: 1,
    cost: 0.04,
    tools: [],
  },
];

const addThread = (thread: ThreadSummary, entries: Array<Entry>) => {
  const picked = sampleRunKinds.slice(0, 1 + (threads.size % sampleRunKinds.length));

  picked.forEach((sample, index) => {
    const endedAt = thread.updatedAt - index * 47 * MINUTE - threads.size * 3 * MINUTE;

    sampleRuns.push({
      id: `req_${thread.id}_${index}`,
      projectId: thread.projectId,
      threadId: thread.id,
      threadTitle: thread.title,
      threadKind: thread.kind,
      trigger: thread.kind === "orchestrator" ? "message" : sample.trigger,
      prompt: sample.prompt,
      model: index % 2 === 0 ? "claude-opus-5-5" : "openai/gpt-5.5",
      credentialId: null,
      startedAt: endedAt - sample.minutes * MINUTE,
      endedAt,
      outcome: sample.outcome,
      error: sample.error,
      resumes: index === 2 ? 1 : 0,
      inputTokens: 4200 + index * 900,
      outputTokens: 3100 + index * 400,
      cacheReadTokens: 182_000,
      cacheWriteTokens: 12_000,
      costUsd: sample.cost,
      containerUsd: sample.minutes * 0.0018,
      containerCpuSeconds: sample.minutes * 55,
      calls: 4 + index,
      tools: sample.tools,
      toolErrors: sample.outcome === "failed" ? 2 : 0,
      firstEntryId: 1 + index * 12,
      lastEntryId: 12 + index * 12,
    });
  });

  sampleRuns.sort((a, b) => b.endedAt - a.endedAt);

  threads.set(thread.id, {
    summary: {
      ...thread,
      spend: {
        costUsd: picked.reduce((sum, sample) => sum + sample.cost, 0),
        inputTokens: picked.length * 198_000,
        outputTokens: picked.length * 3400,
        runs: picked.length,
        containerUsd: picked.reduce((sum, sample) => sum + sample.minutes * 0.0018, 0.004),
      },
    },
    entries,
  });
};

addThread(
  {
    ...summary("thr_orch", "Project chat", "Idle", 3),
    kind: "orchestrator",
    branch: null,
  },
  [
    Entry.cases.User.make({
      id: "e1",
      at: now - 40 * MINUTE,
      text: "The export button does nothing on Safari. Can you look?",
      reactions: [{ emoji: "👍", by: "agent" }],
    }),
    Entry.cases.Routed.make({
      id: "e2",
      at: now - 40 * MINUTE,
      threadId: ThreadId.make("thr_safari"),
      title: "Fix Safari export button",
      action: "started",
    }),
    Entry.cases.Assistant.make({
      id: "e3",
      at: now - 40 * MINUTE,
      text: "I started a worker on it. It will reproduce the bug in WebKit, fix it, and open a pull request.",
    }),
    Entry.cases.User.make({
      id: "e4",
      at: now - 12 * MINUTE,
      text: "What does the **retry policy** do for container crashes?\nI want to know for `Thread.ts`:\n\n- how often it tries again\n- if <Banner> shows the last error",
    }),
    Entry.cases.Assistant.make({
      id: "e5",
      at: now - 12 * MINUTE,
      text: "A crashed turn is **redelivered** by the durable callback with doubling backoff, up to five times. The worker resumes from its last pushed WIP commit, so no work is lost.\n\n- First retry after 2 s\n- The fifth failure marks the thread *Waiting on you*",
      reactions: [{ emoji: "❤️", by: "person" }],
    }),
    Entry.cases.Report.make({
      id: "e6",
      at: now - 3 * MINUTE,
      threadId: ThreadId.make("thr_safari"),
      report: {
        outcome: "done",
        summary:
          "Safari blocks downloads from a detached anchor. The fix appends the link before the click.",
        prUrl: "https://github.com/kcc989/farstep/pull/12",
        branch: "farstep/fix-safari-export",
        testsPassed: 48,
        testsFailed: 0,
        failureCause: null,
        morePictures: 4,
      },
    }),
    Entry.cases.User.make({
      id: "e7",
      at: now - 2 * MINUTE,
      text: "I want to see what is left for release 2.4 all the time. Can you put that in the app?",
    }),
    Entry.cases.Artifact.make({
      id: "e8",
      at: now - 1 * MINUTE,
      artifactId: "release",
      title: "Release board",
      version: 1,
      tab: { change: "added", name: "Release", icon: "rocket" },
    }),
    Entry.cases.Assistant.make({
      id: "e9",
      at: now - 1 * MINUTE,
      text: "The side panel now has a Release tab: the threads and issues that are open, and whether their checks passed.",
    }),
    Entry.cases.Artifact.make({
      id: "e9p",
      at: now - 1 * MINUTE,
      artifactId: "export-timing",
      title: "Export timing after the fix",
      version: 2,
    }),
    Entry.cases.Notice.make({
      id: "e10",
      at: now - 1 * MINUTE,
      text: "Update the project instructions.",
      edit: { projectId, editId: "edt_rule" },
    }),
    Entry.cases.Notice.make({
      id: "e11",
      at: now - 1 * MINUTE,
      text: "Update the buttons in the project chat.",
      edit: { projectId, editId: "edt_button" },
    }),
  ],
);

/** What agents changed in how agents work: one that waits, and one that took effect. */
const agentEdits = new Map<
  string,
  Array<{ edit: AgentEdit; readonly before: string | null; readonly after: string | null }>
>();

const EDIT_STATE = { undo: "undone", apply: "applied", dismiss: "dismissed" } as const;

const agentEditsOf = (key: string) => agentEdits.get(key) ?? [];

const agentEdit = (
  editId: string,
  target: string,
  reason: string,
  before: string | null,
  after: string,
  minutes: number,
  applied = false,
) => {
  const asks = asksOf(target, after, before, false);

  return {
    before,
    after,
    edit: titled({
      id: editId,
      at: now - minutes * MINUTE,
      threadId: "thr_safari",
      threadTitle: "Fix Safari export button",
      title: "",
      target,
      reason,
      asks,
      state: asks === null || applied ? ("applied" as const) : ("proposed" as const),
      patch: patchOf(before, after),
    }),
  };
};

agentEdits.set("proj_farstep", [
  agentEdit(
    "edt_rule",
    INSTRUCTIONS_TARGET,
    "You closed a change with the words that research belongs in the project files, and asked the same again today.",
    "Use Bun, not npm.\nKeep pull requests small.\n",
    "Use Bun, not npm.\nKeep pull requests small.\nSave research and notes in the project files, not in a pull request.\n",
    2,
  ),
  agentEdit(
    "edt_button",
    BUTTONS_TARGET,
    "You asked for the release notes by hand on each of the last three Fridays.",
    buttonsText([
      {
        label: "Fix failed checks",
        message: "Look at every open change with a failed check and fix it.",
      },
    ]),
    buttonsText([
      {
        label: "Fix failed checks",
        message: "Look at every open change with a failed check and fix it.",
      },
      {
        label: "Write release notes",
        message: "Write the release notes for everything merged since the last tag.",
      },
    ]) ?? "",
    4,
  ),
  agentEdit(
    "edt_skill",
    ".claude/skills/release-notes/SKILL.md",
    "You asked for release notes in this form three times this month.",
    null,
    "---\nname: release-notes\ndescription: Write release notes from merged changes.\n---\n\n1. List the changes merged since the last tag.\n2. Group them: new, better, fixed.\n3. Write one plain sentence for each.\n",
    30,
    true,
  ),
]);

addThread(
  summary("thr_safari", "Fix Safari export button", "ReadyForReview", 3, {
    prUrl: "https://github.com/kcc989/farstep/pull/12",
    prHead: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
    // The first try was merged, and this is the work after it.
    earlier: [
      {
        repository: "kcc989/farstep",
        branch: "farstep/fix-safari-export",
        base: "main",
        head: "91c0de7a0b3e5d6c7f8091a2b3c4d5e6f7081920",
        commits: 3,
        files: 4,
        insertions: 58,
        deletions: 12,
        state: "merged",
        url: "https://github.com/kcc989/farstep/pull/9",
      },
    ],
  }),
  [
    Entry.cases.User.make({
      id: "s1",
      at: now - 40 * MINUTE,
      text: "The export button does nothing on Safari. Can you look?",
      forwarded: { note: "This is the export of notes, not the usage export from PR 9." },
    }),
    Entry.cases.Assistant.make({
      id: "s2",
      at: now - 39 * MINUTE,
      text: "I look at how the download link is built first. Safari needs the link to be in the page.",
      note: true,
    }),
    Entry.cases.ToolCall.make({
      id: "s3",
      at: now - 39 * MINUTE,
      callId: "c1",
      name: "Bash",
      input: '{"command":"rg -n \\"download\\" packages/web/src"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s4",
      at: now - 39 * MINUTE,
      callId: "c1",
      output:
        "packages/web/src/export.ts:14:  link.download = name;\npackages/web/src/export.ts:15:  link.click();",
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "s4r",
      at: now - 39 * MINUTE,
      callId: "cr1",
      name: "Bash",
      input: '{"command":"git log --oneline -5 -- packages/web/src/export.ts"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s4s",
      at: now - 39 * MINUTE,
      callId: "cr1",
      output: "a1b2c3d Export as a download link\n9f8e7d6 Add export button",
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "s4t",
      at: now - 39 * MINUTE,
      callId: "cr2",
      name: "Bash",
      input: '{"command":"bun test packages/web/src/export.test.ts"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s4u",
      at: now - 39 * MINUTE,
      callId: "cr2",
      output: "1 pass\n0 fail",
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "s4w",
      at: now - 39 * MINUTE,
      callId: "cw1",
      name: "WebSearch",
      input: '{"query":"Safari anchor download attribute blob URL"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s4x",
      at: now - 39 * MINUTE,
      callId: "cw1",
      output: formatSearch(
        "Safari anchor download attribute blob URL",
        [
          {
            title: "HTMLAnchorElement: download property",
            url: "https://developer.mozilla.org/en-US/docs/Web/API/HTMLAnchorElement/download",
          },
          {
            title: "Safari download attribute not working with blob",
            url: "https://stackoverflow.com/questions/39374157",
          },
          {
            title: "WebKit Features in Safari 18",
            url: "https://webkit.org/blog/15865/webkit-features-in-safari-18-0/",
          },
          { title: "Can I use: download attribute", url: "https://caniuse.com/download" },
          { title: "FileSaver.js", url: "https://github.com/eligrey/FileSaver.js" },
        ],
        "Safari ignores link.click() on a detached anchor.",
      ),
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "s4y",
      at: now - 39 * MINUTE,
      callId: "cw2",
      name: "web_fetch",
      input: '{"url":"https://webkit.org/blog/15865/webkit-features-in-safari-18-0/"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s4z",
      at: now - 39 * MINUTE,
      callId: "cw2",
      output:
        "URL: https://webkit.org/blog/15865/webkit-features-in-safari-18-0/\nStatus: 200\n\n# WebKit Features in Safari 18.0",
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "s5",
      at: now - 38 * MINUTE,
      callId: "c2",
      name: "Edit",
      input: '{"file_path":"packages/web/src/export.ts"}',
    }),
    Entry.cases.ToolResult.make({
      id: "s6",
      at: now - 38 * MINUTE,
      callId: "c2",
      output: "Edited 1 file",
      isError: false,
    }),
    Entry.cases.Message.make({
      id: "s6m",
      at: now - 20 * MINUTE,
      direction: "in",
      threadId: ThreadId.make("thr_kill"),
      title: "Run kill test on Mode B",
      text: "The kill test touches the export code path too. Can you push your fix before I start the next run?",
    }),
    Entry.cases.Message.make({
      id: "s6n",
      at: now - 4 * MINUTE,
      direction: "out",
      threadId: ThreadId.make("thr_kill"),
      title: "Run kill test on Mode B",
      text: "Pushed to `claude/safari-export`. The export path is stable now; go ahead.",
    }),
    Entry.cases.Assistant.make({
      id: "s7",
      at: now - 3 * MINUTE,
      text: "Fixed. Safari ignores `click()` on an anchor that is not in the document, so the link is now appended first and removed after.\n\n```ts\ndocument.body.append(link);\nlink.click();\nlink.remove();\n```\n\nOpened [PR 12](https://github.com/kcc989/farstep/pull/12). All 48 tests pass.",
    }),
    Entry.cases.Assistant.make({
      id: "s7p",
      at: now - 3 * MINUTE,
      text: "The export in WebKit after the fix.",
      attachments: [SHARED_SHOT],
    }),
    Entry.cases.Artifact.make({
      id: "s8",
      at: now - 3 * MINUTE,
      artifactId: "export-timing",
      title: "Export timing after the fix",
      version: 2,
    }),
    Entry.cases.Artifact.make({
      id: "s9",
      at: now - 2 * MINUTE,
      artifactId: "sync-plan",
      title: "Offline notes plan",
      version: 2,
      format: "markdown",
    }),
  ],
);

addThread(
  summary("thr_auth", "Add Codex device sign-in", "WaitingOnYou", 8, {
    waitingReason: "Your ChatGPT sign-in no longer works. Sign in again, or choose another model.",
    reauthUrl: "/settings#credential-cred_codex",
  }),
  [
    Entry.cases.User.make({
      id: "a1",
      at: now - 30 * MINUTE,
      text: "Add the Codex device code flow.",
    }),
    Entry.cases.Assistant.make({
      id: "a2",
      at: now - 28 * MINUTE,
      text: "The device code flow works: the app shows a code, and you approve it on the ChatGPT site.",
    }),
    Entry.cases.User.make({
      id: "a3",
      at: now - 8 * MINUTE,
      text: "What happens when the code is too old?",
    }),
  ],
);

addThread(
  summary("thr_plan", "Cache the export files", "WaitingOnYou", 2, {
    waitingReason: "A plan is waiting for your approval.",
    ask: Asks.ofApproval({ approvalId: "appr_plan", tool: "plan", input: "{}" }),
  }),
  [
    Entry.cases.User.make({
      id: "pl1",
      at: now - 4 * MINUTE,
      text: "Plan how to cache the export files.",
    }),
    Entry.cases.Approval.make({
      id: "pl2",
      at: now - 2 * MINUTE,
      approvalId: "appr_plan",
      tool: "plan",
      input: JSON.stringify({
        plan: "**Goal**: an export that did not change is not made again.\n\n1. Hash the rows of an export and use the hash as the key.\n2. Keep each file in R2 for 30 days.\n3. Add a test for a changed row.\n\nFiles: `packages/server/src/Export.ts`, `packages/web/src/Export.ts`.",
      }),
    }),
  ],
);

const OLD_BUILD = "rm -rf packages/*/dist && git push origin --delete old-build";

const OLD_BUILD_REASON =
  "This also deletes the branch old-build on GitHub, which you did not ask for.";

const OLD_BUILD_CARD = ApprovalCards.cardOf({
  tool: "bash",
  input: JSON.stringify({ command: OLD_BUILD }),
  stopped: true,
  page: false,
});

/** A long script, and the agent went on with other work after it asked. */
const FILL_INPUT = JSON.stringify({
  description: "Fill the test database with sample notes",
  command: [
    "python3 - <<'PY'",
    "import json, urllib.request",
    "",
    'url = "https://notes-test.example.com/api/notes"',
    "",
    "notes = [",
    ...Array.from(
      { length: 24 },
      (_, at) => `    {"title": "Sample note ${at + 1}", "tags": ["test"]},`,
    ),
    "]",
    "",
    "for note in notes:",
    "    body = json.dumps(note).encode()",
    '    urllib.request.urlopen(urllib.request.Request(url, body, method="POST"))',
    "PY",
  ].join("\n"),
});

const FILL_REASON = "This writes 24 notes to a server that you did not name.";

const fillCard = {
  approvalId: "appr_fill",
  tool: "bash",
  input: FILL_INPUT,
  reason: FILL_REASON,
  card: ApprovalCards.cardOf({ tool: "bash", input: FILL_INPUT, stopped: true, page: false }),
};

const EXPORT_CHOICES: ReadonlyArray<AskChoice> = [
  {
    label: "In R2, for 30 days",
    says: "People can download a file again for a month. It costs almost nothing.",
    recommended: true,
  },
  { label: "In R2, for good", says: "Old files stay until somebody deletes them." },
  { label: "Only by email", says: "Nothing is stored, so a lost email means a new export." },
];

const EXPORT_PLACES = EXPORT_CHOICES.map(({ label }) => label);

addThread(
  summary("thr_perm", "Clean up old build output", "WaitingOnYou", 3, {
    waitingReason: "A tool call is waiting for your approval.",
    ask: Asks.ofApproval({
      approvalId: "appr_demo",
      tool: "bash",
      input: JSON.stringify({ command: OLD_BUILD }),
      reason: OLD_BUILD_REASON,
      card: OLD_BUILD_CARD,
    }),
  }),
  [
    Entry.cases.User.make({
      id: "p1",
      at: now - 6 * MINUTE,
      text: "Delete the stale dist folders in every package.",
    }),
    Entry.cases.Approval.make({
      id: "p2",
      at: now - 5 * MINUTE,
      approvalId: "appr_demo",
      tool: "bash",
      input: JSON.stringify({ command: OLD_BUILD }),
      reason: OLD_BUILD_REASON,
      card: OLD_BUILD_CARD,
    }),
  ],
);

addThread(
  summary("thr_fill", "Add sample notes for tests", "WaitingOnYou", 4, {
    projectId: ProjectId.make("proj_notes"),
    waitingReason: fillCard.card.question,
    ask: Asks.ofApproval(fillCard),
  }),
  [
    Entry.cases.User.make({
      id: "s1",
      at: now - 30 * MINUTE,
      text: "Add sample notes for the search tests.",
    }),
    Entry.cases.Approval.make({ id: "s2", at: now - 25 * MINUTE, ...fillCard }),
    Entry.cases.Assistant.make({
      id: "s3",
      at: now - 20 * MINUTE,
      text: "I wrote the search tests against a list in the test file, so they run with no server.\n\n- The tests look for a word in the title, a word in the text and a tag.\n- A search with no result shows the empty state.\n- A search with two words finds notes that have both.",
    }),
    Entry.cases.Assistant.make({
      id: "s4",
      at: now - 4 * MINUTE,
      text: "All 12 tests pass. Only the notes on the test server are missing: the page that lists them stays empty until they are there.",
    }),
  ],
);

addThread(
  summary("thr_ask", "Move the export job", "WaitingOnYou", 3, {
    waitingReason: "Where should finished exports be stored?",
    ask: Asks.ofQuestion({
      inputId: "ask:demo",
      question: "Where should finished exports be stored?",
      options: EXPORT_PLACES,
      choices: EXPORT_CHOICES,
    }),
  }),
  [
    Entry.cases.User.make({
      id: "q1",
      at: now - 6 * MINUTE,
      text: "Move the export job out of the web server.",
    }),
    Entry.cases.McpInput.make({
      id: "q2",
      at: now - 5 * MINUTE,
      inputId: "ask:demo",
      server: "Farstep",
      tool: "ask_owner",
      requests: [
        {
          key: "answer",
          mode: "form",
          message: "Where should finished exports be stored?",
          url: null,
          schema: JSON.stringify({
            type: "object",
            properties: {
              answer: {
                type: "string",
                title: "Your answer",
                enum: EXPORT_PLACES,
              },
            },
            required: ["answer"],
          }),
          choices: EXPORT_CHOICES,
        },
      ],
    }),
  ],
);

/** A thread whose agent asked for a key. */
const KEY_ASKED: NetworkSecret = {
  name: "HUBSPOT_SERVICE_KEY",
  host: "api.hubapi.com",
  header: "Authorization",
  template: "Bearer {secret}",
};

const KEY_QUESTION =
  "Add the key HUBSPOT_SERVICE_KEY for api.hubapi.com.\n\nUse the service key of a HubSpot developer test account, never of a real customer. With it, the threads can show that the patterns work in real HubSpot.";

addThread(
  summary("thr_key", "Try the patterns in HubSpot", "WaitingOnYou", 4, {
    waitingReason: KEY_QUESTION,
    ask: Asks.ofQuestion({
      inputId: "ask:key",
      question: KEY_QUESTION,
      options: ["I added it", "Go on without it"],
      secret: KEY_ASKED,
    }),
  }),
  [
    Entry.cases.User.make({
      id: "k1",
      at: now - 6 * MINUTE,
      text: "Check that the patterns work in real HubSpot.",
    }),
    Entry.cases.McpInput.make({
      id: "k2",
      at: now - 5 * MINUTE,
      inputId: "ask:key",
      server: "Farstep",
      tool: "ask_owner",
      requests: [
        {
          key: "answer",
          mode: "form",
          message: KEY_QUESTION,
          url: null,
          schema: null,
          choices: [
            { label: "I added it", says: "" },
            { label: "Go on without it", says: "" },
          ],
          secret: KEY_ASKED,
        },
      ],
    }),
  ],
);

/** A thread that waits for a yes to one call. */
const addAsking = (
  threadId: string,
  title: string,
  task: string,
  call: {
    readonly tool: string;
    readonly input: string;
    readonly card: AskCard;
    /** Why auto mode stopped it. */
    readonly reason?: string;
  },
  more: Partial<ThreadSummary> = {},
) => {
  const approvalId = `appr_${threadId}`;

  addThread(
    summary(threadId, title, "WaitingOnYou", 3, {
      waitingReason: call.card.question,
      ask: Asks.ofApproval({ approvalId, ...call }),
      ...more,
    }),
    [
      Entry.cases.User.make({ id: `${threadId}1`, at: now - 9 * MINUTE, text: task }),
      Entry.cases.Approval.make({ id: `${threadId}2`, at: now - 3 * MINUTE, approvalId, ...call }),
    ],
  );
};

const PLUGINS_COMMIT = "4815883f05ad6bce69cdda4d5e29b8bcc5fd736e";

addAsking(
  "thr_land",
  "Move Plugins to the main sidebar",
  "Move Plugins to the main sidebar, and merge it.",
  {
    tool: "mcp__project__change_merge",
    input: JSON.stringify({
      change: "acme/app#224",
      title: "Move Plugins to the main sidebar",
      commit: PLUGINS_COMMIT,
    }),
    card: ApprovalCards.mergeCard(
      {
        title: "Move Plugins to the main sidebar",
        link: { label: "View pull request 224", url: "https://github.com/acme/app/pull/224" },
        thread: null,
        base: "main",
        commit: PLUGINS_COMMIT,
        checks: "success",
        reviews: [
          {
            id: "review_224",
            agentId: "code-review",
            agentName: "Code review",
            threadId: ThreadId.make("thr_land"),
            reviewerId: ThreadId.make("thr_land_review"),
            repository: "acme/app",
            head: PLUGINS_COMMIT,
            state: "failed",
            summary: "",
            problem: "The reviewer stopped.",
            findings: [],
            rounds: 0,
            startedAt: now - 8 * MINUTE,
            endedAt: now - 7 * MINUTE,
          },
        ],
        reviewable: true,
        queued: true,
        changed: null,
      },
      now,
    ),
  },
);

const ISSUE_INPUT = JSON.stringify({
  team: "Web",
  title: "Export fails for more than 10,000 rows",
  labels: ["bug", "export"],
  priority: 2,
});

addAsking("thr_tool", "Report the export bug", "File the export bug in Linear.", {
  tool: "mcp__linear__create_issue",
  input: ISSUE_INPUT,
  card: ApprovalCards.cardOf({
    tool: "mcp__linear__create_issue",
    input: ISSUE_INPUT,
    stopped: false,
    page: false,
  }),
});

const PAGE_URL = "https://prices.example.net/v2/list?shop=acme&customer=4182&since=2025-12-31";

// Only on request, as for `thr_extension` below.
if (process.env["FARSTEP_DEV_EXTENSION"] === "1")
  addAsking("thr_page", "Compare the plans of other shops", "See what other shops charge.", {
    tool: "web_fetch",
    input: JSON.stringify({ url: PAGE_URL }),
    reason: "The address has a customer number in it, and you did not name this site.",
    card: ApprovalCards.pageCard(PAGE_URL, "prices.example.net"),
  });

const HOSTS = {
  hosts: ["api.stripe.com", "shopfiles.blob.core.windows.net"],
  environment: "Default",
};

addAsking("thr_network", "Import the old invoices", "Import last year's invoices from the shop.", {
  tool: "mcp__project__network_request",
  input: JSON.stringify(HOSTS),
  card: ApprovalCards.hostsCard(
    HOSTS,
    "Stripe has the list of invoices, and the shop keeps their PDF files in its own storage at Microsoft. Without both I can import the amounts from your export, but not the files.",
  ),
});

const EXTENSION = {
  source: "acme/release-checks",
  commit: "7c1e0b52d9a84f63b0c5e2a917d3f68405be9a21",
};

// Only on request: one more thread that waits moves the others out of the scripts' view.
if (process.env["FARSTEP_DEV_EXTENSION"] === "1")
  addAsking("thr_extension", "Install the release checks", "Install acme/release-checks.", {
    tool: "mcp__project__extension_install",
    input: JSON.stringify(EXTENSION),
    card: ApprovalCards.extensionCard(
      {
        extension: { ...EXTENSION, files: [] },
        agents: [
          [
            "accessibility",
            "---\nname: Accessibility\npaths: [web/**]\ntools: [read, shell]\n---\nUse it.",
          ],
          ["wording", "---\nname: Wording\n---\nRead each text."],
        ].map(([name = "", text = ""]) => agentOfFile("", `.farstep/agents/${name}.md`, text)),
        actions: [
          { name: "release-note", on: ["change.opened", "change.updated"], outside: false },
          { name: "tell-the-chat", on: ["deploy.failed"], outside: false },
        ],
        screens: devScreens,
        before: null,
        screensBefore: [],
        environment: {
          network: "limited",
          packageManagers: true,
          allowedHosts: ["api.stripe.com"],
        },
      },
      "It checks that each change has a release note and that the pages work with a keyboard and a screen reader.",
    ),
  });

const SETUP = {
  setupScript:
    '#!/bin/bash\n# Tools that this repository needs and the workspace image does not have.\ncd "$(git rev-parse --show-toplevel)" || exit 1\n\njs() {\n  npm i -g --no-audit --no-fund bun &&\n    bun install --frozen-lockfile\n}\n\nsound() {\n  apt-get update &&\n    apt-get install -y libasound2-dev pkg-config\n}\n\njs &\nsound &\nwait\n',
};

addAsking("thr_setup", "Make workspaces start faster", "Find out why threads start slowly.", {
  tool: "mcp__project__settings_update",
  input: JSON.stringify({ environment: "Default", ...SETUP }),
  card: ApprovalCards.settingsCard(
    { name: "Default", setupScript: "" },
    SETUP,
    "New threads start work about 3 minutes sooner, because the tools that this project needs are installed before the agent starts.",
  ),
});

const COMMENT_INPUT = JSON.stringify({
  issue: "WEB-214",
  body: `The export now works for large tables.\n\n${"It reads the rows in parts, so the memory stays small. ".repeat(7)}`,
  notify: { team: "Web", people: ["sam"] },
});

addAsking("thr_comment", "Answer the export issue", "Tell the Web team that the export works.", {
  tool: "mcp__linear__create_comment",
  input: COMMENT_INPUT,
  card: ApprovalCards.cardOf({
    tool: "mcp__linear__create_comment",
    input: COMMENT_INPUT,
    stopped: false,
    page: false,
  }),
});

/** Agent controls by layer: "general", a project id, or `chat:<threadId>`. */
const controlLayers = new Map<string, Controls>([
  ["general", { webSearch: true }],
  [projectId, { servers: { sentry: false } }],
]);

const controlsView = (key: string | null, threadId: string | null) => {
  const project = projects.find((item) => item.id === key);
  const kind = threadId === null ? undefined : threads.get(threadId)?.summary.kind;
  const effort = kind === "orchestrator" ? project?.orchestratorEffort : project?.threadEffort;

  return {
    general: controlLayers.get("general") ?? {},
    project:
      key === null
        ? null
        : patchControls(
            controlLayers.get(key) ?? {},
            kind === undefined ? {} : { effort: effort ?? null },
          ),
    chat: threadId === null ? null : (controlLayers.get(`chat:${threadId}`) ?? {}),
  };
};

const killStep = (step: string, minutes: number, name: string, input: string) => [
  Entry.cases.ToolCall.make({ id: step, at: now - minutes * MINUTE, callId: step, name, input }),
  Entry.cases.ToolResult.make({
    id: `${step}-done`,
    at: now - minutes * MINUTE,
    callId: step,
    output: "ok",
    isError: false,
  }),
];

// A long turn that still runs: steps and text in turn, a task list and an open pull request.
addThread(
  summary("thr_kill", "Run kill test on Mode B", "Working", 1, {
    branch: "farstep/kill-test",
    doing: "Stop the container in the middle of a turn",
    now: {
      kind: "command",
      title: "Run the kill test 19 times on Mode B",
      startedAt: now - 4 * MINUTE,
      usualMs: 7 * MINUTE,
    },
    prUrl: "https://github.com/kcc989/farstep/pull/14",
  }),
  [
    Entry.cases.User.make({
      id: "k1",
      at: now - 6 * MINUTE,
      relayed: "thread",
      text: taskFrom(
        { id: ThreadId.make("thr_safari"), title: "Fix Safari export button" },
        "Run the kill test **20 times** on Mode B. The export now appends a link before the click, and I want to know that a container that stops in the middle loses no file.\n\nWhat I found, all under `packages/server/src/`:\n- `lib/Export.ts`: `writeFile` and `FLUSH_LIMIT` decide when a part is saved.\n- `Thread.ts`: `keepWriting` runs after a stop. Look if it still needs `flushed`.\n\nWrite down each run that fails.",
      ),
    }),
    ...killStep(
      "k2",
      5,
      "TodoWrite",
      JSON.stringify({
        todos: [
          { content: "Read the kill test", status: "completed" },
          { content: "Run it 20 times", status: "in_progress", activeForm: "Running it 20 times" },
          { content: "Write down what failed", status: "pending" },
        ],
      }),
    ),
    ...killStep("k3", 5, "Read", '{"file_path":"scripts/kill-test.ts"}'),
    Entry.cases.Assistant.make({
      id: "k4",
      at: now - 4 * MINUTE,
      text: "The test stops the container in the middle of a turn, then checks that the turn picks up again. I will run it once first, to see that Mode B is ready for the full set.",
    }),
    ...killStep("k5", 3, "Bash", '{"command":"bun scripts/kill-test.ts --mode B --runs 1"}'),
    ...killStep("k6", 3, "Bash", '{"command":"git push"}'),
    Entry.cases.Assistant.make({
      id: "k7",
      at: now - 2 * MINUTE,
      text: "One run passes. Now the other 19.",
    }),
    Entry.cases.ToolCall.make({
      id: "k8",
      at: now - 1 * MINUTE,
      callId: "k8",
      name: "Bash",
      input: '{"command":"bun scripts/kill-test.ts --mode B --runs 19"}',
    }),
  ],
);

// Its change is merged, and it goes on by itself after the deploy.
addThread(
  summary("thr_place_wait", "Shorten the welcome email", "Working", 3, {
    now: {
      kind: "thread",
      title: waitTitle(3),
      startedAt: now - 2 * MINUTE,
    },
  }),
  [
    Entry.cases.User.make({
      id: "pw1",
      at: now - 2 * MINUTE,
      relayed: "route",
      text: "Cut the welcome email to three sentences, and keep the link.",
      attachments: [],
    }),
  ],
);

addThread(
  summary("thr_deploy_wait", "Measure the start time in production", "Working", 3, {
    branch: "farstep/start-time",
    now: {
      kind: "deploy",
      title: "Waiting for the deploy",
      startedAt: now - 2 * MINUTE,
      usualMs: 5 * MINUTE,
    },
  }),
  [
    Entry.cases.User.make({
      id: "w1",
      at: now - 40 * MINUTE,
      text: "Make the first page load faster, then measure it on the live site after the deploy.",
    }),
    Entry.cases.Notice.make({
      id: "w2",
      at: now - 20 * MINUTE,
      text: `${RESUMED_NOTICE} Cloudflare moved it to another machine. Its files were saved less than a minute before it went on.`,
    }),
    Entry.cases.Assistant.make({
      id: "w3",
      at: now - 3 * MINUTE,
      text: "The first page now loads its fonts later. After the deploy I measure the live site and send you the numbers.",
    }),
  ],
);

const helperStep = (
  callId: string,
  parent: string | null,
  name: string,
  input: Schema.JsonObject,
) =>
  Entry.cases.ToolCall.make({
    id: callId,
    at: now - 3 * MINUTE,
    callId,
    name,
    input: JSON.stringify(input),
    ...(parent !== null && { parent }),
  });

const helperEnd = (callId: string, output: string) =>
  Entry.cases.ToolResult.make({
    id: `${callId}-done`,
    at: now - 2 * MINUTE,
    callId,
    output,
    isError: false,
  });

// Two subagents, one of them at work in the background beside a command.
addThread(
  summary("thr_subagents", "Find out why the export is slow", "Working", 2, {
    background: [
      {
        id: "b1",
        callId: "h6",
        kind: "subagent",
        title: "Measure the database queries",
        startedAt: now - 3 * MINUTE,
      },
      {
        id: "b2",
        callId: "h9",
        kind: "command",
        title: "Run the export with 50,000 rows",
        startedAt: now - 2 * MINUTE,
      },
    ],
  }),
  [
    Entry.cases.User.make({
      id: "h1",
      at: now - 4 * MINUTE,
      text: "The CSV export takes a minute. Find out why.",
    }),
    helperStep("h2", null, "Agent", {
      description: "Read the export code",
      prompt: "Read how the CSV export makes its rows. Say what it does once for each row.",
    }),
    helperStep("h3", "h2", "Grep", { pattern: "toCsv" }),
    helperEnd("h3", "src/export/csv.ts"),
    helperStep("h4", "h2", "Read", { file_path: "src/export/csv.ts" }),
    helperEnd("h4", "export const toCsv = ..."),
    helperStep("h5", "h2", "Read", { file_path: "src/export/rows.ts" }),
    helperEnd("h5", "export const rowsOf = ..."),
    helperEnd("h2", "The export asks the database for the owner of each row, one row at a time."),
    helperStep("h6", null, "Agent", {
      description: "Measure the database queries",
      prompt: "Count the queries of one export and measure how long they take.",
    }),
    helperEnd("h6", "It works in the background."),
    helperStep("h7", "h6", "Read", { file_path: "src/db/queries.ts" }),
    helperEnd("h7", "export const ownerOf = ..."),
    helperStep("h8", "h6", "Bash", { command: "bun scripts/count-queries.ts" }),
    helperStep("h9", null, "Bash", {
      command: "bun scripts/export.ts --rows 50000",
      run_in_background: true,
    }),
    helperEnd("h9", "Command running in background with ID: b2."),
    Entry.cases.Assistant.make({
      id: "h10",
      at: now - 1 * MINUTE,
      text: "The export asks the database once for each row. I measure now how much of the minute that is.",
    }),
  ],
);

const cardChat = (
  chatId: string,
  title: string,
  minutesAgo: number,
  tool: string,
  input: string,
  output: string,
  answer: string,
) =>
  addThread(
    {
      ...summary(`thr_${chatId}`, title, "Idle", minutesAgo),
      // Nobody has read the newest one.
      ...(chatId === "chat_map" && { unread: now - minutesAgo * MINUTE }),
      projectId: ProjectId.make(chatId),
      kind: "orchestrator",
      branch: null,
    },
    [
      Entry.cases.User.make({ id: `${chatId}-1`, at: now - minutesAgo * MINUTE, text: title }),
      Entry.cases.ToolCall.make({
        id: `${chatId}-2`,
        at: now - minutesAgo * MINUTE,
        callId: `${chatId}-call`,
        name: `mcp__cards__${tool}`,
        input,
      }),
      Entry.cases.ToolResult.make({
        id: `${chatId}-3`,
        at: now - minutesAgo * MINUTE,
        callId: `${chatId}-call`,
        output,
        isError: false,
      }),
      Entry.cases.Assistant.make({
        id: `${chatId}-4`,
        at: now - minutesAgo * MINUTE,
        text: answer,
      }),
    ],
  );

const sampleDay = (offset: number) => new Date(now + offset * 24 * 60 * MINUTE).toISOString();

cardChat(
  "chat_weather",
  "What is the weather in Boston for the next week?",
  12,
  "weather",
  '{"location":"Boston, MA","days":8}',
  weatherCard("Boston, MA", "F", {
    current: {
      temperature_2m: 40.3,
      apparent_temperature: 33.8,
      weather_code: 2,
      is_day: 1,
      wind_speed_10m: 11,
      relative_humidity_2m: 58,
    },
    daily: {
      time: [0, 1, 2, 3, 4, 5, 6, 7].map((offset) => sampleDay(offset).slice(0, 10)),
      weather_code: [1, 3, 3, 65, 63, 3, 3, 61],
      temperature_2m_max: [47, 42, 56, 61, 51, 46, 48, 43],
      temperature_2m_min: [33, 31, 38, 52, 40, 34, 35, 36],
      precipitation_probability_max: [5, 10, 30, 85, 75, 20, 15, 55],
      precipitation_sum: [0, 0, 0.1, 3.2, 1.9, 0, 0, 0.4],
    },
  }),
  "A warm storm is the main event. Heavy rain and wind arrive Wednesday night and stay through Thursday, with more than 3 inches of rain possible. Rain continues on Friday, then it clears and gets colder.\n\n- **Nights:** lows are mostly in the 30s. Thursday night stays in the 50s.\n- **Good days to go out:** Tuesday, Wednesday in the daytime, and Saturday are the driest.\n\nIf you travel on Thursday, expect flooded roads and delays.",
);

const sampleSide = (
  name: string,
  abbreviation: string,
  score: string,
  record: string,
  winner: boolean,
  homeAway: string,
) => ({
  homeAway,
  score,
  winner,
  team: {
    displayName: name,
    abbreviation,
    logo: `https://a.espncdn.com/i/teamlogos/nba/500/${abbreviation.toLowerCase()}.png`,
  },
  records: [{ summary: record }],
});

const sampleGame = (
  gameId: string,
  state: string,
  detail: string,
  away: ReturnType<typeof sampleSide>,
  home: ReturnType<typeof sampleSide>,
) => ({
  id: gameId,
  date: new Date(now + 90 * MINUTE).toISOString(),
  links: [{ href: `https://www.espn.com/nba/game/_/gameId/${gameId}` }],
  status: { type: { state, shortDetail: detail } },
  competitions: [{ competitors: [home, away] }],
});

cardChat(
  "chat_scores",
  "What are the NBA scores tonight?",
  9,
  "scores",
  '{"league":"nba"}',
  scoresCard(
    "nba",
    {
      leagues: [{ name: "NBA" }],
      day: { date: sampleDay(0).slice(0, 10) },
      events: [
        sampleGame(
          "401810001",
          "post",
          "Final",
          sampleSide("Boston Celtics", "BOS", "118", "21-7", true, "away"),
          sampleSide("New York Knicks", "NY", "109", "19-9", false, "home"),
        ),
        sampleGame(
          "401810002",
          "post",
          "Final/OT",
          sampleSide("Miami Heat", "MIA", "121", "15-13", false, "away"),
          sampleSide("Orlando Magic", "ORL", "124", "17-12", true, "home"),
        ),
        sampleGame(
          "401810003",
          "in",
          "Q3 4:12",
          sampleSide("Denver Nuggets", "DEN", "78", "20-8", false, "away"),
          sampleSide("Minnesota Timberwolves", "MIN", "81", "18-10", false, "home"),
        ),
        sampleGame(
          "401810004",
          "pre",
          "10:00 PM ET",
          sampleSide("Golden State Warriors", "GS", "0", "14-14", false, "away"),
          sampleSide("Los Angeles Lakers", "LAL", "0", "19-8", false, "home"),
        ),
      ],
    },
    "",
    "",
  ),
  "Two games are final: the Celtics won in New York, and Orlando beat Miami in overtime. Minnesota leads Denver by 3 late in the third quarter. Warriors at Lakers starts later tonight.",
);

cardChat(
  "chat_map",
  "Show me three good places to eat near Fenway Park",
  6,
  "map",
  '{"places":["Fenway Park, Boston","Sweet Cheeks Q, Boston","Eventide Fenway, Boston","Time Out Market Boston"],"title":"Food near Fenway Park"}',
  formatCard(
    Card.cases.Map.make({
      title: "Food near Fenway Park",
      places: [
        {
          name: "Fenway Park",
          detail: "4 Jersey Street, Fenway, Boston",
          lat: 42.34665,
          lon: -71.09715,
        },
        {
          name: "Sweet Cheeks Q",
          detail: "1381 Boylston Street, Fenway, Boston",
          lat: 42.34447,
          lon: -71.09873,
        },
        {
          name: "Eventide Fenway",
          detail: "1321 Boylston Street, Fenway, Boston",
          lat: 42.34463,
          lon: -71.09716,
        },
        {
          name: "Time Out Market Boston",
          detail: "401 Park Drive, Fenway, Boston",
          lat: 42.34497,
          lon: -71.10247,
        },
      ],
      source: "OpenStreetMap",
    }),
    "Fenway Park and three places to eat near it.",
  ),
  "All three are a 5 minute walk from the park. **Sweet Cheeks Q** is Texas barbecue with big trays. **Eventide Fenway** is a counter for lobster rolls and oysters. **Time Out Market** is a food hall, so it is the best choice for a group that can't agree.",
);

const NOTES_PROJECT = {
  id: ProjectId.make("proj_notes"),
  name: "Field notes",
  icon: "book" as const,
  hue: "teal" as const,
};

const REPORTS_PROJECT = {
  id: ProjectId.make("proj_reports"),
  name: "Reports app",
  icon: "chart" as const,
  hue: "orange" as const,
};

const NOTES_QUESTION =
  "**Which port** does the sync service use? The firewall here must let it in:\n\n- `443` is open\n- all others are closed";

const notesCard = {
  approvalId: "appr_notes",
  tool: MESSAGE_PROJECT,
  input: JSON.stringify({ project: NOTES_PROJECT.id, text: NOTES_QUESTION }),
  card: ApprovalCards.messageCard(NOTES_PROJECT, NOTES_QUESTION),
};

// A project chat that asked one project, and wants to ask another.
addThread(
  {
    ...summary("thr_proj_server", "Project chat", "WaitingOnYou", 1, {
      waitingReason: notesCard.card.question,
      ask: Asks.ofApproval(notesCard),
    }),
    projectId: ProjectId.make("proj_server"),
    kind: "orchestrator",
    branch: null,
  },
  [
    Entry.cases.User.make({
      id: "hs1",
      at: now - 9 * MINUTE,
      text: "Ask my Reports app project when its nightly export runs.",
    }),
    Entry.cases.Message.make({
      id: "hs2",
      at: now - 9 * MINUTE,
      direction: "out",
      threadId: ThreadId.make("thr_proj_reports"),
      title: REPORTS_PROJECT.name,
      text: [
        "**Purpose:** The backup of the server should start after your nightly export.",
        "**Needed by:** Friday.",
        "",
        "1. **When does the export run?**",
        "   - The log of `backup.sh` shows a lock at 2:10 AM.",
        "   - Assumed: it is the [export job](https://example.com/jobs/export).",
        "2. **How long does it take?**",
      ].join("\n"),
      project: REPORTS_PROJECT,
    }),
    Entry.cases.Message.make({
      id: "hs3",
      at: now - 7 * MINUTE,
      direction: "in",
      threadId: ThreadId.make("thr_proj_reports"),
      title: REPORTS_PROJECT.name,
      text: "The export starts at 2:00 AM and is done by 2:20 AM.",
      project: REPORTS_PROJECT,
    }),
    Entry.cases.Assistant.make({
      id: "hs4",
      at: now - 7 * MINUTE,
      text: "The export runs from 2:00 to 2:20 AM, so a backup at 2:30 AM is safe.",
    }),
    Entry.cases.User.make({
      id: "hs5",
      at: now - 2 * MINUTE,
      text: "Good. Now ask Field notes which port its sync service uses.",
    }),
    Entry.cases.Approval.make({ id: "hs6", at: now - 1 * MINUTE, ...notesCard }),
  ],
);

addThread(
  {
    ...summary("thr_chat_safari", "What changed in Safari 18 downloads?", "Idle", 30),
    projectId: ProjectId.make("chat_safari"),
    kind: "orchestrator",
    branch: null,
  },
  [
    Entry.cases.User.make({
      id: "cs1",
      at: now - 30 * MINUTE,
      text: "What changed in Safari 18 downloads?",
    }),
    Entry.cases.ToolCall.make({
      id: "cs2",
      at: now - 30 * MINUTE,
      callId: "cs-search",
      name: "WebSearch",
      input: '{"query":"Safari 18 download attribute changes"}',
    }),
    Entry.cases.ToolResult.make({
      id: "cs3",
      at: now - 30 * MINUTE,
      callId: "cs-search",
      output: formatSearch(
        "Safari 18 download attribute changes",
        [
          {
            title: "WebKit Features in Safari 18",
            url: "https://webkit.org/blog/15865/webkit-features-in-safari-18-0/",
          },
          {
            title: "HTMLAnchorElement: download property",
            url: "https://developer.mozilla.org/en-US/docs/Web/API/HTMLAnchorElement/download",
          },
          { title: "Can I use: download attribute", url: "https://caniuse.com/download" },
        ],
        "Safari 18 changed how downloads start from script.",
      ),
      isError: false,
    }),
    Entry.cases.ToolCall.make({
      id: "cs4",
      at: now - 30 * MINUTE,
      callId: "cs-read",
      name: "WebFetch",
      input: '{"url":"https://webkit.org/blog/15865/webkit-features-in-safari-18-0/"}',
    }),
    Entry.cases.ToolResult.make({
      id: "cs5",
      at: now - 30 * MINUTE,
      callId: "cs-read",
      output:
        "URL: https://webkit.org/blog/15865/webkit-features-in-safari-18-0/\nStatus: 200\n\n# WebKit Features in Safari 18.0",
      isError: false,
    }),
    Entry.cases.Assistant.make({
      id: "cs6",
      at: now - 29 * MINUTE,
      text: "Safari 18 starts a download only from a link that is in the document. A `click()` on a detached anchor does nothing, so append the link first ([WebKit](https://webkit.org/blog/15865/webkit-features-in-safari-18-0/)).",
    }),
    Entry.cases.Artifact.make({
      id: "cs7",
      at: now - 29 * MINUTE,
      artifactId: "sync-plan",
      title: "Offline notes plan",
      version: 2,
      format: "markdown",
    }),
  ],
);

addThread(summary("thr_docs", "Write failure-mode table", "Resolved", 300), [
  Entry.cases.User.make({
    id: "d1",
    at: now - 320 * MINUTE,
    text: "Write the failure-mode table.",
  }),
]);

addThread(
  summary("thr_mcp", "Triage Linear inbox", "WaitingOnYou", 2, {
    waitingReason: "An MCP server needs your input to finish a tool call.",
    ask: Asks.ofInput({ id: "mcp_demo", server: "linear" }),
  }),
  [
    Entry.cases.User.make({
      id: "m1",
      at: now - 5 * MINUTE,
      text: "File the Safari bug in Linear and show me the board.",
    }),
    Entry.cases.ToolCall.make({
      id: "m2",
      at: now - 4 * MINUTE,
      callId: "m",
      name: "linear__show_board",
      input: '{"team":"WEB"}',
    }),
    Entry.cases.ToolResult.make({
      id: "m3",
      at: now - 4 * MINUTE,
      callId: "m",
      output: "3 open issues in WEB.",
      isError: false,
    }),
    Entry.cases.McpApp.make({
      id: "m4",
      at: now - 4 * MINUTE,
      appId: "app_board",
      server: "linear",
      tool: "show_board",
    }),
    Entry.cases.McpInput.make({
      id: "m5",
      at: now - 3 * MINUTE,
      inputId: "in_demo",
      server: "linear",
      tool: "create_issue",
      requests: [
        {
          key: "details",
          mode: "form",
          message: "Which team and priority should the new issue get?",
          url: null,
          schema: JSON.stringify({
            type: "object",
            properties: {
              team: { type: "string", title: "Team", enum: ["WEB", "API", "INFRA"] },
              priority: { type: "integer", title: "Priority", minimum: 1, maximum: 4 },
              notify: { type: "boolean", title: "Notify the team", default: true },
              note: { type: "string", title: "Note", description: "Anything to add" },
            },
            required: ["team"],
          }),
        },
        {
          key: "auth",
          mode: "url",
          message: "Allow Farstep to create issues in this workspace.",
          url: "https://linear.app/oauth/authorize?demo=1",
          schema: null,
        },
      ],
    }),
  ],
);

const DEMO_APP = `<!doctype html><html><body style="font-family:system-ui,sans-serif;margin:0;padding:16px">
<h3 style="margin:0 0 8px">WEB board</h3><ul id="list"></ul>
<button id="more">Load more</button> <button id="ask">Plan the week</button><p id="status"></p>
<script>
let next = 1;
const pending = new Map();
const send = (method, params) => new Promise((resolve) => {
  const id = next++;
  pending.set(id, resolve);
  window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
});
window.addEventListener("message", (event) => {
  const msg = event.data;
  if (msg && msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? msg.error); pending.delete(msg.id); return; }
  if (msg && msg.method === "ui/notifications/tool-result") {
    const list = document.getElementById("list");
    list.textContent = "";
    for (const item of (msg.params.structuredContent?.issues ?? [])) {
      const li = document.createElement("li"); li.textContent = item; list.append(li);
    }
  }
});
document.getElementById("more").addEventListener("click", async () => {
  const result = await send("tools/call", { name: "show_board", arguments: { team: "WEB", page: 2 } });
  document.getElementById("status").textContent = JSON.stringify(result).slice(0, 120);
});
document.getElementById("ask").addEventListener("click", async () => {
  const result = await send("ui/message", { role: "user", content: [{ type: "text", text: "Plan the week for WEB-12, WEB-13 and WEB-14." }] });
  document.getElementById("status").textContent = JSON.stringify(result);
});
send("ui/initialize", { appCapabilities: {}, clientInfo: { name: "demo", version: "1" }, protocolVersion: "2026-01-26" })
  .then(() => window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*"));
new ResizeObserver(() => window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: document.documentElement.scrollHeight } }, "*")).observe(document.body);
</script></body></html>`;

const notifications: Array<Notification> = [];

/** A browser can subscribe with it, but the sample data sends nothing. */
const pushKey = newPushKey();

/* ---------- Live events ---------- */

const hub = Effect.runSync(PubSub.unbounded<{ threadId: string; event: ThreadEvent }>());
const notices = Effect.runSync(PubSub.unbounded<Notification>());

const publish = (threadId: string, event: ThreadEvent) =>
  PubSub.publish(hub, { threadId, event }).pipe(Effect.asVoid);

const append = (threadId: string, entry: Entry) =>
  Effect.gen(function* () {
    const thread = threads.get(threadId);

    if (thread === undefined) return;

    thread.entries.push(entry);
    yield* publish(threadId, ThreadEvent.cases.Appended.make({ entry }));
  });

const SAMPLE_PATCH = `diff --git a/src/import.ts b/src/import.ts
new file mode 100644
index 0000000..3b1c2aa
--- /dev/null
+++ b/src/import.ts
@@ -0,0 +1,9 @@
+/** Read notes from a CSV file: one note per row, the title in the first column. */
+export const parseNotes = (text: string) =>
+  text
+    .split("\\n")
+    .filter((line) => line.trim() !== "")
+    .map((line) => {
+      const [title = "", ...body] = line.split(",");
+      return { title: title.trim(), body: body.join(",").trim() };
+    });
diff --git a/src/main.ts b/src/main.ts
index 81f0a5e..c2d9e11 100644
--- a/src/main.ts
+++ b/src/main.ts
@@ -1,6 +1,8 @@
 import { render } from "./render.ts";
+import { parseNotes } from "./import.ts";
 
-const notes = [];
+const notes = parseNotes(await Bun.file("notes.csv").text());
 
 render(notes);
-console.log("done");
+console.log(\`\${notes.length} notes\`);
`;

addThread(
  summary("thr_csv", "Add CSV import", "ReadyForReview", 6, {
    branch: "farstep/add-csv-import",
    change: {
      repository: "field-notes",
      branch: "farstep/add-csv-import",
      base: "main",
      // The dev pipeline whose test step failed.
      head: "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
      commits: 2,
      files: 4,
      insertions: 18,
      deletions: 5,
      state: "open",
      baseState: "conflict",
      number: 4,
    },
  }),
  [
    Entry.cases.User.make({
      id: "c1",
      at: now - 20 * MINUTE,
      text: "Add a CSV import to field-notes.",
    }),
    Entry.cases.Assistant.make({
      id: "c2",
      at: now - 6 * MINUTE,
      text: "The import reads one note per row. The change is on my branch, ready for you to merge.",
    }),
  ],
);

/** One thread that changed two repositories, on two hosts. */
const both = withChanges(
  summary("thr_two", "Rename the notes endpoint", "ReadyForReview", 4, {
    // It needs a merge, and its answer is unread too.
    unread: now - 4 * MINUTE,
    branch: "farstep/rename-notes-endpoint",
  }),
  [
    {
      repository: "kcc989/farstep",
      branch: "farstep/rename-notes-endpoint",
      base: "main",
      head: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
      commits: 1,
      files: 4,
      insertions: 18,
      deletions: 5,
      state: "open",
      url: "https://github.com/kcc989/farstep/pull/18",
      checks: { sha: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192", state: "success", at: now },
    },
    {
      repository: "field-notes",
      branch: "farstep/rename-notes-endpoint",
      base: "main",
      head: "a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
      commits: 1,
      files: 4,
      insertions: 18,
      deletions: 5,
      state: "open",
      baseState: "behind",
      number: 5,
      url: null,
    },
  ],
);

addThread(both, [
  Entry.cases.User.make({
    id: "two1",
    at: now - 20 * MINUTE,
    text: "Rename the notes endpoint in the service and in the app.",
  }),
  Entry.cases.Assistant.make({
    id: "two2",
    at: now - 4 * MINUTE,
    text: "The endpoint has its new name in both repositories. Merge the service first.",
  }),
]);

/**
 * `FARSTEP_DEV_MERGE=asked`: the project chat has a card about the merge of that thread's change.
 * `over`: that card ended, because the change was merged in another place. `auto`: finished changes
 * merge by themselves. `group`: one card about two changes. `canceled`: a new commit canceled the yes on
 * a card, and a new card asks again.
 */
const DEV_CHANGE: ApprovalCards.Merge = {
  title: "Rename the notes endpoint",
  link: { label: "View pull request 18", url: "https://github.com/kcc989/farstep/pull/18" },
  thread: { id: "thr_two", title: "Rename the notes endpoint" },
  base: "main",
  commit: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
  checks: "success",
  reviews: [],
  reviewable: false,
  queued: true,
  changed: null,
};

const MERGE_CARD = {
  approvalId: "appr_merge",
  threadId: ThreadId.make("thr_two"),
  tool: "mcp__project__change_merge",
  input: JSON.stringify({ change: "kcc989/farstep#18", title: "Rename the notes endpoint" }),
  card:
    process.env["FARSTEP_DEV_MERGE"] === "group"
      ? ApprovalCards.mergesCard(
          [
            { ...DEV_CHANGE, ref: "kcc989/farstep#18" },
            {
              ...DEV_CHANGE,
              title: "Read notes from the new endpoint",
              thread: { id: "thr_csv", title: "Read notes from the new endpoint" },
              ref: "field-notes#3",
            },
          ],
          now,
        )
      : ApprovalCards.mergeCard(
          process.env["FARSTEP_DEV_MERGE"] === "canceled"
            ? { ...DEV_CHANGE, changed: "It now also deletes the old endpoint." }
            : { ...DEV_CHANGE, reviewable: true },
          now,
        ),
};

const chatAsks = threads.get(orchestratorId);

if (
  ["asked", "group", "canceled"].includes(process.env["FARSTEP_DEV_MERGE"] ?? "") &&
  chatAsks !== undefined
) {
  const { approvalId, card, input, tool } = MERGE_CARD;

  if (process.env["FARSTEP_DEV_MERGE"] === "canceled")
    chatAsks.entries.push(
      Entry.cases.Approval.make({
        id: "yes1",
        at: now - 3 * MINUTE,
        approvalId: "appr_before",
        tool,
        input,
        card: ApprovalCards.mergeCard(DEV_CHANGE, now),
      }),
      Entry.cases.ApprovalDone.make({
        id: "yes2",
        at: now - 2 * MINUTE,
        approvalId: "appr_before",
        decision: "once",
        said: "Merge it",
      }),
      Entry.cases.Notice.make({
        id: "yes3",
        at: now - 2 * MINUTE,
        text: "Your yes did not count: “Rename the notes endpoint” has a new commit since the card. Nothing was merged.",
      }),
    );

  chatAsks.entries.push(
    Entry.cases.Approval.make({ id: "merge1", at: now - MINUTE, approvalId, tool, input, card }),
  );
  chatAsks.summary = {
    ...chatAsks.summary,
    state: "WaitingOnYou",
    waitingReason: card.question,
    ask: Asks.ofApproval({ approvalId, tool, input, card }),
  };
}

if (process.env["FARSTEP_DEV_MERGE"] === "over" && chatAsks !== undefined) {
  const { approvalId, card, input, tool } = MERGE_CARD;

  chatAsks.entries.push(
    Entry.cases.Approval.make({ id: "merge1", at: now - MINUTE, approvalId, tool, input, card }),
    Entry.cases.ApprovalDone.make({
      id: "merge2",
      at: now,
      approvalId,
      decision: "once",
      withdrawn: true,
      over: "The change was merged.",
    }),
  );
}

/** One whose pull request someone closed on the host without a merge. */
const closedThere = withChanges(
  summary("thr_closed", "Show the route in the chat", "Idle", 5, {
    branch: "farstep/show-the-route",
  }),
  changesOf(both)
    .slice(0, 1)
    .map((change) => ({
      ...change,
      branch: "farstep/show-the-route",
      state: "closed",
      url: "https://github.com/kcc989/farstep/pull/19",
    })),
);

addThread(closedThere, [
  Entry.cases.User.make({ id: "cl1", at: now - 30 * MINUTE, text: "Show the route in the chat." }),
  Entry.cases.Assistant.make({
    id: "cl2",
    at: now - 25 * MINUTE,
    text: "The route shows above each answer. The pull request is open.",
  }),
  Entry.cases.Notice.make({
    id: "cl3",
    at: now - 5 * MINUTE,
    text: "The pull request https://github.com/kcc989/farstep/pull/19 was closed without merging.",
  }),
]);

/** One whose turn failed after the workspace restarted, with the technical text to open. */
const failedStart = Fault.gaveUp(
  "exec: ContainerError: Command `sh` could not be started because its arguments or environment variables are too large (E2BIG). Linux limits each argument and each environment variable (NAME=value) to 128 KiB, and also limits their total size.",
  true,
);

addThread(
  summary("thr_fault", "Add document artifacts", "WaitingOnYou", 5, {
    waitingReason: Fault.textOf(failedStart),
    retry: true,
  }),
  [
    Entry.cases.User.make({
      id: "f1",
      at: now - 30 * MINUTE,
      text: "Write the documents page and show me a picture of it.",
    }),
    Entry.cases.Assistant.make({
      id: "f2",
      at: now - 28 * MINUTE,
      text: "The page is ready. I will open it in the browser for a picture.",
    }),
    ...["f3", "f4"].map((entryId) =>
      Entry.cases.Notice.make({ id: entryId, at: now - 20 * MINUTE, text: "Stopped." }),
    ),
    Entry.cases.User.make({
      id: "f5",
      at: now - 6 * MINUTE,
      text: "That command ran for 24 hours. What happened?",
    }),
    ...["f6", "f7", "f8", "f9"].map((entryId) =>
      Entry.cases.Notice.make({ id: entryId, at: now - 6 * MINUTE, text: RESUMED_NOTICE }),
    ),
    { ...Fault.notice(failedStart), id: "f10", at: now - 5 * MINUTE },
  ],
);

/** One that a used-up plan stopped. It goes on by itself. */
const usedUp = Fault.limited(
  "You've hit your session limit · resets 3:45pm",
  now + 95 * MINUTE,
  true,
);

addThread(
  summary("thr_limit", "Export notes as Markdown", "WaitingOnYou", 3, {
    waitingReason: Fault.textOf(usedUp),
  }),
  [
    Entry.cases.User.make({
      id: "l1",
      at: now - 40 * MINUTE,
      text: "Add an export of all notes as Markdown files.",
    }),
    Entry.cases.Assistant.make({
      id: "l2",
      at: now - 12 * MINUTE,
      text: "The export writes one file for each note. Next I add the button and a test.",
    }),
    { ...Fault.notice(usedUp), id: "l3", at: now - 3 * MINUTE },
  ],
);

/* Two more projects with something for the inbox. */
const DRAFTS_INPUT = JSON.stringify({ command: "rm -r notes/drafts/2024" });

addAsking(
  "thr_drafts",
  "Remove the drafts of 2024",
  "Remove the drafts of 2024.",
  {
    tool: "bash",
    input: DRAFTS_INPUT,
    card: ApprovalCards.cardOf({ tool: "bash", input: DRAFTS_INPUT, stopped: true, page: false }),
  },
  { projectId: ProjectId.make("proj_notes") },
);

// A project chat that shows what its threads ask.
addThread(
  {
    ...summary("thr_proj_notes", "Project chat", "Idle", 30, {
      projectId: ProjectId.make("proj_notes"),
    }),
    kind: "orchestrator",
    branch: null,
  },
  [
    Entry.cases.User.make({
      id: "pn1",
      at: now - 30 * MINUTE,
      text: "I want my notes on both laptops.",
    }),
    Entry.cases.Assistant.make({
      id: "pn2",
      at: now - 30 * MINUTE,
      text: "I'm getting your notes to stay the same on both laptops.",
    }),
    Entry.cases.Routed.make({
      id: "pn3",
      at: now - 30 * MINUTE,
      threadId: ThreadId.make("thr_sync"),
      title: "Sync notes between two laptops",
      action: "started",
    }),
  ],
);

addThread(
  summary("thr_sync", "Sync notes between two laptops", "WaitingOnYou", 14, {
    projectId: ProjectId.make("proj_notes"),
    waitingReason: "Two laptops can change the same note. Which copy wins?",
    ask: Asks.ofQuestion({
      inputId: "ask:sync",
      question: "Two laptops can change the same note. Which copy wins?",
      options: ["The newest", "Keep both"],
    }),
  }),
  [
    Entry.cases.User.make({ id: "sy1", at: now - 30 * MINUTE, text: "Sync my notes." }),
    Entry.cases.McpInput.make({
      id: "sy2",
      at: now - 14 * MINUTE,
      inputId: "ask:sync",
      server: "Farstep",
      tool: "ask_owner",
      requests: [
        {
          key: "answer",
          mode: "form",
          message: "Two laptops can change the same note. Which copy wins?",
          url: null,
          schema: JSON.stringify({
            type: "object",
            properties: {
              answer: { type: "string", title: "Your answer", enum: ["The newest", "Keep both"] },
            },
            required: ["answer"],
          }),
        },
      ],
    }),
  ],
);

addThread(
  withChanges(
    summary("thr_chart", "Show revenue by week", "ReadyForReview", 25, {
      projectId: ProjectId.make("proj_reports"),
      branch: "farstep/revenue-by-week",
      report: {
        outcome: "done",
        summary: "The report has a chart of revenue by week, with the four weeks before it.",
        prUrl: null,
        branch: null,
        testsPassed: 12,
        testsFailed: 0,
        failureCause: null,
      },
    }),
    [
      {
        repository: "acme/reports",
        branch: "farstep/revenue-by-week",
        base: "main",
        head: "c1f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f70819",
        commits: 2,
        files: 4,
        insertions: 148,
        deletions: 12,
        state: "open",
        url: "https://github.com/acme/reports/pull/41",
        checks: { sha: "c1f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f70819", state: "success", at: now },
      },
    ],
  ),
  [
    Entry.cases.User.make({ id: "ch1", at: now - 60 * MINUTE, text: "Show revenue by week." }),
    Entry.cases.Assistant.make({
      id: "ch2",
      at: now - 25 * MINUTE,
      text: "The report has a chart of revenue by week, with the four weeks before it.",
    }),
  ],
);

/** Two that ended with an answer and no change: nobody has read them. */
const unreadThread = (threadId: string, title: string, minutesAgo: number, text: string) => {
  const at = now - minutesAgo * MINUTE;

  addThread(
    summary(threadId, title, "Idle", minutesAgo, {
      unread: at,
      report: {
        outcome: "done",
        summary: text,
        branch: null,
        prUrl: null,
        testsPassed: null,
        testsFailed: null,
        failureCause: null,
      },
    }),
    [
      Entry.cases.User.make({ id: `${threadId}_1`, at: at - 9 * MINUTE, text: `${title}.` }),
      Entry.cases.Assistant.make({ id: `${threadId}_2`, at, text }),
    ],
  );
};

unreadThread(
  "thr_slow",
  "Find out why the build got slower",
  14,
  "The build takes 40 seconds more since Monday, because the icons are now made on each build. A cache for them brings it back to 2 minutes.",
);

unreadThread(
  "thr_fonts",
  "Compare two ways to load fonts",
  52,
  "Keep the fonts on your own server.\n\n- It saves one connection.\n- The first page shows its text 200 ms sooner.\n\nI changed nothing yet.",
);

/** Three attempts at one task that all ended: the owner compares them. */
const sampleAttempts = [
  {
    text: "Search now finds a note while you type. It reads the notes from **an index in the browser**, so it also works offline.\n\nThe first load is 80 KB larger.",
    size: { files: 9, insertions: 412, deletions: 38 },
    checks: "success" as const,
    costUsd: 2.14,
  },
  {
    text: "Search finds a note while you type. **The server does the search**, and the page asks it 200 ms after the last key.\n\nIt does not work offline.",
    size: { files: 4, insertions: 126, deletions: 21 },
    checks: "success" as const,
    costUsd: 0.92,
  },
  {
    text: "Search shows results while you type. Two tests of the old search page fail, and I did not find out why.",
    size: { files: 6, insertions: 203, deletions: 64 },
    checks: "failure" as const,
    costUsd: 1.38,
  },
];

for (const [index, { checks, costUsd, size, text }] of sampleAttempts.entries()) {
  const attempt = { group: "att_search", number: index + 1 };
  const threadId = `thr_search_${index + 1}`;
  const head = `${index + 1}5ea7c40b3e5d6c7f8091a2b3c4d5e6f7081920`;
  const at = now - (22 - index * 4) * MINUTE;
  const task = "Search the notes while I type. Try it 3 times, and I keep the best one.";

  addThread(
    summary(
      threadId,
      attemptTitle("Search the notes while typing", attempt),
      "ReadyForReview",
      22 - index * 4,
      {
        attempt,
        spend: { inputTokens: 210_000, outputTokens: 14_000, costUsd, runs: 1 },
        report: {
          outcome: "done",
          summary: text,
          branch: null,
          prUrl: null,
          testsPassed: null,
          testsFailed: null,
          failureCause: null,
        },
        changes: [
          {
            repository: "kcc989/farstep",
            branch: `farstep/search-${index + 1}`,
            base: "main",
            head,
            commits: 2,
            ...size,
            state: "open",
            url: `https://github.com/kcc989/farstep/pull/${51 + index}`,
            checks: { sha: head, state: checks, at },
          },
        ],
      },
    ),
    [
      Entry.cases.User.make({ id: `${threadId}_1`, at: at - 14 * MINUTE, text: task }),
      Entry.cases.Assistant.make({ id: `${threadId}_2`, at, text }),
    ],
  );
}

/** A merged pull request. */
const merged = (number: number, branch: string, insertions: number) => ({
  repository: "kcc989/farstep",
  branch: `farstep/${branch}`,
  base: "main",
  head: `${number}c0de7a0b3e5d6c7f8091a2b3c4d5e6f7081920`,
  commits: 2,
  files: 3,
  insertions,
  deletions: 9,
  state: "merged" as const,
  url: `https://github.com/kcc989/farstep/pull/${number}`,
});

/** A thread at rest whose changes are all merged. */
addThread(
  {
    ...summary("thr_shortcuts", "Tidy up the settings page", "Idle", 26 * 60),
    report: {
      outcome: "done",
      summary: "The settings are on **four pages** now, and the search finds each of them.",
      branch: null,
      prUrl: null,
      testsPassed: null,
      testsFailed: null,
      failureCause: null,
    },
    earlier: [21, 23].map((number) => merged(number, `settings-${number}`, 40)),
    changes: [merged(24, "settings-24", 12)],
  },
  [],
);

/** A thread with two merged pull requests. It closed by itself before anyone read its answer. */
addThread(
  withChanges(
    summary("thr_keys", "Show the keyboard shortcuts", "Resolved", 21, {
      unread: now - 21 * MINUTE,
      earlier: [merged(7, "shortcuts", 84)],
      report: {
        outcome: "done",
        summary: "Press ? to see all shortcuts. They are in the menu too.",
        branch: null,
        prUrl: null,
        testsPassed: null,
        testsFailed: null,
        failureCause: null,
      },
    }),
    [merged(10, "shortcuts-menu", 31)],
  ),
  [
    Entry.cases.User.make({
      id: "keys1",
      at: now - 90 * MINUTE,
      text: "Show the keyboard shortcuts in the app.",
    }),
    Entry.cases.Assistant.make({
      id: "keys2",
      at: now - 21 * MINUTE,
      text: "Press ? to see all shortcuts. They are in the menu too.",
    }),
  ],
);

const isConversation = (threadId: string) =>
  projects.some(
    (project) => project.orchestratorId === threadId && project.kind === "conversation",
  );

const setState = (threadId: string, state: ThreadSummary["state"]) =>
  Effect.gen(function* () {
    const thread = threads.get(threadId);

    if (thread === undefined) return;

    const { ask: _asked, doing: _did, reminder: _over, ...before } = thread.summary;

    thread.summary = {
      ...before,
      state,
      waitingReason: null,
      reauthUrl: null,
      updatedAt: Date.now(),
    };

    const reads = before.kind === "worker" || isConversation(threadId);

    if (reads && before.state === "Working" && state === "Idle")
      thread.summary = { ...thread.summary, unread: Date.now() };

    // Only a person resolves a thread here.
    if (state === "Resolved") thread.summary = asRead(thread.summary, Date.now());

    yield* publish(threadId, ThreadEvent.cases.Summary.make({ thread: thread.summary }));
  });

const relabel = (
  threadId: string,
  patch: Partial<Pick<ThreadSummary, "title" | "starred" | "waiting">>,
) =>
  Effect.gen(function* () {
    const thread = threads.get(threadId);

    if (thread === undefined) return;

    thread.summary = { ...thread.summary, ...patch, updatedAt: Date.now() };
    yield* publish(threadId, ThreadEvent.cases.Summary.make({ thread: thread.summary }));
  });

const SAMPLE_ANSWER = `This is the local dev server, so no agent runs here. The answer below comes in pieces, as a model writes it.

**The Lighthouse Keeper's Last Lamp**

Maren kept the lighthouse at Gull's End for forty-one years. In all that time, no ship had ever thanked her.

She didn't mind. A lighthouse isn't a thing you thank. Ships passed in the night, saw the beam, turned away from the rocks, and went on toward *harbors she'd never see*. What she needed each night:

- **Oil**, two full cans
- A dry cloth and the [tide table](https://example.com/tides)
- \`matches\`, kept away from the window

| Hour | Task |
| --- | --- |
| Dusk | Light the lamp |
| Midnight | Turn the glass |

\`\`\`ts
const lamp = { lit: true, oil: 2 };
\`\`\`

In her last autumn, the Harbor Authority sent a letter. The light would be automated, and a box of circuits would replace her. A young technician named Teo came to install it. He was polite and a little nervous, and he kept apologizing for the cables.

"You don't have to be sorry," Maren said, handing him tea. "It's a good lamp, but it's only a lamp."`;

/** One step, then an answer in uneven clumps, as they come from a workspace. */
const streamedAnswer = (threadId: string) =>
  Effect.gen(function* () {
    const callId = id("call");
    const input = JSON.stringify({ command: "ls lighthouse" });
    const planId = id("call");

    yield* append(
      threadId,
      Entry.cases.ToolCall.make({
        id: id("e"),
        at: Date.now(),
        callId: planId,
        name: "update_plan",
        input: JSON.stringify({
          plan: [
            { step: "Look in the lighthouse", status: "completed" },
            { step: "Write the story", status: "in_progress" },
            { step: "Read it again", status: "pending" },
          ],
        }),
      }),
    );
    yield* append(
      threadId,
      Entry.cases.ToolResult.make({
        id: id("e"),
        at: Date.now(),
        callId: planId,
        output: "The list is shown.",
        isError: false,
      }),
    );
    yield* append(
      threadId,
      Entry.cases.ToolCall.make({ id: id("e"), at: Date.now(), callId, name: "Bash", input }),
    );
    yield* Effect.sleep("1500 millis");
    yield* append(
      threadId,
      Entry.cases.ToolResult.make({
        id: id("e"),
        at: Date.now(),
        callId,
        output: "lamp.txt",
        isError: false,
      }),
    );
    yield* Effect.sleep("1200 millis");

    // The clients compare entry IDs as numbers, as the server writes them.
    const entryId = String(Date.now());

    for (let offset = 0, turn = 0; offset < SAMPLE_ANSWER.length; turn += 1) {
      const text = SAMPLE_ANSWER.slice(offset, offset + 30 + ((turn * 37) % 60));

      yield* publish(threadId, ThreadEvent.cases.Delta.make({ entryId, text, offset }));
      offset += text.length;
      yield* Effect.sleep(200 + ((turn * 83) % 250));
    }

    yield* append(
      threadId,
      Entry.cases.Assistant.make({ id: entryId, at: Date.now(), text: SAMPLE_ANSWER }),
    );
    yield* Effect.sleep("300 millis");
  });

const reply = (threadId: string, text: string) =>
  Effect.gen(function* () {
    yield* setState(threadId, "Working");
    yield* Effect.sleep("1200 millis");

    const thread = threads.get(threadId);
    const command = thread?.summary.kind === "worker" ? shellCommand(text) : null;

    // No workspace here: the output is made up.
    if (command !== null) {
      yield* append(
        threadId,
        Entry.cases.Assistant.make({
          id: id("e"),
          at: Date.now(),
          text: `\`\`\`text\n(${command})\n 12 pass\n 1 fail\n\`\`\`\n\nExit code 1.`,
          shell: true,
        }),
      );

      return yield* setState(threadId, "Idle");
    }

    if (thread?.summary.kind === "orchestrator" && !isConversation(threadId)) {
      const workerId = id("thr");
      const title = text.split(/\s+/).slice(0, 5).join(" ");

      addThread(summary(workerId, title, "Working", 0), [
        Entry.cases.User.make({ id: id("e"), at: Date.now(), text }),
      ]);
      yield* append(
        threadId,
        Entry.cases.Routed.make({
          id: id("e"),
          at: Date.now(),
          threadId: ThreadId.make(workerId),
          title,
          action: "started",
        }),
      );
      yield* append(
        threadId,
        Entry.cases.Assistant.make({
          id: id("e"),
          at: Date.now(),
          text: `I started a worker thread for this: **${title}**. I'll pass on its report when it finishes.`,
        }),
      );
    } else yield* streamedAnswer(threadId);

    yield* setState(threadId, "Idle");
  });

/** The answers being written now, by thread: a message sent meanwhile waits. */
const answering = new Map<string, Fiber.Fiber<void>>();

const waitingOf = (threadId: string) => threads.get(threadId)?.summary.waiting ?? [];

const setWaiting = (threadId: string, waiting: NonNullable<ThreadSummary["waiting"]>) =>
  relabel(threadId, { waiting });

/** Take a message: show it, answer it, then take the first one that waits. */
const take = (threadId: string, message: WaitingMessage): Effect.Effect<void> =>
  Effect.gen(function* () {
    const summaryNow = threads.get(threadId)?.summary;
    const sharing = projects.find((item) => item.id === summaryNow?.projectId)?.sharing;

    // The real Api asks a small model about the unclear ones: here they get an answer.
    const answers =
      sharing === undefined ||
      summaryNow?.kind === "worker" ||
      answerTo(sharing.replies, message.text, true) !== "no";

    yield* append(
      threadId,
      Entry.cases.User.make({
        id: id("e"),
        at: Date.now(),
        text: message.text,
        attachments: [...message.attachments],
        requestId: message.requestId,
        ...(message.author && { author: message.author }),
        ...Replies.kept(message.replyTo),
        ...Sent.kept(message.comments),
        ...(!answers && { unanswered: true }),
      }),
    );

    if (!answers) return yield* takeNext(threadId);

    const fiber = yield* Effect.forkDetach(
      Effect.gen(function* () {
        yield* reply(threadId, message.text);
        answering.delete(threadId);
        yield* takeNext(threadId);
      }).pipe(Effect.ignore),
    );

    answering.set(threadId, fiber);
  });

const takeNext = (threadId: string): Effect.Effect<void> =>
  Effect.gen(function* () {
    const [next, ...rest] = waitingOf(threadId);

    if (next === undefined) return;

    yield* setWaiting(threadId, rest).pipe(Effect.ignore);
    yield* take(threadId, next);
  });

const interrupt = (threadId: string) =>
  Effect.gen(function* () {
    const fiber = answering.get(threadId);

    answering.delete(threadId);

    if (fiber !== undefined) yield* Fiber.interrupt(fiber);

    yield* setState(threadId, "Idle");
    yield* takeNext(threadId);
  });

const missing = (kind: string, key: string) => Effect.fail(new NotFound({ what: kind, id: key }));

const threadOf = (threadId: string) => {
  const thread = threads.get(threadId);

  return thread === undefined ? missing("thread", threadId) : Effect.succeed(thread);
};

/** A thread that works in a folder on a Mac. It is there once a person starts one. */
const startFolderThread = (folder: ThreadFolder) =>
  Effect.gen(function* () {
    addThread(
      summary("thr_folder", "Sort the photos by year", "Idle", 5, {
        branch: null,
        folder,
      }),
      [
        Entry.cases.User.make({
          id: "f1",
          at: now - 9 * MINUTE,
          text: "Put these photos in a folder for each year. Delete nothing.",
        }),
        Entry.cases.ToolCall.make({
          id: "f2",
          at: now - 8 * MINUTE,
          callId: "cf1",
          name: "mcp__folder__bash",
          input: '{"command":"ls | wc -l"}',
        }),
        Entry.cases.ToolResult.make({
          id: "f3",
          at: now - 8 * MINUTE,
          callId: "cf1",
          output: "     214",
          isError: false,
        }),
        Entry.cases.Assistant.make({
          id: "f4",
          at: now - 5 * MINUTE,
          text: "The 214 photos are in the folders `2023`, `2024` and `2025` now. I deleted nothing.",
        }),
      ],
    );

    return (yield* threadOf("thr_folder")).summary;
  });

/** A thread works in this folder on a Mac from now on, or in none. */
const showFolder = (threadId: ThreadId, folder: ThreadFolder | null) =>
  Effect.gen(function* () {
    const thread = yield* threadOf(threadId);
    const { folder: _, ...rest } = thread.summary;

    thread.summary = folder === null ? rest : { ...rest, folder };
    yield* publish(threadId, ThreadEvent.cases.Summary.make({ thread: thread.summary }));

    return thread.summary;
  });

/** Answers the open merge card of the project chat, from the card or from a Merge button. */
const answerMergeCard = (decision: "once" | "always" | "deny", reason?: string) =>
  Effect.gen(function* () {
    const { approvalId, card } = MERGE_CARD;
    const entries = threads.get(orchestratorId)?.entries ?? [];

    const about = entries.filter(
      (entry) => "approvalId" in entry && entry.approvalId === approvalId,
    );

    if (about.length !== 1) return;

    if (decision !== "deny") yield* queueMerge(MERGE_CARD.threadId, true);

    yield* append(
      orchestratorId,
      Entry.cases.ApprovalDone.make({
        id: id("e"),
        at: Date.now(),
        approvalId,
        decision,
        said: reason?.trim() || (card[decision]?.label ?? decision),
      }),
    );
    yield* setState(orchestratorId, "Working");
  });

/** The person's MCP connections: every project uses all of them, or has a gateway. */
let connections: ReadonlyArray<McpConnection> = [
  {
    id: McpConnectionId.make("mcp_sentry"),
    name: "sentry",
    url: "https://mcp.sentry.dev/mcp",
    status: "active",
    auth: "oauth",
    tools: ["search_issues", "get_issue", "update_issue", "find_releases", "create_project"],
    checkedAt: now - 5 * MINUTE,
  },
  {
    id: McpConnectionId.make("mcp_notion"),
    name: "notion",
    url: "https://mcp.notion.com/mcp",
    status: "expired",
    auth: "oauth",
    tools: ["search", "fetch", "create_page", "update_page"],
    error: lostSignIn({ auth: "oauth" }),
    checkedAt: now - 90 * MINUTE,
  },
  {
    id: McpConnectionId.make("mcp_figma"),
    name: "figma",
    url: "https://mcp.figma.com/mcp",
    status: "active",
    auth: "oauth",
    tools: ["get_design_context", "get_screenshot", "get_metadata"],
    checkedAt: now - 5 * MINUTE,
  },
];

/** A project with the connections it may use, as the Api answers it. */
const withConnections = (project: Project): Project => ({
  ...project,
  ...(devScreens.length === 0 ? undefined : { screens: devScreens.map(Screens.summaryOf) }),
  mcp: (project.gateway === undefined || project.gateway === null
    ? inherit(connections)
    : reach(project.gateway.servers, connections)
  ).map((item) => item.connection),
});

const projectOf = (key: string) => {
  const project = projects.find((item) => item.id === key);

  return project === undefined ? missing("project", key) : Effect.succeed(withConnections(project));
};

const DEV_PULL_CHECKS = [
  { name: "Lint and format", state: "success" as const, seconds: 18 },
  { name: "Type check", state: "success" as const, seconds: 41 },
  { name: "Tests", state: "success" as const, seconds: 192 },
  {
    name: "checks / build",
    state: "pending" as const,
    seconds: null,
    startedAt: Date.now() - 4 * MINUTE,
  },
];

/** What the sample changes say of themselves. */
const devAbout = (thread: string): ChangeAbout => {
  const at = Date.now();

  const commits = (titles: ReadonlyArray<string>) =>
    titles.map((title, index) => ({
      sha: `${(index + 10).toString(16)}f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f70819`.slice(0, 40),
      title,
      at: at - (titles.length - index) * 11 * MINUTE,
    }));

  if (thread === "thr_two")
    return { description: "", commits: commits(["Rename the notes endpoint"]) };

  if (thread === "thr_csv")
    return {
      description:
        "Notes can now come from a CSV file, one note for each row.\n\n- The first row names the columns.\n- A row with no title gets the first words of its text.",
      commits: commits(["Read a CSV file as notes", "Say which rows were left out"]),
    };

  return {
    description: [
      "Safari ignored the export button, because it only follows a link that is in the page.",
      "",
      "### What changed",
      "",
      "- The download link is added to the page before the click, and taken out after it.",
      "- A failed export is tried again after the time that the server asks for.",
      "",
      "I exported a project in Safari 26 and in Chrome, and both saved the file. See `Retry.ts` for the wait.",
    ].join("\n"),
    commits: commits([
      "Put the download link in the page",
      "Try a rate limited export again",
      "Read the time that the server asks for",
      "Add tests for the wait",
      "Move the failure modes to one page",
      "Merge main",
      "Name the file after the project",
      "Correct the time zone of the file name",
      "Say when an export is empty",
      "Keep the button still while it exports",
      "Say in the docs how exports are named",
    ]),
  };
};

/** What a page reads about its project, from the sample threads and checks. */
const devPageProject = (key: string) => {
  const all = [...threads.values()].flatMap(({ summary: item }) =>
    item.projectId === key ? [item] : [],
  );

  const { stored, pulls } = checkable(all);

  const checks = new Map<string, PageChecks>([
    ...stored.map(({ threadId, commit }) => {
      const found = devChecks(commit.repository, commit.sha);

      return [threadId, { ...checksOf(found.checks), state: found.state }] as const;
    }),
    ...pulls.map((pull) => [pull, checksOf(DEV_PULL_CHECKS)] as const),
  ]);

  return pageProject(
    projects.find((item) => item.id === key)?.name ?? "",
    all.toSorted((a, b) => b.updatedAt - a.updatedAt),
    issues,
    checks,
  );
};

/** Merging per project, made at the first read. */
const merges = new Map<string, Merges>();

const keepMerges = (key: string, given: Merges) => {
  const next: Merges = { ...given, canWait: true, canForce: true };

  merges.set(key, next);

  return next;
};

const mergesOf = (key: string): Merges => merges.get(key) ?? keepMerges(key, sampleMerges(key));

const sampleMerges = (key: string): Merges => {
  const has = (thread: string) => threads.get(thread)?.summary.projectId === key;

  if (!has("thr_csv") || !has("thr_safari")) return EMPTY_MERGES;

  return {
    ...EMPTY_MERGES,
    rules:
      process.env["FARSTEP_DEV_MERGE"] === "auto"
        ? {
            project: { ...DEFAULT_MERGE_RULE, mode: "auto" },
            repositories: { "field-notes": { ...DEFAULT_MERGE_RULE, mode: "auto", maxLines: 200 } },
          }
        : EMPTY_MERGES.rules,
    queue: [
      {
        id: "thr_safari:kcc989/farstep",
        threadId: ThreadId.make("thr_safari"),
        title: "Fix Safari export button",
        repository: "kcc989/farstep",
        state: "merging",
        note: "Merges when its checks pass",
        allowed: MergeAllowed.cases.Rule.make({}),
        at: now - 4 * MINUTE,
      },
    ],
    held: [
      {
        threadId: ThreadId.make("thr_csv"),
        repository: "field-notes",
        head: "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
        reason: "It changes src/auth/session.ts, which always asks.",
        forReview: false,
      },
    ],
    records: [
      ...[
        { number: 10, minutes: 20, allowed: MergeAllowed.cases.Rule.make({}) },
        { number: 7, minutes: 70, allowed: MergeAllowed.cases.Person.make({ by: null }) },
      ].map(({ allowed, minutes, number }) => ({
        id: `merge-keys-${number}`,
        threadId: ThreadId.make("thr_keys"),
        title: "Show the keyboard shortcuts",
        repository: "kcc989/farstep",
        change: `https://github.com/kcc989/farstep/pull/${number}`,
        commit: `${number}ef44c2`,
        allowed,
        at: now - minutes * MINUTE,
        after: "passed" as const,
        problem: null,
        revertThreadId: null,
        dismissed: false,
      })),
      {
        id: "merge-2",
        threadId: ThreadId.make("thr_csv"),
        title: "Cache the font files",
        repository: "field-notes",
        commit: "4a436bc",
        allowed: MergeAllowed.cases.Rule.make({}),
        at: now - 12 * MINUTE,
        after: "failed",
        problem: "deploy: exited with 1",
        revertThreadId: null,
        dismissed: false,
      },
      {
        id: "merge-1",
        threadId: ThreadId.make("thr_safari"),
        title: "Shorten the release notes",
        repository: "kcc989/farstep",
        commit: "1ef44c2",
        allowed: MergeAllowed.cases.Person.make({ by: null }),
        at: now - 50 * MINUTE,
        after: "passed",
        problem: null,
        revertThreadId: null,
        dismissed: false,
      },
    ],
  };
};

const inboxLater = new Map<string, Inbox.Later>();

/** The newest entry that a person read, by person and thread. */
const readTos = new Map<string, string>();

let inboxSeen: ReadonlyArray<Inbox.Seen> = [];

let inboxEnded: ReadonlyArray<Inbox.Ended> = [];

const inboxDeeds = new Map<string, Inbox.Deed>();

/** What the Owner DO does. */
const acted = (act: Inbox.Act) => {
  for (const deed of Inbox.deedsOf(act, Date.now()))
    inboxDeeds.set(`${deed.kind}:${deed.about}`, deed);

  const open = inboxSeen.find((one) => one.item.id === act.id && Inbox.howOf(one.item, act));
  const last = Inbox.justEnded(inboxEnded, act, Date.now());

  if (open !== undefined)
    inboxSeen = inboxSeen.map((one) =>
      one === open ? { ...one, how: Inbox.howOf(one.item, act) } : one,
    );
  else if (last !== undefined)
    inboxEnded = inboxEnded.map((one) =>
      one === last ? { ...one, how: Inbox.howOf(one.item, act) } : one,
    );
};

const patchProject = (key: string, patch: Partial<Project>) =>
  Effect.map(projectOf(key), (project) => {
    const next = withConnections({ ...project, ...patch });

    projects.splice(
      projects.findIndex((item) => item.id === key),
      1,
      next,
    );

    return next;
  });

/* ---------- Handlers ---------- */

/** A sample branch diff for the review pane. */
const SAMPLE_DIFF: ReadonlyArray<DiffFile> = [
  {
    path: "packages/server/src/lib/Retry.ts",
    previousPath: null,
    status: "modified",
    additions: 9,
    deletions: 4,
    patch: [
      '@@ -12,14 +12,19 @@ import * as Schedule from "effect/Schedule";',
      " /** How a failed provider call is tried again. */",
      " export const policy = (attempts: number) =>",
      '   Schedule.exponential("200 millis").pipe(',
      "-    Schedule.compose(Schedule.recurs(attempts)),",
      "-    Schedule.jittered,",
      "+    Schedule.both(Schedule.recurs(attempts)),",
      "+    Schedule.jittered({ min: 0.8, max: 1.2 }),",
      "   );",
      " ",
      "-export const retryable = (status: number) => status >= 500;",
      "+/** Rate limits and server errors are worth another try; client errors are not. */",
      "+export const retryable = (status: number) => status === 429 || status >= 500;",
      "+",
      "+/** The wait a 429 asks for, in milliseconds; null when the header is missing or not a number. */",
      "+export const retryAfter = (header: string | null) => {",
      "+  const seconds = Number(header);",
      " ",
      "-export const MAX_ATTEMPTS = 3;",
      "+  return header === null || Number.isNaN(seconds) ? null : seconds * 1000;",
      "+};",
      "@@ -48,6 +53,7 @@ export const withRetry = <A, E, R>(",
      "   effect.pipe(",
      "     Effect.retry({",
      "       schedule: policy(attempts),",
      "+      while: (error) => isHttp(error) && retryable(error.status),",
      "     }),",
      "   );",
    ].join("\n"),
  },
  {
    path: "packages/server/src/lib/Retry.test.ts",
    previousPath: null,
    status: "added",
    additions: 8,
    deletions: 0,
    patch: [
      "@@ -0,0 +1,8 @@",
      '+import { expect, it } from "vitest";',
      '+import { retryable, retryAfter } from "./Retry.ts";',
      "+",
      '+it("retries rate limits and server errors only", () => {',
      "+  expect([400, 404, 429, 500, 503].map(retryable)).toEqual([false, false, true, true, true]);",
      '+  expect(retryAfter("2")).toBe(2000);',
      "+  expect(retryAfter(null)).toBeNull();",
      "+});",
    ].join("\n"),
  },
  {
    path: "docs/failure-modes.md",
    previousPath: "docs/failures.md",
    status: "renamed",
    additions: 1,
    deletions: 1,
    patch: [
      "@@ -30,3 +30,3 @@ The thread waits on the owner.",
      " ## Provider errors",
      "-A failed call is tried 3 times.",
      "+A failed call is tried again only for a rate limit (429) or a server error.",
      " The fourth failure pauses the thread.",
    ].join("\n"),
  },
  {
    path: "docs/retry.png",
    previousPath: null,
    status: "added",
    additions: 0,
    deletions: 0,
    patch: null,
  },
];

/* ---------- people ---------- */

let members: Array<Member> = [
  {
    id: "u1",
    name: "Casey",
    email: "casey@example.com",
    role: "admin",
    createdAt: Date.now() - 30 * 86_400_000,
    joined: true,
    passkeys: 1,
    providers: ["github"],
  },
  {
    id: "u2",
    name: "Ana",
    email: "ana@example.com",
    role: "member",
    createdAt: Date.now() - 2 * 86_400_000,
    joined: true,
    passkeys: 1,
    providers: [],
  },
  {
    id: "u3",
    name: "sam",
    email: "sam@example.com",
    role: "member",
    createdAt: Date.now() - 3_600_000,
    joined: false,
    passkeys: 0,
    providers: [],
  },
];

/** Who calls: "<owner token>" is the first person, "<owner token>:u2" the second. */
const callerId = (headers: Readonly<Record<string, string | undefined>>) =>
  /:(\w+)$/.exec(headers["authorization"] ?? "")?.[1] ?? "u1";

/** Whether a person has this project in their lists. The unshared ones are the first person's. */
const seenBy = (project: Project, userId: string) =>
  project.sharing === undefined ? userId === "u1" : mayOpen(project.sharing, userId);

const me = (userId = "u1"): Member => {
  const found = members.find((item) => item.id === userId) ?? members[0];

  if (found === undefined) throw new Error("no members");

  return found;
};

const teamSpend = () => ({
  month: monthOf(Date.now()),
  totalUsd: 48.31,
  limitUsd: teamLimit,
  people: [
    { userId: "u2", name: "Ana", costUsd: 29.4 },
    { userId: "u1", name: "Casey", costUsd: 16.02 },
    { userId: null, name: "Scheduled tasks and other automatic work", costUsd: 2.89 },
  ],
});

const AGENT_ADDRESS = "https://farstep-api.example.workers.dev/mcp";

let devices: Array<Device> = [
  {
    id: "dev1",
    name: "Chrome on Mac",
    createdAt: Date.now() - 86_400_000,
    lastUsedAt: Date.now(),
    current: true,
  },
  {
    id: "dev2",
    name: "Farstep for Mac",
    createdAt: Date.now() - 5 * 86_400_000,
    lastUsedAt: Date.now() - 3_600_000,
    current: false,
  },
  {
    id: "agent1",
    name: "Claude Code",
    createdAt: Date.now() - 2 * 86_400_000,
    lastUsedAt: Date.now() - 20 * 60_000,
    current: false,
    agent: { projectIds: [ProjectId.make("proj_farstep")] },
  },
];

let passkeys: Array<Passkey> = [
  { id: "pk1", name: "iCloud Keychain", createdAt: Date.now() - 86_400_000 },
];

// The person who just claimed a deployment has no name and no passkey.
if (process.env["FARSTEP_DEV_FRESH"] === "1") {
  passkeys = [];
  members = members.map((item) =>
    item.id === "u1"
      ? {
          ...item,
          name: "Owner",
          email: "u1@users.farstep.invalid",
          passkeys: 0,
          providers: [],
        }
      : item,
  );
}

const providers = new Map<OAuthProvider, string>([["github", "Iv1.0123456789abcdef"]]);

const authSettings = (): AuthSettings => ({
  providers: [...providers].map(([provider, clientId]) => ({
    provider,
    clientId,
    callbackUrl: `http://localhost:5173/api/auth/callback/${provider}`,
  })),
  emailFrom: process.env["FARSTEP_EMAIL_FROM"] ?? null,
  origins: ["http://localhost:5173"],
});

const DEV_BROWSER = process.env["FARSTEP_DEV_BROWSER"] ?? "http://127.0.0.1:9230";

/** FARSTEP_DEV_BROWSER=sample: a still page with one element, with no Chromium. */
const SAMPLE_BROWSER = DEV_BROWSER === "sample";

const SAMPLE_PAGE = { url: "http://localhost:3000/", title: "Orders" };

const SAMPLE_ELEMENT: BrowserElement = {
  id: "",
  url: SAMPLE_PAGE.url,
  label: 'button "Export orders"',
  selector: "button.save",
  source: "SaveButton in src/SaveButton.tsx",
  x: 200,
  y: 120,
  width: 180,
  height: 60,
  pageWidth: 660,
  pageHeight: 400,
};

const devBrowserState = () =>
  Effect.promise(async (): Promise<BrowserState> => {
    if (SAMPLE_BROWSER)
      return {
        running: true,
        controller: "agent",
        ...SAMPLE_PAGE,
        width: SAMPLE_ELEMENT.pageWidth,
        height: SAMPLE_ELEMENT.pageHeight,
        reason: "",
      };

    const response = await fetch(`${DEV_BROWSER}/state`).catch(() => null);

    // SAFETY: the local browser server answers /state with the BrowserState fields but `reason`.
    const body =
      response === null ? null : ((await response.json()) as Omit<BrowserState, "reason">);

    return body === null
      ? {
          running: false,
          controller: "agent",
          url: "",
          title: "",
          width: 1280,
          height: 800,
          reason: "No browser server on this machine (run workspace/bin/browser start).",
        }
      : { ...body, reason: body.running ? "" : "The agent has not opened the browser yet." };
  });

/* ---------- the Cloudflare account for deploys ---------- */

const DEV_ACCOUNTS = [
  { id: "a".repeat(32), name: "Field Notes" },
  { id: "b".repeat(32), name: "Side projects" },
];

/** Set FARSTEP_DEPLOY_TOKEN to see the account as the installer sets it up. */
let devCloudflare: CloudflareStatus = {
  account: process.env["FARSTEP_DEPLOY_TOKEN"] === undefined ? null : (DEV_ACCOUNTS[0] ?? null),
  connectedAt: null,
};

/* ---------- an update of this Farstep ---------- */

/** The changelog of this checkout, the newest first. */
const DEV_CHANGELOG = readdirSync(join(import.meta.dirname, "../changelog"))
  .toSorted()
  .toReversed()
  .flatMap((name) => {
    const text = readFileSync(join(import.meta.dirname, "../changelog", name), "utf8");
    const entry = entryOf(name, text);

    return entry === null ? [] : [entry.change];
  });

const DEV_CHANGES = DEV_CHANGELOG.slice(0, 9);

const DEV_STEPS = [
  "Starting a container",
  "Getting the new version",
  "Installing the packages",
  "Building the container images",
  "Putting the new version in place",
  "Finishing",
];

/** FARSTEP_DEV_UPDATE: "newest", "elsewhere", or "fails" for an update that stops. */
const devUpdateKind = process.env["FARSTEP_DEV_UPDATE"] ?? "";
let devUpdateStart: number | null = null;
let devUpdated = devUpdateKind === "newest";
let devSignIn: UpdateSignIn = "each";

/** Approved after 6 seconds, then a step each 3 seconds. */
const devUpdate = (): DeploymentUpdate => {
  const at = Date.now();

  const idle = {
    version: devUpdateKind === "elsewhere" ? null : "8cf00724e8123e731956328b7908b61928e93359",
    changes: devUpdated || devUpdateKind === "elsewhere" ? [] : DEV_CHANGES,
    more: false,
    recent: DEV_CHANGELOG.slice(0, 15),
    checkedAt: at - 120_000,
    problem: null,
    run: null,
    signIn: devUpdateKind === "elsewhere" ? undefined : devSignIn,
  };

  if (devUpdateStart === null) return idle;

  const approving = at - devUpdateStart < 6000;
  const count = Math.floor((at - devUpdateStart - 6000) / 3000) + 1;
  const fails = devUpdateKind === "fails" && count > 3;
  const done = !fails && count > DEV_STEPS.length;

  if (done) devUpdated = true;

  if (!approving && devSignIn === "next") devSignIn = "kept";

  return {
    ...idle,
    signIn: devSignIn,
    calm: done,
    changes: devUpdated ? [] : idle.changes,
    run: {
      state: approving ? "approve" : fails ? "failed" : done ? "done" : "working",
      version: "91f14b5000000000000000000000000000000000",
      code: approving ? "QNTTdMDe" : "",
      url: approving ? "https://dash.cloudflare.com/oauth2/device/verify" : "",
      steps: approving ? [] : DEV_STEPS.slice(0, fails ? 3 : count),
      startedAt: devUpdateStart,
      finishedAt: fails || done ? at : null,
      problem: fails ? "The update stopped. Nothing was changed. Try again." : null,
      detail: fails ? "error: ConnectionClosed downloading package manifest effect" : null,
    },
  };
};

/* ---------- what this Farstep costs on Cloudflare ---------- */

/** A sample month: this Farstep beside another app on the same account. */
const DEV_USAGE: Usage = {
  workers: [
    {
      dimensions: { scriptName: "farstep-api-dev-aaaaaaaaaaaaaaaa" },
      sum: { requests: 412_000, cpuTimeUs: 3.1e9 },
    },
    {
      dimensions: { scriptName: "field-notes" },
      sum: { requests: 2_900_000, cpuTimeUs: 41e9 },
    },
  ],
  objects: [
    {
      dimensions: {
        scriptName: "farstep-api-dev-aaaaaaaaaaaaaaaa",
        namespaceId: "threads",
        type: "jsrpc",
      },
      sum: { requests: 1_240_000 },
    },
    {
      dimensions: { scriptName: "field-notes", namespaceId: "rooms", type: "jsrpc" },
      sum: { requests: 9_100_000 },
    },
  ],
  periodic: [
    {
      dimensions: { namespaceId: "rooms" },
      sum: {
        duration: 1_900_000,
        rowsRead: 0,
        rowsWritten: 0,
        inboundWebsocketMsgCount: 0,
      },
    },
    {
      dimensions: { namespaceId: "threads" },
      sum: {
        duration: 512_000,
        rowsRead: 9_400_000,
        rowsWritten: 380_000,
        inboundWebsocketMsgCount: 0,
      },
    },
  ],
  objectStorage: [{ dimensions: { namespaceId: "threads" }, max: { storedBytes: 6.2e9 } }],
  containers: [
    {
      dimensions: { applicationId: "workspaces" },
      sum: { cpuTimeSec: 61_000, allocatedMemory: 2.3e15, allocatedDisk: 4.6e15, txBytes: 31e9 },
    },
    {
      dimensions: { applicationId: "other" },
      sum: { cpuTimeSec: 9000, allocatedMemory: 4e14, allocatedDisk: 7e14, txBytes: 2e9 },
    },
  ],
  bucketOperations: [
    {
      dimensions: { bucketName: "farstep-snapshots-dev-aaaaaaaaaaaaaaaa", actionType: "PutObject" },
      sum: { requests: 8200 },
    },
    {
      dimensions: { bucketName: "farstep-snapshots-dev-aaaaaaaaaaaaaaaa", actionType: "GetObject" },
      sum: { requests: 41_000 },
    },
  ],
  bucketStorage: [
    {
      dimensions: { bucketName: "farstep-snapshots-dev-aaaaaaaaaaaaaaaa" },
      max: { payloadSize: 84e9, metadataSize: 0 },
    },
  ],
  repoOperations: [
    { dimensions: { repositoryNamespace: "farstep-code", eventType: "pull" }, count: 11_300 },
  ],
  repoStorage: [
    { dimensions: { repositoryNamespace: "farstep-code" }, max: { repositorySizeBytes: 9e9 } },
  ],
  workflows: [],
};

const devCostReport = () => {
  const day = new Date().toISOString().slice(0, 10);

  return {
    connected: true,
    installed: false,
    report: {
      from: `${day.slice(0, 8)}01`,
      checkedAt: Date.now(),
      ...billOf(
        { prefix: "farstep", stage: "dev" },
        DEV_USAGE,
        new Set(["workspaces"]),
        day,
        new Map([["other", "farstep-api-test-hueb3-4aff-aaaaaaaaaaaaaaaa"]]),
      ),
    },
    problem: null,
  } satisfies CloudflareCost;
};

const DEV_NO_COST: CloudflareCost = {
  connected: false,
  installed: false,
  report: null,
  problem: null,
};

/** Set FARSTEP_USAGE_TOKEN to see the cost as the installer sets it up. */
let devCost: CloudflareCost =
  process.env["FARSTEP_USAGE_TOKEN"] === undefined
    ? DEV_NO_COST
    : { ...devCostReport(), installed: true };

/* ---------- sample pipelines for repositories stored in Farstep ---------- */

const devStarted = new Map<string, ReadonlyArray<Pipeline>>();

const DEV_EXIT: Record<PipelineStep["state"], number | null> = {
  queued: null,
  running: null,
  success: 0,
  failure: 1,
  skipped: null,
};

const devStep = (
  kind: PipelineStep["kind"],
  name: string,
  command: string,
  state: PipelineStep["state"],
  from: number,
  seconds: number,
): PipelineStep => ({
  name,
  kind,
  command,
  state,
  startedAt: state === "queued" || state === "skipped" ? null : from,
  endedAt: state === "success" || state === "failure" ? from + seconds * 1000 : null,
  exitCode: DEV_EXIT[state],
});

const DEV_T0 = Date.now() - 40_000;

/** `FARSTEP_DEV_DEPLOY`: how many milliseconds a deploy takes that a person started. */
const DEPLOY_TAKES = Number(process.env["FARSTEP_DEV_DEPLOY"] ?? 7000);

/** It waits for this part of the time. */
const DEPLOY_WAITS = Math.round((DEPLOY_TAKES * 2) / 7);

/** A deploy that a person started goes on by the clock. */
const devProgress = (item: Pipeline): Pipeline => {
  const age = Date.now() - item.createdAt;

  if (item.action !== DEPLOY_ACTION.name || item.state === "cancelled" || age < DEPLOY_WAITS)
    return item;

  const at = item.createdAt + DEPLOY_WAITS;
  const done = age > DEPLOY_TAKES;
  const seconds = (DEPLOY_TAKES - DEPLOY_WAITS) / 1000;

  const next: Pipeline = {
    ...item,
    sha: "4f2a9d1c7b3e5a8f0d2c4f2a9d1c7b3e5a8f0d2c",
    state: done ? "success" : "running",
    startedAt: at,
    endedAt: done ? item.createdAt + DEPLOY_TAKES : null,
    steps: [
      devStep("deploy", "deploy", "npx wrangler deploy", done ? "success" : "running", at, seconds),
    ],
  };

  return done
    ? { ...next, addresses: [`https://${item.repository.split("/").at(-1)}.example.workers.dev`] }
    : next;
};

/** `FARSTEP_DEV_DEPLOYS=new`: one repository's deploy failed, and nothing deploys the other. */
const devNewDeploys = process.env["FARSTEP_DEV_DEPLOYS"] === "new";

const devDeployHelpers = new Map<string, ThreadId>();

const devPipelines = (repository: string): ReadonlyArray<Pipeline> => {
  const hour = 3_600_000;

  const base = (at: number, sha: string, branch: string) => ({
    id: `${at.toString(36).padStart(9, "0")}-${sha.slice(0, 7)}`,
    repository,
    sha,
    branch,
    trigger: "push" as const,
    note: null,
    createdAt: at,
    startedAt: at + 4000,
  });

  const t1 = DEV_T0;
  const t2 = DEV_T0 - 2 * hour;
  const t3 = DEV_T0 - 26 * hour;

  if (devNewDeploys)
    return [
      ...(devStarted.get(repository) ?? []).map(devProgress),
      ...(repository === "field-notes"
        ? []
        : [
            {
              ...base(t2, "4f2a9d1c7b3e5a8f0d2c4f2a9d1c7b3e5a8f0d2c", "main"),
              state: "failure" as const,
              endedAt: t2 + 24_000,
              steps: [
                devStep("deploy", "deploy", "bunx wrangler deploy", "failure", t2 + 5000, 19),
              ],
            },
          ]),
    ];

  return [
    ...(devStarted.get(repository) ?? []).map(devProgress),
    {
      ...base(t1, "9c1e4b7a2d5f8e3b6a9c1e4b7a2d5f8e3b6a9c1e", "farstep/cart-totals"),
      state: "running",
      endedAt: null,
      steps: [
        devStep("setup", "install", "bun install --frozen-lockfile", "success", t1 + 5000, 9),
        devStep("check", "lint", "bun run lint", "success", t1 + 14_000, 6),
        devStep("check", "typecheck", "bun run typecheck", "running", t1 + 20_000, 0),
        devStep("check", "test", "bun run test", "queued", 0, 0),
      ],
    },
    {
      ...base(t2, "4f2a9d1c7b3e5a8f0d2c4f2a9d1c7b3e5a8f0d2c", "main"),
      state: "success",
      addresses: ["https://field-notes.example.workers.dev"],
      endedAt: t2 + 96_000,
      steps: [
        devStep("setup", "install", "bun install --frozen-lockfile", "success", t2 + 5000, 11),
        devStep("check", "lint", "bun run lint", "success", t2 + 16_000, 6),
        devStep("check", "typecheck", "bun run typecheck", "success", t2 + 22_000, 19),
        devStep("check", "test", "bun run test", "success", t2 + 41_000, 27),
        devStep("deploy", "deploy", "bunx wrangler deploy", "success", t2 + 68_000, 24),
      ],
    },
    {
      ...base(t3, "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c", "farstep/tax-rounding"),
      state: "failure",
      endedAt: t3 + 71_000,
      steps: [
        devStep("setup", "install", "bun install --frozen-lockfile", "success", t3 + 5000, 10),
        devStep("check", "lint", "bun run lint", "success", t3 + 15_000, 6),
        devStep("check", "typecheck", "bun run typecheck", "success", t3 + 21_000, 18),
        devStep("check", "test", "bun run test", "failure", t3 + 39_000, 28),
      ],
    },
  ];
};

const devChecks = (repository: string, sha: string) => {
  const found = devPipelines(repository).find((item) => item.sha === sha);

  return found === undefined ? noChecks(repository, sha) : summaryOf(found);
};

const devDeploymentSecrets = new Map<ProjectId, ReadonlyArray<DeploymentSecret>>([
  [projectId, [{ repository: "field-notes", worker: "notes-api", name: "MAIL_API_KEY" }]],
]);

const changeDeploymentSecret = (key: ProjectId, secret: DeploymentSecret, remove: boolean) => {
  const next = (devDeploymentSecrets.get(key) ?? []).filter(
    (item) =>
      item.repository !== secret.repository ||
      item.worker !== secret.worker ||
      item.name !== secret.name,
  );

  if (!remove) next.push(secret);
  devDeploymentSecrets.set(key, next);

  return next;
};

let devPreviewKeys: ReadonlyArray<PreviewKey> = [
  { name: "OPENROUTER_KEY", kind: "openrouter", limitUsd: 2, updatedAt: DEV_T0 },
];

/** `FARSTEP_DEV_HOLDS=1`: a review, deploys and an effort that a person asked for in the chat. */
const devHolds = process.env["FARSTEP_DEV_HOLDS"] === "1";

let devReviewAgents: ReadonlyArray<ReviewAgent> = [
  ...[VERIFIER, ...REVIEW_PRESETS].map((agent) =>
    devHolds && agent.id === "security" ? { ...agent, enabled: true } : agent,
  ),
  ...(devHolds
    ? [
        [
          "keyboard",
          "---\nname: Keyboard\npaths: [web/**]\ntools: [read, shell]\n---\nUse each page.",
        ],
        ["wording", "---\npath: web/**\n---\nRead each text."],
        ["phone", "---\nname: Phone check\nresult: proof\n---\nUse the app on a phone."],
      ].map(([name = "", text = ""]) =>
        agentOfFile("kcc989/farstep", `.farstep/agents/${name}.md`, text),
      )
    : []),
];

if (devHolds) {
  const [first] = projects;

  if (first !== undefined)
    projects[0] = { ...first, deploys: true, threadEffort: "high", threadLimit: 3 };

  devCloudflare = { account: DEV_ACCOUNTS[0] ?? null, connectedAt: DEV_T0 };
}

let devRunNotes: ReadonlyArray<RunNotes> = [
  {
    repository: "kcc989/farstep",
    text: "- `bun install`, then `bun scripts/dev-api.ts` (port 1338) and `bunx vite packages/web` (port 5173).\n- Open http://localhost:5173. You are signed in, with sample projects.\n- The sample data starts again with each start of the API.",
    byOwner: false,
    updatedAt: DEV_T0,
  },
];

addThread(
  {
    ...summary("thr_reviewer", "Code review: Fix Safari export button", "Idle", 4, {}),
    kind: "reviewer",
    branch: null,
  },
  [
    Entry.cases.User.make({
      id: "rv1",
      at: now - 9 * MINUTE,
      relayed: "review",
      text: [
        'Review the change "Fix Safari export button" of the thread thr_safari in kcc989/farstep.',
        "The commit 4f9c2d17a0b3 is checked out in /workspace/farstep. The whole change is in /workspace/farstep-review/change.diff.",
        "What the author was asked to do:\n<task>\nThe export button does nothing in Safari.\n\n- Fix it in `Export.ts`\n- Try a call again after a **429**, and wait as long as `Retry-After` says\n</task>",
      ].join("\n\n"),
    }),
    Entry.cases.ToolCall.make({
      id: "rv2",
      at: now - 8 * MINUTE,
      callId: "rvc1",
      name: "read",
      input: '{"path":"/workspace/farstep-review/change.diff"}',
    }),
    Entry.cases.ToolResult.make({
      id: "rv3",
      at: now - 8 * MINUTE,
      callId: "rvc1",
      output: "diff --git a/packages/server/src/lib/Retry.ts b/packages/server/src/lib/Retry.ts",
      isError: false,
    }),
    Entry.cases.Assistant.make({
      id: "rv4",
      at: now - 5 * MINUTE,
      text: "### 2 open findings\n\nI checked the retry rules and their callers.\n\n- **High: A Retry-After date makes the wait NaN, so it is dropped**\n\n  `packages/server/src/lib/Retry.ts:24`\n\n  Parse the date and wait for the time that is left.\n- **Medium: The jitter can make the first wait longer than the limit**\n\n  `packages/server/src/lib/Retry.ts:16`\n\n  Cap the wait after the jitter.",
    }),
    Entry.cases.Assistant.make({
      id: "rv5",
      at: now - 5 * MINUTE,
      text: "The review is saved: one high finding and one medium finding.",
    }),
  ],
);

addThread(
  {
    ...summary("thr_verifier", "Verifier: Fix Safari export button", "Idle", 4, {}),
    kind: "reviewer",
    branch: null,
  },
  [
    // The runs of `devRuns`, each with its task and what the verifier said.
    ...(
      [
        ["91c0de7a0b3e", 180, "### 4 passed\n\nThe first version exports each list."],
        ["c03fa1190b3e", 45, "### 1 of 2 failed\n\nIn Safari the file is empty."],
        ["e8812bd40b3e", 25, "I start the app again."],
      ] as const
    ).flatMap(([commit, minutes, says], index) => [
      Entry.cases.User.make({
        id: `vf0${index}`,
        at: now - minutes * MINUTE,
        relayed: "review",
        text: `Check the change "Fix Safari export button" of the thread thr_safari in kcc989/farstep.\n\nThe commit ${commit} is checked out in /workspace/farstep.`,
      }),
      Entry.cases.Assistant.make({
        id: `vf0${index}s`,
        at: now - (minutes - 2) * MINUTE,
        text: says,
      }),
    ]),
    Entry.cases.User.make({
      id: "vf1",
      at: now - 9 * MINUTE,
      relayed: "review",
      text: [
        'Check that the change "Fix Safari export button" of the thread thr_safari in kcc989/farstep works.',
        "The commit 4f9c2d17a0b3 is checked out in /workspace/farstep.",
        "What the author was asked to do:\n<task>\nThe export button does nothing in Safari.\n</task>",
      ].join("\n\n"),
    }),
    Entry.cases.ToolCall.make({
      id: "vf2",
      at: now - 8 * MINUTE,
      callId: "vfc1",
      name: "bash",
      input: '{"command":"bun scripts/dev-api.ts"}',
    }),
    Entry.cases.ToolResult.make({
      id: "vf3",
      at: now - 8 * MINUTE,
      callId: "vfc1",
      output: "Listening on http://localhost:1338",
      isError: false,
    }),
    Entry.cases.Assistant.make({
      id: "vf4",
      at: now - 5 * MINUTE,
      text: "### Passed\n\nI started the app and exported two lists. Both files open.",
    }),
  ],
);

const devReview = (threadId: string, over: Partial<Review>): Review => ({
  id: `${threadId}:code-review`,
  agentId: "code-review",
  agentName: "Code review",
  threadId: ThreadId.make(threadId),
  reviewerId: ThreadId.make("thr_reviewer"),
  repository: "kcc989/farstep",
  head: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
  state: "done",
  summary: "I checked the retry rules and their callers.",
  problem: null,
  findings: [],
  rounds: 1,
  startedAt: now - 9 * MINUTE,
  endedAt: now - 5 * MINUTE,
  ...over,
});

saveArtifact(
  "explain-safari-export",
  "How the export retries in Safari",
  '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><meta name="explains" content="kcc989/farstep@a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c"><link rel="stylesheet" href="farstep.css"></head><body><main><h1>How the export retries in Safari</h1><p>An export that Safari stops now starts again by itself, up to three times.</p><h2>What is different</h2><p>Before, a stopped download left the button waiting. Now the button works again.</p><p class="muted">An agent wrote the text. The code is from commit a7d3e9f.</p></main></body></html>',
  "thr_safari",
  now - 6 * MINUTE,
);

/** The page is about an older commit than the change's newest one. */
const devExplanations: ReadonlyArray<Explanation> = [
  {
    threadId: ThreadId.make("thr_safari"),
    repository: "kcc989/farstep",
    guideId: ThreadId.make("thr_safari"),
    head: "a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
    state: "done",
    problem: null,
    page: {
      artifactId: ArtifactId.make("explain-safari-export"),
      version: 1,
      head: "a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
    },
    startedAt: now - 9 * MINUTE,
  },
];

/** Runs before the one on show: two of the change now, and one of the change before it. */
const devRuns = (found: string): NonNullable<Review["runs"]> => [
  {
    change: "https://github.com/kcc989/farstep/pull/9",
    head: "91c0de7a0b3e5d6c7f8091a2b3c4d5e6f7081920",
    label: "4 passed",
    result: "passed",
    startedAt: now - 180 * MINUTE,
    endedAt: now - 173 * MINUTE,
  },
  {
    change: "https://github.com/kcc989/farstep/pull/12",
    head: "c03fa1190b3e5d6c7f8091a2b3c4d5e6f7081920",
    label: found,
    result: "failed",
    startedAt: now - 45 * MINUTE,
    endedAt: now - 38.2 * MINUTE,
    containerUsd: 0.034,
  },
  {
    change: "https://github.com/kcc989/farstep/pull/12",
    head: "e8812bd40b3e5d6c7f8091a2b3c4d5e6f7081920",
    label: "Stopped for newer work",
    result: "partial",
    startedAt: now - 25 * MINUTE,
    endedAt: now - 22.6 * MINUTE,
  },
];

let devReviews: ReadonlyArray<Review> = [
  devReview("thr_safari", {
    findings: [
      {
        id: "f1",
        severity: "high",
        title: "A Retry-After date makes the wait NaN, so it is dropped",
        explanation:
          "A provider can send Retry-After as a date. Number() gives NaN for it, the function returns null, and the call is tried again at once against a limit that still holds. Parse the date and wait for the time that is left.",
        path: "packages/server/src/lib/Retry.ts",
        side: "new",
        line: 24,
        code: "",
        status: "open",
        note: null,
      },
      {
        id: "f2",
        severity: "medium",
        title: "The jitter can make the first wait longer than the limit",
        explanation:
          "With a factor of up to 1.2, a wait that is already at the limit goes over it. Cap the wait after the jitter.",
        path: "packages/server/src/lib/Retry.ts",
        side: "new",
        line: 16,
        code: "",
        status: "open",
        note: null,
      },
      {
        id: "f3",
        severity: "high",
        title: "A 429 was not tried again",
        explanation: "Only errors of 500 and up were tried again.",
        path: "packages/server/src/lib/Retry.ts",
        side: "new",
        line: 20,
        code: "",
        status: "fixed",
        note: "retryable() now takes a 429.",
      },
    ],
  }),
  devReview("thr_safari", {
    id: "thr_safari:verify",
    agentId: VERIFIER.id,
    agentName: VERIFIER.name,
    reviewerId: ThreadId.make("thr_verifier"),
    change: "https://github.com/kcc989/farstep/pull/12",
    runs: devRuns("1 of 2 failed"),
    containerUsd: 0.021,
    summary: "I started the app and exported two lists. Both files open.",
    proofHead: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
    proof: [
      {
        id: "export/export-a-list",
        title: "Export a list as a file",
        text: "Open a list and press Export. A CSV file downloads, with one line for each row.",
        source: "project",
        result: "passed",
        notes:
          "I opened Books and pressed Export. The file has a header and 12 lines, as the list.",
        output: "$ wc -l books.csv\n13 books.csv",
        shots: [SHARED_SHOT],
      },
      {
        id: "own-1",
        title: "Export in Safari",
        text: "With the user agent of Safari, press Export. The file downloads and the button works again.",
        source: "task",
        result: "passed",
        notes: "I set the user agent of Safari 19. The file came after one press.",
        output: "content-disposition: attachment; filename=books.csv",
        shots: [],
      },
    ],
  }),
  ...(devHolds
    ? [
        devReview("thr_safari", {
          id: "thr_safari:phone",
          agentId: agentOfFile("kcc989/farstep", ".farstep/agents/phone.md", "").id,
          agentName: "Phone check",
          kind: "verify",
          reviewerId: ThreadId.make("thr_verifier"),
          change: "https://github.com/kcc989/farstep/pull/12",
          summary: "I opened the list on a phone. The export starts, but its message has no room.",
          proofHead: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
          proof: [
            {
              id: "own-1",
              title: "Export on a phone",
              text: "Open a list on a phone and press Export. The message can be read.",
              source: "task",
              result: "failed",
              notes: "The message is wider than the screen, so its end is cut off.",
              output: "",
              shots: [],
            },
          ],
        }),
      ]
    : []),
  devReview("thr_csv", {
    repository: "field-notes",
    id: "thr_csv:verify",
    agentId: VERIFIER.id,
    agentName: VERIFIER.name,
    reviewerId: ThreadId.make("thr_csv_verify"),
    head: "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
    summary: "The import works for a normal file and loses a row for one kind of file.",
    proofHead: "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
    proof: [
      {
        id: "import/quoted",
        title: "Import a title with a comma",
        text: 'Choose a file with the title "Milk, eggs" in quotes. The list shows the whole title.',
        source: "change",
        result: "failed",
        notes:
          'I imported a file with one line: "Milk, eggs",buy today. Expected the title Milk, eggs. The list shows the title "Milk and the text eggs", buy today.',
        output:
          '$ bun src/main.ts\n"Milk  | eggs", buy today\n1 notes\n{"notes":1,"state":"done","at":"b7d3e9f","first":{"title":"Milk","text":"eggs"},"file":"/workspace/field-notes/fixtures/import/quoted-title-with-a-comma.csv","skipped":0}',
        shots: [],
      },
      {
        id: "own-1",
        title: "Import from a shared drive",
        text: "Pick a file from the connected drive. Its notes are in the list.",
        source: "task",
        result: "blocked",
        notes: "The drive needs a sign-in, and this workspace has no key for it.",
        output: "",
        shots: [],
      },
      {
        id: "import/import-a-file",
        title: "Import a file",
        text: "Choose a CSV file with 3 notes. All 3 are in the list, in the order of the file.",
        source: "project",
        result: "passed",
        notes: "I put 3 notes in notes.csv and started the app. It shows 3 notes, in order.",
        output: "$ bun src/main.ts\n3 notes",
        shots: [],
      },
    ],
  }),
  devReview("thr_csv", {
    repository: "field-notes",
    reviewerId: ThreadId.make("thr_csv_review"),
    summary: "The import keeps every row, and the tests cover empty lines.",
  }),
  devReview("thr_csv", {
    repository: "field-notes",
    id: "thr_csv:slop",
    agentId: "slop",
    agentName: "Slop",
    reviewerId: ThreadId.make("thr_csv_slop"),
    state: "running",
    rounds: 0,
    startedAt: Date.now(),
    endedAt: null,
  }),
  // One reviewer for each repository that the thread changed.
  devReview("thr_two", {
    reviewerId: ThreadId.make("thr_two_service"),
    summary: "The old endpoint still answers, so older apps go on.",
  }),
  devReview("thr_two", {
    id: "thr_two:code-review:field-notes",
    reviewerId: ThreadId.make("thr_two_app"),
    repository: "field-notes",
    head: "a7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
    summary: "The app uses the new endpoint everywhere.",
  }),
  // The verifier chose a smaller check than the app.
  devReview("thr_two", {
    id: "thr_two:verify",
    agentId: VERIFIER.id,
    agentName: VERIFIER.name,
    reviewerId: ThreadId.make("thr_two_verify"),
    noApp: "change",
    summary:
      "Both names of the endpoint give the same notes.\n\nThe app did not run: The change is one route with no screen, so I started the service and called both addresses.\n\n3 of 3 acceptance checks were not played in this run.",
    proofHead: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
    proof: [
      {
        id: "own-1",
        title: "Call the endpoint by both names",
        text: "Ask for the notes at the old and the new address. Both give the same list.",
        source: "task",
        result: "passed",
        notes: "I called both addresses with 3 notes saved. The two answers are the same.",
        output: "$ diff old.json new.json && echo same\nsame",
        shots: [],
      },
    ],
  }),
];

for (const review of devReviews) {
  const title = threads.get(review.threadId)?.summary.title ?? "";
  const { agentName, reviewerId } = review;

  if (!threads.has(reviewerId))
    addThread({ ...summary(reviewerId, `${agentName}: ${title}`, "Idle", 5), kind: "reviewer" }, [
      Entry.cases.User.make({
        id: `${reviewerId}-task`,
        at: review.startedAt,
        relayed: "review",
        text: `Check the change "${title}" in ${review.repository}.\n\nThe whole change is in /workspace/farstep-review/change.diff.`,
      }),
      Entry.cases.Assistant.make({
        id: `${reviewerId}-says`,
        at: review.startedAt,
        text: review.state === "running" ? "I read the change now." : review.summary,
      }),
    ]);
}

/** Give the sample agent a message, or let it wait for the running turn. */
const sendMessage = (
  {
    threadId,
    text,
    requestId,
    attachments,
    replyTo,
    aside,
  }: Omit<WaitingMessage, "attachments" | "author" | "replyTo"> & {
    readonly threadId: ThreadId;
    readonly attachments?: ReadonlyArray<Attachment> | undefined;
    readonly replyTo?: string | undefined;
    readonly aside?: AsideTurn | undefined;
  },
  headers: Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const thread = yield* threadOf(threadId);

    if (!takesMessages(thread.summary.kind))
      return yield* new Invalid({ message: "This thread is read only." });

    const { sharing } = yield* projectOf(thread.summary.projectId);
    const by = me(callerId(headers));
    const answered = thread.entries.find((entry) => entry.id === replyTo);

    const base = {
      requestId,
      text,
      attachments: attachments ?? [],
      ...Replies.kept(
        aside === undefined ? answered && Replies.of(answered) : Replies.ofAside(aside),
      ),
    };

    const message: WaitingMessage =
      sharing === undefined ? base : { ...base, author: { userId: by.id, name: by.name } };

    if (answering.has(threadId) || thread.summary.state === "Working")
      yield* setWaiting(threadId, [...waitingOf(threadId), message]);
    else yield* take(threadId, message);
  });

const queueMerge = (threadId: ThreadId, on: boolean, note = "Waits for its place") =>
  Effect.gen(function* () {
    const known = yield* threadOf(threadId);
    const { summary: thread } = known;

    if (on) known.summary = asRead(thread, Date.now());

    const all = mergesOf(thread.projectId);
    const repository = thread.change?.repository ?? "kcc989/farstep";
    const others = all.queue.filter((item) => item.threadId !== threadId);

    return keepMerges(thread.projectId, {
      ...all,
      held: all.held.filter((item) => item.threadId !== threadId),
      queue: on
        ? [
            ...others,
            {
              id: `${threadId}:${repository}`,
              threadId,
              title: thread.title,
              repository,
              state: "waiting",
              note,
              allowed: MergeAllowed.cases.Person.make({ by: null }),
              at: Date.now(),
            },
          ]
        : others,
    });
  });

/** `FARSTEP_DEV_SLOW_NEW`: how many milliseconds a new project or chat takes. */
const SLOW_NEW_PROJECT = Number(process.env["FARSTEP_DEV_SLOW_NEW"] ?? 0);

const bindingHandlers = BindingApi.toLayer({
  ListDeploymentSecrets: ({ projectId: key }) =>
    Effect.sync(() => devDeploymentSecrets.get(key) ?? []),
  SaveDeploymentSecret: ({ projectId: key, repository, worker, name }) =>
    Effect.sync(() => changeDeploymentSecret(key, { repository, worker, name }, false)),
  DeleteDeploymentSecret: ({ projectId: key, repository, worker, name }) =>
    Effect.sync(() => changeDeploymentSecret(key, { repository, worker, name }, true)),
});

const workflowHandlers = WorkflowApi.toLayer({
  ListWorkflows: ({ projectId: key }) =>
    Effect.succeed(
      key === projectId ? { saved: savedWorkflows, runs: workflowRuns } : { saved: [], runs: [] },
    ),
  RunWorkflow: ({ start }) =>
    Effect.gen(function* () {
      const before = workflowRuns.find((run) =>
        WorkflowStart.guards.Saved(start) ? run.name === start.name : run.id === start.runId,
      );

      const name = WorkflowStart.guards.Saved(start) ? start.name : (before?.name ?? "");

      if (workflowRuns.filter(({ state }) => state === "running").length >= 3)
        return yield* new Invalid({
          message: "3 workflows of this project run now, which is the limit.",
        });

      const run: WorkflowRun = {
        id: id("wfr"),
        name,
        description:
          savedWorkflows.find((item) => item.name === name)?.description ??
          before?.description ??
          "",
        state: "running",
        phases: before?.phases ?? [],
        phase: before?.phases[0] ?? null,
        log: [],
        agents: [],
        args: WorkflowStart.guards.Saved(start) ? start.args : (before?.args ?? ""),
        startedAt: Date.now(),
        endedAt: null,
        result: "",
        by: null,
        saved: savedWorkflows.some((item) => item.name === name),
      };

      workflowRuns.unshift(run);

      return run;
    }),
  StopWorkflow: ({ runId }) =>
    setRun(runId, { state: "stopped", endedAt: Date.now(), result: "The owner stopped it." }),
  SaveWorkflow: ({ runId }) =>
    Effect.gen(function* () {
      const run = workflowRuns.find((item) => item.id === runId);

      if (run === undefined) return;

      savedWorkflows.push({ name: run.name, description: run.description });
      yield* setRun(runId, { saved: true });
    }),
  DeleteWorkflow: ({ name }) =>
    Effect.sync(() => {
      const index = savedWorkflows.findIndex((item) => item.name === name);

      if (index !== -1) savedWorkflows.splice(index, 1);
    }),
});

const mainHandlers = MainApi.toLayer({
  ListProjects: (_, { headers }) =>
    Effect.sync(() =>
      projects.flatMap((project) =>
        seenBy(project, callerId(headers))
          ? [
              {
                ...withConnections(project),
                ...activityOf(
                  [...threads.values()].flatMap((thread) =>
                    thread.summary.projectId === project.id ? [thread.summary] : [],
                  ),
                ),
              },
            ]
          : [],
      ),
    ),
  CreateProject: ({ id: chosen, name, instructions, repositories, kind }) =>
    Effect.sync(() => {
      const known = projects.find((item) => item.id === chosen);

      if (known !== undefined) return known;

      const project: Project = {
        id: chosen ?? ProjectId.make(id("proj")),
        name,
        instructions,
        repositories,
        environmentId: null,
        model: null,
        orchestratorId: ThreadId.make(id("thr")),
        mcp: [],
        createdAt: Date.now(),
        kind: kind ?? "project",
      };

      projects.push(project);
      addThread(
        {
          ...summary(
            project.orchestratorId,
            kind === "conversation" ? name : "Project chat",
            "Idle",
            0,
          ),
          projectId: project.id,
          kind: "orchestrator",
          branch: null,
        },
        [],
      );

      return project;
    }).pipe(Effect.delay(SLOW_NEW_PROJECT)),
  GetProject: ({ projectId: key }, { headers }) =>
    Effect.flatMap(projectOf(key), (project) =>
      seenBy(project, callerId(headers)) ? Effect.succeed(project) : missing("project", key),
    ),
  ShareProject: ({ projectId: key, access, members: added, keepConnections }, { headers }) =>
    Effect.gen(function* () {
      const project = yield* projectOf(key);
      const by = callerId(headers);
      const settings = { ...modelSettings, defaults: defaultsOf([]) };
      const model = teamModel(project.model, teamCredentials, settings);

      if (model === null)
        return yield* new Invalid({
          message:
            "A shared project runs on the organization's keys, and there is none yet. An admin adds one in Settings > Team.",
        });

      return yield* patchProject(key, {
        model,
        orchestratorModel: teamModel(modelOf(project, "orchestrator"), teamCredentials, settings),
        gateway: {
          servers: keepConnections
            ? project.mcp.map((item) => ({ connectionId: item.id, tools: null, userId: by }))
            : [],
        },
        sharing: { access, members: [...new Set([by, ...added])], sharedBy: by, replies: "auto" },
      });
    }),
  SetProjectSharing: ({ projectId: key, access, members: listed, replies }) =>
    Effect.gen(function* () {
      const { sharing } = yield* projectOf(key);

      if (sharing === undefined)
        return yield* new Invalid({ message: "This project is not shared." });

      return yield* patchProject(key, {
        sharing: {
          ...sharing,
          access: access ?? sharing.access,
          members: [...new Set([sharing.sharedBy, ...(listed ?? sharing.members)])],
          replies: replies ?? sharing.replies,
        },
      });
    }),
  DeleteProject: ({ projectId: key }) =>
    Effect.sync(() => {
      const at = projects.findIndex((project) => project.id === key);

      if (at !== -1) projects.splice(at, 1);

      for (const [threadId, thread] of threads)
        if (thread.summary.projectId === key) threads.delete(threadId);
    }),
  UpdateProject: ({ projectId: key, ...patch }) =>
    patchProject(
      key,
      Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)),
    ),
  ListThreads: ({ projectId: key, known }) =>
    Effect.sync(() => {
      const all = [...threads.values()].flatMap((thread) =>
        thread.summary.projectId === key ? [thread.summary] : [],
      );

      if (known === undefined) return all;

      const mark = Bun.hash(JSON.stringify(all)).toString(16);

      return { mark, threads: mark === known ? null : all };
    }),
  ListAllThreads: (_, { headers }) =>
    Effect.sync(() => {
      const open = new Set(
        projects.flatMap((project) =>
          seenBy(project, callerId(headers)) && project.kind !== "conversation" ? [project.id] : [],
        ),
      );

      return [...threads.values()].flatMap(({ summary: item }) => {
        if (item.kind !== "worker" || !open.has(item.projectId)) return [];

        const checks = storedCommits(item).map(({ repository, sha }) => devChecks(repository, sha));
        const { queue, records } = mergesOf(item.projectId);

        return withMerged([item], records).map((thread) => ({
          ...thread,
          status: threadStatus(thread, checks, devReviews, queue, Date.now()),
        }));
      });
    }),
  GetInbox: (_, { headers }) =>
    Effect.sync(() => {
      const seen = projects.filter((project) => seenBy(project, callerId(headers)));

      const sources = seen.map((project): Inbox.Source => {
        const own = [...threads.values()].flatMap(({ summary: item }) =>
          item.projectId === project.id ? [item] : [],
        );

        return {
          projectId: project.id,
          name: project.name,
          threads: own,
          merges: mergesOf(project.id),
          edits: agentEditsOf(project.id).map(({ edit }) => edit),
          reviews: devReviews,
          checks: own.flatMap((item) =>
            changesOf(item).flatMap(({ head, repository, url }) =>
              url === null && head !== undefined ? [devChecks(repository, head)] : [],
            ),
          ),
        };
      });

      const busy = sources.filter((source) => source.threads.some(Inbox.isWorking));

      const items = Inbox.itemsOf(
        sources,
        new Map([["/settings#credential-cred_codex", "ChatGPT"]]),
        [...inboxLater.values()],
        Date.now(),
      );

      ({ seen: inboxSeen, ended: inboxEnded } = Inbox.follow(
        inboxSeen,
        inboxEnded,
        items,
        Date.now(),
      ));

      return {
        items,
        unread: Inbox.unreadOf(sources, items),
        working: busy.flatMap((source) => source.threads.filter(Inbox.isWorking)).length,
        workingProjects: busy.length,
        did: [...inboxDeeds.values()].map(({ at, kind }) => ({ at, kind })),
      };
    }),
  ReadAllThreads: (_, { headers }) =>
    Effect.gen(function* () {
      const open = new Set(
        projects.flatMap((project) => (seenBy(project, callerId(headers)) ? [project.id] : [])),
      );

      for (const thread of threads.values()) {
        if (thread.summary.unread === undefined || !open.has(thread.summary.projectId)) continue;

        thread.summary = asRead(thread.summary, Date.now());
        yield* publish(
          thread.summary.id,
          ThreadEvent.cases.Summary.make({ thread: thread.summary }),
        );
      }
    }),
  SetInboxLater: ({ dismiss, id: item, version, later }) =>
    Effect.sync(() => {
      if (later) inboxLater.set(item, Inbox.laterFrom(item, version, Date.now(), dismiss));
      else inboxLater.delete(item);
    }),
  ListInboxHistory: (_, { headers }) =>
    Effect.sync(() => ({
      items: Inbox.historyOf(
        inboxEnded,
        new Map([
          ["general", []],
          ...projects.flatMap((project) =>
            seenBy(project, callerId(headers))
              ? [
                  [
                    String(project.id),
                    [...threads.values()].flatMap(({ summary: item }) =>
                      item.projectId === project.id ? [item] : [],
                    ),
                  ] as const,
                ]
              : [],
          ),
        ]),
      ),
    })),
  WatchThread: ({ beats, part, threadId }, { headers }) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(threadId);
      const { entries } = thread;
      // Some samples have words for ids, and such a thread has no parts.
      const numbered = entries.every((entry) => Number(entry.id) > 0);
      const upTo = (last: number) => entries.filter((entry) => Number(entry.id) <= last);

      const startOf = (near: ReadonlyArray<Entry>, above?: number) =>
        near[partStart(near, above)]?.id ?? entries[0]?.id ?? "1";

      const partFrom = (from: string, above: ReadonlyArray<Entry> = []) => ({
        from,
        older: entries.some((entry) => Number(entry.id) < Number(from)),
        above,
      });

      if (part?.before !== undefined) {
        const end = Number(part.before) - 1;

        const page = partFrom(
          part.from === undefined ? startOf(upTo(end), 40) : startOf(upTo(Number(part.from))),
        );

        return Stream.fromIterable<ThreadEvent>([
          ThreadEvent.cases.Beat.make({ replay: "started", part: page }),
          ...upTo(end)
            .filter((entry) => Number(entry.id) >= Number(page.from))
            .map((entry) => ThreadEvent.cases.Appended.make({ entry })),
          ThreadEvent.cases.Beat.make({ replay: "ended" }),
        ]);
      }

      const readTo = readTos.get(`${callerId(headers)} ${threadId}`);

      const shown =
        part === undefined || thread.summary.kind === "reviewer" || !numbered
          ? null
          : partFrom(
              part.from ?? startOf(readTo === undefined ? entries : upTo(Number(readTo))),
              entries.filter(Entry.guards.User).slice(0, 1),
            );

      const beat: ThreadEvent = ThreadEvent.cases.Beat.make({});

      const events = Stream.fromPubSub(hub).pipe(
        Stream.filter((item) => item.threadId === threadId),
        Stream.map((item) => item.event),
      );

      const live =
        beats === true
          ? Stream.merge(
              events,
              Stream.fromSchedule(Schedule.spaced(BEAT_EVERY_MS)).pipe(Stream.map(() => beat)),
            )
          : events;

      const replay: Array<ThreadEvent> = [
        ...(beats === true
          ? [
              ThreadEvent.cases.Beat.make({
                replay: "started",
                ...(shown !== null && {
                  part: { ...shown, ...(readTo !== undefined && { readTo }) },
                }),
              }),
            ]
          : []),
        ThreadEvent.cases.Summary.make({ thread: thread.summary }),
        ...entries
          .filter((entry) => shown === null || Number(entry.id) >= Number(shown.from))
          .map((entry): ThreadEvent => ThreadEvent.cases.Appended.make({ entry })),
        ...(beats === true ? [ThreadEvent.cases.Beat.make({ replay: "ended" })] : []),
      ];

      return Stream.concat(Stream.fromIterable(replay), live);
    }).pipe(Stream.unwrap),
  // A real clip is not heard here: the pause stands for the model, the text for what was said.
  TranscribeSpeech: () =>
    Effect.sleep("600 millis").pipe(
      Effect.as({ text: "Find out why the lamp log stops on the ninth of March." }),
    ),
  SendMessage: (payload, { headers }) => sendMessage(payload, headers),
  SendMcpAppMessage: ({ threadId, text, requestId }, { headers }) =>
    sendMessage(
      { threadId, text: mcpAppMessage("linear", text), requestId, attachments: [] },
      headers,
    ),
  StopThread: ({ threadId }) =>
    Effect.suspend(() => {
      devReviews = devReviews.map((review) =>
        review.reviewerId === threadId && review.state === "running"
          ? { ...review, state: "failed" as const, problem: "Stopped.", endedAt: Date.now() }
          : review,
      );

      return interrupt(threadId);
    }),
  // The dev server has no workspaces to start.
  WarmThread: ({ read, readTo, threadId }, { headers }) =>
    Effect.gen(function* () {
      const thread = threads.get(threadId);

      if (readTo !== undefined) {
        const key = `${callerId(headers)} ${threadId}`;

        if (Number(readTo) > Number(readTos.get(key) ?? 0)) readTos.set(key, readTo);
      }

      if (
        thread === undefined ||
        read === undefined ||
        asRead(thread.summary, read) === thread.summary
      )
        return;

      thread.summary = asRead(thread.summary, read);
      yield* publish(threadId, ThreadEvent.cases.Summary.make({ thread: thread.summary }));
    }),
  SendNow: ({ threadId, requestId }) =>
    Effect.gen(function* () {
      const waiting = waitingOf(threadId);

      yield* setWaiting(threadId, [
        ...waiting.filter((item) => item.requestId === requestId),
        ...waiting.filter((item) => item.requestId !== requestId),
      ]);
      yield* interrupt(threadId);
    }),
  RemoveWaiting: ({ threadId, requestId }) =>
    Effect.gen(function* () {
      const waiting = waitingOf(threadId);
      const rest = waiting.filter((item) => item.requestId !== requestId);

      yield* setWaiting(threadId, rest);

      return { removed: rest.length < waiting.length };
    }),
  React: ({ threadId, entryId, emoji, on }, { headers }) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(threadId);
      const { sharing } = yield* projectOf(thread.summary.projectId);
      const by = me(callerId(headers));
      const index = thread.entries.findIndex((entry) => entry.id === entryId);
      const entry = thread.entries[index];

      if (entry === undefined || Reactions.textOf(entry) === null)
        return yield* new Invalid({ message: "This message is not there." });

      const base = { emoji, by: "person" as const };
      const known = "reactions" in entry ? (entry.reactions ?? []) : [];

      const reactions = Reactions.changed(
        known,
        sharing === undefined ? base : { ...base, author: { userId: by.id, name: by.name } },
        on,
      );

      const next = Schema.decodeUnknownSync(Entry)({ ...entry, reactions });

      thread.entries[index] = next;
      yield* publish(threadId, ThreadEvent.cases.Appended.make({ entry: next }));
    }),
  ResolveThread: ({ keep, resolved, threadId }) =>
    Effect.gen(function* () {
      if (keep !== true || resolved)
        return yield* setState(threadId, resolved ? "Resolved" : "Idle");

      const chosen = (yield* threadOf(threadId)).summary;

      const all = [...threads.values()].map((item) => item.summary);

      for (const one of attemptsWith(chosen, all)) {
        const thread = yield* threadOf(one.id);
        const isKept = one.id === threadId;

        if (one.attempt === undefined) continue;

        thread.summary = withChanges(
          {
            ...one,
            title: isKept ? taskTitle(one) : one.title,
            attempt: { ...one.attempt, kept: isKept },
          },
          changesOf(one).map((change) => (isKept ? change : { ...change, state: "closed" })),
        );
        yield* setState(one.id, isKept ? one.state : "Resolved");
      }
    }),
  RenameThread: ({ threadId, title }) => relabel(threadId, { title: title.trim() }),
  StarThread: ({ threadId, starred }) => relabel(threadId, { starred }),
  RemindThread: ({ threadId, at }) =>
    Effect.sync(() => {
      const thread = threads.get(threadId);

      if (thread === undefined) return;

      const { reminder: _before, ...rest } = thread.summary;

      thread.summary = at === null ? rest : { ...rest, reminder: { at, due: false } };
    }),
  HideAttachments: ({ threadId, hidden }) =>
    Effect.sync(() => {
      const thread = threads.get(threadId);

      if (thread !== undefined) thread.summary = { ...thread.summary, attachmentsHidden: hidden };
    }),
  DeleteThread: ({ threadId }) =>
    Effect.sync(() => {
      threads.delete(threadId);
      shares.delete(threadId);
    }),
  LandThread: ({ threadId, force }) =>
    Effect.gen(function* () {
      yield* queueMerge(threadId, true, force === true ? "Merges it now" : undefined);

      if (threadId === MERGE_CARD.threadId) yield* answerMergeCard("once");

      yield* Effect.forkDetach(
        Effect.gen(function* () {
          yield* Effect.sleep("5 seconds");
          yield* setState(threadId, "Landing");
          yield* Effect.sleep("3 seconds");
          yield* queueMerge(threadId, false);
          yield* setState(threadId, "Resolved");
        }),
      );
    }),
  GetMerges: ({ projectId: key }) => Effect.sync(() => mergesOf(key)),
  SaveMergeRule: ({ projectId: key, repository, rule }) =>
    Effect.sync(() => {
      const all = mergesOf(key);
      const { [repository ?? ""]: _old, ...others } = all.rules.repositories;

      return keepMerges(key, {
        ...all,
        rules:
          repository === null
            ? { ...all.rules, project: rule ?? all.rules.project }
            : {
                ...all.rules,
                repositories: rule === null ? others : { ...others, [repository]: rule },
              },
      });
    }),
  GrantMerges: ({ projectId: key, until, allPaths }) =>
    Effect.sync(() =>
      keepMerges(key, {
        ...mergesOf(key),
        grant: until === null ? null : { until, allPaths, by: null, at: Date.now() },
      }),
    ),
  QueueMerge: ({ afterReviews, threadId, on }) =>
    Effect.gen(function* () {
      const next = yield* queueMerge(
        threadId,
        on,
        afterReviews === true ? "Merges when its review passes" : undefined,
      );

      if (on && threadId === MERGE_CARD.threadId) yield* answerMergeCard("once");

      const approved = threads.get(threadId)?.summary;

      if (on)
        acted({
          id: `thread:${threadId}`,
          how: "You chose to merge it.",
          approved: approved === undefined ? [] : Inbox.approvedOf(approved),
        });

      return next;
    }),

  AnswerBrokenMerge: ({ projectId: key, recordId, answer }) =>
    Effect.sync(() => {
      const all = mergesOf(key);

      return keepMerges(key, {
        ...all,
        records: all.records.map((record) =>
          record.id !== recordId
            ? record
            : answer === "dismiss"
              ? { ...record, dismissed: true }
              : { ...record, revertThreadId: ThreadId.make("thr_safari") },
        ),
      });
    }),
  CreateCodeRepo: ({ projectId: key, name, fresh }) =>
    Effect.gen(function* () {
      const project = yield* projectOf(key);

      const taken = projects.some(
        (item) => item.id !== key && item.repositories.some((repo) => repo.slug === name),
      );

      if (fresh === true && taken)
        return yield* new Invalid({
          message: `Farstep already stores code named ${name}. Choose another name for this code.`,
        });

      return yield* patchProject(key, {
        repositories: [
          ...project.repositories.filter((repo) => repo.slug !== name),
          { slug: name, defaultBranch: "main", host: "farstep" },
        ],
      });
    }),
  GetCodeRepoAccess: ({ name, write }) =>
    Effect.succeed({
      remote: `https://0123456789abcdef.artifacts.cloudflare.net/git/farstep-code/${name}.git`,
      token: `art_v2_x_${"0f".repeat(20)}?expires=${Math.floor(Date.now() / 1000) + 3600}`,
      expiresAt: Date.now() + 3_600_000,
      scope: write ? ("write" as const) : ("read" as const),
    }),
  GetChangeDiff: ({ threadId }) =>
    Effect.map(threadOf(threadId), (thread) => ({
      patch: thread.summary.change === undefined ? "" : SAMPLE_PATCH,
      truncated: false,
    })),
  GetChecks: ({ repository, sha }) => Effect.succeed(devChecks(repository, sha)),
  ListChecks: ({ commits }) =>
    Effect.succeed(commits.map((commit) => devChecks(commit.repository, commit.sha))),
  GetPreview: ({ threadId }) =>
    Effect.succeed(
      threadId === "thr_csv" || threadId === "thr_safari"
        ? {
            // One preview runs the newest commit of its change, and one is out of date.
            state: threadId === "thr_csv" ? ("ready" as const) : ("building" as const),
            sha: "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c",
            head:
              threadId === "thr_csv"
                ? "b7d3e9f1a5c2046b8d7e3f9a1b5c2d4e6f8a0b1c"
                : "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
            addresses: ["https://fsp-3f9a1c7b20de-field-notes.example.workers.dev"],
            left: [],
            note: null,
          }
        : null,
    ),
  ListPreviewKeys: () => Effect.sync(() => devPreviewKeys),
  SavePreviewKey: ({ name, kind, value, limitUsd }) =>
    Effect.suspend(() => {
      const problem = PreviewKeys.problemOf({ name, kind, value, limitUsd });

      if (problem !== null) return Effect.fail(new Invalid({ message: problem }));

      devPreviewKeys = [
        ...devPreviewKeys.filter((key) => key.name !== name),
        { name, kind, limitUsd, updatedAt: Date.now() },
      ];

      return Effect.succeed(devPreviewKeys);
    }),
  DeletePreviewKey: ({ name }) =>
    Effect.sync(() => (devPreviewKeys = devPreviewKeys.filter((key) => key.name !== name))),
  ListActions: (payload) =>
    Effect.map(projectOf(payload.projectId), (project): ReadonlyArray<Action> =>
      payload.repository === "field-notes"
        ? [CHECKS_ACTION, DEPLOY_ACTION, { name: "seed", on: [] }]
        : project.deploys === true
          ? [CHECKS_ACTION, DEPLOY_ACTION]
          : [CHECKS_ACTION],
    ),
  ListDeployPlans: (payload) =>
    Effect.map(projectOf(payload.projectId), (project) =>
      project.repositories.map(({ slug }) => ({
        repository: slug,
        how: devNewDeploys && slug === "field-notes" ? ("none" as const) : ("wrangler" as const),
        helperId: devDeployHelpers.get(slug) ?? null,
      })),
    ),
  StartDeployHelp: ({ repository }) =>
    Effect.sync(() => {
      const known = devDeployHelpers.get(repository);

      if (known !== undefined) return { threadId: known };

      const failed = repository !== "field-notes";
      const started = summary(id("thr"), helpTitle(repository, failed), "Working", 0);

      addThread({ ...started, updatedAt: Date.now() }, [
        Entry.cases.User.make({ id: id("e"), at: Date.now(), text: helpTask(repository, null) }),
      ]);

      devDeployHelpers.set(repository, started.id);

      return { threadId: started.id };
    }),
  ListPipelines: ({ repository }) => Effect.succeed(devPipelines(repository)),
  GetPipeline: ({ repository, pipelineId }) => {
    const found = devPipelines(repository).find((item) => item.id === pipelineId);

    return found === undefined
      ? Effect.fail(new NotFound({ what: "pipeline", id: pipelineId }))
      : Effect.succeed(found);
  },
  GetPipelineLog: ({ repository, pipelineId, step }) => {
    const item = devPipelines(repository).find((one) => one.id === pipelineId)?.steps[step];

    return Effect.succeed({
      text:
        item === undefined || item.startedAt === null
          ? ""
          : item.state === "failure"
            ? `$ ${item.command}\n\n src/cart.test.ts > total > adds tax\nAssertionError: expected 10.7 to be 10.71\n\n Test Files  1 failed | 11 passed (12)\n      Tests  1 failed | 86 passed (87)\nerror: script "test" exited with code 1\n`
            : item.kind === "deploy"
              ? `$ ${item.command}\nTotal Upload: 182.44 KiB / gzip: 41.07 KiB\nUploaded field-notes (3.21 sec)\nDeployed field-notes triggers (0.48 sec)\n  https://field-notes.example.workers.dev\n`
              : `$ ${item.command}\nFound 0 warnings and 0 errors.\nFinished in 412ms on 96 files.\n`,
      truncated: false,
    });
  },
  StartPipeline: ({ repository, branch, action }) => {
    const at = Date.now();

    const pipeline: Pipeline = {
      id: `${at.toString(36).padStart(9, "0")}-manual0`,
      repository,
      sha: "",
      branch: branch ?? "main",
      trigger: "manual",
      ...(action === undefined ? undefined : { action }),
      state: "queued",
      steps: [],
      note: null,
      createdAt: at,
      startedAt: null,
      endedAt: null,
    };

    devStarted.set(repository, [pipeline, ...(devStarted.get(repository) ?? [])]);

    return Effect.succeed(pipeline);
  },
  CancelPipeline: ({ repository, pipelineId }) =>
    Effect.sync(() => {
      devStarted.set(
        repository,
        (devStarted.get(repository) ?? []).map((item) =>
          item.id === pipelineId
            ? { ...item, state: "cancelled" as const, note: "Cancelled.", endedAt: Date.now() }
            : item,
        ),
      );
    }),
  KillContainer: ({ threadId }) => Effect.asVoid(threadOf(threadId)),
  // A real browser server on this machine (packages/server/workspace/browser/browserd.mjs).
  GetBrowser: ({ at }) =>
    Effect.gen(function* () {
      const state = yield* devBrowserState();

      if (at === undefined) return state;

      if (SAMPLE_BROWSER)
        return { ...state, element: { ...SAMPLE_ELEMENT, id: at.keep ? "sample1" : "" } };

      const element = yield* Effect.promise(async () => {
        const response = await fetch(`${DEV_BROWSER}/element`, {
          method: "POST",
          body: JSON.stringify(at),
        }).catch(() => null);

        // SAFETY: the local browser server answers /element with a BrowserElement or null.
        return response === null || !response.ok
          ? null
          : ((await response.json()) as BrowserElement | null);
      });

      return { ...state, element };
    }),
  StartBrowser: () =>
    Effect.promise(() => fetch(`${DEV_BROWSER}/start`, { method: "POST" }).catch(() => null)).pipe(
      Effect.andThen(devBrowserState()),
    ),
  GetBrowserFrame: ({ after }) =>
    Effect.promise(async (): Promise<BrowserFrame | null> => {
      if (SAMPLE_BROWSER)
        return {
          seq: 1,
          jpeg: Buffer.from(
            await Bun.file(
              `${import.meta.dir}/../native/mac/assets/dmg/background.png`,
            ).arrayBuffer(),
          ).toString("base64"),
          ...SAMPLE_PAGE,
          controller: "agent",
        };

      const response = await fetch(`${DEV_BROWSER}/frame?after=${after}`).catch(() => null);

      if (response === null || response.status !== 200) return null;

      return {
        seq: Number(response.headers.get("x-seq") ?? 0),
        jpeg: Buffer.from(await response.arrayBuffer()).toString("base64"),
        url: decodeURIComponent(response.headers.get("x-url") ?? ""),
        title: decodeURIComponent(response.headers.get("x-title") ?? ""),
        controller: response.headers.get("x-controller") === "human" ? "human" : "agent",
      };
    }),
  SetBrowserController: ({ controller }) =>
    Effect.promise(() =>
      fetch(`${DEV_BROWSER}/control`, {
        method: "POST",
        body: JSON.stringify({ controller }),
      }).catch(() => null),
    ).pipe(Effect.andThen(devBrowserState())),
  SendBrowserInput: ({ input }) =>
    Effect.promise(async () => {
      const { _tag, ...fields } = input;

      await fetch(`${DEV_BROWSER}/input`, {
        method: "POST",
        body: JSON.stringify({ kind: _tag, ...fields }),
      }).catch(() => null);
    }),
  ResumeThread: ({ threadId }) =>
    threadOf(threadId).pipe(
      Effect.andThen(setState(threadId, "Working")),
      Effect.map(() =>
        acted({ id: `thread:${threadId}`, how: "You told the agent to try again." }),
      ),
    ),
  ProbeContainer: () =>
    Effect.succeed({
      threadId: ThreadId.make("thr_probe"),
      coldStartMs: 0,
      restartMs: 0,
      canaryFound: [],
      listedStatus: 200,
      unlistedStatus: 403,
      unlistedDeniedByProxy: true,
      streamLagMs: [0, 1000, 2000, 3000, 4000],
    }),
  ProbeWork: () =>
    Effect.succeed({
      threadId: ThreadId.make("thr_probe"),
      change: null,
      files: [],
      defaultBranchOpen: false,
      readyMs: 0,
      followMs: 0,
    }),
  ListPullRequestChecks: ({ threadId }) =>
    Effect.map(threadOf(threadId), (thread) =>
      thread.summary.prUrl === null ? [] : DEV_PULL_CHECKS,
    ),
  AskAside: ({ question }) =>
    Effect.succeed({
      answer: `You asked: *${question}*\n\nThe export writes the file with \`Blob\` and a link. Safari stops the download when the link is not on the page, so the change adds it in \`packages/web/src/components/Export.ts\`. This is a sample: no model reads the chat here.`,
      looked: [
        "Read the changes of this thread",
        "Searched for createObjectURL",
        "Read packages/web/src/components/Export.ts",
      ],
    }).pipe(Effect.delay("900 millis")),
  SuggestNext: () => Effect.succeed("Write the ending too").pipe(Effect.delay("600 millis")),
  ListRepoFiles: () =>
    Effect.succeed([
      "README.md",
      "package.json",
      "packages/web/src/App.ts",
      "packages/web/src/components/Export.ts",
      "packages/web/src/components/Sidebar.ts",
      "packages/server/src/Thread.ts",
    ]),
  GetThreadDiff: ({ about, change, threadId, scope }) =>
    Effect.map(threadOf(threadId), (thread) =>
      thread.summary.branch === null
        ? { diff: null, problem: "This thread has no branch yet." }
        : change !== undefined
          ? {
              diff: {
                repository: "kcc989/farstep",
                base: "main",
                head: "farstep/fix-safari-export",
                headSha: "91c0de7a0b3e5d6c7f8091a2b3c4d5e6f7081920",
                files: SAMPLE_DIFF.slice(1),
                truncated: false,
                url: `${change}/files`,
              },
              problem: null,
            }
          : {
              diff: {
                repository: "kcc989/farstep",
                base: "main",
                head: thread.summary.branch,
                headSha: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
                files: scope === "turn" ? SAMPLE_DIFF.slice(0, 1) : SAMPLE_DIFF,
                truncated: false,
                url: thread.summary.prUrl === null ? null : `${thread.summary.prUrl}/files`,
              },
              problem: null,
              ...(about === true ? { about: devAbout(threadId) } : undefined),
            },
    ),
  SendReview: ({ threadId, comments, note, page }) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(threadId);

      const text =
        page !== undefined
          ? browserMessage(page)
          : reviewMessage(
              comments,
              note,
              thread.summary.branch === null
                ? null
                : {
                    head: thread.summary.branch,
                    headSha: "4f9c2d17a0b3e5d6c7f8091a2b3c4d5e6f708192",
                  },
            );

      yield* append(
        threadId,
        Entry.cases.User.make({
          id: id("e"),
          at: Date.now(),
          text,
          attachments: [],
          ...Sent.kept(page === undefined ? sentFromReview(comments, note) : sentFromApp(page)),
        }),
      );
      yield* Effect.forkDetach(reply(threadId, text));
    }),
  ShareThread: ({ threadId }) =>
    Effect.map(threadOf(threadId), (thread) => {
      const share: ThreadShare = {
        token:
          shares.get(threadId)?.token ?? crypto.randomUUID().replaceAll("-", "").padEnd(36, "0"),
        projectId: thread.summary.projectId,
        threadId: thread.summary.id,
        title: thread.summary.title,
        upTo: thread.entries.length,
        sharedAt: Date.now(),
      };

      shares.set(threadId, share);

      return share;
    }),
  GetThreadShare: ({ threadId }) =>
    Effect.map(threadOf(threadId), () => shares.get(threadId) ?? null),
  UnshareThread: ({ threadId }) =>
    Effect.map(threadOf(threadId), () => {
      shares.delete(threadId);
    }),
  ForkThread: ({ attempts, threadId, upTo }) =>
    Effect.gen(function* () {
      const source = yield* threadOf(threadId);

      if (attempts !== undefined) {
        const { report: _said, changes: _made, change: _one, ...task } = source.summary;
        const group = id("att");

        for (let number = 1; number <= attempts; number += 1) {
          const attempt = { group, number };
          const title = attemptTitle(task.title, attempt);

          if (number === 1) {
            source.summary = { ...source.summary, attempt, title };
            yield* setState(threadId, source.summary.state);
          } else
            addThread(
              {
                ...task,
                id: ThreadId.make(id("thr")),
                title,
                attempt,
                state: "Working",
                prUrl: null,
                report: null,
                updatedAt: Date.now(),
              },
              source.entries.slice(0, 1),
            );
        }

        return { projectId: source.summary.projectId, threadId };
      }

      const end = upTo === null ? -1 : source.entries.findIndex((entry) => entry.id === upTo);
      const fork = ThreadId.make(id("thr"));

      threads.set(fork, {
        summary: {
          ...source.summary,
          id: fork,
          title: `${source.summary.title} (fork)`,
          state: "Idle",
          prUrl: null,
          report: null,
          updatedAt: Date.now(),
        },
        entries: end === -1 ? [...source.entries] : source.entries.slice(0, end + 1),
      });

      return { projectId: source.summary.projectId, threadId: fork };
    }),
  RewindThread: ({ threadId, entryId, files: back }) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(threadId);
      const index = thread.entries.findIndex((entry) => entry.id === entryId);
      const target = thread.entries[index];

      if (target === undefined || !Entry.guards.User(target))
        return yield* new Invalid({ message: "You can rewind only to one of your messages." });

      thread.entries = thread.entries.slice(0, index);
      yield* publish(threadId, ThreadEvent.cases.Rewound.make({ from: entryId }));
      yield* append(
        threadId,
        Entry.cases.Notice.make({
          id: id("e"),
          at: Date.now(),
          text:
            back === true
              ? "Rewound to an earlier message. The files went back too. The later work stays in the branch's history."
              : "Rewound to an earlier message. Files and branches did not change.",
        }),
      );
      yield* setState(threadId, "Idle");

      return { text: target.text };
    }),
  GetControls: ({ projectId: key, threadId }) => Effect.succeed(controlsView(key, threadId)),
  SetControls: ({ scope, projectId: key, threadId, patch }) =>
    Effect.sync(() => {
      const layers = { general: "general", project: key, chat: `chat:${threadId}` };
      const layer = layers[scope];

      if (layer !== null)
        controlLayers.set(layer, patchControls(controlLayers.get(layer) ?? {}, patch));

      // As in Project.ts: one effort for both, which the project keeps.
      const { effort } = patch;
      const at = projects.findIndex((item) => item.id === key);
      const project = projects[at];

      if (scope === "project" && effort !== undefined && project !== undefined)
        projects[at] = { ...project, orchestratorEffort: effort, threadEffort: effort };

      return controlsView(key, threadId);
    }),
  AnswerApproval: ({ threadId, approvalId, decision, reason }) =>
    Effect.gen(function* () {
      acted(Inbox.approvalAct(threadId, approvalId, decision));

      if (approvalId === MERGE_CARD.approvalId) return yield* answerMergeCard(decision, reason);

      const asked = threads
        .get(threadId)
        ?.entries.find((entry) => Entry.guards.Approval(entry) && entry.approvalId === approvalId);

      const card = asked !== undefined && Entry.guards.Approval(asked) ? asked.card : undefined;

      yield* append(
        threadId,
        Entry.cases.ApprovalDone.make({
          id: id("e"),
          at: Date.now(),
          approvalId,
          decision,
          said: reason?.trim() || (card?.[decision]?.label ?? decision),
        }),
      );

      yield* setState(threadId, "Working");
    }),
  ListReviews: ({ threadId }) =>
    Effect.sync(() => {
      const read = devReviews.find((review) => review.reviewerId === threadId)?.threadId;

      return devReviews.filter(
        (review) => threadId === null || review.threadId === (read ?? threadId),
      );
    }),
  StartReview: ({ threadId, agentId }) =>
    Effect.gen(function* () {
      const reviewers = new Set<ThreadId>();

      devReviews = devReviews.map((review) => {
        if (review.threadId !== threadId || (agentId ?? review.agentId) !== review.agentId)
          return review;

        reviewers.add(review.reviewerId);

        return { ...review, state: "running" as const, startedAt: Date.now(), endedAt: null };
      });

      for (const reviewer of reviewers) yield* setState(reviewer, "Working");
    }),
  SetFinding: ({ reviewId, findingId, status }) =>
    Effect.suspend(() => {
      devReviews = devReviews.map((review) =>
        review.id === reviewId
          ? {
              ...review,
              findings: review.findings.map((item) =>
                item.id === findingId ? { ...item, status, note: null } : item,
              ),
            }
          : review,
      );

      const found = devReviews.find((review) => review.id === reviewId);

      return found === undefined
        ? Effect.fail(new NotFound({ what: "review", id: reviewId }))
        : Effect.succeed(found);
    }),
  ListReviewAgents: () => Effect.succeed(devReviewAgents),
  ListRunNotes: () => Effect.sync(() => devRunNotes),
  SaveRunNotes: ({ repository, text }) =>
    Effect.sync(() => {
      devRunNotes = devRunNotes.map((item) =>
        item.repository === repository
          ? { repository, text, byOwner: text !== "", updatedAt: Date.now() }
          : item,
      );

      return devRunNotes;
    }),
  SaveReviewAgent: ({ agent }) =>
    Effect.sync(() => {
      devReviewAgents = devReviewAgents.some((item) => item.id === agent.id)
        ? devReviewAgents.map((item) => (item.id === agent.id ? agent : item))
        : [...devReviewAgents, agent];

      return devReviewAgents;
    }),
  DeleteReviewAgent: ({ agentId }) =>
    Effect.sync(() => {
      devReviewAgents = devReviewAgents.filter((item) => item.id !== agentId);

      return devReviewAgents;
    }),
  ListExplanations: ({ threadId }) =>
    Effect.succeed(
      devExplanations.filter((item) => threadId === null || item.threadId === threadId),
    ),
  ExplainChange: () => Effect.void,
  GetExplainSettings: () => Effect.succeed(DEFAULT_EXPLAIN),
  SaveExplainSettings: () => Effect.succeed(DEFAULT_EXPLAIN),
  SetAutoFix: ({ threadId, on }) =>
    Effect.gen(function* () {
      const thread = yield* threadOf(threadId);

      thread.summary = { ...thread.summary, autoFix: on };
      yield* publish(threadId, ThreadEvent.cases.Summary.make({ thread: thread.summary }));

      return thread.summary;
    }),
  ConnectFolder: ({ folder, threadId }) => showFolder(threadId, folder),
  StartFolderThread: ({ folder }) => startFolderThread(folder),
  DisconnectFolder: ({ threadId }) => Effect.asVoid(showFolder(threadId, null)),
  ListFolders: () =>
    Effect.sync(() =>
      [...threads].flatMap(([key, { summary: thread }]) =>
        thread.folder === undefined
          ? []
          : [{ threadId: ThreadId.make(key), folderId: thread.folder.id, waiting: false }],
      ),
    ),
  TakeFolderCall: () => Effect.succeed({ call: null, working: false }),
  AnswerFolderCall: () => Effect.void,
  SetThreadModel: ({ threadId, model }) =>
    Effect.map(threadOf(threadId), (thread) => {
      thread.summary = { ...thread.summary, model };
    }),
  ListArtifacts: ({ projectId: key }) =>
    Effect.succeed([...artifactSummaries.values()].filter((item) => item.projectId === key)),
  GetArtifact: ({ artifactId, version }) =>
    Effect.gen(function* () {
      const head = artifactSummaries.get(artifactId);
      const list = artifactVersions.get(artifactId) ?? [];
      const current = list.find((item) => item.version === (version ?? head?.version));

      if (head === undefined || current === undefined)
        return yield* new NotFound({ what: "artifact", id: artifactId });

      return {
        summary: head,
        current,
        versions: list.map((item) => item.version),
        tools: head.tools.map(({ server, tool }) => ({
          server,
          tool,
          state: "ready" as const,
          allowed: artifactGrants.has(`${artifactId}:${server}/${tool}`),
        })),
      };
    }),
  ArtifactData: ({ projectId: project, artifactId, request }) =>
    Effect.sync(() => {
      const data = artifactData.get(artifactId) ?? new Map();

      artifactData.set(artifactId, data);

      if (request.op === "set") data.set(request.key, { json: request.json, at: Date.now() });

      if (request.op === "delete") data.delete(request.key);

      if (request.op === "get")
        return { ok: true as const, json: data.get(request.key)?.json ?? "null" };

      if (request.op === "project")
        return { ok: true as const, json: JSON.stringify(devPageProject(project)) };

      if (request.op !== "list") return { ok: true as const, json: "null" };

      const items = [...data]
        .filter(([key]) => key.startsWith(request.prefix) && key > request.after)
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, { json, at }]) => ({ key, value: JSON.parse(json), at }));

      return { ok: true as const, json: JSON.stringify({ items, next: null }) };
    }),
  SaveDocument: ({ artifactId, markdown, base }) =>
    Effect.gen(function* () {
      const head = artifactSummaries.get(artifactId);

      if (head === undefined) return yield* new NotFound({ what: "document", id: artifactId });

      if (head.version !== base) return { saved: false, summary: head };

      saveDocument(artifactId, head.title, markdown, head.threadId, Date.now(), {});

      return { saved: true, summary: artifactSummaries.get(artifactId) ?? head };
    }),
  ListDocumentComments: ({ artifactId }) =>
    Effect.sync(() => documentComments.get(artifactId) ?? []),
  ChangeDocumentComment: ({ artifactId, change }) =>
    Effect.gen(function* () {
      const changed = Documents.changeComments(
        documentComments.get(artifactId) ?? [],
        change,
        Documents.stamp(Date.now(), undefined),
      );

      if ("error" in changed) return yield* new Invalid({ message: changed.error });

      documentComments.set(artifactId, changed.comments);

      return changed.comments;
    }),
  SendDocumentComments: ({ artifactId, requestId }) =>
    Effect.gen(function* () {
      const all = documentComments.get(artifactId) ?? [];
      const waiting = waitingComments(all);
      const sent = Documents.markSent(all, waiting);
      const document = artifactSummaries.get(artifactId);

      if (document !== undefined)
        yield* take(document.threadId, {
          requestId,
          text: commentsMessage(
            { ...document, markdown: artifactVersions.get(artifactId)?.at(-1)?.markdown ?? "" },
            waiting,
          ),
          attachments: [],
          ...Sent.kept(sentFromDocument(document, waiting)),
        });

      documentComments.set(artifactId, sent);

      return sent;
    }),
  CallArtifactTool: ({ artifactId, server, tool, grant }) =>
    Effect.sync(() => {
      const name = `${artifactId}:${server}/${tool}`;

      if (grant === "always") artifactGrants.add(name);

      return grant === "none" && !artifactGrants.has(name)
        ? { status: "ask" as const, resultJson: "", message: "The owner has not allowed this." }
        : {
            status: "done" as const,
            resultJson: JSON.stringify({
              content: [
                {
                  type: "text",
                  text: JSON.stringify([
                    { id: "FAR-41", title: "Fix login on Firefox", state: "Urgent" },
                    { id: "FAR-38", title: "Export drops the last row", state: "In review" },
                    { id: "FAR-22", title: "Rename Idle to Paused", state: "Backlog" },
                  ]),
                },
              ],
            }),
            message: "",
          };
    }),
  ForgetArtifactTool: ({ artifactId, server, tool }) =>
    Effect.sync(() => {
      artifactGrants.delete(`${artifactId}:${server}/${tool}`);
    }),
  GetScreen: ({ projectId: key, screenId }) => {
    const screen = devScreen(screenId);

    return screen === undefined
      ? missing("screen", screenId)
      : Effect.sync(() => ({
          html: screen.html,
          sources: Screens.sourcesOf(screen),
          files: [...filesOf(key).values()].flatMap(({ file }) =>
            Screens.mayRead(screen, file.path, false) ? [file] : [],
          ),
        }));
  },
  DeleteArtifact: ({ projectId: key, artifactId }) =>
    Effect.gen(function* () {
      const project = yield* projectOf(key);

      artifactSummaries.delete(artifactId);
      artifactVersions.delete(artifactId);
      documentComments.delete(artifactId);
      yield* patchProject(key, { tabs: withTab(project.tabs ?? [], artifactId, null) });
    }),
  SetArtifactTab: ({ projectId: key, artifactId, tab }) =>
    Effect.gen(function* () {
      const project = yield* projectOf(key);
      const why = tab === null ? null : tabRefusal(project.tabs ?? [], artifactId);

      if (why !== null) return yield* new Invalid({ message: why });

      return yield* patchProject(key, {
        tabs: withTab(
          project.tabs ?? [],
          artifactId,
          tab === null ? null : { ...tab, name: tabNameOf(tab.name) },
        ),
      });
    }),
  ListMemory: ({ projectId: key }) => Effect.succeed(memory.get(key ?? GENERAL) ?? []),
  WriteMemory: ({ projectId: scope, file }) =>
    Effect.sync(() => setMemory(scope ?? GENERAL, file.path, file.content, "Owner")),
  DeleteMemory: ({ projectId: scope, path }) =>
    Effect.sync(() => setMemory(scope ?? GENERAL, path, null, "Owner")),
  MemoryHistory: ({ projectId: scope, path }) =>
    Effect.sync(() =>
      (memoryHistory.get(scope ?? GENERAL) ?? [])
        .filter((item) => path === null || item.path === path)
        .map(({ commit, at, author, message }) => ({ commit, at, author, message })),
    ),
  GetMemoryLearning: ({ projectId: scope }) =>
    Effect.sync(() => !memoryLearningOff.has(scope ?? GENERAL)),
  SetMemoryLearning: ({ projectId: scope, on }) =>
    Effect.sync(() => {
      if (on) memoryLearningOff.delete(scope ?? GENERAL);
      else memoryLearningOff.add(scope ?? GENERAL);
    }),
  ReadMemoryVersion: ({ projectId: scope, commit }) =>
    Effect.sync(
      () =>
        (memoryHistory.get(scope ?? GENERAL) ?? []).find((item) => item.commit === commit)
          ?.content ?? null,
    ),
  ListPendingMemory: () => Effect.sync(() => [...pendingMemory]),
  GetPreferences: () => Effect.sync(() => preferences),
  ListPlanUsage: () =>
    Effect.sync(() => {
      const at = Date.now();
      const hour = 3_600_000;

      return [
        {
          credentialId: "cred_claude",
          provider: "claude-subscription" as const,
          label: "Claude",
          plan: null,
          windows: [
            { label: "5-hour", usedPercent: 38, resetsAt: at + 2.4 * hour },
            { label: "Weekly", usedPercent: 71, resetsAt: at + 52 * hour },
          ],
          balance: null,
          checkedAt: at - 12 * 60_000,
          note: "From the last Claude turn.",
        },
        {
          credentialId: "cred_codex",
          provider: "codex-subscription" as const,
          label: "ChatGPT",
          plan: "plus",
          windows: [
            { label: "5-hour", usedPercent: 12, resetsAt: at + 4.1 * hour },
            { label: "Weekly", usedPercent: 94, resetsAt: at + 30 * hour },
          ],
          balance: null,
          credits: 35_533,
          checkedAt: at,
          note: null,
        },
        {
          credentialId: "cred_agy",
          provider: "antigravity-subscription" as const,
          label: "Antigravity",
          plan: null,
          windows: [
            { label: "Gemini, 5-hour", usedPercent: 20, resetsAt: at + 3 * hour },
            { label: "Claude and GPT, 5-hour", usedPercent: 55, resetsAt: at + 3 * hour },
            { label: "Claude and GPT, Weekly", usedPercent: 0, resetsAt: at + 160 * hour },
          ],
          balance: null,
          checkedAt: at - 4 * 60_000,
          note: null,
        },
        {
          credentialId: "cred_or",
          provider: "openrouter-key" as const,
          label: "OpenRouter",
          plan: null,
          windows: [],
          balance: { remainingUsd: 12.4, limitUsd: 20 },
          checkedAt: at,
          note: null,
        },
      ];
    }),

  GetModelSettings: () => Effect.sync(() => ({ ...modelSettings, defaults: defaultsOf([]) })),
  ListModelEfforts: () =>
    Effect.sync(() =>
      allLevels([], (provider) =>
        knownModels({ ...modelSettings, defaults: defaultsOf([]) }, provider),
      ),
    ),
  // The real sources answer, so a sample card changes to today's facts.
  RefreshCard: ({ tool, input, date }) =>
    refresh(tool, input, date).pipe(
      Effect.map((output) => ({ output, at: Date.now() })),
      Effect.mapError((error) => new Invalid({ message: error.message })),
    ),
  ListProviderModels: ({ provider }) =>
    Effect.sync(() =>
      provider === "antigravity-subscription"
        ? {
            models: catalog(provider),
            source: "catalog" as const,
            note: "this provider has no model list",
            checkedAt: Date.now() - 3_600_000,
          }
        : {
            models: catalog(provider),
            source: "provider" as const,
            note: null,
            checkedAt: Date.now(),
          },
    ),
  SaveModelSettings: ({ settings }) =>
    Effect.sync(() => {
      modelSettings = settings;
    }),
  ListRuns: ({ projectId: only, threadId, before, limit }) =>
    Effect.sync(() =>
      sampleRuns
        .filter(
          (run) =>
            (only === undefined || run.projectId === only) &&
            (threadId === undefined || run.threadId === threadId) &&
            (before === undefined || run.endedAt < before),
        )
        .slice(0, limit ?? 50),
    ),
  InspectThread: ({ threadId }) =>
    Effect.gen(function* () {
      return inspectionOf((yield* threadOf(threadId)).summary);
    }),
  ListThreadSpend: () =>
    Effect.sync(() =>
      threads
        .values()
        .map((thread) => thread.summary)
        .filter((thread) => thread.spend !== undefined)
        .toArray()
        .toSorted((a, b) => (b.spend?.costUsd ?? 0) - (a.spend?.costUsd ?? 0)),
    ),
  ListUsage: () =>
    Effect.sync(() =>
      Array.from({ length: 14 }, (_, index) => {
        const day = new Date(Date.now() - index * 86_400_000).toISOString().slice(0, 10);

        return [
          {
            projectId,
            day,
            model: "claude-opus-5-5",
            inputTokens: 40_000 + index * 9000,
            outputTokens: 12_000 + index * 2000,
            cacheReadTokens: 300_000,
            cacheWriteTokens: 20_000,
            costUsd: 1.2 + index * 0.3,
            calls: 6 + index,
          },
          {
            projectId,
            day,
            model: "openai/gpt-5.5",
            inputTokens: 9000,
            outputTokens: 3000,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.08,
            calls: 2,
          },
        ];
      }).flat(),
    ),
  SavePreferences: ({ preferences: next }) =>
    Effect.sync(() => {
      preferences = { ...preferences, ...next };
    }),
  NoteTimeZone: () => Effect.void,
  ResolvePendingMemory: ({ id: changeId, approve }) =>
    Effect.sync(() => {
      const index = pendingMemory.findIndex((item) => item.id === changeId);
      const [change] = index === -1 ? [] : pendingMemory.splice(index, 1);

      if (change !== undefined && approve)
        setMemory(
          GENERAL,
          change.path,
          change.content,
          `${change.threadTitle} (approved by owner)`,
        );
    }),
  ListFiles: ({ projectId: key }) =>
    Effect.sync(() => {
      const all = [...filesOf(key).values()].map((item) => item.file);

      return {
        files: all.toSorted((a, b) => b.updatedAt - a.updatedAt),
        usedBytes: all.reduce((sum, file) => sum + file.size, 0),
        quotaBytes: STORAGE_QUOTA_BYTES,
      };
    }),
  ListCustomizations: ({ projectId: key }) =>
    Effect.sync(() => {
      const all = [...filesOf(key).values()].filter((item) => kindOf(item.file.path) !== null);
      const settings = all.find((item) => kindOf(item.file.path) === "settings");

      return {
        items: all.flatMap((item) => {
          const kind = kindOf(item.file.path);

          return kind === null || kind === "settings"
            ? []
            : [parseCustomization(kind, item.file.path, new TextDecoder().decode(item.bytes))];
        }),
        settings:
          settings === undefined
            ? EMPTY_SETTINGS
            : parseSettings(new TextDecoder().decode(settings.bytes)),
        version: String(all.length),
      };
    }),
  ListAgentEdits: ({ projectId: key }) =>
    Effect.sync(() => agentEditsOf(key).map(({ edit }) => edit)),
  DecideAgentEdit: ({ projectId: key, editId, action }) =>
    Effect.gen(function* () {
      const found = agentEditsOf(key).find(({ edit }) => edit.id === editId);

      if (found === undefined) return yield* missing("change", editId);

      const { before, after } = found;
      const { target } = found.edit;

      if (action !== "dismiss") {
        const text = action === "undo" ? before : after;

        if (target === INSTRUCTIONS_TARGET) yield* patchProject(key, { instructions: text ?? "" });
        else if (target === BUTTONS_TARGET) yield* patchProject(key, { buttons: buttonsIn(text) });
        else if (text === null) filesOf(key).delete(target);
        else putFile(key, target, new TextEncoder().encode(text), "text/markdown");
      }

      found.edit = titled({
        ...found.edit,
        state: EDIT_STATE[action],
      });

      if (action !== "undo") acted(Inbox.editAct(editId, action));

      return found.edit;
    }),
  WriteTextFile: ({ projectId: key, path, content }) =>
    Effect.sync(() => {
      putFile(key, path, new TextEncoder().encode(content), "text/markdown");
    }),
  PinFile: ({ projectId: key, path, pinned }) =>
    Effect.sync(() => {
      const item = filesOf(key).get(path);

      if (item !== undefined) item.file = { ...item.file, pinned };
    }),
  DeleteFile: ({ projectId: key, path }) =>
    Effect.sync(() => {
      const store = filesOf(key);

      for (const item of store.keys())
        if (item === path || item.startsWith(`${path}/`)) store.delete(item);
    }),
  ListAutomations: () =>
    Effect.sync(() => ({
      automations,
      events: EVENT_KINDS,
      ideas: Routines.IDEAS,
      servers: connections.flatMap((item) =>
        item.status === "active" ? [{ connectionId: item.id, name: item.name }] : [],
      ),
    })),
  // The sample project is a web app with tests and docs, and no CI file.
  ListRoutines: () =>
    Effect.sync(() =>
      Routines.offered(["code", "tests", "web", "docs", "dependencies"], automations),
    ),
  SaveAutomation: ({ automationId, draft, routine }) =>
    Effect.gen(function* () {
      const problem = automationProblem(draft, Date.now());

      if (problem !== null) return yield* new Invalid({ message: problem });

      const existing = automationId === null ? null : yield* automationOf(automationId);

      return replaceAutomation({
        ...madeBefore,
        id:
          routine === undefined ? AutomationId.make(id("auto")) : Routines.automationIdOf(routine),
        enabled: true,
        by: "person",
        createdAt: Date.now(),
        runs: 0,
        lastRunAt: null,
        ...existing,
        ...draft,
      });
    }),
  SetAutomationEnabled: ({ automationId, enabled }) =>
    Effect.map(automationOf(automationId), (item) => replaceAutomation({ ...item, enabled })),
  DeleteAutomation: ({ automationId }) =>
    Effect.sync(() => {
      const index = automations.findIndex((item) => item.id === automationId);

      if (index !== -1) automations.splice(index, 1);
    }),
  RunAutomation: ({ automationId }) =>
    Effect.map(automationOf(automationId), (item) => {
      const at = Date.now();

      automationRuns.unshift({
        id: id("run"),
        automationId,
        at,
        cause: "Run by hand",
        outcome: "started",
        reason: null,
        threadId: ThreadId.make("thr_retry"),
      });

      return replaceAutomation({ ...item, runs: item.runs + 1, lastRunAt: at });
    }),
  ListAutomationRuns: ({ automationId }) =>
    Effect.sync(() => automationRuns.filter((item) => item.automationId === automationId)),
  ListProjectEvents: () => Effect.succeed(projectEvents),
  GetErrorAddress: ({ projectId: key, reset }) =>
    Effect.succeed({
      url: `https://api.example.com/hooks/${key}/${(reset ? "b" : "a").repeat(64)}`,
      feedbackUrl: `https://api.example.com/feedback/${key}/${"a".repeat(32)}`,
    }),
  // For clients from before automations; no client in this repository calls them.
  ListScheduledTasks: () => Effect.succeed([]),
  SaveScheduledTask: () => new Invalid({ message: "Use automations." }),
  PauseScheduledTask: () => new Invalid({ message: "Use automations." }),
  DeleteScheduledTask: () => Effect.void,
  RunScheduledTask: () => new Invalid({ message: "Use automations." }),
  ListIssues: () => Effect.sync(() => sortIssues(issues)),
  SaveIssue: ({ issueId, title, body }) =>
    Effect.gen(function* () {
      const problem = issueProblem(title, body);

      if (problem !== null) return yield* new Invalid({ message: problem });

      if (issueId !== null)
        return replaceIssue({
          ...(yield* issueOf(issueId)),
          title: title.trim(),
          body: body.trim(),
          updatedAt: Date.now(),
        });

      return replaceIssue({
        id: IssueId.make(id("iss")),
        number: Math.max(0, ...issues.map((item) => item.number)) + 1,
        title: title.trim(),
        body: body.trim(),
        state: "open",
        threadId: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    }),
  SetIssueState: ({ issueId, state }) =>
    Effect.map(issueOf(issueId), (issue) =>
      replaceIssue({ ...issue, state, updatedAt: Date.now() }),
    ),
  DeleteIssue: ({ issueId }) =>
    Effect.sync(() => {
      const index = issues.findIndex((item) => item.id === issueId);

      if (index !== -1) issues.splice(index, 1);
    }),
  StartIssue: ({ issueId }) =>
    Effect.map(issueOf(issueId), (issue) => {
      const started = summary(id("thr"), `#${issue.number} ${issue.title}`, "Working", 0);

      addThread({ ...started, updatedAt: Date.now() }, [
        Entry.cases.User.make({ id: id("e"), at: Date.now(), text: issueTask(issue) }),
      ]);

      return replaceIssue({ ...issue, threadId: started.id, updatedAt: Date.now() });
    }),
  // `FARSTEP_DEV_AUTO_NOTICE=show` shows the notice about Auto in the project chat.
  GetAutoNotice: () => Effect.sync(() => autoNotice),
  AnswerAutoNotice: () =>
    Effect.sync(() => {
      autoNotice = NO_NOTICE;

      return autoNotice;
    }),
  // `FARSTEP_DEV_PRINCIPLES=offer` shows the card in the project chat.
  GetPrinciples: (payload) =>
    Effect.sync(() =>
      payload.files === true
        ? { ...principles, offer: false, present: ["PRODUCT.md", "DESIGN.md"] as const }
        : principles,
    ),
  AnswerPrinciples: ({ answer }) =>
    Effect.sync(() => {
      principles = {
        offer: false,
        threadId: answer === "draft" ? ThreadId.make("thr_retry") : null,
      };

      return principles;
    }),
  GetGoal: () => Effect.succeed(null),
  ListCredentials: (_, { headers }) =>
    Effect.succeed(callerId(headers) === "u1" ? credentials : []),
  ListTeamCredentials: () => Effect.succeed(teamCredentials),
  StartAuth: ({ provider, label, method, credentialId, team }) => {
    const saved = team === true ? teamCredentials : credentials;
    // A sign-in on a credential the owner has keeps its id. As on the real server, the id
    // also names the sign-in, so a sign-in cut off can start again on it.
    const key = credentialId ?? CredentialId.make(id("cred"));

    const done = AuthStep.cases.Done.make({
      credential: {
        id: key,
        provider,
        label,
        status: "active" as const,
        expiresAt: null,
        createdAt: Date.now(),
      },
    });

    const ask = AuthStep.cases.NeedInput.make({
      sessionId: AuthSessionId.make(key),
      prompt: KEY_PROMPTS[provider] ?? "Paste the code",
      secret: provider.endsWith("-key") || method === "token",
    });

    // Claude and Antigravity in the browser: a page to open, then the code it shows, as on the
    // real server. ChatGPT: a device code, done after 3 seconds. The rest: one input.
    const handedIn = provider.endsWith("-key") || method === "token";
    const pasted = provider === "claude-subscription" || provider === "antigravity-subscription";

    const first: ReadonlyArray<AuthStep> = handedIn
      ? [ask]
      : pasted
        ? [AuthStep.cases.OpenUrl.make({ url: "https://example.com/sign-in" }), ask]
        : [AuthStep.cases.ShowCode.make({ url: "https://example.com/device", code: "WXYZ-1234" })];

    const last: Effect.Effect<AuthStep> =
      handedIn || pasted
        ? Effect.as(Queue.take(authInputs), done)
        : Effect.as(Effect.sleep("3 seconds"), done);

    const steps = Stream.fromIterable(first).pipe(Stream.concat(Stream.fromEffect(last)));

    return Stream.unwrap(Effect.as(Queue.clear(authInputs), steps)).pipe(
      Stream.tap((step) =>
        Effect.sync(() => {
          if (!AuthStep.guards.Done(step)) return;

          const index = saved.findIndex((item) => item.id === step.credential.id);

          if (index >= 0) saved.splice(index, 1, step.credential);
          else saved.push(step.credential);
        }),
      ),
    );
  },
  WarmSignIn: ({ credentialId }) => Effect.succeed(credentialId ?? CredentialId.make(id("cred"))),
  AuthInput: ({ text }) => Effect.asVoid(Queue.offer(authInputs, text)),
  DeleteCredential: ({ credentialId, team }) =>
    Effect.sync(() => {
      const saved = team === true ? teamCredentials : credentials;
      const index = saved.findIndex((item) => item.id === credentialId);

      if (index >= 0) saved.splice(index, 1);
    }),
  ListEnvironments: () => Effect.succeed(environments),
  SaveEnvironment: ({
    id: key,
    secretValues: _values,
    projectId: _project,
    size,
    webPages,
    ...rest
  }) =>
    Effect.gen(function* () {
      const problems = parseEnv(rest.envVars).errors;

      if (problems.length > 0) return yield* new Invalid({ message: problems.join(" ") });

      const before = environments.find((item) => item.id === key)?.allowedHosts ?? [];
      const wrongHost = hostProblem(rest.allowedHosts.filter((host) => !before.includes(host)));

      if (wrongHost !== null) return yield* new Invalid({ message: wrongHost });

      const environment: Environment = {
        id: key ?? EnvironmentId.make(id("env")),
        image: "farstep/workspace",
        size: size ?? "standard-1",
        webPages: webPages ?? true,
        ...rest,
      };

      const index = environments.findIndex((item) => item.id === environment.id);

      if (index >= 0) environments.splice(index, 1, environment);
      else environments.push(environment);

      return environment;
    }),
  CheckSecrets: ({ secrets }) =>
    Effect.succeed(secrets.map(secretProblem).find((problem) => problem !== null) ?? null),
  GiveSecret: ({ inputId, secret, threadId }) =>
    Effect.gen(function* () {
      const [environment] = environments;

      if (environment !== undefined)
        environments.splice(0, 1, {
          ...environment,
          secrets: [...environment.secrets.filter((item) => item.name !== secret.name), secret],
        });

      yield* append(
        threadId,
        Entry.cases.McpInputDone.make({ id: id("e"), at: Date.now(), inputId, action: "accept" }),
      );
      yield* setState(threadId, "Working");
    }),
  GetSetupCache: () =>
    Effect.succeed({ builtAt: Date.now() - 3 * 60 * MINUTE, bytes: 184_000_000 }),
  ClearSetupCache: () => Effect.void,
  ListMcpConnections: () => Effect.sync(() => connections),
  AddMcpConnection: ({ name, url, token, client }) =>
    Effect.sync(() => {
      connections = [
        ...connections.filter((item) => item.name !== name),
        token === "" && client?.signIn !== "app"
          ? { id: McpConnectionId.make(id("mcp")), name, url, status: "pending", auth: "oauth" }
          : {
              id: McpConnectionId.make(id("mcp")),
              name,
              url,
              status: "active",
              auth: client === undefined ? "token" : "oauth",
              app: client?.signIn === "app",
              tools: ["search", "create_issue"],
            },
      ];

      return connections;
    }),
  CheckMcpConnection: ({ connectionId }) =>
    Effect.sync(() => {
      connections = connections.map((item) =>
        item.id === connectionId ? { ...item, error: null, checkedAt: Date.now() } : item,
      );

      return connections;
    }),
  SetMcpGateway: ({ projectId: key, gateway }, { headers }) =>
    Effect.flatMap(projectOf(key), (project) =>
      patchProject(key, {
        gateway:
          project.sharing === undefined
            ? gateway
            : withOwn(
                project.gateway ?? { servers: [] },
                gateway?.servers ?? [],
                callerId(headers),
              ),
      }),
    ),
  StartMcpSignIn: ({ connectionId }) =>
    Effect.succeed({ url: "https://example.com/authorize", attempt: connectionId }),
  FollowMcpSignIn: ({ connectionId, attempt, cancel }) =>
    Effect.sync(() => {
      const result = process.env["FARSTEP_DEV_MCP_SIGN_IN"];

      if (cancel || attempt !== connectionId) return { done: true, error: "Sign-in cancelled." };

      if (!result) return { done: false, error: null };

      if (result !== "ok") return { done: true, error: result };
      connections = connections.map((item) =>
        item.id === connectionId ? { ...item, status: "active", tools: ["search"] } : item,
      );

      return { done: true, error: null };
    }),
  GetGitHub: () => Effect.succeed(devGithub),
  // The dev api has no GitHub: starting acts as if the owner made and installed the App.
  // The delay stands for the owner's clicks on GitHub.
  StartGitHubApp: ({ name }) =>
    Effect.sync(() => {
      devGithub = {
        app: {
          appId: 1,
          slug: name.toLowerCase().replaceAll(" ", "-"),
          name,
          htmlUrl: "https://github.com/apps/farstep-agents",
          owner: "kcc989",
          createdAt: Date.now(),
        },
        installations: [
          {
            id: 7,
            account: "kcc989",
            accountType: "User",
            repositorySelection: "selected",
            manageUrl: "https://github.com/settings/installations/7",
            suspended: false,
          },
        ],
        checkedAt: Date.now(),
        lastEventAt: Date.now() - 4 * 60_000,
        apiUrl: DEV_API,
        appApiUrl: DEV_API,
      };
    }).pipe(
      Effect.delay("6 seconds"),
      Effect.forkDetach,
      Effect.as({ url: "https://github.com/settings/apps/new" }),
    ),
  RefreshGitHub: () =>
    Effect.sync(() => {
      devGithub = { ...devGithub, checkedAt: Date.now() };

      return devGithub;
    }),
  ListGitHubRepos: () =>
    Effect.sleep("300 millis").pipe(
      Effect.as({
        repositories: devGithub.installations.length === 0 ? [] : DEV_REPOS,
        truncated: [],
        failed: [],
      }),
    ),
  FindGitHubRepo: ({ slug }) =>
    Effect.sync(() => {
      const own = devGithub.installations.length === 0 ? undefined : devNamed(DEV_REPOS, slug);
      const repository = own ?? devNamed(DEV_PUBLIC, slug);

      return repository === undefined ? null : { repository, connected: own !== undefined };
    }),
  ListGitHosts: () => Effect.sync(() => devHosts),
  ConnectGitHost: ({ kind, address, token }) =>
    Effect.gen(function* () {
      const problem = addressProblem(addressIn(address));

      if (problem !== null) return yield* new Invalid({ message: problem });

      if (token.length < 16) return yield* new Invalid({ message: "That is not an access token." });

      const info = { kind, address: addressIn(address), account: "robin", connectedAt: Date.now() };

      devHosts = [...devHosts.filter((host) => host.address !== info.address), info];

      return info;
    }),
  ForgetGitHost: ({ address }) =>
    Effect.sync(() => {
      devHosts = devHosts.filter((host) => host.address !== address);
    }),
  ListGitHostRepos: () =>
    Effect.sync(() =>
      devHosts.map(({ kind, address }) => ({
        server: { kind, address },
        repositories: [DEV_HOSTED],
        problem: null,
      })),
    ),
  FindGitHostRepo: ({ slug }) =>
    Effect.sync(() => (slug === "platform/tools/runner" ? { ...DEV_HOSTED, slug } : null)),
  ForgetGitHubApp: () =>
    Effect.sync(() => {
      devGithub = NO_GITHUB;
    }),
  GetLinear: () => Effect.succeed(devLinear),
  SaveLinearApp: ({ clientId, webhookSecret }) =>
    Effect.sync(() => {
      devLinear = {
        ...devLinear,
        clientId,
        webhooks: webhookSecret.trim() !== "",
        appWebhookUrl: devLinear.webhookUrl,
      };

      return devLinear;
    }),
  // The dev api has no Linear: signing in acts as if the owner approved the app.
  StartLinearSignIn: () =>
    Effect.sync(() => {
      devLinear = {
        ...devLinear,
        workspace: {
          organizationId: "org_1",
          name: "Acme",
          urlKey: "acme",
          appUserId: "user_1",
          appUserName: "Farstep",
          scopes: ["read", "write", "app:assignable", "app:mentionable"],
          connectedAt: Date.now(),
        },
        lastEventAt: Date.now() - 2 * 60_000,
      };

      return { url: "https://linear.app/oauth/authorize" };
    }),
  SetLinearProject: (payload) =>
    Effect.sync(() => {
      devLinear = { ...devLinear, projectId: payload.projectId };

      return devLinear;
    }),
  MovedLinearApp: () =>
    Effect.sync(() => {
      devLinear = { ...devLinear, appWebhookUrl: devLinear.webhookUrl };

      return devLinear;
    }),
  GetCloudflare: () => Effect.sync(() => devCloudflare),
  // A token with "many" in it reaches two accounts; one with "bad" in it is refused.
  ConnectCloudflare: ({ token, accountId }) =>
    token.includes("bad")
      ? Effect.fail(
          new Invalid({ message: "Cloudflare did not accept this token. Copy the whole token." }),
        )
      : Effect.sync(() => {
          const accounts = DEV_ACCOUNTS.slice(0, token.includes("many") ? 2 : 1);

          const account =
            accountId === null && accounts.length > 1
              ? undefined
              : (accounts.find((item) => item.id === accountId) ?? accounts[0]);

          if (account === undefined)
            return CloudflareConnected.cases.PickAccount.make({ accounts });

          devCloudflare = { account, connectedAt: Date.now() };
          devCost = devCostReport();

          return CloudflareConnected.cases.Connected.make({ status: devCloudflare });
        }),
  DisconnectCloudflare: () =>
    Effect.sync(() => {
      devCloudflare = { account: null, connectedAt: null };
      devCost = DEV_NO_COST;

      return devCloudflare;
    }),
  GetCloudflareCost: (payload) =>
    Effect.sync(() => {
      if (payload.refresh && devCost.connected) devCost = devCostReport();

      return devCost;
    }),
  // A token with "bad" in it is refused.
  ConnectCloudflareCost: ({ token }) =>
    token.includes("bad")
      ? Effect.fail(new Invalid({ message: "Cloudflare did not accept this token." }))
      : Effect.sync(() => {
          devCost = devCostReport();

          return devCost;
        }),
  DisconnectCloudflareCost: () =>
    Effect.sync(() => {
      devCost = DEV_NO_COST;

      return devCost;
    }),
  GetUpdate: () => Effect.sync(devUpdate),
  StartUpdate: () =>
    Effect.sync(() => {
      devUpdateStart = Date.now() - (devSignIn === "kept" ? 6000 : 0);

      return devUpdate();
    }),
  KeepUpdateSignIn: ({ keep }) =>
    Effect.sync(() => {
      devSignIn = keep ? "next" : "each";

      return devUpdate();
    }),
  CancelUpdate: () =>
    Effect.sync(() => {
      devUpdateStart = null;

      return devUpdate();
    }),
  ForgetLinear: () =>
    Effect.sync(() => {
      devLinear = DEV_LINEAR;
    }),
  AnswerMcpInput: ({ threadId, inputId, answers }) => {
    acted(Inbox.inputAct(threadId, inputId, answers, true));

    const done = Entry.cases.McpInputDone.make({
      id: id("e"),
      at: Date.now(),
      inputId,
      action: Object.values(answers).some((item) => item.action === "accept")
        ? "accept"
        : "decline",
    });

    if (!SelfWake.isQuestion(inputId)) return append(threadId, done);

    const said = answers["answer"]?.content?.["answer"];

    return Effect.andThen(
      append(threadId, said === undefined ? done : { ...done, said: String(said) }),
      setState(threadId, "Working"),
    );
  },
  GetMcpApp: ({ appId }) =>
    Effect.succeed({
      appId,
      server: "linear",
      tool: "show_board",
      html: DEMO_APP,
      csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
      prefersBorder: true,
      toolJson: JSON.stringify({ name: "show_board", inputSchema: { type: "object" } }),
      inputJson: JSON.stringify({ team: "WEB" }),
      resultJson: JSON.stringify({
        content: [{ type: "text", text: "3 open issues" }],
        structuredContent: {
          issues: ["WEB-12 Safari export", "WEB-13 Dark mode", "WEB-14 Search"],
        },
      }),
    }),
  McpAppRequest: ({ method, paramsJson }) =>
    Effect.succeed({
      resultJson: JSON.stringify({
        content: [{ type: "text", text: `${method} ${paramsJson}` }],
        isError: false,
      }),
    }),
  ListMcpCatalog: () =>
    Effect.succeed([
      {
        server: "linear",
        prompts: [
          {
            name: "triage",
            title: "Triage issues",
            description: "Sort a team's new issues by priority.",
            arguments: [{ name: "team", description: "Team key", required: true }],
          },
          { name: "standup", title: null, description: "Write today's standup.", arguments: [] },
        ],
        resources: [
          {
            uri: "linear://issue/WEB-12",
            name: "WEB-12 Safari export",
            description: null,
            mimeType: "text/markdown",
          },
          {
            uri: "linear://team/WEB/roadmap",
            name: "WEB roadmap",
            description: "This quarter",
            mimeType: "text/markdown",
          },
        ],
        templates: [{ uriTemplate: "linear://issue/{id}", name: "Issue by id", description: null }],
      },
    ]),
  GetMcpPrompt: ({ name, arguments: args }) =>
    Effect.succeed({
      text: `Triage the new issues of team ${args["team"] ?? "?"} (${name}). List them by priority.`,
    }),
  CompleteMcpArgument: ({ value }) =>
    Effect.succeed(["WEB", "API", "MOBILE"].filter((item) => item.startsWith(value.toUpperCase()))),
  ListMcpEvents: () =>
    Effect.succeed([
      {
        name: "issue.created",
        title: "Issue created",
        description: "Sentry saw an error for the first time.",
        delivery: ["poll", "webhook"],
        inputSchema: "{}",
        fields: [
          { name: "project", kind: "text", about: "Its short name", required: true, options: [] },
          {
            name: "level",
            kind: "text",
            about: "",
            required: false,
            options: ["fatal", "error", "warning"],
          },
        ],
      },
    ]),
  // For apps from before MCP events were a trigger of automations.
  ListMcpEventSubscriptions: () => Effect.succeed([]),
  SubscribeMcpEvent: () => new Invalid({ message: "Use automations." }),
  UnsubscribeMcpEvent: () => Effect.succeed([]),
  RemoveMcpConnection: ({ connectionId }) =>
    Effect.sync(() => {
      connections = connections.filter((item) => item.id !== connectionId);

      return connections;
    }),
  WatchNotifications: () => Stream.fromPubSub(notices),
  ListNotifications: () => Effect.succeed(notifications),
  GetFastDecisions: () => Effect.succeed(null),

  GetMe: (_, { headers }) =>
    Effect.sync(() => ({
      member: me(callerId(headers)),
      deviceId: "dev1",
      agentAddress: AGENT_ADDRESS,
    })),

  UpdateMe: ({ name, email }) =>
    Effect.sync(() => {
      members = members.map((item) => (item.id === "u1" ? { ...item, name, email } : item));

      return { member: me(), deviceId: "dev1", agentAddress: AGENT_ADDRESS };
    }),

  ListDevices: () => Effect.sync(() => devices),

  RevokeDevice: ({ deviceId }) =>
    Effect.sync(() => {
      devices = devices.filter((item) => item.id !== deviceId);
    }),

  SetAgentProjects: ({ deviceId, projectIds }) =>
    Effect.sync(() => {
      devices = devices.map((item) =>
        item.id === deviceId ? { ...item, agent: { projectIds } } : item,
      );
    }),

  NewDeviceToken: ({ name }) =>
    Effect.sync(() => {
      devices = [
        ...devices,
        {
          id: `dev${devices.length + 1}`,
          name,
          createdAt: Date.now(),
          lastUsedAt: Date.now(),
          current: false,
        },
      ];

      return "f".repeat(64);
    }),

  ListPasskeys: () => Effect.sync(() => passkeys),

  DeletePasskey: ({ passkeyId }) =>
    Effect.sync(() => {
      passkeys = passkeys.filter((item) => item.id !== passkeyId);
    }),

  ListMembers: () => Effect.sync(() => members),

  ListPeople: () =>
    Effect.sync(() => members.map((item) => ({ id: item.id, name: item.name, email: item.email }))),

  GetTeamSpend: () => Effect.sync(() => teamSpend()),

  SetTeamLimit: ({ limitUsd }) =>
    Effect.sync(() => {
      teamLimit = limitUsd;

      return teamSpend();
    }),

  InviteMember: ({ email, name, role }) =>
    Effect.gen(function* () {
      if (members.some((item) => item.email === email.toLowerCase()))
        return yield* new Invalid({ message: "Someone here already uses that email address." });

      const member: Member = {
        id: `u${members.length + 1}`,
        name: name || email.split("@")[0] || "",
        email: email.toLowerCase(),
        role,
        createdAt: Date.now(),
        joined: false,
        passkeys: 0,
        providers: [],
      };

      members = [...members, member];

      return { member, code: "c".repeat(48), emailed: false };
    }),

  NewInviteLink: ({ memberId }) =>
    Effect.gen(function* () {
      const member = members.find((item) => item.id === memberId);

      if (member === undefined) return yield* new NotFound({ what: "person", id: memberId });

      return { member, code: "c".repeat(48), emailed: false };
    }),

  SetMemberRole: ({ memberId, role }) =>
    Effect.sync(() => {
      members = members.map((item) => (item.id === memberId ? { ...item, role } : item));
    }),

  RemoveMember: ({ memberId }) =>
    Effect.sync(() => {
      members = members.filter((item) => item.id !== memberId);
    }),

  GetAuthSettings: () => Effect.sync(() => authSettings()),

  SaveAuthProvider: ({ provider, clientId }) =>
    Effect.sync(() => {
      providers.set(provider, clientId);

      if (clientId === "") providers.delete(provider);

      return authSettings();
    }),

  RemoveAuthOrigin: () => Effect.sync(() => authSettings()),
});

/* ---------- HTTP ---------- */

/** Set FARSTEP_DEV_TOKEN to start already claimed, as screenshot scripts do. */
let owner: string | null = process.env["FARSTEP_DEV_TOKEN"] ?? null;

/** Set FARSTEP_CLAIM_CODE to try the claim screen, as `bun run setup` deploys do. */
const claimCode = process.env["FARSTEP_CLAIM_CODE"] ?? "";

const authorized = (request: Request) => {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? null;

  return token !== null && token.replace(/:\w+$/, "") === owner;
};

const rpcRoutes = RpcServer.layerHttp({ group: Api, path: "/rpc", protocol: "http" }).pipe(
  Layer.provide([mainHandlers, workflowHandlers, bindingHandlers, RpcSerialization.layerNdjson]),
);

const health = HttpRouter.add("GET", "/health", HttpServerResponse.text("ok"));

const { handler } = HttpRouter.toWebHandler(Layer.mergeAll(rpcRoutes, health), {
  disableLogger: true,
});

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, traceparent, tracestate, b3, x-claim-code",
  "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
  "access-control-expose-headers": `${VERSION_HEADER}, ${RESTORING_HEADER}`,
};

const withCors = (response: Response) => {
  response.headers.set(VERSION_HEADER, devUpdated ? "after" : "before");

  for (const [key, value] of Object.entries(cors)) response.headers.set(key, value);

  return response;
};

// FARSTEP_DEV_ACCESS: the address of the Cloudflare Access login of every browser.
const accessNow = process.env["FARSTEP_DEV_ACCESS"] ?? null;
let accessLinked: string | null = null;

// FARSTEP_DEV_LONG=1: names and titles that are too long for their places (scripts/text-fit).
const devLong = process.env["FARSTEP_DEV_LONG"] === "1";

// The page of a shared thread needs one, at an address that the check of the text knows.
const longShared = devLong ? threads.get("thr_csv") : undefined;

if (longShared !== undefined)
  shares.set(longShared.summary.id, {
    token: "0".repeat(36),
    projectId: longShared.summary.projectId,
    threadId: longShared.summary.id,
    title: longShared.summary.title,
    upTo: longShared.entries.length,
    sharedAt: DEV_T0,
  });

const port = Number(process.env["PORT"] ?? 8787);

Bun.serve({
  port,
  idleTimeout: 0,
  fetch: async (request) => {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    if (url.pathname === "/claimed")
      return withCors(Response.json({ claimed: owner !== null, needsCode: claimCode !== "" }));

    if (url.pathname === "/auth-config")
      return withCors(
        Response.json({
          claimed: owner !== null,
          needsCode: claimCode !== "",
          // FARSTEP_DEV_ADDRESS: an address this browser used before. FARSTEP_DEV_NEW_ADDRESS=1: this one is new.
          passkey: process.env["FARSTEP_DEV_NEW_ADDRESS"] !== "1",
          carry: process.env["FARSTEP_DEV_NEW_ADDRESS"] !== "1",
          addresses: [process.env["FARSTEP_DEV_ADDRESS"] ?? ""].filter((item) => item !== ""),
          magicLink: process.env["FARSTEP_EMAIL_FROM"] !== undefined,
          access: accessLinked !== null,
          providers: process.env["FARSTEP_DEV_NEW_ADDRESS"] === "1" ? [] : [...providers.keys()],
        }),
      );

    if (url.pathname === "/access-exchange" && request.method === "POST")
      return accessLinked === null
        ? new Response("This Cloudflare login does not sign in anyone here.\n", { status: 401 })
        : withCors(Response.json({ token: owner }));

    // An invite link signs the device in as the invited person (here: the owner).
    if (url.pathname === "/invite-accept" && request.method === "POST") {
      owner ??= "d".repeat(64);

      return withCors(Response.json({ token: owner }));
    }

    if (url.pathname.startsWith("/auth/"))
      return withCors(
        Response.json({ message: "Sign-in methods need the real Api." }, { status: 501 }),
      );

    const sharedToken = /^\/shared\/([a-f0-9]{36})$/.exec(url.pathname)?.[1];

    if (sharedToken !== undefined) {
      const share = [...shares.values()].find((item) => item.token === sharedToken);
      const thread = share === undefined ? undefined : threads.get(share.threadId);

      const answer =
        share === undefined || thread === undefined
          ? new Response("Not found\n", { status: 404 })
          : Response.json({
              title: share.title,
              sharedAt: share.sharedAt,
              entries: sharedEntriesOf(thread.entries.slice(0, share.upTo)),
            });

      return withCors(devLong ? longAnswer(answer) : answer);
    }

    if (url.pathname === MCP_SANDBOX_PATH)
      return new Response(MCP_SANDBOX_HTML, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });

    if (url.pathname === "/claim" && request.method === "POST") {
      const token = request.headers.get("authorization")?.replace(/^Bearer |:\w+$/g, "") ?? "";

      if (owner === null && claimCode !== "" && request.headers.get("x-claim-code") !== claimCode)
        return withCors(new Response("claim code needed\n", { status: 403 }));

      if (owner === null && token !== "") owner = token;

      return withCors(
        new Response(token === owner ? "ok" : "already claimed\n", {
          status: token === owner ? 200 : 403,
        }),
      );
    }

    if (url.pathname !== "/health" && !authorized(request))
      return withCors(new Response("Unauthorized\n", { status: 401 }));

    if (url.pathname.startsWith(BACKUP_PATH)) return withCors(await askBackups(request, url));

    if (isRestoring())
      return withCors(
        new Response("Restoring\n", { status: 503, headers: { [RESTORING_HEADER]: "1" } }),
      );

    if (url.pathname === "/access-login") {
      if (request.method === "POST") accessLinked = accessNow;

      if (request.method === "DELETE") accessLinked = null;

      return withCors(
        Response.json({ current: accessNow, linked: accessLinked } satisfies AccessLogin),
      );
    }

    // Carry the sign-in to another address (here: any).
    if (url.pathname === "/sign-in-code" && request.method === "POST")
      return withCors(Response.json({ code: "dev" }));

    // An outside agent that asks for access (here: always the same one).
    if (url.pathname === OUTSIDE_PATHS.consent)
      return withCors(
        Response.json({ name: "Claude Code", host: null, next: null } satisfies ConsentAnswer),
      );

    if (url.pathname === PUSH_PATH)
      return withCors(
        request.method === "POST"
          ? new Response(null, { status: 204 })
          : Response.json({ publicKey: (await pushKey).publicKey }),
      );

    const filePath = /^\/files\/([^/]+)\/(.+)$/.exec(url.pathname);

    if (filePath !== null) {
      const key = decodeURIComponent(filePath[1] ?? "");
      const path = decodeURIComponent(filePath[2] ?? "");

      if (request.method === "PUT") {
        const file = putFile(
          key,
          path,
          new Uint8Array(await request.arrayBuffer()),
          request.headers.get("content-type") ?? "application/octet-stream",
        );

        return withCors(
          file === null ? new Response("Bad path\n", { status: 400 }) : Response.json(file),
        );
      }

      const item = filesOf(key).get(path);
      const asker = url.searchParams.get("screen");
      const screen = asker === null ? undefined : devScreen(asker);

      if (
        asker !== null &&
        (screen === undefined || !Screens.mayRead(screen, path, url.searchParams.has("opened")))
      )
        return withCors(new Response("This screen may not read this file.\n", { status: 403 }));

      return withCors(
        item === undefined
          ? new Response("Not found\n", { status: 404 })
          : new Response(new Blob([item.bytes.slice()]), {
              headers: { "content-type": item.file.contentType },
            }),
      );
    }

    if (devLong) return withCors(longAnswer(await handler(await shortRequest(request))));

    return withCors(await handler(request));
  },
});

console.log(`Farstep dev api on http://localhost:${port}`);
