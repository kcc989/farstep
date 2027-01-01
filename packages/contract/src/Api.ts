import * as Schema from "effect/Schema";
import { AgentEdit, AgentEditAction } from "./AgentEdit.ts";
import { Rpc, RpcGroup } from "effect/rpc";
import * as RpcSchema from "effect/rpc/RpcSchema";
import {
  ArtifactDataReply,
  ArtifactDataRequest,
  ArtifactId,
  ArtifactSummary,
  ArtifactToolGrant,
  ArtifactToolReply,
  ArtifactView,
  CommentChange,
  DocumentComment,
} from "./Artifact.ts";
import {
  Action,
  CheckSummary,
  CommitRef,
  DeployPlan,
  Pipeline,
  PipelineLog,
  Preview,
} from "./Checks.ts";
import {
  AuthStep,
  Credential,
  ModelChoice,
  ModelEfforts,
  ModelSettings,
  Provider,
  ProviderModels,
} from "./Credential.ts";
import { ProjectCustomization } from "./Customization.ts";
import { AutoNotice, AutoNoticeAnswer } from "./AutoNotice.ts";
import { ControlsPatch, ControlsScope, ControlsView, Effort } from "./Controls.ts";
import { Preferences } from "./Preferences.ts";
import { Run } from "./Run.ts";
import { PlanUsage, TeamSpend, UsageRow } from "./Usage.ts";
import {
  Environment,
  NetworkAccess,
  NetworkSecret,
  SetupCache,
  WorkspaceSize,
} from "./Environment.ts";
import { ApiError } from "./Errors.ts";
import {
  BrowserComment,
  BrowserController,
  BrowserFrame,
  BrowserInput,
  BrowserPoint,
  BrowserState,
  MAX_BROWSER_COMMENTS,
} from "./Browser.ts";
import { GitHostInfo, GitHostRepositories } from "./GitHosts.ts";
import { GitHubLookup, GitHubRepositories, GitHubRepository, GitHubStatus } from "./GitHub.ts";
import {
  CloudflareConnected,
  CloudflareCost,
  CloudflareStatus,
  DeploymentSecret,
  PreviewKey,
  PreviewKeyKind,
} from "./Cloudflare.ts";
import { DeploymentUpdate } from "./Update.ts";
import { Inbox, InboxHistory } from "./Inbox.ts";
import { LinearStatus } from "./Linear.ts";
import {
  AuthSessionId,
  CredentialId,
  EnvironmentId,
  McpConnectionId,
  ProjectId,
  AutomationId,
  ScheduledTaskId,
  IssueId,
  ThreadId,
} from "./Ids.ts";
import {
  GitServer,
  MergeMethod,
  CodeRepoAccess,
  McpConnection,
  McpEventSubscription,
  McpEventType,
  McpGateway,
  MemoryFile,
  MemoryVersion,
  PendingMemory,
  Project,
  ProjectHue,
  ProjectIcon,
  ProjectKind,
  ProjectSharing,
  ProjectStorage,
  ScreenView,
  Repository,
} from "./Project.ts";
import {
  DiffScope,
  MAX_REVIEW_COMMENTS,
  MAX_REVIEW_TEXT,
  ReviewComment,
  ThreadDiff,
} from "./Review.ts";
import { Review, ReviewAgent, RunNotes } from "./ReviewAgent.ts";
import { ExplainSettings, Explanation } from "./Explain.ts";
import { FolderAnswer, FolderCall, OpenFolder, ThreadFolder } from "./Folder.ts";
import {
  Automation,
  AutomationDraft,
  AutomationList,
  AutomationRun,
  Routine,
  ProjectEvent,
} from "./Automation.ts";
import { WorkflowList, WorkflowRun, WorkflowStart } from "./Workflow.ts";
import { ScheduledTask } from "./Schedule.ts";
import { Principles, PrinciplesAnswer } from "./Principles.ts";
import { ThreadInspection } from "./Inspect.ts";
import { Issue } from "./Issue.ts";
import { MergeRule, Merges } from "./Merge.ts";
import {
  AuthSettings,
  Device,
  Invite,
  Me,
  Member,
  OAuthProvider,
  Passkey,
  Person,
  Role,
} from "./User.ts";
import {
  Attachment,
  ChangeDiff,
  ChangeRequest,
  ForkResult,
  McpAppView,
  McpCatalog,
  McpCompletionRef,
  McpInputAnswer,
  Notification,
  ThreadEvent,
  ThreadShare,
  ThreadSummary,
} from "./Thread.ts";

/**
 * The one contract between every client (web, desktop, mobile, CLI) and the Api Worker.
 * Clients hold no source of truth: everything here reads or changes server state.
 */

// Projects

const ListProjects = Rpc.make("ListProjects", { success: Schema.Array(Project), error: ApiError });

const CreateProject = Rpc.make("CreateProject", {
  payload: {
    /**
     * An id the client chose (`newProjectId`), so it can open the new chat's
     * page before the server answers. A repeat with the same id returns the
     * same project.
     */
    id: Schema.optional(ProjectId.check(Schema.isPattern(/^prj_[0-9a-f]{20}$/))),
    name: Schema.String,
    instructions: Schema.String,
    repositories: Schema.Array(Repository),
    kind: Schema.optional(ProjectKind),
  },
  success: Project,
  error: ApiError,
});

const GetProject = Rpc.make("GetProject", {
  payload: { projectId: ProjectId },
  success: Project,
  error: ApiError,
});

const UpdateProject = Rpc.make("UpdateProject", {
  payload: {
    projectId: ProjectId,
    name: Schema.optional(Schema.String),
    instructions: Schema.optional(Schema.String),
    repositories: Schema.optional(Schema.Array(Repository)),
    environmentId: Schema.optional(Schema.NullOr(EnvironmentId)),
    model: Schema.optional(Schema.NullOr(ModelChoice)),
    orchestratorModel: Schema.optional(Schema.NullOr(ModelChoice)),
    orchestratorEffort: Schema.optional(Schema.NullOr(Effort)),
    threadEffort: Schema.optional(Schema.NullOr(Effort)),
    pinned: Schema.optional(Schema.Boolean),
    icon: Schema.optional(ProjectIcon),
    hue: Schema.optional(ProjectHue),
    deploys: Schema.optional(Schema.Boolean),
    mergeMethod: Schema.optional(MergeMethod),
    /** False also forgets the projects that it may always message. */
    projectMessages: Schema.optional(Schema.Boolean),
    githubComments: Schema.optional(Schema.Boolean),
    /** Null: no limit. */
    threadLimit: Schema.optional(Schema.NullOr(Schema.Number)),
  },
  success: Project,
  error: ApiError,
});

/**
 * Delete a project or chat: every thread with its transcript and container, the
 * project's files, scheduled tasks and share links. Its memory repository stays.
 * Cannot be undone.
 */
const DeleteProject = Rpc.make("DeleteProject", {
  payload: { projectId: ProjectId },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Make a project or chat one that several people work in. It moves to the organization: from
 * then on it runs on the organization's keys. The model picks, environment variables, network
 * secrets and the sharer's own preferences, skills and general memory stay behind.
 */
const ShareProject = Rpc.make("ShareProject", {
  payload: {
    projectId: ProjectId,
    access: ProjectSharing.fields.access,
    /** Ids of the people to add. */
    members: Schema.Array(Schema.String),
    /** Keep the caller's MCP connections that it uses on: everyone in it then uses their sign-ins. */
    keepConnections: Schema.Boolean,
  },
  success: Project,
  error: ApiError,
});

/** Change who is in a shared project, or when Farstep answers in its chat. */
const SetProjectSharing = Rpc.make("SetProjectSharing", {
  payload: {
    projectId: ProjectId,
    access: Schema.optional(ProjectSharing.fields.access),
    members: Schema.optional(Schema.Array(Schema.String)),
    replies: Schema.optional(ProjectSharing.fields.replies),
  },
  success: Project,
  error: ApiError,
});

// Threads

/** The answer of `ListThreads` to a caller that sends `known`. */
export const ThreadsNews = Schema.Struct({
  /** Names the content of the newest list: the `known` of the next request. */
  mark: Schema.String,
  /** Null when the caller has the newest list. */
  threads: Schema.NullOr(Schema.Array(ThreadSummary)),
});

export type ThreadsNews = typeof ThreadsNews.Type;

const ListThreads = Rpc.make("ListThreads", {
  payload: {
    projectId: ProjectId,
    /**
     * The `mark` of the list that the caller has, or "" for none. Without it the answer is the
     * plain list, which is also what an older server gives.
     */
    known: Schema.optional(Schema.String),
  },
  success: Schema.Union([Schema.Array(ThreadSummary), ThreadsNews]),
  error: ApiError,
});

/** The list in an answer of `ListThreads`, for a caller that sends no `known`. */
export const threadsIn = (
  answer: ReadonlyArray<ThreadSummary> | ThreadsNews,
): ReadonlyArray<ThreadSummary> => ("mark" in answer ? (answer.threads ?? []) : answer);

/** The worker threads of every project that the caller can open, for search. */
const ListAllThreads = Rpc.make("ListAllThreads", {
  success: Schema.Array(ThreadSummary),
  error: ApiError,
});

/** What needs the caller, of every project that they can open. */
const GetInbox = Rpc.make("GetInbox", { success: Inbox, error: ApiError });

/**
 * The caller has seen every answer up to now, in every project that they can open: also those that
 * the inbox does not list, such as one of a thread that works again.
 */
const ReadAllThreads = Rpc.make("ReadAllThreads", { success: Schema.Void, error: ApiError });

/** Put an item of the inbox away until it changes or a day passed, or take it back. */
const SetInboxLater = Rpc.make("SetInboxLater", {
  payload: {
    id: Schema.String,
    version: Schema.String,
    later: Schema.Boolean,
    /** With `later`: no day, only until there is something new. It answers nothing. */
    dismiss: Schema.optionalKey(Schema.Boolean),
  },
  success: Schema.Void,
  error: ApiError,
});

/** What was in the caller's inbox and is over. */
const ListInboxHistory = Rpc.make("ListInboxHistory", { success: InboxHistory, error: ApiError });

/** The transcript so far, then live events, until the client stops reading. */
const WatchThread = Rpc.make("WatchThread", {
  payload: {
    threadId: ThreadId,
    /** The client knows `Beat` events and wants them. */
    beats: Schema.optionalKey(Schema.Boolean),
    /**
     * Only a part of the transcript. An empty one starts a few messages above the place that the
     * caller read to. Without it, all of the transcript comes. An older server sends all too.
     */
    part: Schema.optionalKey(
      Schema.Struct({
        /** Start at this entry: the client has the ones from here on, or wants to show it. */
        from: Schema.optionalKey(Schema.String),
        /** Only entries above this one, and then the stream ends: a page of them, or all to `from`. */
        before: Schema.optionalKey(Schema.String),
      }),
    ),
  },
  success: RpcSchema.Stream(ThreadEvent, ApiError),
  error: ApiError,
});

/** One question of a side chat, and what came back. */
export const AsideTurn = Schema.Struct({ question: Schema.String, answer: Schema.String });

export type AsideTurn = typeof AsideTurn.Type;

/**
 * Write to a thread. To the orchestrator this is a project message. Attachments
 * must be uploaded first (PUT /files/:projectId/attachments/...); text may be
 * empty when there is at least one.
 */
const SendMessage = Rpc.make("SendMessage", {
  payload: {
    threadId: ThreadId,
    text: Schema.String,
    requestId: Schema.String,
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
    /** The id of the entry in this thread that the message answers. */
    replyTo: Schema.optionalKey(Schema.String),
    /** The message passes this on from a side chat (`AskAside`), as an agent's words. */
    aside: Schema.optionalKey(AsideTurn),
  },
  success: Schema.Void,
  error: ApiError,
});

/** What was said in a recorded clip (base64), heard by the space's speech credential. */
const TranscribeSpeech = Rpc.make("TranscribeSpeech", {
  payload: { audio: Schema.String, contentType: Schema.String },
  success: Schema.Struct({ text: Schema.String }),
  error: ApiError,
});

/**
 * Start the thread's workspace ahead of a message: a client calls it when the person
 * starts to write, so the workspace boots while they type. It does nothing for a
 * thread that needs no workspace, and an unused workspace stops after its idle time.
 */
const WarmThread = Rpc.make("WarmThread", {
  payload: {
    threadId: ThreadId,
    /** The person saw the answer that came at this time (`unread`). Then no workspace starts. */
    read: Schema.optionalKey(Schema.Number),
    /**
     * The newest entry that the person read. Their next `WatchThread` starts there, on each device.
     * It goes with `read`, also when that is 0: an older server knows only that one.
     */
    readTo: Schema.optionalKey(Schema.String),
  },
  success: Schema.Void,
  error: ApiError,
});

/** End the running turn. Messages that wait go on: the first one runs next. */
const StopThread = Rpc.make("StopThread", {
  payload: { threadId: ThreadId },
  success: Schema.Void,
  error: ApiError,
});

/** End the running turn and run this waiting message next. */
const SendNow = Rpc.make("SendNow", {
  payload: { threadId: ThreadId, requestId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Take a waiting message back, to remove or edit it. `removed` is false when the agent
 * already has it.
 */
const RemoveWaiting = Rpc.make("RemoveWaiting", {
  payload: { threadId: ThreadId, requestId: Schema.String },
  success: Schema.Struct({ removed: Schema.Boolean }),
  error: ApiError,
});

/**
 * Put an emoji on a message, or take one's own off. The agent hears of a reaction to its
 * messages with the next turn; a yes or no to the question it just asked starts that turn.
 */
const React = Rpc.make("React", {
  payload: {
    threadId: ThreadId,
    entryId: Schema.String,
    emoji: Schema.String,
    on: Schema.Boolean,
  },
  success: Schema.Void,
  error: ApiError,
});

const ResolveThread = Rpc.make("ResolveThread", {
  payload: {
    threadId: ThreadId,
    resolved: Schema.Boolean,
    /**
     * With `resolved` false: keep this attempt at its task. The others stop, are resolved, and
     * their open changes are closed.
     */
    keep: Schema.optional(Schema.Boolean),
  },
  success: Schema.Void,
  error: ApiError,
});

/** Give a worker thread a new title. */
const RenameThread = Rpc.make("RenameThread", {
  payload: { threadId: ThreadId, title: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Pin or unpin a thread. Pinned threads sort first. */
const StarThread = Rpc.make("StarThread", {
  payload: { threadId: ThreadId, starred: Schema.Boolean },
  success: Schema.Void,
  error: ApiError,
});

/** Set a worker thread aside until `at`. Null: no reminder, or done with the one that is due. */
const RemindThread = Rpc.make("RemindThread", {
  payload: { threadId: ThreadId, at: Schema.NullOr(Schema.Number) },
  success: Schema.Void,
  error: ApiError,
});

/** Show a thread in lists with or without its changes and pages. */
const HideAttachments = Rpc.make("HideAttachments", {
  payload: { threadId: ThreadId, hidden: Schema.Boolean },
  success: Schema.Void,
  error: ApiError,
});

/** Delete a worker thread: its transcript, container and share link. Cannot be undone. */
const DeleteThread = Rpc.make("DeleteThread", {
  payload: { threadId: ThreadId },
  success: Schema.Void,
  error: ApiError,
});

/** The merge rule, the grant, the queue and the last merges of a project. */
const GetMerges = Rpc.make("GetMerges", {
  payload: { projectId: ProjectId },
  success: Merges,
  error: ApiError,
});

/** Save the project's merge rule, or one repository's own. A null rule: it follows the project. */
const SaveMergeRule = Rpc.make("SaveMergeRule", {
  payload: {
    projectId: ProjectId,
    repository: Schema.NullOr(Schema.String),
    rule: Schema.NullOr(MergeRule),
  },
  success: Merges,
  error: ApiError,
});

/** Merge finished changes without a question until `until`. Null ends the grant now. */
const GrantMerges = Rpc.make("GrantMerges", {
  payload: {
    projectId: ProjectId,
    until: Schema.NullOr(Schema.Number),
    allPaths: Schema.Boolean,
  },
  success: Merges,
  error: ApiError,
});

/**
 * Merge a thread's changes when they are ready (`on`), or take them out of the queue. With
 * `afterReviews` the merge also waits for the reviews that run, and a serious problem that they find
 * stops it. An older deployment would merge at once: see `canWait` of `Merges`.
 */
const QueueMerge = Rpc.make("QueueMerge", {
  payload: {
    threadId: ThreadId,
    on: Schema.Boolean,
    afterReviews: Schema.optional(Schema.Boolean),
  },
  success: Merges,
  error: ApiError,
});

/** After a merge that broke the default branch: start a thread that reverts it, or go on. */
const AnswerBrokenMerge = Rpc.make("AnswerBrokenMerge", {
  payload: {
    projectId: ProjectId,
    recordId: Schema.String,
    answer: Schema.Literals(["revert", "dismiss"]),
  },
  success: Merges,
  error: ApiError,
});

/**
 * Make a repository stored in Farstep and add it to the project. With `importUrl`
 * it starts as a copy of that public git remote; without, with one first commit.
 * A name that exists already is added as it is, or refused with `fresh` when the
 * project does not have it yet.
 */
const CreateCodeRepo = Rpc.make("CreateCodeRepo", {
  payload: {
    projectId: ProjectId,
    name: Schema.String,
    importUrl: Schema.optional(Schema.String),
    fresh: Schema.optional(Schema.Boolean),
  },
  success: Project,
  error: ApiError,
});

/** A short-lived token so the owner can clone or push a Farstep-stored repository from their machine. */
const GetCodeRepoAccess = Rpc.make("GetCodeRepoAccess", {
  payload: { projectId: ProjectId, name: Schema.String, write: Schema.Boolean },
  success: CodeRepoAccess,
  error: ApiError,
});

/** The diff of a thread's change request, as the thread last pushed it. `repository`: which of its changes. */
const GetChangeDiff = Rpc.make("GetChangeDiff", {
  payload: { threadId: ThreadId, repository: Schema.optional(Schema.String) },
  success: ChangeDiff,
  error: ApiError,
});

/* ---------- checks and deploys of repositories stored in Farstep ---------- */

/** The checks of one commit of a stored repository. State "none": no pipeline ran on it. */
const GetChecks = Rpc.make("GetChecks", {
  payload: { projectId: ProjectId, repository: Schema.String, sha: Schema.String },
  success: CheckSummary,
  error: ApiError,
});

/** The checks of several commits, in the order asked. */
const ListChecks = Rpc.make("ListChecks", {
  payload: { projectId: ProjectId, commits: Schema.Array(CommitRef) },
  success: Schema.Array(CheckSummary),
  error: ApiError,
});

/** What a repository can do, from its CI file as the last pipeline of its default branch read it. */
const ListActions = Rpc.make("ListActions", {
  payload: { projectId: ProjectId, repository: Schema.String },
  success: Schema.Array(Action),
  error: ApiError,
});

/** How each repository of a project deploys. */
const ListDeployPlans = Rpc.make("ListDeployPlans", {
  payload: { projectId: ProjectId },
  success: Schema.Array(DeployPlan),
  error: ApiError,
});

/**
 * Start a thread that makes a repository ready to deploy, or that corrects its last deploy when
 * that failed. While such a thread is open, the answer is that thread.
 */
const StartDeployHelp = Rpc.make("StartDeployHelp", {
  payload: { projectId: ProjectId, repository: Schema.String },
  success: Schema.Struct({ threadId: ThreadId }),
  error: ApiError,
});

/** The preview of a thread's change, to `repository` when it has several; null: it has none. */
const GetPreview = Rpc.make("GetPreview", {
  payload: { threadId: ThreadId, repository: Schema.optional(Schema.String) },
  success: Schema.NullOr(Preview),
  error: ApiError,
});

const ListDeploymentSecrets = Rpc.make("ListDeploymentSecrets", {
  payload: { projectId: ProjectId },
  success: Schema.Array(DeploymentSecret),
  error: ApiError,
});

const SaveDeploymentSecret = Rpc.make("SaveDeploymentSecret", {
  payload: { projectId: ProjectId, ...DeploymentSecret.fields, value: Schema.String },
  success: Schema.Array(DeploymentSecret),
  error: ApiError,
});

const DeleteDeploymentSecret = Rpc.make("DeleteDeploymentSecret", {
  payload: { projectId: ProjectId, ...DeploymentSecret.fields },
  success: Schema.Array(DeploymentSecret),
  error: ApiError,
});

/** The test keys that previews of a project's changes get. */
const ListPreviewKeys = Rpc.make("ListPreviewKeys", {
  payload: { projectId: ProjectId },
  success: Schema.Array(PreviewKey),
  error: ApiError,
});

const SavePreviewKey = Rpc.make("SavePreviewKey", {
  payload: {
    projectId: ProjectId,
    name: Schema.String,
    kind: PreviewKeyKind,
    value: Schema.String,
    limitUsd: Schema.NullOr(Schema.Number),
  },
  success: Schema.Array(PreviewKey),
  error: ApiError,
});

const DeletePreviewKey = Rpc.make("DeletePreviewKey", {
  payload: { projectId: ProjectId, name: Schema.String },
  success: Schema.Array(PreviewKey),
  error: ApiError,
});

/** The pipelines of a repository, newest first. */
const ListPipelines = Rpc.make("ListPipelines", {
  payload: { projectId: ProjectId, repository: Schema.String },
  success: Schema.Array(Pipeline),
  error: ApiError,
});

const GetPipeline = Rpc.make("GetPipeline", {
  payload: { projectId: ProjectId, repository: Schema.String, pipelineId: Schema.String },
  success: Pipeline,
  error: ApiError,
});

/** The output of one step of a pipeline, by the step's index. */
const GetPipelineLog = Rpc.make("GetPipelineLog", {
  payload: {
    projectId: ProjectId,
    repository: Schema.String,
    pipelineId: Schema.String,
    step: Schema.Number,
  },
  success: PipelineLog,
  error: ApiError,
});

/**
 * Run the tip of a branch now (the default branch when none is given): the one `action`
 * named, or when none is, what a push of the branch runs.
 */
const StartPipeline = Rpc.make("StartPipeline", {
  payload: {
    projectId: ProjectId,
    repository: Schema.String,
    branch: Schema.optional(Schema.String),
    action: Schema.optional(Schema.String),
  },
  success: Pipeline,
  error: ApiError,
});

/** End a queued or running pipeline. */
const CancelPipeline = Rpc.make("CancelPipeline", {
  payload: { projectId: ProjectId, repository: Schema.String, pipelineId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Merge a worker's changes through the merge queue, for a person who sees their checks and
 * reviews: a problem that is there already does not stop it. Else it is as `QueueMerge`. With `force`
 * it waits for no checks and no reviews (`forceProblem` says when it cannot). An older deployment
 * does not know that: see `canForce` of `Merges`.
 */
const LandThread = Rpc.make("LandThread", {
  payload: { threadId: ThreadId, force: Schema.optional(Schema.Boolean) },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Fault test: destroy the thread's container without telling the thread, as a
 * crash would. The turn's durable callback must redeliver the turn, and the
 * thread must resume from its last pushed commit.
 */
/** What one container probe saw. Times are server-clock milliseconds. */
export const ProbeResult = Schema.Struct({
  threadId: ThreadId,
  /** Fresh container start through workspace setup. */
  coldStartMs: Schema.Number,
  /** Start again after the container was destroyed. */
  restartMs: Schema.Number,
  /** Files or environment variables in the container that hold the canary value. */
  canaryFound: Schema.Array(Schema.String),
  /** What a small program with one tool call gave back from the program sandbox. */
  programTry: Schema.optional(Schema.String),
  /** What the Antigravity CLI prints for a turn's command with no sign-in: shows a refused flag. */
  agyTry: Schema.optional(Schema.String),
  /**
   * HTTP status of a write to `.claude/settings.json` in the project's files, which the
   * context host refuses. The probe also calls `customize` for a skill and for a hook.
   */
  claudeWriteStatus: Schema.optional(Schema.Number),
  /** HTTP status of a request to the listed host, from inside the container. */
  listedStatus: Schema.Number,
  /** HTTP status of a request to an unlisted host; the proxy should answer 403. */
  unlistedStatus: Schema.Number,
  /** Whether that 403 carried the proxy's x-farstep-denied header. */
  unlistedDeniedByProxy: Schema.Boolean,
  /** What the web fetch tool said of a page of that host that was named, and of one that was not. */
  pageTry: Schema.optional(Schema.Array(Schema.String)),
  /**
   * When each of five lines, written one second apart to a turn log, reached the
   * thread: milliseconds after the first. Live output gives about 0, 1000, 2000...
   */
  streamLagMs: Schema.optional(Schema.Array(Schema.Number)),
  /** Where the time of a start and of a turn's first step goes. */
  speed: Schema.optional(
    Schema.Struct({
      /** The cold start in parts: intercepts, the platform's boot, the CA, files and clones. */
      armMs: Schema.Number,
      bootMs: Schema.Number,
      trustMs: Schema.Number,
      prepareMs: Schema.Number,
      /** Getting the workspace for a second turn, while the container runs. */
      warmStartMs: Schema.Number,
      /** One command that does nothing: the round trip to the container. */
      execMs: Schema.Number,
      /** `claude --version`: the CLI's own start. */
      cliVersionMs: Schema.Number,
      /** A Claude Code turn without a sign-in: to its first output line, and to its exit. Null on a timeout. */
      cliFirstLineMs: Schema.NullOr(Schema.Number),
      cliExitMs: Schema.NullOr(Schema.Number),
      /**
       * The same turn on the process that stays open for a chat (`chat-turn`): the first turn
       * starts the process, the next one only sends a message. Null on a timeout.
       */
      chatFirstMs: Schema.optional(Schema.NullOr(Schema.Number)),
      chatNextMs: Schema.optional(Schema.NullOr(Schema.Number)),
      /**
       * A save of the whole workspace and a start from that save: the time to save, the
       * size, the start (in all, the platform's boot, and the rest), and whether a file
       * written before the save was there after. Absent when the platform gave no save.
       */
      snapshotMs: Schema.optional(Schema.Number),
      snapshotBytes: Schema.optional(Schema.Number),
      restoreMs: Schema.optional(Schema.Number),
      restoreBootMs: Schema.optional(Schema.Number),
      restorePrepareMs: Schema.optional(Schema.Number),
      restoreKept: Schema.optional(Schema.Boolean),
    }),
  ),
});

export type ProbeResult = typeof ProbeResult.Type;

/**
 * Fault test with no model credential: start a probe container on the
 * project's environment, look for the canary secret inside it, request a
 * listed and an unlisted host, then destroy it and start it again.
 */
/** One CI check on a thread's pull request, as GitHub reports it. */
export const PullRequestCheck = Schema.Struct({
  name: Schema.String,
  state: Schema.Literals(["pending", "success", "failure", "neutral"]),
  /** Seconds the check ran, when it finished. */
  seconds: Schema.NullOr(Schema.Number),
  /** When it began, while it runs. Missing: it does not run now, or the host does not say. */
  startedAt: Schema.optionalKey(Schema.Number),
  /** It is pending and does not run: a person has to approve it on the Git host first. */
  waits: Schema.optionalKey(Schema.Boolean),
  /** The repository of the pull request; a thread can have one in each. */
  repository: Schema.optional(Schema.String),
});

export type PullRequestCheck = typeof PullRequestCheck.Type;

/** CI checks on the thread's pull requests; empty when there is none or GitHub cannot be read. */
const ListPullRequestChecks = Rpc.make("ListPullRequestChecks", {
  payload: { threadId: ThreadId },
  success: Schema.Array(PullRequestCheck),
  error: ApiError,
});

/**
 * Ask in the side chat of a thread, which adds nothing to the thread: another agent reads the
 * thread and its code, and changes nothing. The client keeps the side chat, and sends it along.
 */
const AskAside = Rpc.make("AskAside", {
  payload: {
    threadId: ThreadId,
    question: Schema.String,
    /** The side chat up to now, oldest first. */
    earlier: Schema.optionalKey(Schema.Array(AsideTurn)),
  },
  success: Schema.Struct({
    answer: Schema.String,
    /**
     * What it looked at, a few words for each. Missing: the deployment is older than side chats,
     * and does not know `SendMessage.aside` either.
     */
    looked: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  error: ApiError,
});

/** What the owner may want to send next, after the entry `after`. Null when nothing fits. */
const SuggestNext = Rpc.make("SuggestNext", {
  payload: { threadId: ThreadId, after: Schema.String },
  success: Schema.NullOr(Schema.String),
  error: ApiError,
});

const ListRepoFiles = Rpc.make("ListRepoFiles", {
  payload: { threadId: ThreadId },
  success: Schema.Array(Schema.String),
  error: ApiError,
});

/** The diff of the thread's branch against its base, read from the code host. */
const GetThreadDiff = Rpc.make("GetThreadDiff", {
  payload: {
    threadId: ThreadId,
    /** Which of the thread's changes; missing: the first that is open. */
    repository: Schema.optional(Schema.String),
    /** One change of all that the thread made, also one that ended, as `changeKey` names it. */
    change: Schema.optional(Schema.String),
    /** `turn`: only what changed since the last message, also while the agent works. */
    scope: Schema.optional(DiffScope),
    /** For the page of the change: also its text and commits, and the files without their lines. */
    about: Schema.optional(Schema.Boolean),
  },
  success: ThreadDiff,
  error: ApiError,
});

/**
 * Send a review to the thread's agent: comments on lines of the diff and an
 * optional note, as one message. One of the two must have text.
 */
const SendReview = Rpc.make("SendReview", {
  payload: {
    threadId: ThreadId,
    requestId: Schema.String,
    comments: Schema.Array(ReviewComment).check(Schema.isMaxLength(MAX_REVIEW_COMMENTS)),
    note: Schema.String.check(Schema.isMaxLength(MAX_REVIEW_TEXT)),
    /** The repository that the comments are on; missing: the thread's first open change. */
    repository: Schema.optional(Schema.String),
    /** The change that they are on, when it is not the newest one there (`GetThreadDiff`). */
    change: Schema.optional(Schema.String),
    /** Comments on parts of the running app. They are a message of their own, without the rest. */
    page: Schema.optional(
      Schema.Array(BrowserComment).check(Schema.isMaxLength(MAX_BROWSER_COMMENTS)),
    ),
  },
  success: Schema.Void,
  error: ApiError,
});

/**
 * The reviews of one thread's changes, or of all threads with a change that is still open. The
 * thread of a reviewer gets those of the change that it reads.
 */
const ListReviews = Rpc.make("ListReviews", {
  payload: { projectId: ProjectId, threadId: Schema.NullOr(ThreadId) },
  success: Schema.Array(Review),
  error: ApiError,
});

/** Review a thread's change now: with one agent, or with all that are on. */
const StartReview = Rpc.make("StartReview", {
  payload: { threadId: ThreadId, agentId: Schema.NullOr(Schema.String) },
  success: Schema.Void,
  error: ApiError,
});

/** The owner dismisses a finding, or opens it again. */
const SetFinding = Rpc.make("SetFinding", {
  payload: {
    threadId: ThreadId,
    reviewId: Schema.String,
    findingId: Schema.String,
    status: Schema.Literals(["open", "dismissed"]),
  },
  success: Review,
  error: ApiError,
});

const ListReviewAgents = Rpc.make("ListReviewAgents", {
  payload: { projectId: ProjectId },
  success: Schema.Array(ReviewAgent),
  error: ApiError,
});

/** Add a review agent, or change the one with this id. */
const SaveReviewAgent = Rpc.make("SaveReviewAgent", {
  payload: { projectId: ProjectId, agent: ReviewAgent },
  success: Schema.Array(ReviewAgent),
  error: ApiError,
});

const DeleteReviewAgent = Rpc.make("DeleteReviewAgent", {
  payload: { projectId: ProjectId, agentId: Schema.String },
  success: Schema.Array(ReviewAgent),
  error: ApiError,
});

/** What the verifier knows about running each repository of a project. */
const ListRunNotes = Rpc.make("ListRunNotes", {
  payload: { projectId: ProjectId },
  success: Schema.Array(RunNotes),
  error: ApiError,
});

/** Say how to run a repository. An empty text lets the verifier find it out again. */
const SaveRunNotes = Rpc.make("SaveRunNotes", {
  payload: { projectId: ProjectId, repository: Schema.String, text: Schema.String },
  success: Schema.Array(RunNotes),
  error: ApiError,
});

/** The pages that explain the project's changes, or those of one thread. */
const ListExplanations = Rpc.make("ListExplanations", {
  payload: { projectId: ProjectId, threadId: Schema.NullOr(ThreadId) },
  success: Schema.Array(Explanation),
  error: ApiError,
});

/** Make the page that explains a thread's change, at its newest commit. */
const ExplainChange = Rpc.make("ExplainChange", {
  payload: {
    threadId: ThreadId,
    /** Null: the thread's first open change. */
    repository: Schema.NullOr(Schema.String),
  },
  success: Schema.Void,
  error: ApiError,
});

const GetExplainSettings = Rpc.make("GetExplainSettings", {
  payload: { projectId: ProjectId },
  success: ExplainSettings,
  error: ApiError,
});

const SaveExplainSettings = Rpc.make("SaveExplainSettings", {
  payload: { projectId: ProjectId, settings: ExplainSettings },
  success: ExplainSettings,
  error: ApiError,
});

/** Turn auto-fix on or off for a worker thread's pull request. */
const SetAutoFix = Rpc.make("SetAutoFix", {
  payload: { threadId: ThreadId, on: Schema.Boolean },
  success: ThreadSummary,
  error: ApiError,
});

/**
 * A chat outside a project works in a folder on this person's Mac from now on. `key` is the app's
 * secret for this folder: only who has it gets the agent's calls.
 */
const ConnectFolder = Rpc.make("ConnectFolder", {
  payload: { threadId: ThreadId, folder: ThreadFolder, key: Schema.String },
  success: ThreadSummary,
  error: ApiError,
});

/** Start a thread of a project that works in a folder on this person's Mac, with its first message. */
const StartFolderThread = Rpc.make("StartFolderThread", {
  payload: {
    projectId: ProjectId,
    text: Schema.String,
    /** Tried again with the same one, it is the same thread. */
    requestId: Schema.String,
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
    folder: ThreadFolder,
    key: Schema.String,
  },
  success: ThreadSummary,
  error: ApiError,
});

/** Take the folder away from a thread. Another folder that it has by now stays. */
const DisconnectFolder = Rpc.make("DisconnectFolder", {
  payload: { threadId: ThreadId, folderId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** The folders that this person's threads have. An app closes each one that is not here any more. */
const ListFolders = Rpc.make("ListFolders", {
  success: Schema.Array(OpenFolder),
  error: ApiError,
});

/**
 * The next call for the app that holds the folder. It waits for one while the thread works, and
 * answers at once with `working: false` when it does not.
 */
const TakeFolderCall = Rpc.make("TakeFolderCall", {
  payload: { threadId: ThreadId, folderId: Schema.String, key: Schema.String },
  success: Schema.Struct({ call: Schema.NullOr(FolderCall), working: Schema.Boolean }),
  error: ApiError,
});

const AnswerFolderCall = Rpc.make("AnswerFolderCall", {
  payload: {
    threadId: ThreadId,
    folderId: Schema.String,
    key: Schema.String,
    callId: Schema.String,
    answer: FolderAnswer,
  },
  success: Schema.Void,
  error: ApiError,
});

const ProbeContainer = Rpc.make("ProbeContainer", {
  payload: {
    projectId: ProjectId,
    canary: Schema.String,
    listedHost: Schema.String,
    unlistedHost: Schema.String,
    /** Start the probe's workspace at this size, not the deployment's own. */
    size: Schema.optional(WorkspaceSize),
  },
  success: ProbeResult,
  error: ApiError,
});

/** What one probe turn on a stored repository left. */
export const ProbeWorkResult = Schema.Struct({
  threadId: ThreadId,
  change: Schema.NullOr(ChangeRequest),
  /** The files of the checkout before the turn wrote its own. */
  files: Schema.Array(Schema.String),
  /** The workspace could push to the project's default branch without the thread's key. */
  defaultBranchOpen: Schema.Boolean,
  /** From nothing to a workspace with the checkout. */
  readyMs: Schema.Number,
  /** The look for newer work in the project's repository. */
  followMs: Schema.Number,
});

export type ProbeWorkResult = typeof ProbeWorkResult.Type;

/**
 * Test of stored repositories with no model credential: one turn of a worker
 * thread with the agent left out. It writes the files in the thread's real
 * workspace, commits and pushes to the thread's copy. No threadId: a new thread.
 */
const ProbeWork = Rpc.make("ProbeWork", {
  payload: {
    projectId: ProjectId,
    threadId: Schema.NullOr(ThreadId),
    title: Schema.String,
    files: Schema.Record(Schema.String, Schema.String),
  },
  success: ProbeWorkResult,
  error: ApiError,
});

/**
 * Run a thread's paused turn again, after the owner fixed what it waited on (a sign-in), or
 * the turn that ended with an error (a Notice's `fault.retry`).
 */
const ResumeThread = Rpc.make("ResumeThread", {
  payload: { threadId: ThreadId },
  success: Schema.Void,
  error: ApiError,
});

/** The thread's workspace browser: where it is, who drives it, and what is at a point of its page. */
const GetBrowser = Rpc.make("GetBrowser", {
  payload: { threadId: ThreadId, at: Schema.optional(BrowserPoint) },
  success: BrowserState,
  error: ApiError,
});

/** Start the workspace browser of a thread whose workspace runs. */
const StartBrowser = Rpc.make("StartBrowser", {
  payload: { threadId: ThreadId },
  success: BrowserState,
  error: ApiError,
});

/** The next screen picture after `after`; null when the browser is not running. Waits up to 1.5 s. */
const GetBrowserFrame = Rpc.make("GetBrowserFrame", {
  payload: { threadId: ThreadId, after: Schema.Number },
  success: Schema.NullOr(BrowserFrame),
  error: ApiError,
});

/** Take the browser over ("human") or hand it back to the agent ("agent"). */
const SetBrowserController = Rpc.make("SetBrowserController", {
  payload: { threadId: ThreadId, controller: BrowserController },
  success: BrowserState,
  error: ApiError,
});

/** The person's clicks and keys; refused unless they took the browser over. */
const SendBrowserInput = Rpc.make("SendBrowserInput", {
  payload: { threadId: ThreadId, input: BrowserInput },
  success: Schema.Void,
  error: ApiError,
});

const KillContainer = Rpc.make("KillContainer", {
  payload: { threadId: ThreadId },
  success: Schema.Void,
  error: ApiError,
});

const SetThreadModel = Rpc.make("SetThreadModel", {
  payload: { threadId: ThreadId, model: Schema.NullOr(ModelChoice) },
  success: Schema.Void,
  error: ApiError,
});

// Share, fork and rewind

/** Make (or move to the newest entry) the thread's read-only link. */
const ShareThread = Rpc.make("ShareThread", {
  payload: { threadId: ThreadId },
  success: ThreadShare,
  error: ApiError,
});

/**
 * The prompt, the context and the model calls of a thread. The prompt can hold private text, such
 * as memory: only who can open the thread gets it, and no shared link has it.
 */
const InspectThread = Rpc.make("InspectThread", {
  payload: { threadId: ThreadId },
  success: ThreadInspection,
  error: ApiError,
});

/** The thread's read-only link, or null when it has none. */
const GetThreadShare = Rpc.make("GetThreadShare", {
  payload: { threadId: ThreadId },
  success: Schema.NullOr(ThreadShare),
  error: ApiError,
});

/** Turn the link off. The old URL stops working at once. */
const UnshareThread = Rpc.make("UnshareThread", {
  payload: { threadId: ThreadId },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Copy a worker thread (or a chat) up to entry `upTo`, or all of it when null, into a new
 * thread. A worker fork gets its own branch, started from the source thread's branch.
 */
const ForkThread = Rpc.make("ForkThread", {
  payload: {
    threadId: ThreadId,
    upTo: Schema.NullOr(Schema.String),
    /**
     * No fork: do the task of this thread again from the start in new threads, so that there are
     * this many attempts at it (2 to ATTEMPT_LIMIT), and the owner keeps one. Each costs as much as
     * the task. The answer names this thread.
     */
    attempts: Schema.optional(Schema.Number),
  },
  success: ForkResult,
  error: ApiError,
});

/**
 * Stop the thread and drop the owner message `entryId` and everything after it. The agent
 * starts a new session that gets the earlier conversation. Answers the dropped message, to
 * edit and send again. With `files`, a worker's files go back too: the branch gets a new
 * commit with the state from before that message, so nothing is lost. A notice says how it went.
 */
const RewindThread = Rpc.make("RewindThread", {
  payload: {
    threadId: ThreadId,
    entryId: Schema.String,
    files: Schema.optional(Schema.Boolean),
  },
  success: Schema.Struct({ text: Schema.String }),
  error: ApiError,
});

// Controls: what agents may use (Settings, project and chat layers), and tool approvals.

/** The layers that apply to a project or chat. Both null: Settings only. */
const GetControls = Rpc.make("GetControls", {
  payload: { projectId: Schema.NullOr(ProjectId), threadId: Schema.NullOr(ThreadId) },
  success: ControlsView,
  error: ApiError,
});

/** Change one layer. "project" needs projectId; "chat" needs projectId and threadId. */
const SetControls = Rpc.make("SetControls", {
  payload: {
    scope: ControlsScope,
    projectId: Schema.NullOr(ProjectId),
    threadId: Schema.NullOr(ThreadId),
    patch: ControlsPatch,
  },
  success: ControlsView,
  error: ApiError,
});

/** Tools on Allow since before auto mode checked calls: said once in the project chat. */
const GetAutoNotice = Rpc.make("GetAutoNotice", {
  payload: { projectId: ProjectId },
  success: AutoNotice,
  error: ApiError,
});

/** "auto": these tools go to Auto. "keep": they stay on Allow. The notice does not come back. */
const AnswerAutoNotice = Rpc.make("AnswerAutoNotice", {
  payload: { projectId: ProjectId, answer: AutoNoticeAnswer },
  success: AutoNotice,
  error: ApiError,
});

/** Answer a tool approval: run it once, allow the tool for this chat, or deny it. */
const AnswerApproval = Rpc.make("AnswerApproval", {
  payload: {
    threadId: ThreadId,
    approvalId: Schema.String,
    decision: Schema.Literals(["once", "always", "deny"]),
    /** With "deny": what the agent must do in place of the call. */
    reason: Schema.optional(Schema.String),
  },
  success: Schema.Void,
  error: ApiError,
});

// Memory. A null projectId names general memory, shared by every project and chat.

const ListMemory = Rpc.make("ListMemory", {
  payload: { projectId: Schema.NullOr(ProjectId) },
  success: Schema.Array(MemoryFile),
  error: ApiError,
});

const WriteMemory = Rpc.make("WriteMemory", {
  payload: { projectId: Schema.NullOr(ProjectId), file: MemoryFile },
  success: Schema.Void,
  error: ApiError,
});

const DeleteMemory = Rpc.make("DeleteMemory", {
  payload: { projectId: Schema.NullOr(ProjectId), path: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Commits that changed one file (or any file, for a null path), newest first. */
const MemoryHistory = Rpc.make("MemoryHistory", {
  payload: { projectId: Schema.NullOr(ProjectId), path: Schema.NullOr(Schema.String) },
  success: Schema.Array(MemoryVersion),
  error: ApiError,
});

/** Whether Farstep saves lasting facts from threads that went quiet. On unless turned off. */
const GetMemoryLearning = Rpc.make("GetMemoryLearning", {
  payload: { projectId: Schema.NullOr(ProjectId) },
  success: Schema.Boolean,
  error: ApiError,
});

const SetMemoryLearning = Rpc.make("SetMemoryLearning", {
  payload: { projectId: Schema.NullOr(ProjectId), on: Schema.Boolean },
  success: Schema.Void,
  error: ApiError,
});

/** A file as it was at one commit; null if it did not exist then. */
const ReadMemoryVersion = Rpc.make("ReadMemoryVersion", {
  payload: { projectId: Schema.NullOr(ProjectId), path: Schema.String, commit: Schema.String },
  success: Schema.NullOr(Schema.String),
  error: ApiError,
});

/** The owner's preferences and response style, for every prompt. */
const GetPreferences = Rpc.make("GetPreferences", {
  payload: {},
  success: Preferences,
  error: ApiError,
});

const SavePreferences = Rpc.make("SavePreferences", {
  payload: { preferences: Preferences },
  success: Schema.Void,
  error: ApiError,
});

/** An app opened on a device in this time zone. Agents use it while the person set none. */
const NoteTimeZone = Rpc.make("NoteTimeZone", {
  payload: { timeZone: Schema.String },
  error: ApiError,
});

/** Which models the composer and project pickers offer, per provider. */
const GetModelSettings = Rpc.make("GetModelSettings", {
  payload: {},
  success: ModelSettings,
  error: ApiError,
});

/** The effort levels of every model that can run, in the owner's list or not. */
const ListModelEfforts = Rpc.make("ListModelEfforts", {
  payload: {},
  success: Schema.Array(ModelEfforts),
  error: ApiError,
});

/**
 * The models a provider offers, read with the owner's credential for it. The server keeps
 * each list until a call with `refresh` reads it again.
 */
const ListProviderModels = Rpc.make("ListProviderModels", {
  payload: { provider: Provider, refresh: Schema.optional(Schema.Boolean) },
  success: ProviderModels,
  error: ApiError,
});

/**
 * A card's facts read again from their source, with no model turn. `tool` and `input`
 * are those of the tool call that made the card; `date` keeps a scoreboard on the
 * card's own day. The answer is a tool output, as `cardOf` reads it.
 */
const RefreshCard = Rpc.make("RefreshCard", {
  payload: {
    tool: Schema.Literals(["weather", "scores", "map"]),
    input: Schema.String,
    date: Schema.optional(Schema.String),
  },
  success: Schema.Struct({ output: Schema.String, at: Schema.Number }),
  error: ApiError,
});

const SaveModelSettings = Rpc.make("SaveModelSettings", {
  payload: { settings: ModelSettings },
  success: Schema.Void,
  error: ApiError,
});

/** Tokens and cost per project, day and model over the last USAGE_DAYS days. */
const ListUsage = Rpc.make("ListUsage", {
  payload: {},
  success: Schema.Array(UsageRow),
  error: ApiError,
});

/**
 * Finished runs, newest first: of one thread, one project, or everything.
 * `before` pages back: pass the `endedAt` of the last run of the page before.
 */
const ListRuns = Rpc.make("ListRuns", {
  payload: {
    projectId: Schema.optional(ProjectId),
    threadId: Schema.optional(ThreadId),
    before: Schema.optional(Schema.Number),
    limit: Schema.optional(Schema.Number),
  },
  success: Schema.Array(Run),
  error: ApiError,
});

/** Threads that reported usage, across all projects: those that spent the most first. */
const ListThreadSpend = Rpc.make("ListThreadSpend", {
  payload: {},
  success: Schema.Array(ThreadSummary),
  error: ApiError,
});

/**
 * Usage left on each signed-in plan. Readings are cached for a few minutes;
 * refresh reads them again now. A glance is for what shows all the time: a plan that
 * needs a workspace for its reading gives the last one.
 */
const ListPlanUsage = Rpc.make("ListPlanUsage", {
  payload: { refresh: Schema.Boolean, glance: Schema.optionalKey(Schema.Boolean) },
  success: Schema.Array(PlanUsage),
  error: ApiError,
});

const ListPendingMemory = Rpc.make("ListPendingMemory", {
  payload: {},
  success: Schema.Array(PendingMemory),
  error: ApiError,
});

const ResolvePendingMemory = Rpc.make("ResolvePendingMemory", {
  payload: { id: Schema.String, approve: Schema.Boolean },
  success: Schema.Void,
  error: ApiError,
});

// Project storage (context files). Bytes go over HTTP: PUT and GET /files/:projectId/:path.

const ListFiles = Rpc.make("ListFiles", {
  payload: { projectId: ProjectId },
  success: ProjectStorage,
  error: ApiError,
});

/** The project's skills, subagents, slash commands, hooks and plugins (its `.claude/` folder). */
const ListCustomizations = Rpc.make("ListCustomizations", {
  payload: { projectId: ProjectId },
  success: ProjectCustomization,
  error: ApiError,
});

/** What agents changed or proposed in how agents work, newest first. */
const ListAgentEdits = Rpc.make("ListAgentEdits", {
  payload: { projectId: ProjectId },
  success: Schema.Array(AgentEdit),
  error: ApiError,
});

/** Let a proposed change take effect, turn it down, or undo one that took effect. */
const DecideAgentEdit = Rpc.make("DecideAgentEdit", {
  payload: { projectId: ProjectId, editId: Schema.String, action: AgentEditAction },
  success: AgentEdit,
  error: ApiError,
});

/** Create or replace a text file, such as a note written in the app. */
const WriteTextFile = Rpc.make("WriteTextFile", {
  payload: { projectId: ProjectId, path: Schema.String, content: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

// Automations: agent work that starts at a time or on an event.

const ListAutomations = Rpc.make("ListAutomations", {
  payload: { projectId: ProjectId },
  success: AutomationList,
  error: ApiError,
});

/** The ready-made automations that fit the project's code and that it does not have yet. */
const ListRoutines = Rpc.make("ListRoutines", {
  payload: { projectId: ProjectId },
  success: Schema.Array(Routine),
  error: ApiError,
});

/** Create (`automationId` null) or change an automation. Fails Invalid with the reason. */
const SaveAutomation = Rpc.make("SaveAutomation", {
  payload: {
    projectId: ProjectId,
    automationId: Schema.NullOr(AutomationId),
    draft: AutomationDraft,
    /** With `automationId` null: the routine that it was made from. */
    routine: Schema.optional(Schema.String),
  },
  success: Automation,
  error: ApiError,
});

const SetAutomationEnabled = Rpc.make("SetAutomationEnabled", {
  payload: { projectId: ProjectId, automationId: AutomationId, enabled: Schema.Boolean },
  success: Automation,
  error: ApiError,
});

const DeleteAutomation = Rpc.make("DeleteAutomation", {
  payload: { projectId: ProjectId, automationId: AutomationId },
  success: Schema.Void,
  error: ApiError,
});

/** Start one run now, with no event. */
const RunAutomation = Rpc.make("RunAutomation", {
  payload: { projectId: ProjectId, automationId: AutomationId },
  success: Automation,
  error: ApiError,
});

/** The last runs of an automation, also those that a limit stopped, newest first. */
const ListAutomationRuns = Rpc.make("ListAutomationRuns", {
  payload: { projectId: ProjectId, automationId: AutomationId },
  success: Schema.Array(AutomationRun),
  error: ApiError,
});

// Workflows: a saved program that starts agents in steps.

const ListWorkflows = Rpc.make("ListWorkflows", {
  payload: { projectId: ProjectId },
  success: WorkflowList,
  error: ApiError,
});

/** A person starts a workflow. The project chat gets the result. */
const RunWorkflow = Rpc.make("RunWorkflow", {
  payload: { projectId: ProjectId, start: WorkflowStart },
  success: WorkflowRun,
  error: ApiError,
});

/** Stop a run and the agents that work for it. */
const StopWorkflow = Rpc.make("StopWorkflow", {
  payload: { projectId: ProjectId, runId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Keep the program of a run under its name. One with the same name is replaced. */
const SaveWorkflow = Rpc.make("SaveWorkflow", {
  payload: { projectId: ProjectId, runId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

const DeleteWorkflow = Rpc.make("DeleteWorkflow", {
  payload: { projectId: ProjectId, name: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** What happened in the project lately, newest first. */
const ListProjectEvents = Rpc.make("ListProjectEvents", {
  payload: { projectId: ProjectId },
  success: Schema.Array(ProjectEvent),
  error: ApiError,
});

/**
 * The address where a service posts errors from production. It holds a secret. `reset`: make
 * a new one; the old one stops working.
 */
const GetErrorAddress = Rpc.make("GetErrorAddress", {
  payload: { projectId: ProjectId, reset: Schema.Boolean },
  success: Schema.Struct({
    url: Schema.String,
    /** Where people send feedback. Public: a page can hold it. Older servers have none. */
    feedbackUrl: Schema.optionalKey(Schema.String),
  }),
  error: ApiError,
});

// Scheduled tasks: automations with a schedule, for clients from before automations.

const ListScheduledTasks = Rpc.make("ListScheduledTasks", {
  payload: { projectId: ProjectId },
  success: Schema.Array(ScheduledTask),
  error: ApiError,
});

/** Create (`taskId` null) or change a scheduled task. Fails Invalid on a bad schedule. */
const SaveScheduledTask = Rpc.make("SaveScheduledTask", {
  payload: {
    projectId: ProjectId,
    taskId: Schema.NullOr(ScheduledTaskId),
    title: Schema.String,
    prompt: Schema.String,
    cron: Schema.String,
    timeZone: Schema.String,
  },
  success: ScheduledTask,
  error: ApiError,
});

const PauseScheduledTask = Rpc.make("PauseScheduledTask", {
  payload: { projectId: ProjectId, taskId: ScheduledTaskId, paused: Schema.Boolean },
  success: ScheduledTask,
  error: ApiError,
});

const DeleteScheduledTask = Rpc.make("DeleteScheduledTask", {
  payload: { projectId: ProjectId, taskId: ScheduledTaskId },
  success: Schema.Void,
  error: ApiError,
});

// Issues: notes of work to do, kept by the project.

const ListIssues = Rpc.make("ListIssues", {
  payload: { projectId: ProjectId },
  success: Schema.Array(Issue),
  error: ApiError,
});

/** Create (`issueId` null) or change an issue. Fails Invalid without a title. */
const SaveIssue = Rpc.make("SaveIssue", {
  payload: {
    projectId: ProjectId,
    issueId: Schema.NullOr(IssueId),
    title: Schema.String,
    body: Schema.String,
  },
  success: Issue,
  error: ApiError,
});

/** Close or reopen an issue. */
const SetIssueState = Rpc.make("SetIssueState", {
  payload: { projectId: ProjectId, issueId: IssueId, state: Schema.Literals(["open", "closed"]) },
  success: Issue,
  error: ApiError,
});

const DeleteIssue = Rpc.make("DeleteIssue", {
  payload: { projectId: ProjectId, issueId: IssueId },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Start a thread that works on the issue. An issue whose thread is not resolved
 * keeps that thread; the answer names it in `threadId`.
 */
const StartIssue = Rpc.make("StartIssue", {
  payload: { projectId: ProjectId, issueId: IssueId },
  success: Issue,
  error: ApiError,
});

/** Projects had goals until 2026-12-26. An older app still asks for one, and shows nothing for null. */
const GetGoal = Rpc.make("GetGoal", {
  payload: { projectId: ProjectId },
  success: Schema.Null,
});

// Principles: PRODUCT.md, DESIGN.md and SECURITY.md, drafted when a person wants them.

/** `files` reads the repository, so the project chat, which opens often, does not ask for it. */
const GetPrinciples = Rpc.make("GetPrinciples", {
  payload: { projectId: ProjectId, files: Schema.optional(Schema.Boolean) },
  success: Principles,
  error: ApiError,
});

/** "draft": a thread writes the missing ones and opens a change. "no": Farstep does not offer it again. */
const AnswerPrinciples = Rpc.make("AnswerPrinciples", {
  payload: { projectId: ProjectId, answer: PrinciplesAnswer },
  success: Principles,
  error: ApiError,
});

/** A pinned file is in every prompt of the project; other files are read on demand. */
const PinFile = Rpc.make("PinFile", {
  payload: { projectId: ProjectId, path: Schema.String, pinned: Schema.Boolean },
  success: Schema.Void,
  error: ApiError,
});

/** Delete a file, or every file under a folder path. */
const DeleteFile = Rpc.make("DeleteFile", {
  payload: { projectId: ProjectId, path: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Start one run now, outside the schedule. */
const RunScheduledTask = Rpc.make("RunScheduledTask", {
  payload: { projectId: ProjectId, taskId: ScheduledTaskId },
  success: ScheduledTask,
  error: ApiError,
});

// Artifacts: HTML pages and documents agents make. Each keeps its versions; null version is the latest.

const ListArtifacts = Rpc.make("ListArtifacts", {
  payload: { projectId: ProjectId },
  success: Schema.Array(ArtifactSummary),
  error: ApiError,
});

const GetArtifact = Rpc.make("GetArtifact", {
  payload: { projectId: ProjectId, artifactId: ArtifactId, version: Schema.NullOr(Schema.Number) },
  success: ArtifactView,
  error: ApiError,
});

const DeleteArtifact = Rpc.make("DeleteArtifact", {
  payload: { projectId: ProjectId, artifactId: ArtifactId },
  success: Schema.Void,
  error: ApiError,
});

/**
 * Give an artifact a tab in the project's side panel, or take it away (null).
 * A page that has a tab keeps its place and gets the new name and icon.
 */
const SetArtifactTab = Rpc.make("SetArtifactTab", {
  payload: {
    projectId: ProjectId,
    artifactId: ArtifactId,
    tab: Schema.NullOr(Schema.Struct({ name: Schema.String, icon: ProjectIcon })),
  },
  success: Project,
  error: ApiError,
});

/**
 * A person's edit of a document: a new version with this text. `base` is the version that they
 * edited. When there is a newer one, nothing is saved, and the answer has that one's summary:
 * the person looks at it, or saves again over it.
 */
const SaveDocument = Rpc.make("SaveDocument", {
  payload: {
    projectId: ProjectId,
    artifactId: ArtifactId,
    markdown: Schema.String,
    base: Schema.Number,
  },
  success: Schema.Struct({ saved: Schema.Boolean, summary: ArtifactSummary }),
  error: ApiError,
});

/** The comments of a document, the oldest first. */
const ListDocumentComments = Rpc.make("ListDocumentComments", {
  payload: { projectId: ProjectId, artifactId: ArtifactId },
  success: Schema.Array(DocumentComment),
  error: ApiError,
});

const ChangeDocumentComment = Rpc.make("ChangeDocumentComment", {
  payload: { projectId: ProjectId, artifactId: ArtifactId, change: CommentChange },
  success: Schema.Array(DocumentComment),
  error: ApiError,
});

/** Send the comments that wait to the thread that wrote the document, as one message. */
const SendDocumentComments = Rpc.make("SendDocumentComments", {
  payload: { projectId: ProjectId, artifactId: ArtifactId, requestId: Schema.String },
  success: Schema.Array(DocumentComment),
  error: ApiError,
});

/** Read or change an artifact's saved data, or read its project, for its open page. */
const ArtifactData = Rpc.make("ArtifactData", {
  payload: { projectId: ProjectId, artifactId: ArtifactId, request: ArtifactDataRequest },
  success: ArtifactDataReply,
  error: ApiError,
});

/**
 * An MCP tool call from an artifact's open page. `grant` is the owner's answer
 * to the question about this call; the page itself never sets it.
 */
const CallArtifactTool = Rpc.make("CallArtifactTool", {
  payload: {
    projectId: ProjectId,
    artifactId: ArtifactId,
    server: Schema.String,
    tool: Schema.String,
    argsJson: Schema.String,
    grant: ArtifactToolGrant,
  },
  success: ArtifactToolReply,
  error: ApiError,
});

/** Take back "always": the page asks again before it calls the tool. */
const ForgetArtifactTool = Rpc.make("ForgetArtifactTool", {
  payload: {
    projectId: ProjectId,
    artifactId: ArtifactId,
    server: Schema.String,
    tool: Schema.String,
  },
  success: Schema.Void,
  error: ApiError,
});

/**
 * A screen of an extension, with the files that it may read. Their bytes come from
 * `/files/<project>/<path>?screen=<id>`, and `&opened=1` for the file that the person opened.
 */
const GetScreen = Rpc.make("GetScreen", {
  payload: { projectId: ProjectId, screenId: Schema.String },
  success: ScreenView,
  error: ApiError,
});

// Credentials

const ListCredentials = Rpc.make("ListCredentials", {
  success: Schema.Array(Credential),
  error: ApiError,
});

/** The organization's keys, which shared projects run on. Everyone sees them; admins change them. */
const ListTeamCredentials = Rpc.make("ListTeamCredentials", {
  success: Schema.Array(Credential),
  error: ApiError,
});

/** Start a one-time in-app sign-in. Steps stream until Done or Failed. */
const StartAuth = Rpc.make("StartAuth", {
  /** Pass `credentialId` to sign in again on a credential you own: projects keep pointing at it. */
  payload: {
    provider: Provider,
    label: Schema.String,
    credentialId: Schema.optional(CredentialId),
    /**
     * "token" takes what the provider's own sign-in made on the owner's machine, in place of the
     * sign-in the server runs: the token from `claude setup-token`, the `auth.json` from
     * `codex login`, or the `.gemini` folder from `agy login` (tar.gz, base64).
     */
    method: Schema.optional(Schema.Literals(["browser", "token"])),
    /** Admin: a key of the organization, not the caller's own. */
    team: Schema.optional(Schema.Boolean),
  },
  success: RpcSchema.Stream(AuthStep, ApiError),
  error: ApiError,
});

/**
 * Start the sign-in workspace ahead of time. Returns the id the next StartAuth
 * for this provider should pass: `credentialId` itself, or one kept for a new sign-in.
 */
const WarmSignIn = Rpc.make("WarmSignIn", {
  payload: { provider: Provider, credentialId: Schema.optional(CredentialId) },
  success: CredentialId,
  error: ApiError,
});

/** Answer a NeedInput step (an API key, or a code the provider shows). */
const AuthInput = Rpc.make("AuthInput", {
  payload: {
    sessionId: AuthSessionId,
    text: Schema.String,
    team: Schema.optional(Schema.Boolean),
  },
  success: Schema.Void,
  error: ApiError,
});

const DeleteCredential = Rpc.make("DeleteCredential", {
  payload: { credentialId: CredentialId, team: Schema.optional(Schema.Boolean) },
  success: Schema.Void,
  error: ApiError,
});

// Environments

const ListEnvironments = Rpc.make("ListEnvironments", {
  success: Schema.Array(Environment),
  error: ApiError,
});

const SaveEnvironment = Rpc.make("SaveEnvironment", {
  payload: {
    id: Schema.NullOr(EnvironmentId),
    /** The project it is for. A shared project's environment belongs to the organization. */
    projectId: Schema.optional(ProjectId),
    name: Schema.String,
    /** Left out by older apps: a saved environment keeps its size. */
    size: Schema.optional(WorkspaceSize),
    setupScript: Schema.String,
    envVars: Schema.String,
    network: NetworkAccess,
    packageManagers: Schema.Boolean,
    allowedHosts: Schema.Array(Schema.String),
    /** Left out by older apps: a saved environment keeps what it has. */
    webPages: Schema.optional(Schema.Boolean),
    secrets: Schema.Array(NetworkSecret),
    /** New secret values by name. Omitted names keep their stored value. */
    secretValues: Schema.Record(Schema.String, Schema.String),
  },
  success: Environment,
  error: ApiError,
});

/**
 * What is wrong with these secrets, or null. The Mac app asks before it saves a secret with fields
 * that an older deployment would drop: that one does not know this call, so nothing is saved there.
 */
const CheckSecrets = Rpc.make("CheckSecrets", {
  payload: { secrets: Schema.Array(NetworkSecret) },
  success: Schema.NullOr(Schema.String),
  error: ApiError,
});

/**
 * The person's key for an agent that asked for it (`McpInputRequest.secret`). The values go into the
 * project's environment and nowhere else: the agent hears only that the secret is there.
 */
const GiveSecret = Rpc.make("GiveSecret", {
  payload: {
    threadId: ThreadId,
    inputId: Schema.String,
    /** As the agent asked for it, or as the person changed it. The name stays. */
    secret: NetworkSecret,
    /** A value for each header, by its key. */
    values: Schema.Record(Schema.String, Schema.String),
  },
  success: Schema.Void,
  error: ApiError,
});

/** The environment's setup cache, or null when there is none that is fresh. */
const GetSetupCache = Rpc.make("GetSetupCache", {
  payload: { environmentId: EnvironmentId },
  success: Schema.NullOr(SetupCache),
  error: ApiError,
});

/** Drop the setup cache: the next new container runs the setup script again. */
const ClearSetupCache = Rpc.make("ClearSetupCache", {
  payload: { environmentId: EnvironmentId },
  success: Schema.Void,
  error: ApiError,
});

// MCP

/** The caller's own MCP connections. Every project of theirs may use them, or some: see SetMcpGateway. */
const ListMcpConnections = Rpc.make("ListMcpConnections", {
  success: Schema.Array(McpConnection),
  error: ApiError,
});

const AddMcpConnection = Rpc.make("AddMcpConnection", {
  payload: {
    name: Schema.String,
    url: Schema.String,
    token: Schema.String,
    /** The owner's own OAuth client, for a server that lets no new client register. */
    client: Schema.optional(
      Schema.Struct({
        id: Schema.String,
        /** Empty: a public client. */
        secret: Schema.String,
        /** person: the owner signs in. app: the client signs in as itself. */
        signIn: Schema.Literals(["person", "app"]),
      }),
    ),
  },
  success: Schema.Array(McpConnection),
  error: ApiError,
});

const RemoveMcpConnection = Rpc.make("RemoveMcpConnection", {
  payload: { connectionId: McpConnectionId },
  success: Schema.Array(McpConnection),
  error: ApiError,
});

/** Connect to the server through its token and list its tools. Sets status and tools. */
const CheckMcpConnection = Rpc.make("CheckMcpConnection", {
  payload: { connectionId: McpConnectionId },
  success: Schema.Array(McpConnection),
  error: ApiError,
});

/** Start an OAuth sign-in. The owner opens `url`; the server's redirect lands on the Api. */
const StartMcpSignIn = Rpc.make("StartMcpSignIn", {
  payload: { connectionId: McpConnectionId },
  success: Schema.Struct({ url: Schema.String, attempt: Schema.optional(Schema.String) }),
  error: ApiError,
});

/** Only the owner can follow or cancel this attempt. Never use OAuth state as its ID. */
const FollowMcpSignIn = Rpc.make("FollowMcpSignIn", {
  payload: { connectionId: McpConnectionId, attempt: Schema.String, cancel: Schema.Boolean },
  success: Schema.Struct({ done: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
  error: ApiError,
});

/**
 * Which connections and tools a project may use. Null: all of its owner's, which a shared
 * project cannot have. In a shared project the caller changes their own connections only.
 */
const SetMcpGateway = Rpc.make("SetMcpGateway", {
  payload: { projectId: ProjectId, gateway: Schema.NullOr(McpGateway) },
  success: Project,
  error: ApiError,
});

// GitHub

/** The GitHub App and its installations, as last read. */
const GetGitHub = Rpc.make("GetGitHub", {
  payload: {},
  success: GitHubStatus,
  error: ApiError,
});

/**
 * Start making the GitHub App from its manifest. The URL opens a page that sends
 * the manifest to GitHub; GitHub then returns the owner to the Api. Organization
 * null makes the App on the owner's personal account.
 */
const StartGitHubApp = Rpc.make("StartGitHubApp", {
  payload: { name: Schema.String, organization: Schema.NullOr(Schema.String) },
  success: Schema.Struct({ url: Schema.String }),
  error: ApiError,
});

/** Read the installations from GitHub again. */
const RefreshGitHub = Rpc.make("RefreshGitHub", {
  payload: {},
  success: GitHubStatus,
  error: ApiError,
});

/** The repositories the App may use, read from GitHub now. */
const ListGitHubRepos = Rpc.make("ListGitHubRepos", {
  payload: {},
  success: GitHubRepositories,
  error: ApiError,
});

/** Find one repository by owner/name; null when there is none that Farstep can see. */
const FindGitHubRepo = Rpc.make("FindGitHubRepo", {
  payload: { slug: Schema.String },
  success: Schema.NullOr(GitHubLookup),
  error: ApiError,
});

/** Forget the App and its key. The App itself stays on GitHub until the owner deletes it. */
const ForgetGitHubApp = Rpc.make("ForgetGitHubApp", {
  payload: {},
  success: Schema.Void,
  error: ApiError,
});

/** The Git hosts beside github.com: GitHub Enterprise Server and GitLab. */
const ListGitHosts = Rpc.make("ListGitHosts", {
  payload: {},
  success: Schema.Array(GitHostInfo),
  error: ApiError,
});

/** Check an access token on its host and keep it, sealed. A new token for a host replaces the old one. */
const ConnectGitHost = Rpc.make("ConnectGitHost", {
  payload: { ...GitServer.fields, token: Schema.String },
  success: GitHostInfo,
  error: ApiError,
});

/** Forget a host's token. It stays valid on the host until a person deletes it there. */
const ForgetGitHost = Rpc.make("ForgetGitHost", {
  payload: { address: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** The repositories that the hosts' tokens reach, read now. */
const ListGitHostRepos = Rpc.make("ListGitHostRepos", {
  payload: {},
  success: Schema.Array(GitHostRepositories),
  error: ApiError,
});

/** Find one repository on a connected host; null when its token cannot see it. */
const FindGitHostRepo = Rpc.make("FindGitHostRepo", {
  payload: { address: Schema.String, slug: Schema.String },
  success: Schema.NullOr(GitHubRepository),
  error: ApiError,
});

// Linear

/** The Linear app, its workspace and the URLs to paste in Linear. */
const GetLinear = Rpc.make("GetLinear", {
  payload: {},
  success: LinearStatus,
  error: ApiError,
});

/**
 * Save the OAuth app the owner made in Linear. The webhook signing secret may be
 * empty: then mentions and delegations do not start threads.
 */
const SaveLinearApp = Rpc.make("SaveLinearApp", {
  payload: { clientId: Schema.String, clientSecret: Schema.String, webhookSecret: Schema.String },
  success: LinearStatus,
  error: ApiError,
});

/** The Linear authorize URL (actor=app) for the saved app. */
const StartLinearSignIn = Rpc.make("StartLinearSignIn", {
  payload: {},
  success: Schema.Struct({ url: Schema.String }),
  error: ApiError,
});

/** The project where Linear mentions and delegations start threads; null: the first one. */
const SetLinearProject = Rpc.make("SetLinearProject", {
  payload: { projectId: Schema.NullOr(Schema.String) },
  success: LinearStatus,
  error: ApiError,
});

/**
 * The owner changed the app's callback and webhook URLs in Linear to the ones
 * GetLinear shows now (after the deployment moved to a new domain).
 */
const MovedLinearApp = Rpc.make("MovedLinearApp", {
  payload: {},
  success: LinearStatus,
  error: ApiError,
});

/** Sign out of the workspace and forget the app. The app stays in Linear until the owner deletes it. */
const ForgetLinear = Rpc.make("ForgetLinear", {
  payload: {},
  success: Schema.Void,
  error: ApiError,
});

/** The Cloudflare account projects deploy to. */
const GetCloudflare = Rpc.make("GetCloudflare", {
  payload: {},
  success: CloudflareStatus,
  error: ApiError,
});

/** Check a Cloudflare API token and keep it, sealed. `accountId` picks one when it reaches several. */
const ConnectCloudflare = Rpc.make("ConnectCloudflare", {
  payload: { token: Schema.String, accountId: Schema.NullOr(Schema.String) },
  success: CloudflareConnected,
  error: ApiError,
});

/** Forget the token. It stays valid at Cloudflare until a person deletes it there. */
const DisconnectCloudflare = Rpc.make("DisconnectCloudflare", {
  payload: {},
  success: CloudflareStatus,
  error: ApiError,
});

/** Admin: what this Farstep costs on Cloudflare this month. `refresh` reads the usage again now. */
const GetCloudflareCost = Rpc.make("GetCloudflareCost", {
  payload: { refresh: Schema.Boolean },
  success: CloudflareCost,
  error: ApiError,
});

/** Admin: check a token that reads the account's usage, and keep it, sealed. */
const ConnectCloudflareCost = Rpc.make("ConnectCloudflareCost", {
  payload: { token: Schema.String },
  success: CloudflareCost,
  error: ApiError,
});

/** Admin: forget the usage token and the last report. */
const DisconnectCloudflareCost = Rpc.make("DisconnectCloudflareCost", {
  payload: {},
  success: CloudflareCost,
  error: ApiError,
});

/** Admin: the version of this Farstep and what is newer. `refresh` asks GitHub again now. */
const GetUpdate = Rpc.make("GetUpdate", {
  payload: { refresh: Schema.Boolean },
  success: DeploymentUpdate,
  error: ApiError,
});

/** Admin: update this Farstep. It goes on after the person approves the sign-in on Cloudflare. */
const StartUpdate = Rpc.make("StartUpdate", {
  payload: {},
  success: DeploymentUpdate,
  error: ApiError,
});

/** Admin: keep the sign-in to Cloudflare for the next updates, or remove it. Not during an update. */
const KeepUpdateSignIn = Rpc.make("KeepUpdateSignIn", {
  payload: { keep: Schema.Boolean },
  success: DeploymentUpdate,
  error: ApiError,
});

/** Admin: stop waiting for the approval, or close the message of an update that ended. */
const CancelUpdate = Rpc.make("CancelUpdate", {
  payload: {},
  success: DeploymentUpdate,
  error: ApiError,
});

/** Answer an MCP server's request for input, by the McpInput entry's inputId. */
const AnswerMcpInput = Rpc.make("AnswerMcpInput", {
  payload: {
    threadId: ThreadId,
    inputId: Schema.String,
    answers: Schema.Record(Schema.String, McpInputAnswer),
  },
  success: Schema.Void,
  error: ApiError,
});

/** The HTML, CSP and data of one MCP App shown in a thread. */
const GetMcpApp = Rpc.make("GetMcpApp", {
  payload: { threadId: ThreadId, appId: Schema.String },
  success: McpAppView,
  error: ApiError,
});

/**
 * A request from an MCP App to its own server (tools/call or resources/read),
 * forwarded by the thread through the gateway. Params and result are JSON.
 */
const McpAppRequest = Rpc.make("McpAppRequest", {
  payload: {
    threadId: ThreadId,
    appId: Schema.String,
    method: Schema.Literals(["tools/call", "resources/read"]),
    paramsJson: Schema.String,
  },
  success: Schema.Struct({ resultJson: Schema.String }),
  error: ApiError,
});

/**
 * Send a message that the page of an MCP App wrote, after the person read it and agreed. The
 * chat shows which app it is from, and it is never a command. A client must not send an App's
 * text with SendMessage, which is for the person's own words.
 */
const SendMcpAppMessage = Rpc.make("SendMcpAppMessage", {
  payload: {
    threadId: ThreadId,
    appId: Schema.String,
    text: Schema.String,
    requestId: Schema.String,
  },
  success: Schema.Void,
  error: ApiError,
});

/** Prompts, resources and templates of a thread's MCP servers, for the composer's / and @ menus. */
const ListMcpCatalog = Rpc.make("ListMcpCatalog", {
  payload: { threadId: ThreadId },
  success: Schema.Array(McpCatalog),
  error: ApiError,
});

/** An MCP prompt's messages as text, put in the composer for the owner to send. */
const GetMcpPrompt = Rpc.make("GetMcpPrompt", {
  payload: {
    threadId: ThreadId,
    server: Schema.String,
    name: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.String),
  },
  success: Schema.Struct({ text: Schema.String }),
  error: ApiError,
});

/** MCP completion: suggestions for one prompt argument or template variable. */
const CompleteMcpArgument = Rpc.make("CompleteMcpArgument", {
  payload: {
    threadId: ThreadId,
    server: Schema.String,
    ref: McpCompletionRef,
    argument: Schema.String,
    value: Schema.String,
    context: Schema.Record(Schema.String, Schema.String),
  },
  success: Schema.Array(Schema.String),
  error: ApiError,
});

/** The event types a connection offers (MCP Events extension). */
const ListMcpEvents = Rpc.make("ListMcpEvents", {
  payload: { projectId: ProjectId, connectionId: McpConnectionId },
  success: Schema.Array(McpEventType),
  error: ApiError,
});

/** Start a thread each time an event happens. `argumentsJson` fills the event's inputSchema. */
const SubscribeMcpEvent = Rpc.make("SubscribeMcpEvent", {
  payload: {
    projectId: ProjectId,
    connectionId: McpConnectionId,
    event: Schema.String,
    argumentsJson: Schema.String,
    instructions: Schema.String,
  },
  success: Schema.Array(McpEventSubscription),
  error: ApiError,
});

const UnsubscribeMcpEvent = Rpc.make("UnsubscribeMcpEvent", {
  payload: { projectId: ProjectId, subscriptionId: Schema.String },
  success: Schema.Array(McpEventSubscription),
  error: ApiError,
});

const ListMcpEventSubscriptions = Rpc.make("ListMcpEventSubscriptions", {
  payload: { projectId: ProjectId },
  success: Schema.Array(McpEventSubscription),
  error: ApiError,
});

// Notifications

/** WaitingOnYou and ReadyForReview events, ready for push delivery. */
const WatchNotifications = Rpc.make("WatchNotifications", {
  success: RpcSchema.Stream(Notification, ApiError),
  error: ApiError,
});

const ListNotifications = Rpc.make("ListNotifications", {
  success: Schema.Array(Notification),
  error: ApiError,
});

/**
 * Only for a Mac app from before 2026-12-26. It hides "Fast decisions" on this answer. With no such
 * call it would say that the deployment is older.
 */
const GetFastDecisions = Rpc.make("GetFastDecisions", { success: Schema.Null, error: ApiError });

// People (see User.ts). Admin-only calls say so.

const GetMe = Rpc.make("GetMe", { success: Me, error: ApiError });

const UpdateMe = Rpc.make("UpdateMe", {
  payload: { name: Schema.String, email: Schema.String },
  success: Me,
  error: ApiError,
});

const ListDevices = Rpc.make("ListDevices", { success: Schema.Array(Device), error: ApiError });

const RevokeDevice = Rpc.make("RevokeDevice", {
  payload: { deviceId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** The projects that an outside agent of this person may reach (`Device.agent`): the whole list. */
const SetAgentProjects = Rpc.make("SetAgentProjects", {
  payload: { deviceId: Schema.String, projectIds: Schema.Array(ProjectId) },
  success: Schema.Void,
  error: ApiError,
});

/** A new device token for this person (to paste into the CLI or an app); shown once. */
const NewDeviceToken = Rpc.make("NewDeviceToken", {
  payload: { name: Schema.String },
  success: Schema.String,
  error: ApiError,
});

const ListPasskeys = Rpc.make("ListPasskeys", {
  success: Schema.Array(Passkey),
  error: ApiError,
});

const DeletePasskey = Rpc.make("DeletePasskey", {
  payload: { passkeyId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Admin. */
const ListMembers = Rpc.make("ListMembers", { success: Schema.Array(Member), error: ApiError });

/** Everyone on this Farstep, to pick who a shared project is for. */
const ListPeople = Rpc.make("ListPeople", { success: Schema.Array(Person), error: ApiError });

/** Admin: this month's cost of the shared projects, and its limit. */
const GetTeamSpend = Rpc.make("GetTeamSpend", { success: TeamSpend, error: ApiError });

/** Admin: the most the shared projects may cost in a month. Null: no limit. */
const SetTeamLimit = Rpc.make("SetTeamLimit", {
  payload: { limitUsd: Schema.NullOr(Schema.Number) },
  success: TeamSpend,
  error: ApiError,
});

/** Admin: add a person and get their invite link (emailed too when email is on). */
const InviteMember = Rpc.make("InviteMember", {
  payload: { email: Schema.String, name: Schema.String, role: Role },
  success: Invite,
  error: ApiError,
});

/** Admin: a fresh invite link for someone, which also signs them in on a new device. */
const NewInviteLink = Rpc.make("NewInviteLink", {
  payload: { memberId: Schema.String },
  success: Invite,
  error: ApiError,
});

/** Admin. */
const SetMemberRole = Rpc.make("SetMemberRole", {
  payload: { memberId: Schema.String, role: Role },
  success: Schema.Void,
  error: ApiError,
});

/** Admin: remove a person. Their space's data stays in storage. */
const RemoveMember = Rpc.make("RemoveMember", {
  payload: { memberId: Schema.String },
  success: Schema.Void,
  error: ApiError,
});

/** Admin. */
const GetAuthSettings = Rpc.make("GetAuthSettings", { success: AuthSettings, error: ApiError });

/** Admin: an empty client id removes the provider; an empty secret keeps the saved one. */
const SaveAuthProvider = Rpc.make("SaveAuthProvider", {
  payload: { provider: OAuthProvider, clientId: Schema.String, clientSecret: Schema.String },
  success: AuthSettings,
  error: ApiError,
});

/** Admin: stop trusting a web app address for sign-in. */
const RemoveAuthOrigin = Rpc.make("RemoveAuthOrigin", {
  payload: { origin: Schema.String },
  success: AuthSettings,
  error: ApiError,
});

/** No class: TypeScript reads the calls of a class one by one, and gives up at this many. */
/**
 * Most calls. TypeScript compares each handler with each call of its group and gives up a little
 * above 235 (TS2589), so new calls go in a smaller group below, with a handler layer of its own.
 */
export const MainApi = RpcGroup.make(
  ListProjects,
  CreateProject,
  GetProject,
  UpdateProject,
  DeleteProject,
  ShareProject,
  SetProjectSharing,
  ListThreads,
  ListAllThreads,
  GetInbox,
  ReadAllThreads,
  SetInboxLater,
  ListInboxHistory,
  WatchThread,
  SendMessage,
  TranscribeSpeech,
  StopThread,
  WarmThread,
  SendNow,
  RemoveWaiting,
  React,
  ResolveThread,
  RenameThread,
  StarThread,
  RemindThread,
  HideAttachments,
  DeleteThread,
  LandThread,
  GetMerges,
  SaveMergeRule,
  GrantMerges,
  QueueMerge,

  AnswerBrokenMerge,
  CreateCodeRepo,
  GetCodeRepoAccess,
  GetChangeDiff,
  GetChecks,
  ListChecks,
  ListActions,
  ListDeployPlans,
  StartDeployHelp,
  GetPreview,
  ListPreviewKeys,
  SavePreviewKey,
  DeletePreviewKey,
  ListPipelines,
  GetPipeline,
  GetPipelineLog,
  StartPipeline,
  CancelPipeline,
  KillContainer,
  GetBrowser,
  StartBrowser,
  GetBrowserFrame,
  SetBrowserController,
  SendBrowserInput,
  ResumeThread,
  ProbeContainer,
  ProbeWork,
  ListPullRequestChecks,
  AskAside,
  SuggestNext,
  ListRepoFiles,
  GetThreadDiff,
  SendReview,
  ListReviews,
  StartReview,
  SetFinding,
  ListReviewAgents,
  SaveReviewAgent,
  DeleteReviewAgent,
  ListRunNotes,
  SaveRunNotes,
  ListExplanations,
  ExplainChange,
  GetExplainSettings,
  SaveExplainSettings,
  SetAutoFix,
  SetThreadModel,
  ShareThread,
  InspectThread,
  GetThreadShare,
  UnshareThread,
  ForkThread,
  RewindThread,
  GetControls,
  SetControls,
  GetAutoNotice,
  AnswerAutoNotice,
  AnswerApproval,
  ListMemory,
  WriteMemory,
  DeleteMemory,
  MemoryHistory,
  ReadMemoryVersion,
  GetMemoryLearning,
  SetMemoryLearning,
  ListPendingMemory,
  GetPreferences,
  SavePreferences,
  NoteTimeZone,
  GetModelSettings,
  SaveModelSettings,
  ListModelEfforts,
  ListProviderModels,
  RefreshCard,
  ListUsage,
  ListRuns,
  ListThreadSpend,
  ListPlanUsage,
  ResolvePendingMemory,
  ListArtifacts,
  GetArtifact,
  DeleteArtifact,
  SetArtifactTab,
  GetScreen,
  SaveDocument,
  ListDocumentComments,
  ChangeDocumentComment,
  SendDocumentComments,
  ArtifactData,
  CallArtifactTool,
  ForgetArtifactTool,
  ListFiles,
  ListCustomizations,
  ListAgentEdits,
  DecideAgentEdit,
  WriteTextFile,
  PinFile,
  DeleteFile,
  ListAutomations,
  ListRoutines,
  SaveAutomation,
  SetAutomationEnabled,
  DeleteAutomation,
  RunAutomation,
  ListAutomationRuns,
  ListProjectEvents,
  GetErrorAddress,
  ListScheduledTasks,
  SaveScheduledTask,
  PauseScheduledTask,
  DeleteScheduledTask,
  RunScheduledTask,
  ListIssues,
  SaveIssue,
  SetIssueState,
  DeleteIssue,
  StartIssue,
  GetGoal,
  GetPrinciples,
  AnswerPrinciples,
  ListCredentials,
  ListTeamCredentials,
  StartAuth,
  WarmSignIn,
  AuthInput,
  DeleteCredential,
  ListEnvironments,
  SaveEnvironment,
  CheckSecrets,
  GiveSecret,
  GetSetupCache,
  ClearSetupCache,
  ListMcpConnections,
  AddMcpConnection,
  RemoveMcpConnection,
  CheckMcpConnection,
  StartMcpSignIn,
  FollowMcpSignIn,
  SetMcpGateway,
  GetGitHub,
  StartGitHubApp,
  RefreshGitHub,
  ListGitHubRepos,
  FindGitHubRepo,
  ForgetGitHubApp,
  ListGitHosts,
  ConnectGitHost,
  ForgetGitHost,
  ListGitHostRepos,
  FindGitHostRepo,
  GetLinear,
  SaveLinearApp,
  StartLinearSignIn,
  SetLinearProject,
  MovedLinearApp,
  ForgetLinear,
  GetCloudflare,
  ConnectCloudflare,
  DisconnectCloudflare,
  GetCloudflareCost,
  ConnectCloudflareCost,
  DisconnectCloudflareCost,
  GetUpdate,
  StartUpdate,
  KeepUpdateSignIn,
  CancelUpdate,
  AnswerMcpInput,
  GetMcpApp,
  McpAppRequest,
  SendMcpAppMessage,
  ListMcpCatalog,
  GetMcpPrompt,
  CompleteMcpArgument,
  ListMcpEvents,
  SubscribeMcpEvent,
  UnsubscribeMcpEvent,
  ListMcpEventSubscriptions,
  WatchNotifications,
  ListNotifications,
  GetFastDecisions,
  GetMe,
  UpdateMe,
  ListDevices,
  RevokeDevice,
  SetAgentProjects,
  NewDeviceToken,
  ListPasskeys,
  DeletePasskey,
  ListMembers,
  ListPeople,
  GetTeamSpend,
  SetTeamLimit,
  InviteMember,
  NewInviteLink,
  SetMemberRole,
  RemoveMember,
  GetAuthSettings,
  SaveAuthProvider,
  RemoveAuthOrigin,
  ConnectFolder,
  StartFolderThread,
  DisconnectFolder,
  ListFolders,
  TakeFolderCall,
  AnswerFolderCall,
);

export const BindingApi = RpcGroup.make(
  ListDeploymentSecrets,
  SaveDeploymentSecret,
  DeleteDeploymentSecret,
);

export const WorkflowApi = RpcGroup.make(
  ListWorkflows,
  RunWorkflow,
  StopWorkflow,
  SaveWorkflow,
  DeleteWorkflow,
);

/** All calls between the server and the apps. */
export const Api = MainApi.merge(WorkflowApi, BindingApi);
