import * as Cloudflare from "@alchemy.run/cloudflare";
import type { AsideTurn, PullRequestCheck } from "@farstep/contract/Api";
import type { AskCard, AskChoice } from "@farstep/contract/Ask";
import {
  Controls,
  type ControlsPatch,
  decide,
  levelOf,
  mcpToolKey,
  patchControls,
  githubAccess,
  WORKFLOW_PUSH,
  linearAccess,
  PROXY_KEYS,
  resolveControls,
  ruleFor,
  serverOn,
  skillOn,
  type EffectiveControls,
} from "@farstep/contract/Controls";
import {
  BROWSER_PROMPT,
  type BrowserController,
  type BrowserInput,
  type BrowserPoint,
} from "@farstep/contract/Browser";
import {
  type Credential as CredentialInfo,
  ModelChoice,
  type Provider,
} from "@farstep/contract/Credential";
import { DEFAULT_SIZE, type NetworkSecret, WorkspaceSize } from "@farstep/contract/Environment";
import type { FolderAnswer, ThreadFolder } from "@farstep/contract/Folder";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { CommitAuthor, DEFAULT_COMMIT } from "@farstep/contract/Preferences";
import {
  CONTEXT_HOST,
  MergeMethod as MergeMethodSetting,
  codeForkRemote,
  codeRemote,
  Repository,
  type GitServer,
  repositoryHost,
  serverOf,
  GITHUB,
} from "@farstep/contract/Project";
import {
  Attachment,
  Attempt,
  attachmentPath,
  type BackgroundTask,
  BEAT_EVERY_MS,
  MESSAGES_ABOVE,
  Forwarded,
  Author,
  Entry,
  type Fault as FaultShown,
  NO_SPEND,
  ReplyTo,
  SentComments,
  ThreadEvent,
  ThreadKind,
  ThreadAsk,
  type ThreadNow,
  ThreadSummary,
  type ThreadState,
  type McpCatalog,
  type McpCompletionRef,
  type McpInputAnswer,
  type WorkerReport,
  compactCommand,
  shellCommand,
  isEmoji,
  type Reaction,
  asRead,
  autoFixes,
  changeAt,
  changeKey,
  changesOf,
  earlierOf,
  mainChangeOf,
  replacedBy,
  sameRepo,
  withChanges,
  withEarlier,
  type ThreadChange,
  type ThreadReminder,
} from "@farstep/contract/Thread";
import * as Alchemy from "alchemy";
import type { RuntimeContext } from "alchemy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Latch from "effect/Latch";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  AdapterError,
  AgentEvent,
  CredentialRejected,
  type Adapter,
  type AgentSession,
  type SessionContext,
} from "./adapter/Adapter.ts";
import {
  AGY_MCP_FILE,
  antigravityAdapter,
  claudeAdapter,
  turnLines,
  type CliHost,
  type CostSeen,
} from "./adapter/Cli.ts";
import {
  lookAndAnswer,
  piAdapter,
  type PiProvider,
  type PiConversationId,
  type PiEntryId,
  type PiHost,
  type StoppedAnswer,
  sample,
} from "./adapter/Pi.ts";
import type { MovedCommand } from "./adapter/PiCommands.ts";
import type { Followed } from "./adapter/PiSubagents.ts";
import Credential, { PROVIDER_CLI } from "./Credential.ts";
import Merges from "./Merges.ts";
import Ready from "./Ready.ts";
import Owner from "./Owner.ts";
import * as BackupParts from "./lib/BackupParts.ts";
import * as Cards from "./lib/Cards.ts";
import * as Box from "./lib/Box.ts";
import * as BrowserBox from "./lib/BrowserBox.ts";
import { BUTTONS_TARGET } from "@farstep/contract/AgentEdit";
import { CUSTOMIZE_TOOL } from "./lib/AgentEdits.ts";
import * as AgyHook from "./lib/AgyHook.ts";
import * as BackgroundWork from "./lib/BackgroundWork.ts";
import * as ApprovalCards from "./lib/ApprovalCards.ts";
import * as Approvals from "./lib/Approvals.ts";
import * as Asks from "./lib/Asks.ts";
import * as AutoMode from "./lib/AutoMode.ts";
import * as Doing from "./lib/Doing.ts";
import * as Pace from "./lib/Pace.ts";
import * as AutoFix from "./lib/AutoFix.ts";
import * as Lifecycle from "./lib/Lifecycle.ts";
import * as Diff from "./lib/Diff.ts";
import * as Kv from "./lib/Kv.ts";
import { allAfter, PAGE_OF_OLDER, partFrom, seqOf, startAt } from "./lib/Replay.ts";
import * as Crypto from "./lib/Crypto.ts";
import * as Customize from "./lib/Customize.ts";
import * as Acceptance from "./lib/Acceptance.ts";
import * as ReviewAgents from "./lib/ReviewAgents.ts";
import type { Review } from "@farstep/contract/ReviewAgent";
import * as ReviewComment from "./lib/ReviewComment.ts";
import { CheckSummary } from "@farstep/contract/Checks";
import { FILES_SERVER } from "./lib/FilesMcp.ts";
import {
  type Host,
  type HostRefused,
  type Pull,
  type PullAt,
  pullAt,
  type Remark,
} from "./lib/GitHost.ts";
import * as AgentFiles from "./lib/AgentFiles.ts";
import * as Aside from "./lib/Aside.ts";
import * as AsideTools from "./lib/AsideTools.ts";
import * as CodeFiles from "./lib/CodeFiles.ts";
import * as History from "./lib/History.ts";
import * as Turns from "./lib/Turns.ts";
import * as ChangeTools from "./lib/ChangeTools.ts";
import * as CodeSource from "./lib/CodeSource.ts";
import * as GitServers from "./lib/GitServers.ts";
import * as EventActions from "./lib/EventActions.ts";
import * as Extensions from "./lib/Extensions.ts";
import * as Explanations from "./lib/Explanations.ts";
import * as Fallback from "./lib/Fallback.ts";
import * as Fault from "./lib/Fault.ts";
import * as FolderMcp from "./lib/FolderMcp.ts";
import type { CommitCi } from "./lib/GitHubCi.ts";
import * as GitHubMention from "./lib/GitHubMention.ts";
import * as GitHubWork from "./lib/GitHubWork.ts";
import * as PermitMcp from "./lib/PermitMcp.ts";
import * as McpBridge from "./lib/McpBridge.ts";
import * as McpServer from "./lib/McpServer.ts";
import { FETCH_TOOL, isCallOf, PROJECT_SERVER, QUIET_TOOL } from "./lib/ProjectMcp.ts";
import { REACT_TOOL } from "./lib/OwnerTools.ts";
import * as Reactions from "./lib/Reactions.ts";
import { isAgentNote } from "./lib/AgentNotes.ts";
import * as SelfWake from "./lib/SelfWake.ts";
import * as CodeMode from "./lib/CodeMode.ts";
import * as ToolSearch from "./lib/ToolSearch.ts";
import * as Mcp from "./lib/Mcp.ts";
import * as Linear from "./lib/Linear.ts";
import { CARDS_SERVER } from "@farstep/contract/Card";
import { LINEAR_SERVER } from "@farstep/contract/Linear";
import * as McpThread from "./lib/McpThread.ts";
import {
  GITHUB_PLACEHOLDER,
  type GitCaller,
  InterceptProps,
  STEP_HEADER,
  KEPT,
  UpcallBody,
  vendorHosts,
} from "./lib/Props.ts";
import { HAND_BACK } from "./lib/HandBack.ts";
import * as UsageLimit from "./lib/UsageLimit.ts";
import * as WorkTree from "./lib/WorkTree.ts";
import * as WorkflowPush from "./lib/WorkflowPush.ts";
import * as WorkspaceTools from "./lib/WorkspaceTools.ts";
import * as ReadyWorkspace from "./lib/ReadyWorkspace.ts";
import * as SessionPoints from "./lib/SessionPoints.ts";
import * as SetupCache from "./lib/SetupCache.ts";
import { AccessGrant } from "./lib/Secrets.ts";
import * as Settled from "./lib/Settled.ts";
import * as SettingWords from "./lib/SettingWords.ts";
import * as MergeMethod from "./lib/MergeMethod.ts";
import type { After, MergeAsked, Ticket } from "./lib/MergeQueue.ts";
import * as Places from "./lib/Places.ts";
import * as MergeTicket from "./lib/MergeTicket.ts";
import * as MergeWords from "./lib/MergeWords.ts";
import * as Meter from "./lib/Meter.ts";
import { levelsOf } from "./lib/ModelEfforts.ts";
import { MERGES_SECTION } from "./lib/ProjectRules.ts";
import * as Attempts from "./lib/Attempts.ts";
import * as Prepare from "./lib/Prepare.ts";
import * as Prompt from "./lib/Prompt.ts";
import * as Conversation from "./lib/Conversation.ts";
import * as Routing from "./lib/Routing.ts";
import * as Share from "./lib/Share.ts";
import * as Restart from "./lib/Restart.ts";
import * as Repeats from "./lib/RepeatedCalls.ts";
import * as Replies from "./lib/Replies.ts";
import * as Sent from "./lib/SentComments.ts";
import * as Inspect from "./lib/Inspect.ts";
import * as Runs from "./lib/Runs.ts";
import { ChangeCommit, type DiffScope, type ThreadDiff } from "@farstep/contract/Review";
import { MessageSource } from "@farstep/contract/Run";
import { RunCalls, type ThreadInspection } from "@farstep/contract/Inspect";
import * as Handover from "./lib/Handover.ts";
import * as Report from "./lib/Report.ts";
import { isByItself, sourceOf } from "./lib/Source.ts";
import * as Stalled from "./lib/Stalled.ts";
import * as ShellCommand from "./lib/ShellCommand.ts";
import * as Team from "./lib/Team.ts";
import { aroundMessage, carried, conversationLines, earlierText, recentOf } from "./lib/Recent.ts";
import * as Pages from "./lib/Pages.ts";
import * as PullNews from "./lib/PullNews.ts";
import * as SystemOne from "./lib/SystemOne.ts";
import * as Web from "./lib/Web.ts";
import { isSearchTool } from "@farstep/contract/Web";
import { WORKFLOW_DIR } from "@farstep/contract/Workflow";
import { ProjectFiles } from "./Storage.ts";
import { Workspace } from "./Workspace.ts";

/** How the thread plans the next look at an unused workspace: when, and unused since when. */
interface IdleArm {
  look: (after: number, since: number) => Effect.Effect<void, never, RuntimeContext>;
}

/** Polls this thread's MCP tasks; set once the MCP host exists. */
interface McpPolling {
  run: Effect.Effect<void, never, RuntimeContext>;
}

/** Starts and stops the auto-fix job; set once the job exists, since its turns reach the turn code. */
interface AutoFixHooks {
  /** Look at the open pull requests from now on. Nothing happens when there are none, or it is off. */
  run: Effect.Effect<void, never, RuntimeContext>;
  /** The same, only for a thread that never did: another `run` would put off the next look. */
  begin: Effect.Effect<void, never, RuntimeContext>;
  stop: Effect.Effect<void, never, RuntimeContext>;
}

/** A reminder that is due, and a look at the CI this thread waits for; set once both exist. */
interface WakeHooks {
  ring: (id: string) => Effect.Effect<void, never, RuntimeContext>;
  ci: Effect.Effect<void, never, RuntimeContext>;
}

/** Merges this thread's change, once the merge job exists. `head`: only that commit. */
interface LandHooks {
  /** Look at the merge again after this time. */
  look: (afterMs: number) => Effect.Effect<void, never, RuntimeContext>;
}

/** The report that the agent gave in the running turn. */
const REPORTED = "reported";

/** The turn in which the agent heard that its context is full. */
const FULL_TOLD = "full:told";

/** The agent was asked for the page that explains its large change. That happens once. */
const EXPLAIN_ASKED = "explain:asked";

/** The earlier pull requests of the thread were looked for on their host. */
const EARLIER_FOUND = "earlier:found";

/** The questions from the project chat that the agent answered in the running turn. */
const ANSWERED = "answered";

const Answered = Schema.Struct({
  requestId: Schema.String,
  questions: Schema.Array(Schema.String),
});

/** For this long, what a turn's start read about its credential holds for its next steps. */
const CHECKED_MS = 5_000;

/** What fills the context, as it was read last (`Inspect.Filled`). */
const FILLED = "filled";

/** The message that has the agent's 👀, until the agent answers. */
const SEEN_ON = "react:seen";

/** The turn in which the agent reacted: its emoji can be the whole answer. */
const REACTED_IN = "react:turn";

const MERGE_KEY = `mcp__${PROJECT_SERVER}__${ChangeTools.MERGE_TOOL}`;

/** The answer that was stopped last, for the next message to an agent on the Pi harness. */
const PI_STOPPED = "pi:stopped";

const PI_MOVED = "pi:moved";

/** How the project wants the merge done (`MergeMethod`), as it was when it was asked for. */
const LAND_METHOD = "land-method";

/** What a merge from before the queue left: it went on until a time, for some of the changes. */
const OLD_LANDING = ["land-after", "land-only", "land-until"];

/** A command that writes without a pause has no save with all its files. */
const SAVE_TRIES = 3;

/** Standing context the project hands a thread with each message. */
export const TurnContext = Schema.Struct({
  /** The project's sections of the system prompt; the thread adds what every model gets. */
  sections: Schema.Array(Prompt.Section).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** The project's credential and model; a thread override wins. */
  model: Schema.NullOr(ModelChoice),
  repositories: Schema.Array(Repository),
  setupScript: Schema.String,
  /** Names of the project's MCP connections, reached through the MCP gateway. */
  mcp: Schema.Array(Schema.String),
  /** For a server that the project's gateway narrows: the tools it lets through. */
  mcpTools: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  /** The project's environment: the setup cache is kept per environment. */
  environmentId: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
  /** The size of the project's workspaces. */
  size: Schema.optionalKey(WorkspaceSize),
  /** The zone of the person the thread works for, and who its commits are by. */
  timeZone: Schema.optionalKey(Schema.NullOr(Schema.String)),
  commit: Schema.optionalKey(CommitAuthor),
  /** Environment variables, exported in every command the agent runs. */
  envVars: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  /** Network policy and repositories as JSON: part of the setup cache key. */
  cacheInputs: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  /** The project's `.claude/` folder: copied to `~/.claude` when its version changes. */
  claude: Schema.optionalKey(
    Schema.Struct({
      version: Schema.String,
      marketplaces: Schema.Array(Schema.String),
      plugins: Schema.Array(Schema.String),
      /** The skills section for agents that do not read `~/.claude` themselves. */
      skillsPrompt: Schema.String,
      /** Hook events in settings.json; Mode A runs tool, prompt, Stop and SessionStart hooks itself. */
      hooks: Schema.optionalKey(Schema.Array(Schema.String)),
      /** Custom subagents of `.claude/agents`; Mode A offers them through its `task` tool. */
      agents: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ name: Schema.String, description: Schema.String, path: Schema.String }),
        ),
      ),
    }),
  ),
  /** Settings and project layers of agent controls; the chat's own layer goes on top. */
  controls: Schema.optionalKey(Schema.Array(Controls)),
  /**
   * The project chat. Each turn is a new model session, with the recent turns and the thread
   * list ahead of the message (lib/Turns.ts).
   */
  freshTurns: Schema.optionalKey(Schema.Boolean),
  /** The space of the project, whose credentials the thread may use. Missing on older contexts. */
  space: Schema.optionalKey(Schema.String),
  /** Only for a reviewer: the commit that its workspace shows. */
  review: Schema.optionalKey(ReviewAgents.Target),
  /** Only for an agent of a workflow that reads: it has a shell and the web, and changes nothing. */
  step: Schema.optionalKey(Schema.Boolean),
  /** Only for the verifier: what the project's ready workspace is made from, as for a worker. */
  ready: Schema.optionalKey(
    Schema.Struct({
      repositories: Schema.Array(Repository),
      script: Schema.String,
      inputs: Schema.String,
    }),
  ),
});

export type TurnContext = typeof TurnContext.Type;

/** How far back the end of a turn looks for its report and the text beside it. */
const LAST_STEPS = 60;

/** How often a waiting message is offered to an agent in the middle of a step. */
const OFFER_EVERY = "3 seconds";

const ACCOUNT_GONE = "This model account is not in Settings any more. Choose another model.";

/** How long the owner's message then waits for a command, before that goes on in the background. */
const COMMAND_PATIENCE = 5000;

const Queued = Schema.Struct({
  requestId: Schema.String,
  /** Read it with `sourceOf`: messages stored before this field have none. */
  source: Schema.optional(MessageSource),
  replyPath: Schema.optionalKey(Schema.Array(Schema.String)),
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /** In a shared project: who wrote it, or whose work it carries on. */
  author: Schema.optionalKey(Author),
  /** `text` is a person's message to the project chat. */
  forwarded: Schema.optionalKey(Forwarded),
  replyTo: Schema.optionalKey(ReplyTo),
  comments: Schema.optionalKey(SentComments),
  /** An owner message that is not in the transcript yet: it goes in when the agent gets it. */
  waiting: Schema.optionalKey(Schema.Boolean),
  /**
   * The running agent gets it like a waiting message, and the chat shows it already: Farstep's own
   * news, or a message that an agent took and did not read.
   */
  soon: Schema.optionalKey(Schema.Boolean),
  /** Sent again after its turn failed: what went ahead of it, and whether the agent had begun. */
  again: Schema.optionalKey(Schema.Struct({ prefix: Schema.String, began: Schema.Boolean })),
});

type Queued = typeof Queued.Type;

/** Whether a message can go to an agent that is in the middle of a turn. */
const mayJoin = ({ soon, waiting }: Queued) => waiting === true || soon === true;

const Turn = Schema.Struct({
  requestId: Schema.String,
  source: Schema.optional(MessageSource),
  replyPath: Schema.optionalKey(Schema.Array(Schema.String)),
  text: Schema.String,
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  author: Schema.optionalKey(Author),
  forwarded: Schema.optionalKey(Forwarded),
  replyTo: Schema.optionalKey(ReplyTo),
  /** Deliveries of this turn so far; above zero means resume. */
  attempt: Schema.Number,
  /** Retryable adapter failures in a row. */
  failures: Schema.Number,
  /** The agent got this turn in a workspace that ran, and no notice said yet that it stopped. */
  running: Schema.optionalKey(Schema.Boolean),
  /** The earlier conversation, sent ahead of `text` on the first turn after a rewind or fork. */
  prefix: Schema.optionalKey(Schema.String),
  /** What changed in the system prompt since the model last heard it, sent ahead of all else. */
  update: Schema.optionalKey(Schema.String),
  /** What the agent knows of what allows a merge (`MERGES_SECTION`). It can change in a turn. */
  merges: Schema.optionalKey(Schema.String),
  /** The newest entry id when the turn began: a reply is an agent entry after it. */
  startSeq: Schema.optionalKey(Schema.Number),
  /** When the turn asked for its credential: a rejection says nothing about a later sign-in. */
  grantedAt: Schema.optionalKey(Schema.Number),
  /** Owner messages the agent got while the turn ran. */
  joined: Schema.optionalKey(Schema.Array(Queued)),
  /**
   * The provider refused the sign-in in the middle of the turn, so it is over for the agent. It has
   * to run again as a new one: to resume it would only read its end again.
   */
  refused: Schema.optionalKey(Schema.Boolean),
});

type Turn = typeof Turn.Type;

/**
 * A turn for the queue again, with the messages that joined it. They are in the transcript
 * already, so only the agent gets them again. It may have done some of what they ask.
 */
const againOf = (turn: Turn, began: boolean): ReadonlyArray<Queued> => [
  {
    requestId: crypto.randomUUID(),
    source: sourceOf(turn),
    ...(turn.replyPath && { replyPath: turn.replyPath }),
    text: turn.text,
    attachments: turn.attachments ?? [],
    ...Runs.authored(turn.author),
    ...passedOn(turn.forwarded),
    ...Replies.kept(turn.replyTo),
    again: { prefix: turn.prefix ?? "", began },
  },
  ...(turn.joined ?? []).map(({ waiting: _shown, ...joined }) => ({
    ...joined,
    again: { prefix: "", began },
  })),
];

/** The messages that joined a turn and that its agent did not read, for the queue, and the rest. */
const unreadOf = (turn: Turn, unread: ReadonlyArray<string>) => {
  const joined = turn.joined ?? [];

  return {
    back: joined
      .filter(({ requestId }) => unread.includes(requestId))
      .map(({ waiting: _shown, ...item }): Queued => ({ ...item, soon: true })),
    turn: { ...turn, joined: joined.filter(({ requestId }) => !unread.includes(requestId)) },
  };
};

/** What the probe's workspace asks `customize` for: words, a hook and a button. */
const PROBE_SKILL = "---\nname: probe\ndescription: For the probe.\n---\n\nDo nothing.\n";

const PROBE_HOOKS = JSON.stringify({
  hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] },
});

const PROBE_BUTTONS = JSON.stringify([{ label: "Probe", message: "Do nothing." }]);

const Meta = Schema.Struct({
  summary: ThreadSummary,
  override: Schema.NullOr(ModelChoice),
  /** The sign-ins that this thread found used up (`Fallback.ts`). */
  limits: Schema.optionalKey(Schema.Array(Fallback.Limit)),
  /** What the thread runs on while its own sign-in is used up. */
  standIn: Schema.optionalKey(ModelChoice),
  context: Schema.NullOr(TurnContext),
  /** Provider session ID (Mode B resume) and the credential+model it belongs to. */
  sessionId: Schema.NullOr(Schema.String),
  sessionKey: Schema.NullOr(Schema.String),
  turn: Schema.NullOr(Turn),
  /** The last turn, when it ended with an error: the owner can run it again. */
  failedTurn: Schema.optionalKey(Turn),
  queue: Schema.Array(Queued),
  seq: Schema.Number,
  /** Rises on each rewind or fork: the next turn opens a new provider session. */
  generation: Schema.optionalKey(Schema.Number),
  /** The earlier conversation for that new session, taken by the next turn. */
  carry: Schema.optionalKey(Schema.String),
  /** What the app that holds `summary.folder` must show to get the agent's calls. */
  folderKey: Schema.optionalKey(Schema.String),
  /** The last message of the session, when it is known (`SessionPoints`). */
  sessionAt: Schema.optional(Schema.String),
  /**
   * After a rewind: the next turn goes on in a copy of the session, up to `sessionAt`. Gone once
   * the copy is there.
   */
  copies: Schema.optionalKey(Schema.Literal(true)),
  /** What the agent must know of that rewind, taken by the next turn. */
  note: Schema.optionalKey(Schema.String),
  /** A fork's branch starts from this branch (the source thread's) when it is new. */
  baseBranch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The thread this one was forked from: its copy of a stored repository holds `baseBranch`. */
  baseThread: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The lowest entry id a rewind dropped; a new watcher drops what it had from there. */
  rewoundFrom: Schema.optionalKey(Schema.Number),
  /** This chat's layer of agent controls. */
  controls: Schema.optionalKey(Controls),
  /** What people wrote to each other since the last turn, for the next one. */
  heard: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Commands that people ran with `!` since the last turn, with their output, for the next one. */
  ran: Schema.optionalKey(Schema.Array(Schema.String)),
  /** What happened to its pull requests on their host since the last turn, for the next one. */
  pullNews: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Emoji that people put on the agent's messages since the last turn, for the next one. */
  reacted: Schema.optionalKey(Schema.Array(Reactions.News)),
  /** The forwarded part of the message that a rewind removed, for the one that replaces it. */
  rewoundForward: Schema.optionalKey(Forwarded),
  /** The same for the message that it answered. */
  rewoundReply: Schema.optionalKey(ReplyTo),
  /** Its comments, with its words: a message with other words does not have them. */
  rewoundComments: Schema.optionalKey(
    Schema.Struct({ text: Schema.String, comments: SentComments }),
  ),
  /** It has work, but no place to do it: other threads work (lib/Places.ts). */
  held: Schema.optionalKey(Schema.Literal(true)),
  /** Messages that a person stopped while it was held, for the next turn. */
  missed: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Tool approvals the owner gave in this chat. */
  grants: Schema.optionalKey(Approvals.Grants),
  /** What auto-fix already handled on the pull request. */
  autoFix: Schema.optionalKey(AutoFix.Seen),
  /** The same for each repository, once it handled something there. */
  autoFixOf: Schema.optionalKey(
    Schema.Array(Schema.Struct({ repository: Schema.String, seen: AutoFix.Seen })),
  ),
});

type Meta = typeof Meta.Type;

const isStored = (repo: Repository) => repositoryHost(repo) === "farstep";

const seenOf = (current: Meta, repository: string) =>
  current.autoFixOf?.find((item) => sameRepo(item.repository, repository))?.seen ??
  current.autoFix ??
  AutoFix.fresh(Date.now());

const withSeen = (current: Meta, repository: string, seen: AutoFix.Seen): Meta => ({
  ...current,
  autoFixOf: [
    ...(current.autoFixOf ?? []).filter((item) => !sameRepo(item.repository, repository)),
    { repository, seen },
  ],
});

/** A change that Farstep stores and did not count yet. A pull request has the number of its host. */
const needsNumber = (change: ThreadChange) =>
  change.url === null && change.state === "open" && change.number === undefined;

/** A pull request that the thread does not have yet. */
const isNewPull = (summary: ThreadSummary, { url }: ThreadChange) =>
  ![...changesOf(summary), ...earlierOf(summary)].some((item) => item.url === url);

/** The names that `change` tools know one of a thread's own changes by (`ChangeTools.refOf`). */
const namesOf = (threadId: string, change: ThreadChange) => {
  if (change.url === null) return [threadId, `${threadId}:${change.repository}`];

  const at = changeAt(change.url);

  return at === null ? [] : [`${at.repository}#${at.number}`];
};

const refsOf = (summary: ThreadSummary) =>
  changesOf(summary).flatMap((change) => namesOf(summary.id, change));

const isStep = (current: Meta) => current.context?.step === true;

/** The verifier, which has a shell and runs the change. An agent of a workflow has the same. */
const runsChange = (current: Meta) =>
  isStep(current) || ReviewAgents.hasShell(current.context?.review);

export const ThreadInit = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  kind: ThreadKind,
  title: Schema.String,
  attempt: Schema.optionalKey(Attempt),
});

export type ThreadInit = typeof ThreadInit.Type;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An entry before the thread gives it an id and a time. */
export type EntryDraft = DistributiveOmit<Entry, "id" | "at">;

/** An answer in progress: all the model wrote, and what the watchers have of it. */
interface Writing {
  readonly entryId: string;
  readonly raw: string;
  readonly sent: string;
}

/** Why `change_open` did nothing, as its result. */
const notOpened = (text: string) => ({ text, isError: true });

/** Who merged a pull request on its Git host, for the record on the change. */
const mergedOn = ({ mergedBy = null, url }: Pick<Pull, "mergedBy" | "url">) =>
  mergedBy === null ? undefined : `Merged on ${new URL(url).host} by ${mergedBy}`;

/** The commit that a merge left on the base, when the host says. */
const mergeCommitOf = ({ host, slug, number }: PullAt) =>
  host.pull(slug, number).pipe(
    Effect.map((pull) => pull.mergeCommit),
    Effect.orElseSucceed(() => null),
  );

/** What `ci_status` answers over MCP. */
const CiAnswer = Schema.Struct({
  result: Schema.Struct({
    content: Schema.Array(Schema.Struct({ text: Schema.String })),
    structuredContent: Schema.Struct({
      state: Schema.Literals(["none", "pending", "success", "failure"]),
      waits: Schema.optionalKey(Schema.Boolean),
      startedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      usualMs: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      running: Schema.optional(Schema.Boolean),
      over: Schema.optional(Schema.Boolean),
    }),
  }),
});

/** Why a thread that waits for a deploy needs a person. */
const DEPLOY_WAITS =
  "The deploy waits for an approval on the Git host. The agent goes on by itself after the deploy.";

const WAIT_TITLE = {
  checks: "Waiting for the checks",
  deploy: "Waiting for the deploy",
  thread: "Waiting for another thread",
  workflow: "Waiting for a workflow",
};

const MAX_FAILURES = 5;

const atWork = (state: ThreadState) => state === "Working" || state === "Landing";

/** A route or relay the project did not take is tried this many times before the chat says so. */
const UPCALL_TRIES = 3;

/** What the owner reads when the agent compacted its context by itself. */
export const AUTO_COMPACT_NOTICE =
  "Context compacted: the agent now works from a summary of the earlier turns. This chat still shows all of them.";

/** The project chat reads the project's code: in its own storage, or in a workspace (`codeAt`). */
const readsCode = (current: Meta) =>
  current.summary.kind === "orchestrator" && (current.context?.repositories ?? []).length > 0;

/** The chat of a project, which hands work to threads. A chat of its own does the work itself. */
const isProjectChat = (current: Meta) =>
  current.summary.kind === "orchestrator" && current.context?.freshTurns === true;

/** How long the first look at a repository may take before the workspace is the better way. */
const CODE_WAIT = "60 seconds";

const WORKSPACE_CWD = `"$(cat /var/farstep/cwd 2>/dev/null || echo /workspace)"`;

/** The environment's variables as `export` lines, sourced before each agent command. */
const ENV_FILE = "/var/farstep/env.sh";

/** How long an effect took, in milliseconds. */
const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const from = Date.now();

    yield* effect;

    return Date.now() - from;
  });

const entryKey = (seq: number) => `e:${String(seq).padStart(10, "0")}`;

const CUT = "cut";

/** Set while the chat shows that a save failed, so it says so once. */
const CUT_FAILED = "cut:failed";

/** A person stopped the thread, and no turn started since. */
const STOPPED = "stopped";

/** Of a reviewer: the newest round that it got a message for (`ReviewAgents.roundOf`). */
const ROUND_KEY = "round";

/** What the running turn got ahead of its message, for a restart. */
const AHEAD = "ahead";

const Ahead = Schema.Struct({ requestId: Schema.String, text: Schema.String });

/** Old transcripts are in the events table. */
const COPIED = "events:copied";

const NOTHING_TO_COMPACT =
  "This chat starts each message in a new session, from project memory and the recent turns. There is nothing to compact.";

const NOT_SAVED =
  "The oldest turns could not be saved to project memory. They stay searchable, but the agent may not see them all. Farstep tries again with the next message.";

/** Entries a fork does not copy: MCP inputs and apps belong to the source thread. */
const forkable = (entry: Entry) =>
  !Entry.guards.McpInput(entry) &&
  !Entry.guards.McpInputDone(entry) &&
  !Entry.guards.McpApp(entry) &&
  !Entry.guards.Approval(entry) &&
  !Entry.guards.ApprovalDone(entry);

/** Entries in one storage read, and the most reads, when another agent reads this thread. */
const READ_PAGE = 200;
const READ_PAGES = 10;

/**
 * The earlier conversation as text for a new provider session, such as after a rewind or a fork.
 * A worker gets the same text whatever the cause (lib/Handover.ts).
 */
export const carryOf = (
  entries: ReadonlyArray<Entry>,
  why: "rewound" | "rewoundFiles" | "forked" | "switched" | "restarted",
  kind: ThreadKind,
) => {
  if (kind === "worker") return Handover.carryOf(entries);

  const body = carried(entries);

  return body === "" ? "" : earlierText(CARRY_HEADS[why], body);
};

/** For a session that goes on in a copy: it has the conversation, and not what happened to it. */
const COPY_NOTES = {
  rewound:
    "The owner rewound this thread to this point and took back what came after it. Files and branches were not changed, so they can have work that you do not remember: look before you rely on them.",
  rewoundFiles:
    "The owner rewound this thread to this point and took back what came after it. The files are back as they were at this point too, in a new commit on your branch.",
};

const noteOf = (why: keyof typeof COPY_NOTES) =>
  `<thread-rewound>\n${COPY_NOTES[why]}\n</thread-rewound>\n\n`;

const Suggestion = Schema.Struct({ after: Schema.String, text: Schema.NullOr(Schema.String) });

const CARRY_HEADS = {
  rewoundFiles:
    "The owner rewound this thread. Your earlier session ended; here is the conversation up to the point they kept. The files are back as they were at that point too, in a new commit on your branch.",
  rewound:
    "The owner rewound this thread. Your earlier session ended; here is the conversation up to the point they kept. Files and branches were not changed.",
  forked:
    "The owner forked this thread from another one. Here is the conversation so far; continue from it.",
  restarted:
    "The workspace of this thread started again from a clean disk, and your earlier session is gone. Here is the conversation so far; continue from it. Files that were not pushed may be gone too: check the workspace before you rely on them.",
  switched:
    "This thread now runs on another model or credential, which has not seen the conversation. Here it is so far; continue from it.",
};

/** Whether a provider's conversation is stored in the thread itself (Mode A), whatever the model. */
const inThread = (provider: Provider | undefined) =>
  provider === "openrouter-key" ||
  provider === "codex-subscription" ||
  provider === "anthropic-key";

const SNAP_KEY = "box:snap";

/** After a turn, the workspace is saved this much later: a quick next message comes first. */
const SNAP_AFTER_MS = 20_000;

/** For a command that starts, reads or stops a CLI. They take seconds, also with files to fetch. */
const CLI_LIMIT = Duration.minutes(3);

/** A workspace that did not answer this many looks in a row hangs. */
const SILENT_LOOKS = 3;

/** What is known of the end of the workspace (`Restart.Stop`), until the next one starts. */
const STOP_KEY = "box:stop";

/** The image that the running workspace has. An update of Farstep changes the image of the next one. */
const IMAGE_KEY = "box:image";

/** How long the thread's commands and checks took (`Pace.Paces`). */
const PACES_KEY = "paces";

/** How often a turn looks if a command runs for a while. */
const STEP_EVERY = "5 seconds";

/** How often a turn looks if its workspace has to be saved. */
const GUARD_EVERY = "30 seconds";

/** At most one save in this time; each one is a new stored filesystem. */
const SNAP_EVERY_MS = 5 * 60 * 1000;

/** The checks of a commit, from its Git host or from Farstep's own pipeline. */
type SomeCi = Pick<CommitCi, "state" | "waits"> & {
  readonly checks: ReadonlyArray<Pick<CommitCi["checks"][number], "name" | "state">>;
};

/** A workspace where a command still runs is looked at again after this time. */
const BUSY_AGAIN_MS = 5 * 60 * 1000;

/** Set while the workspace is stopped because nobody used it (see `stopUnused`). */
const RESTED_KEY = "box:rested";

/** The newest entry that a person read, by their id. */
const readToKey = (reader: string) => `read-to:${reader}`;

/** Set when a worker lost the folder on the person's Mac: its next turn gets a workspace with the code. */
const FOLDER_LEFT_KEY = "folder:left";

/** Set when the worker's workspace was made once: its branch can have work of an agent from then. */
const MADE_KEY = "box:made";

/** The last count of what the container costs (`Meter.ts`). */
const METER_KEY = "box:meter";

/** What the agent waits for in the background with no turn (`BackgroundWork.Left`). */
const LEFT = "background:left";

/** The failed turn that runs again when the usage limit resets. */
const GoOn = Schema.Struct({
  requestId: Schema.String,
  /** Limits in a row, with no turn that ended well between. */
  times: Schema.Number,
});

const GO_ON = "go-on";

interface GoOnArm {
  at: (resetsAt: number) => Effect.Effect<void, never, RuntimeContext>;
}

/** The clones, the setup script (`SetupCache.SETUP_MINUTES`) and the save of what it made. */
const PREPARE_LIMIT = Duration.minutes(SetupCache.SETUP_MINUTES + 15);

/** Longer than the tool or the command that sets a limit of its own in the workspace. */
const AGENT_LIMIT = Duration.seconds(WorkspaceTools.COMMAND_SECONDS.most + 60);
const SHELL_LIMIT = Duration.seconds(ShellCommand.LIMIT_SECONDS + 60);

/** How long Stop waits for the agent to end before Farstep looks at the workspace. */
const STOP_LIMIT = Duration.seconds(15);

/** Why the verifier's result cannot be taken now. */
const proofRefused = (problem: string) => ({ ok: false as const, problem });

/** What the verifier's result must cover, read from git at the start of its turn. */
const SCENARIOS_KEY = "scenarios";

/** The reviewer's turn whose commit the workspace shows. */
const SHOWN_KEY = "shown";

/** What the verifier's change touches, read at the same time. */
const FACTS_KEY = "change-facts";

/** The key of a thread's provider session: a new key is a new session with no earlier turns. */
const sessionKeyOf = (choice: ModelChoice, generation: number) =>
  // Generation 0 keeps the old key, so threads from before rewinds keep their sessions.
  `${choice.credentialId}|${choice.model}${generation === 0 ? "" : `|g${generation}`}`;

/** The generation at the end of a session key. */
const generationOf = (key: string) => Number(/\|g(\d+)$/.exec(key)?.[1] ?? 0);

/** What a session told of the prompt is under its key, or under this for all that run in the thread. */
const inThreadKey = (key: string) => `pi|${generationOf(key)}`;

/** The session of a thread as it stands, for a copy of it. */
const pointOf = (current: Meta): SessionPoints.Point | null =>
  current.sessionKey === null || current.sessionId === null || current.sessionAt === undefined
    ? null
    : {
        key: current.sessionKey,
        sessionId: current.sessionId,
        at: current.sessionAt,
      };

/** The meta of a thread whose own model was set: it runs on that, whatever was used up before. */
const onItsOwn = ({ limits: _limits, standIn: _standIn, ...current }: Meta): Meta => current;

/** The meta of a thread that starts a new session. What waits for its next turn stays. */
const withoutSession = ({ copies: _copies, sessionAt: _at, ...current }: Meta) => ({
  ...current,
  sessionId: null,
});

/** The same for a rewind and the like: what waited belonged to the conversation before it. */
const replaced = ({ carry: _carry, note: _note, ...current }: Meta) => withoutSession(current);

/** The agent spoke in this session. A copy has an id of its own from its first word on. */
const inSession = (current: Meta, sessionId: string, at: string | undefined): Meta =>
  current.sessionId === sessionId
    ? { ...current, sessionAt: at ?? current.sessionAt }
    : { ...withoutSession(current), sessionId, sessionAt: at };

/** The part of a thread's meta that makes its next turn go on in a copy of a session. */
const copyOf = ({ at, key, sessionId }: SessionPoints.Point, generation: number) => ({
  sessionKey: `${key.replace(/\|g\d+$/, "")}|g${generation}`,
  sessionId,
  sessionAt: at,
  copies: true as const,
  note: noteOf("rewound"),
});

/**
 * Whether the prompt of a session is kept by its provider from the first message on. The
 * Antigravity CLI has no system prompt: each of its messages carries the whole current one.
 */
const keepsPrompt = (provider: Provider) => provider !== "antigravity-subscription";

/** Whether two session keys are one Claude Code conversation: `--resume` takes another model. */
const sameTalk = (provider: Provider | undefined, was: string, now: string) =>
  provider === "claude-subscription" &&
  was.split("|")[0] === now.split("|")[0] &&
  generationOf(was) === generationOf(now);

/** A command must open the message, so its turn goes on in the last session. */
const startsFresh = (current: Meta, { requestId, text }: Pick<Turn, "requestId" | "text">) =>
  isProjectChat(current) && !text.startsWith("/") && !BackgroundWork.isWork(requestId);

/** The project chat gets its thread list with each message, after the recent turns. */
const threadsIn = (current: Meta) =>
  current.context?.sections.find(({ key }) => key === "threads")?.text ?? "";

/** What allows a merge now, as the project last said it. */
const mergesOf = (current: Meta) =>
  current.context?.sections.find(({ key }) => key === MERGES_SECTION)?.text ?? "";

/** Below this share of the last context size, the provider summarized the conversation. */
const COMPACTED_SHARE = 0.6;

/** What waits after a person's Stop: not the messages with which Farstep itself goes on. */
const withoutGoOn = ({ queue }: Meta) =>
  queue.filter(({ requestId }) => !Stalled.isGoOn(requestId));

/** The summary with the messages that wait in the queue, which clients show above the input. */
const withWaiting = (summary: ThreadSummary, queue: ReadonlyArray<Queued>): ThreadSummary => {
  const waiting = queue.flatMap((item) =>
    item.waiting === true
      ? [
          {
            requestId: item.requestId,
            text: item.text,
            attachments: item.attachments ?? [],
            ...Runs.authored(item.author),
            ...Replies.kept(item.replyTo),
            ...Sent.kept(item.comments),
          },
        ]
      : [],
  );

  const { waiting: _before, ...rest } = summary;

  return waiting.length === 0 ? rest : { ...rest, waiting };
};

/** Comments on GitHub that came here as messages, the newest last. */
const TAKEN_COMMENTS = "taken-comments";

/** A webhook has the time when a comment was written, also for one that waited for its review. */
const commentKey = ({ who, at, draftedAt }: Pick<Remark, "who" | "at" | "draftedAt">) =>
  `${who} ${Date.parse(draftedAt ?? at)}`;

/** What the owner asked in a turn: its message, and the ones that joined it. */
const askedIn = (turn: Turn) => ({
  text: [turn, ...(turn.joined ?? [])].map((item) => item.text).join("\n\n"),
  attachments: [turn, ...(turn.joined ?? [])].flatMap((item) => item.attachments ?? []),
});

/** The forwarded part of a message, for a copy of it. */
const passedOn = (forwarded: Forwarded | undefined) =>
  forwarded === undefined ? {} : { forwarded };

/** Marks a message in the transcript that is not a person's own words. */
const relayedFrom = (source: MessageSource, forwarded: Forwarded | undefined) =>
  source === "person" || forwarded !== undefined ? {} : { relayed: source };

/** What auto mode has to know of a call that the page of an MCP App makes. */
const pageOf = (server: string): AutoMode.Said => ({
  from: "app",
  text: `The page that ${server} shows in this chat makes this call, and not the agent. The person may have pressed a button on it.`,
});

/** A message as the agent reads it. Only a person's own words carry their name. */
const spoken = (
  item: Pick<Queued, "requestId" | "source" | "text" | "author" | "forwarded" | "replyTo">,
) => {
  if (item.forwarded !== undefined)
    return Routing.forwardedText(
      Replies.withReply(Team.withAuthor(item.text, item.author), item.replyTo, true),
      item.forwarded,
    );

  return sourceOf(item) === "person"
    ? Replies.withReply(Team.withAuthor(item.text, item.author), item.replyTo)
    : item.text;
};

/** The time that goes ahead of a message, in the zone of the person. */
const clockAt = (current: Pick<Meta, "context">, at: number) =>
  Prompt.clock({ now: new Date(at), timeZone: current.context?.timeZone ?? null });

/** Whether these are the owner's own words from the project chat, and not a question about the work. */
const isPassedOn = (source: MessageSource, forwarded: Forwarded | undefined) =>
  source === "route" && forwarded !== undefined && forwarded.question === undefined;

/** The command of a message with `!`. Only a person runs one, and only where a workspace is. */
const shellIn = (
  current: Meta,
  item: Pick<Queued, "requestId" | "source" | "text" | "forwarded">,
) =>
  current.summary.kind === "worker" &&
  current.summary.folder === undefined &&
  sourceOf(item) === "person" &&
  item.forwarded === undefined
    ? shellCommand(item.text)
    : null;

/** Whether the caller is the app that the person opened the thread's folder in. */
const holdsFolder = ({ folderKey, summary }: Meta, id: string, key: string) =>
  summary.folder?.id === id && folderKey !== undefined && Crypto.sameSecret(folderKey, key);

/** Sections about code that a thread in a folder on a Mac does not have. */
const NOT_IN_FOLDER: ReadonlyArray<string> = ["repositories", "reviews", MERGES_SECTION];

/** The context of a thread that works in a folder on a Mac: it has no repository of the project. */
const inFolder = ({ context, summary }: Meta): TurnContext | null =>
  context === null || summary.folder === undefined
    ? context
    : {
        ...context,
        repositories: [],
        setupScript: "",
        sections: context.sections
          .filter(({ key }) => !NOT_IN_FOLDER.includes(key))
          // The folder can hold code, also when the project has no repository.
          .map((section) =>
            section.key === "role" && summary.kind === "worker"
              ? { ...section, text: `# Your role\n${Routing.WORKER_ROLE}` }
              : section,
          ),
      };

/** Says that the marks of this entry are from before a command with `!`, not an agent's turn. */
const shellMarkKey = (seq: number) => `shell-mark:${seq}`;

/** The commands with `!` that a thread keeps for its next turn. */
const RAN_LIMIT = 10;

/** The news of pull requests that a thread keeps for its next turn. */
const PULL_NEWS_LIMIT = 10;

/** The messages between people that a thread keeps for its next turn. */
const HEARD_LIMIT = 100;

/** Why a finished change could not go on, so that the thread waits for the person. */
const Stuck = Schema.Struct({
  reason: Schema.String,
  /** What can end the wait, but for a merge or a close: checks that pass, or findings that a person closes. */
  by: Schema.Literals(["checks", "host", "review"]),
});

const STUCK = "stuck";

const slug = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 40);

/** The open change with this pull request. */
const openAt = (summary: ThreadSummary, url: string | null) =>
  changesOf(summary).find((change) => change.url === url && change.state === "open");

const stateOfReport = (report: WorkerReport, changes: ReadonlyArray<ThreadChange>): ThreadState => {
  if (report.outcome === "done")
    return changes.some((change) => change.state === "open") ? "ReadyForReview" : "Idle";

  return "WaitingOnYou";
};

const quote = Box.quote;

/** The skills section without the skills this chat turned off (one `- name: …` line each). */
const skillsFor = (prompt: string, controls: EffectiveControls) =>
  prompt
    .split("\n")
    .filter((line) => {
      const name = /^- ([^:]+):/.exec(line)?.[1];

      return name === undefined || skillOn(controls, name);
    })
    .join("\n");

/** What the agent should know about this chat's controls. Empty when nothing is limited. */
const controlsPrompt = (controls: EffectiveControls) => {
  const lines = [
    controls.webSearch ? "" : "Web search and web fetch are turned off for this chat.",
    controls.skills ? "" : "Skills are turned off for this chat.",
  ].filter((line) => line !== "");

  const off = Object.entries(controls.servers)
    .filter(([, on]) => !on)
    .map(([name]) => name);

  if (off.length > 0)
    lines.push(`These MCP servers are turned off for this chat: ${off.join(", ")}.`);

  const denied = Object.entries(controls.rules)
    .filter(([key, rule]) => rule === "deny" && !PROXY_KEYS.includes(key))
    .map(([key]) => key);

  if (denied.length > 0) lines.push(`These tools are turned off: ${denied.join(", ")}.`);

  return lines.length === 0
    ? ""
    : `# Controls\nThe owner set these limits. Work within them; never try to get around them.\n${lines.map((line) => `- ${line}`).join("\n")}`;
};

const UNREAD_WORKFLOWS = {
  opinion: {
    kind: "unsure",
    reason: "Farstep could not read the change, so it could not check it.",
  },
  paths: [],
} as const;

/** How the agent reaches GitHub, and what this chat lets it do there. */
const githubPrompt = (controls: EffectiveControls) => {
  const access = githubAccess(controls);

  if (!access.read)
    return "# GitHub\nGitHub access is turned off for this chat: only public data is reachable.";

  return [
    "# GitHub",
    "The `gh` CLI and git are signed in to GitHub through the network proxy. Never print, ask for or set a token. Use `gh issue list/view/comment`, `gh pr view/diff/checks/review/comment` and `gh api` for issues, pull requests and reviews. They reach the repositories of this project, and public data of others.",
    "A push that changes a file in `.github/workflows` is checked first, because workflows run with the repository's secrets, so your own `git push` of one is refused. Commit it and call `change_open`: it pushes a change with no risk at once, and asks the owner about another one. When they said yes, call it again and change nothing in between.",
    access.write === "allow"
      ? ""
      : "GitHub is read-only for this chat: do not comment, review, open issues or pull requests yourself; tell the owner what you would do and ask.",
  ]
    .filter((line) => line !== "")
    .join("\n");
};

/** How the agent reaches Linear, when the chat has the built-in Linear server. */
const linearPrompt = (
  controls: EffectiveControls,
  servers: ReadonlyArray<string>,
  workspace: boolean,
) => {
  if (!servers.includes(LINEAR_SERVER)) return "";

  const access = linearAccess(controls);

  return [
    "# Linear",
    `The \`${LINEAR_SERVER}\` MCP server is Linear's own: use its tools to find, read, create and update issues, projects and comments. You act in Linear as the Linear workspace's Farstep app.`,
    workspace
      ? "For anything its tools lack, call https://api.linear.app/graphql with curl and the header `Authorization: $LINEAR_API_KEY`: the network proxy swaps that placeholder for the token. Never print, ask for or set a token."
      : "",
    access.write === "allow"
      ? ""
      : "Linear is read-only for this chat: do not create, update or comment yourself; tell the owner what you would do and ask.",
  ]
    .filter((line) => line !== "")
    .join("\n");
};

/** What an agent must know about the repositories in its workspace. */
const codePrompt = (
  repos: ReadonlyArray<Repository>,
  worker: boolean,
  controls: EffectiveControls,
) => {
  const places = WorkTree.placesOf(repos);
  const stored = repos.filter(isStored);

  const several =
    places.length < 2
      ? []
      : [
          "# The repositories in your workspace",
          ...places.map((place) => `- ${place.repo.slug} in /workspace/${place.dir}`),
          worker
            ? `You start in the first one, and the setup script ran there. Your branch is checked out in each. When the task needs work in more than one, do it: commit in each repository that you change, on that branch. Farstep pushes them and opens one change for each at the end of your turn. Leave the others as they are, and say in your report which change must be merged first, if the order matters.`
            : "",
        ];

  const farstep =
    stored.length === 0
      ? []
      : [
          "# Repositories stored in Farstep",
          `These repositories are not on a Git host: ${stored.map((repo) => `${repo.slug} (default branch ${repo.defaultBranch})`).join(", ")}. Their git remote goes through the network proxy, which signs in for you. Never use \`gh\` for them: they have no pull requests or issues.`,
          "Your checkout of such a repository is your thread's own copy: the remote `origin` is that copy, and the remote `base` is the project's repository, which you can read but not change. Commit on your branch. Your work is pushed to your copy for you at the end of each turn, and the owner reads and merges the change in the app. When a turn starts and when it ends, newer work on the default branch of `base` is merged into your branch for you if it merges cleanly, so files can change between turns. When it does not merge cleanly, run `git fetch base`, merge the default branch of `base`, fix the conflicts and commit.",
        ];

  const access = githubAccess(controls);

  const hosts = GitServers.serversOf(repos)
    .filter((server) => server.address !== GITHUB.address)
    .flatMap((server) => {
      const slugs = GitServers.slugsOn(server, repos);

      return [
        `# ${server.kind === "gitlab" ? "GitLab" : "GitHub Enterprise"} at ${server.address}`,
        access.read
          ? `${slugs.join(", ")} ${slugs.length === 1 ? "is" : "are"} there, not on github.com. The network proxy signs git in to ${slugs.length === 1 ? "it" : "them"}. ${
              server.kind === "gitlab"
                ? `For issues, merge requests and pipelines, call ${GitServers.apiUrl(server, `/projects/${encodeURIComponent(slugs[0] ?? "")}/...`)} with curl and no token: the proxy adds it, for these projects only. Write the path of the project like that, not its number. \`gh\` does not work there.`
                : `Put GH_HOST=${server.address} before each \`gh\` command for ${slugs.length === 1 ? "it" : "them"}.`
            } Never print, ask for or set a token.`
          : "Access to it is turned off for this chat.",
        access.read && access.write !== "allow"
          ? "It is read-only for this chat: do not comment, review, open issues or merge requests yourself; tell the owner what you would do and ask."
          : "",
      ];
    });

  return [...several, ...farstep, ...hosts].filter((line) => line !== "").join("\n");
};

/**
 * The files at the start of a turn: a git mark (WorkTree.mark) for each repository. Keyed by
 * the last entry of that moment, so a rewind finds the one from before its message.
 */
const Marks = Schema.Record(Schema.String, Schema.String);
const MARKS = "mark:";
const marksKey = (seq: number) => `${MARKS}${String(seq).padStart(10, "0")}`;

/** What the last turn changed in a repository, for when its workspace is not up. */
const turnDiffKey = (repository: string) => `turn-diff:${repository}`;

/** The kept diff of a stored repository's change; before a thread had several, `change-diff`. */
const OLD_DIFF = "change-diff";
const diffKey = (repository: string) => `${OLD_DIFF}:${repository}`;

/** The diff of a stored change that ended, from when newer work took its place. */
const endedDiffKey = (repository: string, change: string) => `ended-diff:${repository}:${change}`;

const StoredDiff = Schema.Struct({
  patch: Schema.String,
  truncated: Schema.Boolean,
  /** What the page of the change shows (`ChangeAbout`). Missing on diffs from before it was kept. */
  description: Schema.optionalKey(Schema.String),
  commits: Schema.optionalKey(Schema.Array(ChangeCommit)),
});

/**
 * One thread: transcript, queue, provider session ID, and the durable turn
 * driver. A turn runs from a durable callback, so a crash, eviction or deploy
 * redelivers it and the adapter resumes instead of starting over.
 */
export default class Thread extends Cloudflare.DurableObject<Thread>()(
  "Thread",
  Effect.gen(function* () {
    const box = yield* Workspace;
    const credentials = yield* Credential;
    const merges = yield* Merges;
    const readies = yield* Ready;
    const sandboxOf = yield* CodeMode.makeSandbox;
    const ai = yield* SystemOne.AiBinding;
    const recentLimits = yield* Turns.limits;
    const owners = yield* Owner;
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(ProjectFiles);
    const browserRun = yield* Cloudflare.Browser("BROWSER");

    /** Kitesurf: Browser Run's light engine, free in beta, for pages that need JavaScript. */
    const render: Web.Render<RuntimeContext> = (url) =>
      browserRun.markdown({ url, browser: "kitesurf" }).pipe(
        Effect.map(({ result }) =>
          result.trim() === ""
            ? null
            : `(Rendered in a browser: the page needs JavaScript.)\n\n${result}`,
        ),
        Effect.timeout("20 seconds"),
        Effect.orElseSucceed(() => null),
      );

    const shIn = (
      script: string,
      env?: Readonly<Record<string, string>>,
      limit?: Duration.Duration,
    ) =>
      Box.sh(
        box,
        // The login shell sets its own PATH, which has none of the image's commands.
        `export PATH="/opt/farstep/bin:/root/.local/bin:$PATH"; cd ${WORKSPACE_CWD} && { [ ! -r ${ENV_FILE} ] || . ${ENV_FILE}; } && ${script}`,
        env,
        limit,
      ).pipe(
        Effect.map((out) => ({ exitCode: out.exitCode, output: `${out.stdout}${out.stderr}` })),
        Effect.mapError(
          (cause) => new AdapterError({ message: `exec: ${String(cause)}`, retryable: true }),
        ),
      );

    /** The last turn's changes in one repository, read from the workspace. */
    const readTurnDiff = (place: WorkTree.Place, branch: string, mark: string) =>
      shIn(WorkTree.since(place, branch, mark)).pipe(
        Effect.map(({ output }) => ({
          patch: output.slice(0, WorkTree.DIFF_LIMIT),
          truncated: output.length > WorkTree.DIFF_LIMIT,
        })),
      );

    const grantOf = (credentialId: string) =>
      credentials
        .getByName(credentialId)
        .access()
        .pipe(
          Effect.mapError((error) => {
            const said = Schema.decodeUnknownOption(
              Schema.Struct({
                reason: Schema.String,
                temporary: Schema.optional(Schema.Boolean),
              }),
            )(error).pipe(Option.getOrUndefined);

            return new AdapterError({
              message: said?.reason ?? "The credential is not available.",
              retryable: said?.temporary === true,
            });
          }),
        );

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const state = kv.state;
      const events = yield* PubSub.unbounded<ThreadEvent>();
      const runtime = yield* Effect.context<RuntimeContext>();

      // A command that the agent left in the background can run in it, with no turn to start it again.
      yield* Box.keepUp(box);

      let live: {
        readonly key: string;
        readonly session: AgentSession;
        readonly provider: Provider;
        /** Where storage keeps what this provider conversation was told. */
        readonly promptKey: string;
        readonly prompt: string;
      } | null = null;

      /** The agent at work on the turn. `live` can go before the turn ends, as for a new model. */
      let active: Pick<AgentSession, "stop" | "join"> | null = null;

      /** Held while the agent is asked to take a waiting message, so nobody takes it back then. */
      const offering = yield* Semaphore.make(1);

      /** Counts the times this thread left its workspace for good: an older save is not kept. */
      let boxAge = 0;

      /** The turn that ended with an error, by its request. */
      let faulted: string | null = null;

      /** Why something in the workspace stopped that turn, or null (lib/Stalled.ts). */
      let stalled: string | null = null;

      /** The turn whose agent heard that its questions are still open. */
      let askedAbout: string | null = null;

      /** The messages that `send` takes now: a repeat of the call must not take them too. */
      const taking = new Set<string>();

      const takeOnce = <E, R>(requestId: string, take: Effect.Effect<void, E, R>) =>
        Effect.suspend(() => {
          if (taking.has(requestId)) return Effect.void;

          taking.add(requestId);

          return take.pipe(Effect.ensuring(Effect.sync(() => taking.delete(requestId))));
        });

      /** The turn that a used-up plan ended, and why the thread waits then. */
      let limited: { readonly requestId: string; readonly reason: string } | null = null;

      /** The request whose turn fails the same way each time, so nothing offers to try it again. */
      let hopeless: string | null = null;

      /** The turn that a used-up plan ended, and what it goes on with. */
      let moving: {
        readonly requestId: string;
        readonly to: ModelChoice;
        readonly limits: ReadonlyArray<Fallback.Limit>;
      } | null = null;

      /** The turn that went on with another sign-in: its limit still counts (`GoOn.times`). */
      let moved: string | null = null;

      // The callback is made after the events of a turn that it follows, so they read it here.
      const goOnArm: GoOnArm = { at: () => Effect.void };

      // The same for auto-fix, which begins when the thread has a pull request.
      const autoFixArm: AutoFixHooks = {
        run: Effect.void,
        begin: Effect.void,
        stop: Effect.void,
      };

      /** The provider summarized the conversation in this turn: later prompt updates may be gone. */
      let compacted = false;
      // The answer the model is writing now. In memory only: a restart loses the partial
      // text, and the finished entry still arrives.
      let writing: Writing | null = null;
      // The title of the page in it that is not whole yet, as the watchers know it.
      let makingPage: string | null = null;
      // The turn the owner stopped, resolved or rewound last: what its agent still says is not shown.
      let dropped: string | null = null;
      /** How many turns were taken away: work that waits for the workspace sees that one was. */
      let drops = 0;
      /** The stops that still end processes, and what the next turn waits at until they are done. */
      let stopping = 0;
      const calm = yield* Latch.make(true);
      // What the tool calls of the run are compared with. Never stored: it holds what they read.
      let watched: Repeats.State | null = null;

      /**
       * What this object last set up in the running container: the egress it armed and
       * the files it wrote. While both still hold, a turn or a tool call starts with one
       * question to the container (is it running) in place of five commands.
       */
      let prepared: { readonly armed: string; readonly config: string } | null = null;

      /** The checkout and the setup of a new workspace run now. */
      let settingUp = false;

      /** The turn whose branch already took in the newer work of its repository. */
      let followed: string | null = null;

      /** Only for a reviewer: the turn whose commit the workspace shows. */
      let shownFor: string | null = null;

      /** The size the speed probe asked for; a thread's own workspace has the default size. */
      let probeSize: WorkspaceSize | undefined;

      /** The save that the last start of the workspace went on from. Undefined: none started yet. */
      let startedFrom: Box.Snapshot | null | undefined;

      /** Set by the speed probe for its start from a snapshot. */
      let probeRestore = false;

      /** The parts of the last workspace start, for the speed probe. */
      let lastStart: (Box.StartTimes & { readonly prepareMs: number }) | null = null;

      /**
       * The workspace's saved filesystem (storage key `box:snap`). A workspace that
       * stopped starts from it: no clone, no setup, and the CLI finds its conversation.
       */
      const savedSnapshot = state.storage.get<Box.Snapshot>(SNAP_KEY).pipe(
        Effect.map((value) => value ?? null),
        Effect.orDie,
      );

      /** Work that goes on beside the job or call that starts it. */
      const goBeside = (work: Effect.Effect<unknown, never, RuntimeContext>) =>
        Effect.sync(() => state.raw.waitUntil(Effect.runPromiseWith(runtime)(work)));

      // One setup at a time: a second caller (tool calls of one turn run together) waits
      // for the clones of the first, and then finds the work done.
      const boxLock = yield* Semaphore.make(1);

      /**
       * Held for a save of the workspace, and for the stop that comes right after one, so that two
       * saves never overlap and no save is cut off. Taken before `boxLock`, never while it is held.
       */
      const saveLock = yield* Semaphore.make(1);

      /**
       * Run a long job beside the others. An object runs one job at a time, so a message that comes
       * meanwhile would wait for its end. The job is over at once then: a restart of the object does
       * not run it again.
       */
      const apart = <E>(job: Effect.Effect<void, E, RuntimeContext>) =>
        goBeside(
          job.pipe(Effect.catchCause((cause) => Effect.logWarning("thread: a job failed", cause))),
        );

      /** Held while a rewind brings files back, so no turn starts on files that still change. */
      const filesLock = yield* Semaphore.make(1);

      /** When a person or a turn last used the workspace. */
      let usedAt = 0;

      /** Looks at the workspace after its idle time; the callback is made further down. */
      const idleArm: IdleArm = { look: () => Effect.void };

      /** The workspace is in use now, and may stop after this time with no use. */
      const stay = (idleMs: number) =>
        Effect.suspend(() => {
          usedAt = Date.now();

          return idleArm.look(idleMs, usedAt);
        });

      /** The workspace is in use now: its idle time starts again. */
      const touch = stay(Box.IDLE_MS);

      /** `touch` for input that comes many times a second. */
      const touchOften = Effect.suspend(() => (Date.now() - usedAt < 60_000 ? Effect.void : touch));

      const meterLock = yield* Semaphore.make(1);

      /**
       * Bill what the container used since the last count: to the thread, and to the run in progress.
       * A container that stops by itself takes what was not counted yet with it.
       */
      const countBox = Effect.gen(function* () {
        const last = yield* kv.get(Meter.Reading, METER_KEY);

        if (Option.isNone(last) || !(yield* box.running)) return;

        const cpuSeconds = yield* Meter.read(box);

        if (cpuSeconds === null) return;

        const at = Date.now();
        const used = Meter.between(last.value, at, cpuSeconds);

        yield* kv.put(Meter.Reading, METER_KEY, { ...last.value, at, cpuSeconds });
        yield* changeRun((draft) => Runs.metered(draft, used));
        yield* changeSummary((summary) => {
          const spend = summary.spend ?? NO_SPEND;

          return {
            ...summary,
            spend: { ...spend, containerUsd: (spend.containerUsd ?? 0) + used.usd },
          };
        }, true);
      }).pipe(
        Semaphore.withPermit(meterLock),
        Effect.catchCause((cause) => Effect.logWarning("container cost not counted", cause)),
      );

      /** Stop the container; the next start sets everything up again. */
      const dropBox = Effect.suspend(() => {
        prepared = null;

        return box.destroy().pipe(Effect.ignore);
      });

      /** Stop a workspace that hangs, so that the next start goes on from its last save. */
      const dropHung = Effect.gen(function* () {
        if (!(yield* Box.hangs(box))) return false;

        yield* Effect.logWarning("thread: the workspace answers nothing, so it restarts");
        yield* dropBox;
        yield* append(Fault.notice(Fault.HUNG));

        return true;
      });

      const loadMeta = kv.get(Meta, "meta");

      const meta = loadMeta.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die("thread not initialized"),
            onSome: Effect.succeed,
          }),
        ),
      );

      const saveMeta = (next: Meta) =>
        kv.put(Meta, "meta", {
          ...next,
          context: inFolder(next),
          summary: withWaiting(next.summary, next.queue),
        });

      const loopback = Effect.fn(function* (props: InterceptProps) {
        const entry = state.exports["default"];

        if (entry === undefined) return yield* Effect.die(new Error("no default entrypoint"));

        return Box.withHost(yield* entry({ props }));
      });

      /** Tell the project something. Best effort for summaries: the project also reads them. */
      const upcall = (projectId: string, message: UpcallBody) =>
        Effect.gen(function* () {
          const project = yield* loopback(InterceptProps.cases.Upcall.make({ projectId }));
          const body = yield* Schema.encodeEffect(Schema.fromJsonString(UpcallBody))(message);

          yield* project.fetch(
            HttpClientRequest.post("https://farstep.internal/upcall").pipe(
              HttpClientRequest.bodyText(body, "application/json"),
            ),
          );
        }).pipe(Effect.ignore);

      /**
       * Tell the project something the turn depends on (such as a message to a thread).
       * A refusal or an error is tried again; false when the project never took it.
       */
      const upcallChecked = (projectId: string, what: string, message: UpcallBody) =>
        Effect.gen(function* () {
          const project = yield* loopback(InterceptProps.cases.Upcall.make({ projectId }));
          const body = yield* Schema.encodeEffect(Schema.fromJsonString(UpcallBody))(message);

          const response = yield* project.fetch(
            HttpClientRequest.post("https://farstep.internal/upcall").pipe(
              HttpClientRequest.bodyText(body, "application/json"),
            ),
          );

          if (response.status >= 300)
            return yield* Effect.fail(new Error(`${what}: ${response.status}`));
        }).pipe(
          Effect.retry({ schedule: Schedule.exponential("1 second"), times: UPCALL_TRIES - 1 }),
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logError(`${what} failed`, cause).pipe(Effect.as(false)),
          ),
        );

      /** Ask the project something and wait for its answer. Undefined: there was none. */
      const upcallAsk = (projectId: string, message: UpcallBody) =>
        Effect.gen(function* () {
          const project = yield* loopback(InterceptProps.cases.Upcall.make({ projectId }));
          const body = yield* Schema.encodeEffect(Schema.fromJsonString(UpcallBody))(message);

          const response = yield* project.fetch(
            HttpClientRequest.post("https://farstep.internal/upcall").pipe(
              HttpClientRequest.bodyText(body, "application/json"),
            ),
          );

          return response.status >= 300 ? undefined : yield* response.text;
        }).pipe(Effect.catchCause(() => Effect.succeed(undefined)));

      /** For the project, which must not take the end of an older round for that of the newest one. */
      const roundNow = Effect.gen(function* () {
        if ((yield* meta).queue.length > 0) return { round: null };

        return Option.match(yield* kv.get(Schema.Number, ROUND_KEY), {
          // Its round began before Farstep kept this.
          onNone: () => ({}),
          onSome: (round) => ({ round }),
        });
      });

      const changeSummary = (
        change: (summary: ThreadSummary) => ThreadSummary,
        /** Nothing happened in the thread itself: it keeps its place in the lists. */
        quiet = false,
      ) =>
        Effect.gen(function* () {
          const current = yield* meta;

          const summary = withWaiting(
            {
              ...change(current.summary),
              updatedAt: quiet ? current.summary.updatedAt : Date.now(),
            },
            current.queue,
          );

          yield* saveMeta({ ...current, summary });
          yield* PubSub.publish(events, ThreadEvent.cases.Summary.make({ thread: summary }));
          yield* upcall(
            summary.projectId,
            UpcallBody.cases.Changed.make(
              summary.kind === "reviewer" ? { summary, ...(yield* roundNow) } : { summary },
            ),
          );

          return summary;
        });

      const setSummary = (patch: Partial<ThreadSummary>) =>
        changeSummary((summary) => ({ ...summary, ...patch }));

      /**
       * Give each open change stored in Farstep its number: the one it has, or the next of the
       * project. With no answer from the project it goes without, and the next look asks again.
       */
      const withNumbers = (changes: ReadonlyArray<ThreadChange>) =>
        Effect.forEach(changes, (change) =>
          Effect.gen(function* () {
            if (!needsNumber(change)) return change;

            const { summary } = yield* meta;

            // Work after a merge is a new change, so the number of a merged one does not count.
            const known = changesOf(summary).find(
              (item) => sameRepo(item.repository, change.repository) && item.state === "open",
            )?.number;

            const number =
              known ??
              Number(yield* upcallAsk(summary.projectId, UpcallBody.cases.ChangeNumber.make({})));

            return Number.isInteger(number) ? { ...change, number } : change;
          }),
        );

      /** Number the changes from before Farstep counted them. */
      const numberOld = Effect.gen(function* () {
        const before = changesOf((yield* meta).summary);

        if (!before.some(needsNumber)) return;

        const numbered = yield* withNumbers(before);

        yield* changeSummary(
          (summary) =>
            withChanges(
              summary,
              changesOf(summary).map((change) => {
                const number = numbered.find((item) =>
                  sameRepo(item.repository, change.repository),
                )?.number;

                // Two people can open the thread at once: the first number stays.
                return needsNumber(change) && number !== undefined ? { ...change, number } : change;
              }),
            ),
          true,
        );
      });

      /** Set what the thread changed, in all its repositories, together with other fields. */
      const setChanges = (
        changes: ReadonlyArray<ThreadChange>,
        patch: Partial<ThreadSummary> = {},
      ) =>
        Effect.flatMap(withNumbers(changes), (numbered) =>
          changeSummary((summary) =>
            withChanges(
              withEarlier({ ...summary, ...patch }, replacedBy(summary, numbered)),
              numbered,
            ),
          ),
        ).pipe(Effect.tap(() => autoFixArm.run));

      /** Set something of the change to one repository. */
      const editChange = (repository: string, patch: Partial<ThreadChange>, quiet = false) =>
        changeSummary(
          (summary) =>
            withChanges(
              summary,
              changesOf(summary).map((change) =>
                sameRepo(change.repository, repository) ? { ...change, ...patch } : change,
              ),
            ),
          quiet,
        );

      /** The project chat reads the last report, so it must see what the owner answered after it. */
      const noteWord = (entry: Entry) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;

          if (summary.kind !== "worker") return;

          const since = Report.withWord(summary, entry);

          if (since !== null) yield* setSummary({ since });
        });

      /** The agent changed its task list: say in the lists of threads what it does now. */
      const noteTask = (entry: Entry) =>
        Effect.gen(function* () {
          if (!Entry.guards.ToolCall(entry) || !Doing.isAbout(entry.name)) return;

          // A subagent has a list of its own.
          if (entry.parent !== undefined) return;

          const before = Option.getOrElse(
            yield* kv.get(Doing.Tasks, "tasks"),
            () => Doing.NO_TASKS,
          );

          const next = Doing.step(before, entry.name, entry.input);

          if (next === null) return;

          if (next.tasks !== before) yield* kv.put(Doing.Tasks, "tasks", next.tasks);

          const { doing } = next;

          if (doing === undefined || doing === ((yield* meta).summary.doing ?? null)) return;

          yield* changeSummary(({ doing: _before, now: _then, ...summary }) =>
            doing === null
              ? summary
              : { ...summary, doing, now: { kind: "task", title: doing, startedAt: Date.now() } },
          );
        });

      /** Show the step that the thread is at, or what it waits for. */
      const setNow = (now: ThreadNow | null) =>
        Effect.gen(function* () {
          const before = (yield* meta).summary.now ?? null;

          if (JSON.stringify(before) === JSON.stringify(now)) return;

          yield* changeSummary(
            ({ now: _before, ...summary }) => (now === null ? summary : { ...summary, now }),
            true,
          );
        });

      const paces = kv.get(Pace.Paces, PACES_KEY).pipe(Effect.map(Option.getOrElse(() => ({}))));

      const notePace = (key: string, ms: number) =>
        Effect.flatMap(paces, (all) => kv.put(Pace.Paces, PACES_KEY, Pace.noted(all, key, ms)));

      /** Show what runs in the background now. */
      const setBackground = (tasks: ReadonlyArray<BackgroundTask>) =>
        Effect.gen(function* () {
          const before = (yield* meta).summary.background ?? [];

          if (JSON.stringify(before) === JSON.stringify(tasks)) return;

          yield* changeSummary(
            ({ background: _before, ...summary }) =>
              tasks.length === 0 ? summary : { ...summary, background: tasks },
            true,
          );
        });

      /** The input of each web search that still runs, by call id. */
      const searches = new Map<string, string>();

      /** What a search found may be read (see Pages.ts), at once: a fetch often comes next. */
      const noteSearch = (entry: Entry) =>
        Effect.gen(function* () {
          if (Entry.guards.ToolCall(entry) && isSearchTool(entry.name))
            searches.set(entry.callId, entry.input);

          if (!Entry.guards.ToolResult(entry)) return;

          const input = searches.get(entry.callId);

          if (input === undefined) return;

          searches.delete(entry.callId);
          yield* notePages(Pages.foundBy(input, entry.output));
        });

      const notePages = (urls: ReadonlyArray<string>) =>
        urls.length === 0
          ? Effect.void
          : Effect.flatMap(meta, ({ summary }) =>
              upcallAsk(summary.projectId, UpcallBody.cases.Pages.make({ urls: [...urls] })),
            ).pipe(Effect.asVoid);

      /** The events table, with what the thread said before it had one. */
      const ledger = yield* Effect.cached(
        Effect.gen(function* () {
          const { sql } = state.raw.storage;

          History.migrate(sql);

          if ((yield* state.storage.get<boolean>(COPIED)) !== true) {
            for (;;) {
              const page = yield* entriesAfter(History.lastSeq(sql), 500);

              if (page.length === 0) break;

              for (const entry of page) History.append(sql, entry);
            }

            yield* state.storage.put(COPIED, true);
          }

          return sql;
        }).pipe(Effect.orDie),
      );

      const append = (draft: EntryDraft, whole?: string) =>
        Effect.gen(function* () {
          const sql = yield* ledger;
          const current = yield* meta;
          const seq = current.seq + 1;
          // SAFETY: a draft plus id and time is exactly one Entry case.
          const entry = { ...draft, id: String(seq), at: Date.now() } as Entry;

          writing = null;
          yield* kv.put(Entry, entryKey(seq), entry);
          History.append(sql, entry, whole);
          yield* saveMeta({ ...current, seq });
          yield* noteSearch(entry);
          yield* PubSub.publish(events, ThreadEvent.cases.Appended.make({ entry }));
          yield* noteTask(entry);
          yield* noteWord(entry);

          return entry;
        });

      /** Put an emoji on an entry or take it off. Null when there is no such message. */
      const setReaction = (entryId: string, reaction: Reaction, on: boolean) =>
        Effect.gen(function* () {
          const seq = Number(entryId);

          if (!Number.isSafeInteger(seq) || seq < 1) return null;

          const entry = Option.getOrNull(yield* kv.get(Entry, entryKey(seq)));

          if (
            entry === null ||
            !(
              Entry.guards.User(entry) ||
              Entry.guards.Assistant(entry) ||
              Entry.guards.Report(entry) ||
              Entry.guards.Message(entry)
            )
          )
            return null;

          const { reactions = [], ...bare } = entry;
          const next = Reactions.changed(reactions, reaction, on);

          if (next === reactions) return entry;

          const saved = next.length === 0 ? bare : { ...bare, reactions: next };

          yield* kv.put(Entry, entryKey(seq), saved);
          History.react(yield* ledger, saved, Date.now());
          yield* PubSub.publish(events, ThreadEvent.cases.Appended.make({ entry: saved }));

          return saved;
        });

      /** The agent has answered or stopped: its 👀 has no more to say. */
      const dropSeen = Effect.gen(function* () {
        const entryId = yield* state.storage.get<string>(SEEN_ON).pipe(Effect.orDie);

        if (entryId === undefined) return;

        yield* state.storage.delete(SEEN_ON).pipe(Effect.orDie);
        yield* setReaction(entryId, { emoji: Reactions.SEEN, by: "agent" }, false);
      });

      const setState = (
        next: ThreadState,
        waitingReason: string | null = null,
        reauthUrl: string | null = null,
        ask: ThreadAsk | null = null,
        stopped = false,
      ) =>
        Effect.gen(function* () {
          const current = yield* meta;

          if (current.summary.state !== next) {
            yield* append(Entry.cases.StateChanged.make({ id: "", at: 0, state: next }));
          }

          return yield* changeSummary(
            ({
              ask: _asked,
              background,
              doing: _did,
              now: _step,
              retry: _again,
              stopped: _ended,
              reminder,
              ...summary
            }) => {
              // A thread that starts to need the person comes back early.
              const over =
                next === "Resolved" || (next === "WaitingOnYou" && summary.state !== next);

              const now = {
                ...(reminder === undefined || over ? summary : { ...summary, reminder }),
                // The workspace of a resolved thread stops, with all that ran in it.
                ...(background !== undefined && next !== "Resolved" && { background }),
                state: next,
                waitingReason,
                reauthUrl,
                ...(stopped && { stopped }),
              };

              return ask === null ? now : { ...now, ask };
            },
          );
        });

      /** Wait for the person because the change cannot go on. */
      const waitWithChange = (reason: string, by: (typeof Stuck.Type)["by"]) =>
        kv
          .put(Stuck, STUCK, { reason, by })
          .pipe(Effect.andThen(setState("WaitingOnYou", reason)), Effect.asVoid);

      /** What the change waits for, or null when the thread waits for something else or works. */
      const stuckBy = Effect.gen(function* () {
        const { queue, summary, turn } = yield* meta;

        if (summary.state !== "WaitingOnYou" || turn !== null || queue.length > 0) return null;

        const stuck = Option.getOrNull(yield* kv.get(Stuck, STUCK));

        return stuck !== null && summary.ask === undefined && stuck.reason === summary.waitingReason
          ? stuck.by
          : null;
      });

      /** What stopped the change is gone: it is for review again. */
      const unstick = (by: (typeof Stuck.Type)["by"]) =>
        Effect.gen(function* () {
          if ((yield* stuckBy) === by) yield* setState(PullNews.restOf((yield* meta).summary));
        });

      const entriesAfter = (after: number, limit = 500) =>
        kv
          .list(Entry, "e:", { start: entryKey(after + 1), limit })
          .pipe(Effect.map((rows) => rows.map(([, entry]) => entry)));

      /** The part of the transcript that a person gets when they open it. */
      const partOf = (current: Meta, { from, reader }: { from: string | null; reader: string }) =>
        Effect.gen(function* () {
          const read = Option.getOrNull(yield* kv.get(Schema.Number, readToKey(reader)));

          const start =
            from === null
              ? yield* partFrom(entriesAfter, Math.min(read ?? current.seq, current.seq))
              : yield* startAt(entriesAfter, seqOf(from));

          const above = yield* Effect.forEach(
            History.neededAbove(yield* ledger, start.from),
            // What was taken back is gone from here.
            (seq) => kv.get(Entry, entryKey(seq)),
          );

          const [first] = (yield* entriesAfter(0, 20)).filter(Entry.guards.User);
          const needed = above.flatMap(Option.toArray);

          return {
            from: String(start.from),
            older: start.older,
            ...(read !== null && { readTo: String(read) }),
            above:
              first === undefined ||
              Number(first.id) >= start.from ||
              needed.some(({ id }) => id === first.id)
                ? needed
                : [first, ...needed],
          };
        });

      /** Every entry from id 1 to `upTo`, in order. */
      const entriesUpTo = (upTo: number) => entriesBetween(0, upTo);

      const entriesBetween = (from: number, upTo: number) =>
        Effect.gen(function* () {
          const out: Array<Entry> = [];
          let after = from;

          while (after < upTo) {
            const page = yield* entriesAfter(after, 500);
            const kept = page.filter((entry) => Number(entry.id) <= upTo);

            out.push(...kept);

            const last = page.at(-1);

            if (last === undefined || kept.length < page.length) break;

            after = Number(last.id);
          }

          return out;
        });

      /** Whether the chat's CLI takes the prompt as one argument. */
      const oneArgument = Effect.gen(function* () {
        const current = yield* meta;
        const choice = choiceOf(current);

        const info =
          choice === null
            ? null
            : yield* accountOf(current, choice.credentialId).pipe(
                Effect.catchCause(() => Effect.succeed(null)),
              );

        return info?.provider === "antigravity-subscription";
      });

      const cutNow = Effect.gen(function* () {
        const known = Option.getOrNull(yield* kv.get(Turns.Cut, CUT));

        if (known !== null) return known;

        const first = Turns.firstCut(Turns.turnsOf(yield* entriesUpTo((yield* meta).seq)));

        yield* kv.put(Turns.Cut, CUT, first);

        return first;
      });

      /** Saves the decisions of the oldest turns to memory and cuts them, when there are too many. */
      const trimmed = (
        turnsAfter: (
          cut: Turns.Cut,
        ) => Effect.Effect<ReadonlyArray<Turns.Turn>, never, RuntimeContext>,
      ) =>
        Effect.gen(function* () {
          const { generation = 0, summary } = yield* meta;
          const before = yield* cutNow;
          const turns = yield* turnsAfter(before);

          const { cut, failed } = yield* Turns.trim(
            turns,
            before,
            (yield* oneArgument) ? Turns.FOR_ONE_ARGUMENT : recentLimits(),
            (part) =>
              Effect.map(
                upcallAsk(
                  summary.projectId,
                  UpcallBody.cases.Keep.make({
                    threadId: summary.id,
                    turns: part
                      .map(({ entries }, index) => `Turn ${index + 1}:\n${recentOf(entries)}`)
                      .join("\n\n"),
                    sources: part.map(({ entries, last }) => Number(entries[0]?.id ?? last)),
                  }),
                ),
                (answer) => answer === KEPT,
              ),
            (next) =>
              Effect.gen(function* () {
                // A rewind meanwhile took some of these turns back.
                if (((yield* meta).generation ?? 0) === generation)
                  yield* kv.put(Turns.Cut, CUT, next);
              }),
          );

          const told = (yield* state.storage.get<boolean>(CUT_FAILED).pipe(Effect.orDie)) === true;

          if (failed && !told) {
            yield* state.storage.put(CUT_FAILED, true).pipe(Effect.orDie);
            yield* noted(NOT_SAVED);
          }

          if (!failed && told) yield* state.storage.delete(CUT_FAILED).pipe(Effect.orDie);

          return turns.filter(({ last }) => last > cut.after);
        });

      /** What the new session of this turn gets ahead of its message. */
      const aheadOf = (turn: Turn) =>
        Effect.gen(function* () {
          const saved = Option.getOrNull(yield* kv.get(Ahead, AHEAD));

          if (turn.attempt > 0 && saved?.requestId === turn.requestId) return saved.text;

          const current = yield* meta;

          const turns = yield* trimmed(({ after }) =>
            Effect.map(entriesBetween(after, turn.startSeq ?? current.seq), (entries) => {
              const around = aroundMessage(entries, turn.text);

              return Turns.turnsOf([...around.before, ...around.after]);
            }),
          );

          const text = Turns.contextOf(turns, threadsIn(current), yield* oneArgument);

          yield* kv.put(Ahead, AHEAD, { requestId: turn.requestId, text });

          return text;
        });

      const toldAt = (key: string) => kv.get(Prompt.Told, key).pipe(Effect.map(Option.getOrNull));

      const points = SessionPoints.make({ kv, entries: entriesBetween });

      /** The point of the session before entry `seq`, or null when it is not known. */
      const pointBefore = (current: Meta, seq: number) =>
        points.before(seq, {
          seq: current.seq,
          point: pointOf(current),
          undelivered:
            current.turn === null ? current.queue.length > 0 : current.turn.attempt === 0,
        });

      /**
       * Give a copy of a session what that session was told of the prompt. An update can have come
       * after the point of the copy, so after any update the copy hears all of the prompt again.
       */
      const copyPrompt = (from: string, to: string) =>
        Effect.gen(function* () {
          const own = yield* toldAt(`prompt:${from}`);
          const told = own ?? (yield* toldAt(`prompt:${inThreadKey(from)}`));

          if (told === null) return;

          const same = JSON.stringify(told.first) === JSON.stringify(told.now);

          yield* kv.put(Prompt.Told, `prompt:${own === null ? inThreadKey(to) : to}`, {
            first: told.first,
            now: same ? told.first : [],
          });
        });

      /** The conversation before the message `text` of the turn that starts, as text for a new session. */
      const saidBefore = (text: string, why: "restarted") =>
        Effect.gen(function* () {
          const { seq, summary } = yield* meta;
          const { before } = aroundMessage(yield* entriesUpTo(seq), text);

          return carryOf(before, why, summary.kind);
        });

      /** The conversation without the message of the turn that starts: the model gets that as its prompt. */
      const saidBeside = (current: Meta, next: Queued) =>
        Effect.map(entriesUpTo(current.seq), (said) => {
          // One that waited is not in there yet.
          if (next.waiting === true) return said;

          const { after, before } = aroundMessage(said, next.text);

          return [...before, ...after];
        });

      /** Whether the agent did anything in the turn. */
      const hasBegun = (turn: Turn) =>
        turn.startSeq === undefined
          ? Effect.succeed(false)
          : Effect.map(entriesAfter(turn.startSeq), (said) =>
              said.some((entry) => Entry.guards.Assistant(entry) || Entry.guards.ToolCall(entry)),
            );

      /** Whether the agent wrote text after entry `seq` (an earlier delivery of the turn counts). */
      const repliedAfter = (seq: number) =>
        Effect.gen(function* () {
          let after = seq;

          for (;;) {
            const page = yield* entriesAfter(after, 500);

            // A thread that got the message, or gave its answer in another chat, shows it too.
            if (
              page.some(
                (entry) =>
                  Entry.guards.Assistant(entry) ||
                  Entry.guards.Routed(entry) ||
                  (Entry.guards.Message(entry) && entry.direction === "out"),
              )
            )
              return true;

            const last = page.at(-1);

            if (last === undefined || page.length < 500) return false;

            after = Number(last.id);
          }
        });

      /** Delete every stored entry from id `from` on. */
      const dropEntriesFrom = (from: number) =>
        Effect.gen(function* () {
          for (;;) {
            const rows = yield* state.storage
              .list<string>({ prefix: "e:", start: entryKey(from), limit: 128 })
              .pipe(Effect.orDie);

            const keys = [...rows.keys()];

            if (keys.length === 0) return;

            yield* state.storage.delete(keys).pipe(Effect.orDie);
          }
        });

      /** The credential and model that were chosen: the thread override, else the project's. */
      const chosenOf = (current: Meta) => current.override ?? current.context?.model ?? null;

      /** The effective ones: another sign-in takes over while the chosen one is used up. */
      const choiceOf = (current: Meta) => current.standIn ?? chosenOf(current);

      /** Whether the thread's space has this credential now: not another space's, not deleted. */
      const mayUse = (current: Meta, credentialId: string) => {
        const space = current.context?.space;

        return space === undefined
          ? Effect.succeed(true)
          : owners
              .getByName(space)
              .credentialIds()
              .pipe(Effect.map((ids) => ids.some((id) => id === credentialId)));
      };

      /**
       * What the start of a turn read about its credential, so that its next steps do not ask
       * again. Only good answers are kept, and never for another turn (`forgetChecked`).
       */
      let checked: {
        readonly key: string;
        readonly at: number;
        readonly info: CredentialInfo;
      } | null = null;

      /** The grant that the turn checked, for its first request. */
      let granted: {
        readonly credentialId: string;
        readonly at: number;
        readonly grant: AccessGrant;
      } | null = null;

      const forgetChecked = Effect.sync(() => {
        checked = null;
        granted = null;
      });

      const accountKey = (current: Meta, credentialId: string) =>
        `${current.context?.space ?? ""}|${credentialId}`;

      const knownNow = (current: Meta, credentialId: string) =>
        checked !== null &&
        checked.key === accountKey(current, credentialId) &&
        Date.now() - checked.at < CHECKED_MS
          ? checked.info
          : null;

      /** The credential, or null when it is gone or the thread's space may not use it. */
      const accountOf = (current: Meta, credentialId: string) =>
        Effect.suspend(() => {
          const kept = knownNow(current, credentialId);

          if (kept !== null) return Effect.succeed(kept);

          return Effect.all(
            [mayUse(current, credentialId), credentials.getByName(credentialId).info()],
            { concurrency: 2 },
          ).pipe(
            Effect.map(([allowed, info]) => (allowed ? info : null)),
            Effect.tap((info) =>
              Effect.sync(() => {
                if (info !== null && info.status !== "failed")
                  checked = { key: accountKey(current, credentialId), at: Date.now(), info };
              }),
            ),
          );
        });

      /** `grantOf` for an agent: its first request takes the grant that the turn checked. */
      const grantFor = (credentialId: string) =>
        Effect.suspend(() => {
          const kept = granted;

          granted = null;

          return kept !== null &&
            kept.credentialId === credentialId &&
            Date.now() - kept.at < CHECKED_MS
            ? Effect.succeed(kept.grant)
            : grantOf(credentialId);
        });

      /** Settings, then project, then this chat. */
      const controlsOf = (current: Meta): EffectiveControls => {
        const layers = [...(current.context?.controls ?? []), current.controls ?? null];
        const settings = resolveControls(...layers);

        // Last, so that no setting of the project or the chat gives a reviewer more.
        const own =
          current.summary.kind !== "reviewer"
            ? null
            : isStep(current)
              ? ReviewAgents.stepControls(settings)
              : runsChange(current)
                ? ReviewAgents.VERIFY_CONTROLS
                : ReviewAgents.REVIEW_CONTROLS;

        return {
          ...(own === null ? settings : resolveControls(...layers, own)),
          // The model chooses itself how hard it thinks when it hands out work.
          ...(isProjectChat(current) ? { effort: null } : undefined),
        };
      };

      /** The calls of the folder tools that wait for the person's Mac. */
      const folderCalls = FolderMcp.makeCalls();

      /** The project's MCP servers this chat may use. The memory server is always on. */
      const serversOf = (current: Meta) => {
        const controls = controlsOf(current);

        const linearOn = linearAccess(controls).read;

        // A worker's prompt names curl for the project's files, which carries any bytes. One way is enough.
        const curls =
          current.summary.kind === "worker" &&
          current.summary.folder === undefined &&
          decide(controls, "bash") === "allow";

        const servers = (current.context?.mcp ?? []).filter(
          (name, index) =>
            index === 0 ||
            // A connection from before the built-in server took its name.
            ((name !== FolderMcp.FOLDER_SERVER || current.summary.folder === undefined) &&
              serverOn(controls, name) &&
              (name !== LINEAR_SERVER || linearOn) &&
              (name !== FILES_SERVER || !curls)),
        );

        return current.summary.folder === undefined || servers.length === 0
          ? servers
          : [...servers, FolderMcp.FOLDER_SERVER];
      };

      /** The git steps that run in the workspace now, by their keys, with what each may push. */
      const steps = new Map<string, NonNullable<GitCaller["step"]>>();

      /**
       * Run a git step of Farstep in the agent's workspace. Its env has a key that lets it read
       * the project's repositories and push the thread's own branch, whatever the chat's
       * controls say. The agent can read that env, so the key ends with the step, and nothing
       * that the agent may not get goes on it: Farstep merges and calls a host's API from here.
       */
      const asStep = <A, E, R>(
        step: (env: Readonly<Record<string, string>>) => Effect.Effect<A, E, R>,
        workflows: NonNullable<GitCaller["step"]>["workflows"] = null,
      ) =>
        Effect.acquireUseRelease(
          Effect.gen(function* () {
            const key = `farstep-step-${crypto.randomUUID()}`;

            steps.set(key, { branch: (yield* meta).summary.branch, workflows });

            return key;
          }),
          (key) =>
            step({
              GIT_CONFIG_COUNT: "1",
              GIT_CONFIG_KEY_0: "http.extraHeader",
              GIT_CONFIG_VALUE_0: `${STEP_HEADER}: ${key}`,
            }),
          (key) => Effect.sync(() => steps.delete(key)),
        );

      const egress = (
        projectId: string,
        threadId: string,
        provider: Provider,
        snapshotWrite = false,
      ) =>
        Effect.gen(function* () {
          const current = yield* meta;

          return yield* loopback(
            InterceptProps.cases.Egress.make({
              projectId,
              threadId,
              extraHosts: [...vendorHosts[provider]],
              snapshotWrite,
              credentialId: choiceOf(current)?.credentialId ?? null,
              reviewer: current.summary.kind === "reviewer",
            }),
          );
        });

      /** The thread's working repository, when it is stored in Farstep. */
      const storedPrimary = (current: Meta) => {
        const primary = current.context?.repositories[0];

        return primary !== undefined && isStored(primary) ? primary : null;
      };

      /** The repositories in the workspace, first the one that a worker starts in. */
      const placesIn = (current: Meta) => WorkTree.placesOf(current.context?.repositories ?? []);

      /** Whether an open change of this thread is large. A workspace with no answer says no. */
      const madeLargeChange = (current: Meta) =>
        Effect.gen(function* () {
          const merged = changesOf(current.summary).filter((change) => change.state !== "open");

          for (const place of placesIn(current)) {
            if (merged.some((change) => sameRepo(change.repository, place.repo.slug))) continue;

            const { stdout } = yield* Box.sh(box, Explanations.sizeScript(place));

            if (Explanations.isLargeSize(stdout)) return true;
          }

          return false;
        }).pipe(Effect.orElseSucceed(() => false));

      const setupOf = (current: Meta): SetupCache.SetupOptions => ({
        environmentId: current.context?.environmentId ?? null,
        script: current.context?.setupScript ?? "",
        inputs: current.context?.cacheInputs ?? "",
      });

      /** The ready workspace that a worker or the verifier can start from; null for the others. */
      const readySpec = (current: Meta): ReadyWorkspace.Spec | null => {
        const { context, summary } = current;

        if (context === null) return null;

        const setup = setupOf(current);

        // The verifier has one repository, but its project has one ready workspace for all threads.
        const from =
          summary.kind === "worker" && summary.branch !== null
            ? { repositories: context.repositories, setup }
            : runsChange(current) && context.ready !== undefined
              ? {
                  repositories: context.ready.repositories,
                  setup: { ...setup, script: context.ready.script, inputs: context.ready.inputs },
                }
              : null;

        return from === null || from.repositories.length === 0
          ? null
          : {
              ...from,
              projectId: summary.projectId,
              space: context.space ?? null,
              size: context.size ?? DEFAULT_SIZE,
            };
      };

      /** `ready`: it started from this ready workspace of the project, so only what is new is missing. */
      const prepareWorkspace = (current: Meta, ready: ReadyWorkspace.Spec | null) => {
        const places = placesIn(current);
        const [first, ...others] = places;
        const branch = current.summary.branch;

        // Threads that do not write code still get the project's repositories to read.
        if (first === undefined || branch === null || current.summary.kind !== "worker") {
          return asStep((env) =>
            Box.sh(
              box,
              [
                "mkdir -p /workspace/scratch /var/farstep",
                // Above the checkout, so a CLI takes no settings from the reviewed code.
                `echo ${current.summary.kind === "reviewer" ? "/workspace" : "/workspace/scratch"} > /var/farstep/cwd`,
                ...(ready !== null && first !== undefined
                  ? [ReadyWorkspace.keepOnly(ready, first), ...ReadyWorkspace.forReviewer(first)]
                  : WorkTree.atOnce(places, WorkTree.clone)),
                // The setup runs on the default branch, before the change is on the disk.
                ...(runsChange(current) && first !== undefined
                  ? [
                      "set -e",
                      `cd /workspace/${quote(first.dir)}`,
                      `touch ${Prepare.READY_FILE}`,
                      Prepare.NO_STEP,
                      ...(ready === null
                        ? SetupCache.setupLines(setupOf(current))
                        : ReadyWorkspace.catchUp(
                            WorkTree.placesOf(ready.repositories),
                            setupOf(current),
                          )),
                    ]
                  : [`touch ${Prepare.READY_FILE}`]),
              ].join("\n"),
              env,
              PREPARE_LIMIT,
            ),
          );
        }

        const worker: WorkTree.Worker = {
          threadId: current.summary.id,
          branch,
          baseBranch: current.baseBranch ?? null,
          baseThread: current.baseThread ?? null,
        };

        const changed = changesOf(current.summary).map((change) => change.repository);

        return asStep((env) =>
          Box.sh(
            box,
            Prepare.forWorker(
              first,
              others,
              worker,
              changed,
              ready !== null
                ? ReadyWorkspace.catchUp(places, setupOf(current))
                : SetupCache.setupLines(setupOf(current)),
            ),
            env,
            PREPARE_LIMIT,
          ),
        );
      };

      /**
       * Take newer work of a stored repository into the thread's branch, when the
       * branch is checked out, has nothing uncommitted and merges cleanly. All else stays
       * as it is: the change then says that it is behind or has conflicts.
       */
      const followBase = (current: Meta, { repo, dir }: WorkTree.Place) =>
        Effect.gen(function* () {
          const { branch, kind } = current.summary;

          if (!isStored(repo) || branch === null || kind !== "worker") return 0;

          const base = `base/${quote(repo.defaultBranch)}`;

          const script = [
            `cd /workspace/${quote(dir)} 2>/dev/null || exit 0`,
            "git remote get-url base >/dev/null 2>&1 || exit 0",
            `git fetch -q base ${quote(repo.defaultBranch)} || exit 0`,
            `N=$(git rev-list --count HEAD..${base})`,
            '[ "$N" -gt 0 ] || exit 0',
            `[ "$(git branch --show-current)" = ${quote(branch)} ] || exit 0`,
            '[ -z "$(git status --porcelain)" ] && [ ! -e "$(git rev-parse --git-path MERGE_HEAD)" ] || exit 0',
            `if git merge -q --no-edit --no-verify ${base} >/dev/null 2>&1; then echo "followed:$N"; else git merge --abort; fi`,
          ].join("\n");

          const out = yield* asStep((env) => shIn(script, env));

          return Number(/followed:(\d+)/.exec(out.output)?.[1] ?? "0");
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: base not taken in", cause).pipe(Effect.as(0)),
          ),
        );

      /** `followBase` in all repositories at once. The notices come after it, in their order. */
      const followBases = (current: Meta, places: ReadonlyArray<WorkTree.Place>) =>
        Effect.gen(function* () {
          const counts = yield* Effect.forEach(places, (place) => followBase(current, place), {
            concurrency: 4,
          });

          for (const [index, { repo }] of places.entries()) {
            const taken = counts[index] ?? 0;

            if (taken > 0)
              yield* append(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text: `Took in ${taken} new ${taken === 1 ? "commit" : "commits"} from ${repo.defaultBranch}${placesIn(current).length > 1 ? ` of ${repo.slug}` : ""}.`,
                }),
              );
          }
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("thread: base not told", cause)));

      /** What the checkout said about the verifier's change. */
      const changeFacts = kv
        .get(Acceptance.Facts, FACTS_KEY)
        .pipe(Effect.map(Option.getOrElse((): Acceptance.Facts => ({ skill: true, files: [] }))));

      /** Show a reviewer the commit of its turn. A workspace that started again shows it again. */
      const showReviewed = (started: boolean) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const target = current.context?.review;
          const turn = current.turn?.requestId ?? null;

          if (target === undefined || (!started && turn === shownFor)) return;

          // Another object can take over a turn that runs. Its workspace shows the commit already, and
          // a second checkout would remove what the verifier made there.
          if (
            !started &&
            turn !== null &&
            (yield* state.storage.get<string>(SHOWN_KEY).pipe(Effect.orDie)) === turn
          ) {
            shownFor = turn;

            return;
          }

          const out = yield* asStep((env) =>
            Box.sh(
              box,
              ReviewAgents.checkout(
                target,
                WorkTree.placesOf([target.repository])[0]?.dir ?? "repo",
                WorkTree.defaultOf(target.repository.defaultBranch),
              ),
              env,
            ),
          );

          if (out.exitCode !== 0)
            return yield* new AdapterError({
              message: `The change could not be checked out: ${`${out.stdout}${out.stderr}`.trim().slice(0, 400)}`,
              retryable: true,
            });

          if (target.runs === true) {
            // Kept here, not in the workspace: the code that runs there must not edit the list.
            const scenarios = Acceptance.scenariosOf(out.stdout);

            yield* kv.put(Schema.Array(Acceptance.Scenario), SCENARIOS_KEY, scenarios);
            yield* kv.put(Acceptance.Facts, FACTS_KEY, Acceptance.factsOf(out.stdout));
            yield* Box.sh(
              box,
              `printf %s ${quote(Acceptance.listText(scenarios))} > ${ReviewAgents.REVIEW_DIR}/scenarios.md`,
            );
          }

          if (turn !== null) yield* state.storage.put(SHOWN_KEY, turn).pipe(Effect.orDie);

          shownFor = turn;
        });

      /** Once for each turn, before the agent's first look at the files. */
      const followForTurn = Effect.gen(function* () {
        const current = yield* meta;
        const turn = current.turn?.requestId ?? null;

        // A reviewer looks at one exact commit: `showReviewed`. The files of a workflow's agent
        // stay as they are too.
        if (current.context?.review !== undefined || isStep(current)) return;

        // The project chat answers from the code as it is now. It has no work of its own there.
        if (current.summary.kind === "orchestrator" && turn !== null && turn !== followed) {
          yield* asStep((env) =>
            Box.sh(
              box,
              WorkTree.atOnce(
                placesIn(current),
                (place) => `git -C ${WorkTree.pathOf(place)} pull -q --ff-only`,
              ).join("\n"),
              env,
            ),
          );
          followed = turn;

          return;
        }

        const stored = placesIn(current).filter((place) => isStored(place.repo));

        if (turn === null || turn === followed || stored.length === 0) return;

        // Kept in storage too: a turn that resumes must not find its files moved.
        const saved = yield* state.storage.get<string>("followed").pipe(Effect.orDie);

        if (saved !== turn) {
          yield* state.storage.put("followed", turn).pipe(Effect.orDie);
          yield* followBases(current, stored);
        }

        followed = turn;
      });

      const ensureContainer = (provider: Provider) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const armed = `${provider}|${choiceOf(current)?.credentialId ?? ""}`;

          const servers = Object.fromEntries(
            [...serversOf(current), PermitMcp.SERVER].map((name) => [
              name,
              {
                type: "http",
                url: `http://${Box.MCP_HOST}/${encodeURIComponent(name)}`,
                // Claude Code searches for MCP tools on demand. Farstep's own need no search,
                // except the rare ones: a server that has some marks the others itself.
                // Left out, not false, for the others: false would also hide a tool that asks for it.
                alwaysLoad: ToolSearch.alwaysLoaded(name, current.summary.kind) ? true : undefined,
              },
            ]),
          );

          // gh needs some token to run; Egress swaps the placeholder for the real one.
          const exports = [
            `export GH_TOKEN="\${GH_TOKEN:-${GITHUB_PLACEHOLDER}}"\n`,
            `export GH_ENTERPRISE_TOKEN="\${GH_ENTERPRISE_TOKEN:-${GITHUB_PLACEHOLDER}}"\n`,
            `export LINEAR_API_KEY="\${LINEAR_API_KEY:-${Linear.PLACEHOLDER}}"\n`,
            ...(current.context?.envVars ?? []).map(
              ({ name, value }) => `export ${name}=${quote(value)}\n`,
            ),
          ].join("");

          const claude = current.context?.claude;

          // The CLI gets gateway URLs only; tokens stay outside the container.
          // Variables are read again on each call, so an edit reaches the next command.
          // Antigravity reads the same servers from its own file, with its own key for the
          // URL. It has no permission tool, so it gets no `farstep` server: the gateway
          // applies the controls to its MCP calls, and a hook to the others (lib/AgyHook.ts).
          const agyServers = Object.fromEntries(
            serversOf(current).map((name) => [
              name,
              {
                serverUrl: `http://${Box.MCP_HOST}/${McpBridge.GATED.includes(name) ? McpBridge.GATE_PREFIX : ""}${encodeURIComponent(name)}`,
              },
            ]),
          );

          const commit = current.context?.commit ?? DEFAULT_COMMIT;

          const files = `mkdir -p /var/farstep && printf %s ${quote(JSON.stringify({ mcpServers: servers }))} > /var/farstep/mcp.json && printf %s ${quote(JSON.stringify({ mcpServers: agyServers }))} > ${AGY_MCP_FILE} && printf %s ${quote(exports)} > ${ENV_FILE} && git config --global user.name ${quote(commit.name)} && git config --global user.email ${quote(commit.email)}`;

          // The project's .claude folder: skills, agents, commands, hooks and plugins.
          const sync =
            claude === undefined
              ? null
              : Customize.syncScript(claude, provider === "claude-subscription");

          const config = `${files}\n${sync ?? ""}`;

          const writeConfig = Effect.gen(function* () {
            yield* Box.sh(box, files);

            if (sync === null) return;

            const synced = yield* Box.sh(box, sync);

            if (synced.exitCode !== 0) {
              yield* append(
                Fault.notice(
                  Fault.missing(
                    "The project's skills and plugins did not load",
                    "The agent works without them.",
                    synced.stderr,
                  ),
                ),
              );
            }
          });

          // Set up by this object and still running: nothing to arm, trust or clone again.
          if (prepared !== null && prepared.armed === armed && (yield* box.running)) {
            if (prepared.config !== config) {
              yield* writeConfig;
              prepared = { armed, config };
            }

            yield* followForTurn;
            yield* showReviewed(false);

            return false;
          }

          prepared = null;

          // The speed probe measures starts from the image, unless it asks for a restore.
          const saved = probeSize === undefined || probeRestore ? yield* savedSnapshot : null;
          const image = yield* box.image;

          // The end of a turn pushes its work, so a thread at rest takes the new image. What a turn
          // or a command in the background was doing is only in the save, whatever its image.
          const midWork =
            current.turn?.running === true ||
            BackgroundWork.isCut(current.turn?.requestId ?? current.queue[0]?.requestId ?? "");

          const own = saved !== null && (saved.image === image || midWork) ? saved : null;
          const spec = own === null && probeSize === undefined ? readySpec(current) : null;

          // Nothing of a ready workspace is needed to go on: without one the thread clones.
          const ready =
            spec === null || (yield* box.running)
              ? null
              : yield* readies
                  .getByName(spec.projectId)
                  .take(spec)
                  .pipe(
                    Effect.map((found) => (found?.image === image ? found : null)),
                    Effect.timeout("3 seconds"),
                    Effect.catchCause((cause) =>
                      Effect.logWarning("ready workspace not read", cause).pipe(Effect.as(null)),
                    ),
                  );

          const disk = own ?? ready;

          const machine =
            probeSize ??
            Box.machineFor(
              current.context?.size ?? DEFAULT_SIZE,
              disk?.bytes ?? 0,
              isProjectChat(current),
            );

          const startsAt = Date.now();

          const { started, restored, times } = yield* Box.startTimed(
            box,
            {
              egress: yield* egress(current.summary.projectId, current.summary.id, provider),
              mcp: yield* loopback(
                InterceptProps.cases.Mcp.make({
                  projectId: current.summary.projectId,
                  threadId: current.summary.id,
                }),
              ),
              context: yield* loopback(
                InterceptProps.cases.Context.make({
                  projectId: current.summary.projectId,
                  reviewer: current.summary.kind === "reviewer" ? current.summary.id : undefined,
                }),
              ),
            },
            machine,
            disk?.id,
          );

          if (started) {
            yield* kv.put(Meter.Reading, METER_KEY, Meter.begin(machine, startsAt));
            yield* kv.remove(STOP_KEY);
            yield* state.storage
              .put(IMAGE_KEY, restored && own !== null ? own.image : image)
              .pipe(Effect.orDie);
          }

          const preparing = Date.now();

          // A snapshot that did not restore will not restore later either.
          if (started && saved !== null && !(restored && own !== null))
            yield* state.storage.delete(SNAP_KEY).pipe(Effect.ignore);

          const fromReady = restored && ready !== null;

          if (started && ready !== null && !restored)
            yield* readies
              .getByName(current.summary.projectId)
              .drop(ready.id)
              .pipe(Effect.catchCause((cause) => Effect.logWarning("ready not dropped", cause)));

          // A restored workspace has its repositories as the agent left them: a second
          // checkout would move its branch. Only what a stopped process left is cleared.
          const kept =
            restored &&
            own !== null &&
            (yield* Box.sh(
              box,
              `test -f ${Prepare.READY_FILE} && rm -rf /var/farstep/chat /var/farstep/turn-*.pid && ${Box.DROP_GIT_LOCKS} && ${Box.MARK_SAVED}`,
            )).exitCode === 0;

          if (started) startedFrom = kept ? own : null;

          if (started && saved !== null && own === null && current.summary.kind === "worker")
            yield* append(Entry.cases.Notice.make({ id: "", at: 0, text: Restart.NEW_IMAGE }));

          yield* writeConfig;

          if (started && !kept) {
            // Only the setup step may save the setup cache; the agent never can. The setup runs
            // code of the checkout, and others take what it saves. So a worker saves it only the
            // first time, when its branch is still the default one and has nothing of an agent.
            const isWorker = current.summary.kind === "worker";

            const clean =
              !isWorker ||
              ((current.baseBranch ?? null) === null &&
                changesOf(current.summary).length === 0 &&
                (yield* state.storage.get<boolean>(MADE_KEY).pipe(Effect.orDie)) !== true);

            if (isWorker) yield* state.storage.put(MADE_KEY, true).pipe(Effect.orDie);

            yield* Box.armEgress(
              box,
              yield* egress(current.summary.projectId, current.summary.id, provider, clean),
            );

            settingUp = true;

            const made = yield* prepareWorkspace(current, fromReady ? spec : null).pipe(
              Effect.ensuring(Effect.sync(() => void (settingUp = false))),
              Effect.ensuring(
                egress(current.summary.projectId, current.summary.id, provider).pipe(
                  Effect.flatMap((plain) => Box.armEgress(box, plain)),
                  Effect.orDie,
                ),
              ),
            );

            const missing = made.stdout
              .split("\n")
              .flatMap((line) =>
                line.startsWith(Prepare.NOT_READY) ? [line.slice(Prepare.NOT_READY.length)] : [],
              );

            if (missing.length > 0)
              yield* append(
                Fault.notice(
                  Fault.missing(
                    "Some code is not in the workspace",
                    `The checkout failed for ${missing.join(", ")}.`,
                    made.stderr,
                  ),
                ),
              );

            if (made.exitCode !== 0) {
              yield* append(
                Fault.notice(
                  Fault.missing(
                    "The workspace setup failed",
                    `${made.stderr.includes(SetupCache.SETUP_STOPPED) ? `Farstep stopped it after ${SetupCache.SETUP_MINUTES} minutes. ` : ""}The agent works without what the setup did not finish.`,
                    made.stderr,
                  ),
                ),
              );
            }

            if (fromReady && spec !== null && made.stdout.includes(ReadyWorkspace.CHANGED)) {
              // With no setup script. After the step, so the installs cannot save the setup cache.
              if (made.exitCode === 0 && spec.setup.script.trim() === "")
                yield* Box.sh(box, ReadyWorkspace.install(placesIn(current)), {}, PREPARE_LIMIT);

              yield* readies
                .getByName(spec.projectId)
                .renew(spec)
                .pipe(Effect.catchCause((cause) => Effect.logWarning("ready not renewed", cause)));
            }
          }

          lastStart = { ...times, prepareMs: Date.now() - preparing };
          yield* followForTurn;
          yield* showReviewed(started);
          prepared = { armed, config };
          yield* state.storage.delete(RESTED_KEY).pipe(Effect.ignore);
          yield* touch;

          yield* Effect.logInfo(
            `thread ${current.summary.id}: workspace ${kept ? "restored" : fromReady ? "started ready" : started ? "started" : "joined"} ${JSON.stringify(lastStart)}`,
          );

          return started;
        }).pipe(
          Semaphore.withPermit(boxLock),
          Effect.mapError(
            (cause) =>
              new AdapterError({ message: `container: ${String(cause)}`, retryable: true }),
          ),
        );

      const adapterFor = (provider: Provider, credentialId: string, current: Meta): Adapter => {
        const mcpServers = serversOf(current);

        const piHost: PiHost = {
          threadId: current.summary.id,
          readsCode: readsCode(current),
          hooks: current.context?.claude?.hooks ?? [],
          agents: current.context?.claude?.agents ?? [],
          conversations: {
            get: (generation) =>
              state.storage.get<PiConversationId>(`pi:conv:${generation}`).pipe(Effect.orDie),
            put: (generation, id) =>
              state.storage.put(`pi:conv:${generation}`, id).pipe(Effect.orDie),
          },
          earlier: (text) => saidBefore(text, "restarted").pipe(Effect.orDie),
          cursor: {
            get: (turnId) =>
              state.storage.get<PiEntryId | null>(`pi:cur:${turnId}`).pipe(Effect.orDie),
            put: (turnId, entryId) =>
              state.storage.put(`pi:cur:${turnId}`, entryId).pipe(Effect.orDie),
          },
          followed: {
            get: (turnId) =>
              state.storage.get<ReadonlyArray<Followed>>(`pi:sub:${turnId}`).pipe(
                Effect.orDie,
                Effect.map((kept) => kept ?? []),
              ),
            put: (turnId, kept) => state.storage.put(`pi:sub:${turnId}`, kept).pipe(Effect.orDie),
          },
          stopped: {
            get: state.storage.get<StoppedAnswer>(PI_STOPPED).pipe(Effect.orDie),
            put: (answer) =>
              (answer === null
                ? state.storage.delete(PI_STOPPED)
                : state.storage.put(PI_STOPPED, answer)
              ).pipe(Effect.asVoid, Effect.orDie),
          },
          moved: {
            get: state.storage.get<ReadonlyArray<MovedCommand>>(PI_MOVED).pipe(
              Effect.orDie,
              Effect.map((commands) => commands ?? []),
            ),
            put: (commands) =>
              (commands.length === 0
                ? state.storage.delete(PI_MOVED)
                : state.storage.put(PI_MOVED, commands)
              ).pipe(Effect.asVoid, Effect.orDie),
          },
          storage: state.raw.storage,
          grant: grantFor(credentialId),
          code: (path) => codeAt(path),
          sh: (script) =>
            ensureContainer(provider).pipe(Effect.andThen(shIn(script, undefined, AGENT_LIMIT))),
          gate: (tool, input, program) => approvals.gate(tool, input, program),
          mcp: {
            servers: mcpServers,
            list: (server) => mcp.listTools(server),
            call: (server, tool, args, program, whole) =>
              mcp.call(server, tool, args, program, whole),
            resources: mcp.describeResources(mcpServers),
            read: (server, uri) =>
              mcpServers.includes(server)
                ? mcp
                    .read(server, uri)
                    .pipe(Effect.catch((error) => Effect.succeed(`error: ${error.message}`)))
                : Effect.succeed(
                    `error: ${server} is not connected or is turned off for this chat.`,
                  ),
            expand: (text) => mcp.expand(text, mcpServers),
          },
          sandbox: sandboxOf(current.summary.id),
          web: {
            search: (query) =>
              grantOf(credentialId).pipe(
                Effect.flatMap((grant) => Web.search(grant, choiceOf(current)?.model ?? "", query)),
                // Before the transcript has the result: a program may fetch right after.
                Effect.tap((output) => notePages(Pages.foundBy(JSON.stringify({ query }), output))),
                Effect.catch((error) => Effect.succeed(`Web search failed: ${error.message}`)),
              ),
            fetch: (url, question) =>
              upcallAsk(
                current.summary.projectId,
                UpcallBody.cases.ReadPage.make({ threadId: current.summary.id, url, question }),
              ).pipe(Effect.map((answer) => answer ?? "Fetch failed: Farstep could not read it.")),
          },
          runPromise: (effect) => Effect.runPromiseWith(runtime)(effect),
          readFile: (path) =>
            bucket.get(`${current.summary.projectId}/${path}`).pipe(
              Effect.flatMap((object) =>
                object === null
                  ? Effect.succeed(null)
                  : object.arrayBuffer().pipe(Effect.map((buffer) => new Uint8Array(buffer))),
              ),
              Effect.orElseSucceed(() => null),
            ),
        };

        const cliHost: CliHost = {
          grant: grantFor(credentialId),
          ensureContainer: ensureContainer(provider),
          sh: (script, more) => shIn(script, more, CLI_LIMIT),
          offset: (turnId) =>
            state.storage.get<number>(`off:${turnId}`).pipe(
              Effect.map((value) => value ?? 1),
              Effect.orDie,
            ),
          saveOffset: (turnId, line) => state.storage.put(`off:${turnId}`, line).pipe(Effect.orDie),
          earlier: (text) => saidBefore(text, "restarted").pipe(Effect.orDie),
          costSeen: state.storage.get<CostSeen>("cli:cost").pipe(Effect.orDie),
          saveCostSeen: (seen) => state.storage.put("cli:cost", seen).pipe(Effect.orDie),
        };

        switch (provider) {
          case "openrouter-key":
          case "codex-subscription":
          case "anthropic-key":
            return piAdapter(provider, piHost);
          case "claude-subscription":
            return claudeAdapter(cliHost);
          case "antigravity-subscription":
            return antigravityAdapter(cliHost);
        }
      };

      /** The whole system prompt as it reads now, for the thread's agent on this provider. */
      const promptNow = (current: Meta, provider: Provider, model: string) => {
        const controls = controlsOf(current);
        const kind = current.summary.kind;
        // A CLI always runs in the container; Mode A gives one to worker threads only.
        const { folder } = current.summary;
        const workspace = folder === undefined && (kind !== "orchestrator" || !inThread(provider));

        const own: ReadonlyArray<Prompt.Section> = [
          ...(current.context?.sections ?? []).flatMap((section) =>
            section.key === "threads" && isProjectChat(current)
              ? []
              : // A worker needs no news of itself in the list of the other threads.
                section.key === "threads" && kind === "worker"
                ? {
                    ...section,
                    text: section.text
                      .split("\n")
                      .filter((line) => !line.startsWith(`- ${current.summary.id} `))
                      .join("\n"),
                  }
                : section,
          ),
          {
            key: "skills",
            workspace: true,
            text:
              provider === "claude-subscription" || !controls.skills
                ? ""
                : skillsFor(current.context?.claude?.skillsPrompt ?? "", controls),
          },
          {
            key: "browser",
            // The browser lives in the workspace, and the agent drives it with a shell command.
            text:
              folder === undefined &&
              (kind === "worker" || runsChange(current)) &&
              decide(controls, "bash") !== "deny"
                ? BROWSER_PROMPT
                : "",
          },
          {
            key: "folder",
            text: folder === undefined ? "" : FolderMcp.guide(folder, kind === "worker"),
          },
          {
            key: "repositories",
            text:
              readsCode(current) && decide(controls, "read") !== "deny"
                ? [
                    "# The project's code",
                    "You can read it here, on the default branch as it is now:",
                    ...placesIn(current).map(
                      ({ repo, dir }) => `- ${repo.slug} in /workspace/${dir}`,
                    ),
                  ].join("\n")
                : "",
          },
          { key: "attempts", text: Attempts.guide(current.summary.attempt) },
          { key: "github", workspace: true, text: githubPrompt(controls) },
          {
            key: "code-host",
            workspace: true,
            text: codePrompt(current.context?.repositories ?? [], kind === "worker", controls),
          },
          {
            key: "cards",
            // Not for workers, and not when the chat's controls turn the server off.
            text:
              kind === "orchestrator" && serversOf(current).includes(CARDS_SERVER)
                ? Cards.CARD_GUIDE
                : "",
          },
          { key: "linear", text: linearPrompt(controls, serversOf(current), workspace) },
          { key: "controls", text: controlsPrompt(controls) },
        ];

        const sections = Prompt.sections(
          {
            kind,
            model,
            workspace,
            folder: folder !== undefined,
            code: folder !== undefined || (current.context?.repositories ?? []).length > 0,
            reads: readsCode(current) && decide(controls, "read") !== "deny",
            runs: runsChange(current),
            now: new Date(),
            timeZone: current.context?.timeZone ?? null,
          },
          own,
        );

        return isProjectChat(current)
          ? Prompt.projectSections(sections, provider === "antigravity-subscription")
          : sections;
      };

      /** Open (or reuse) the session for the thread's current credential and model. */
      const sessionFor = (current: Meta) =>
        Effect.gen(function* () {
          const choice = choiceOf(current);

          if (choice === null) {
            return yield* new AdapterError({
              message: "Choose a credential and model for this project.",
              retryable: false,
            });
          }

          const generation = current.generation ?? 0;

          const key = sessionKeyOf(choice, generation);
          const controls = controlsOf(current);
          // A change of controls opens a new session (new tools, new CLI flags), not a new provider session.
          const liveKey = `${key}|${JSON.stringify(controls)}|${serversOf(current).join(",")}`;

          // Without a system prompt of its own, the CLI gets the current one with each message.
          if (
            live !== null &&
            live.key === liveKey &&
            keepsPrompt(live.provider) &&
            (!isProjectChat(current) ||
              live.prompt === Prompt.render(promptNow(current, live.provider, choice.model)))
          )
            return live;

          const info = yield* accountOf(current, choice.credentialId);

          if (info === null) {
            return yield* new AdapterError({
              message: "The credential no longer exists.",
              retryable: false,
            });
          }

          if (info.status === "failed") {
            return yield* new CredentialRejected({ reason: "The credential needs a new sign-in." });
          }

          const now = promptNow(current, info.provider, choice.model);

          // Mode A keeps one conversation for all its providers; a CLI has one per key.
          const promptKey = `prompt:${inThread(info.provider) ? inThreadKey(key) : key}`;

          // Whether the provider has a conversation to go on with. A CLI that lost its own (a
          // switch to another model and back) starts a new one, which reads the prompt again.
          const goesOn =
            current.sessionKey !== null &&
            (inThread(info.provider)
              ? generationOf(current.sessionKey) === generation
              : current.sessionId !== null &&
                (current.sessionKey === key || sameTalk(info.provider, current.sessionKey, key)));

          const sessionId = goesOn ? current.sessionId : null;

          // After a change of model, the record is still under the key of the model before.
          const keptKey =
            sessionId === null || inThread(info.provider)
              ? promptKey
              : `prompt:${current.sessionKey}`;

          const kept = goesOn || inThread(info.provider) ? yield* toldAt(keptKey) : null;

          // A conversation from before this record has an old prompt: it hears all of the new one.
          const told = kept ?? { first: now, now: goesOn ? [] : now };

          if (kept === null || keptKey !== promptKey) yield* kv.put(Prompt.Told, promptKey, told);

          const prompt = Prompt.render(
            keepsPrompt(info.provider) && !isProjectChat(current) ? told.first : now,
          );

          const context: SessionContext = {
            threadId: current.summary.id,
            kind: current.summary.kind,
            runs: runsChange(current),
            folder: current.summary.folder !== undefined,
            model: choice.model,
            credentialId: choice.credentialId,
            systemPrompt: prompt,
            fresh: isProjectChat(current),
            sessionId,
            generation,
            from:
              sessionId !== null && current.copies === true ? (current.sessionAt ?? null) : null,
            // The level that the apps show for this thread.
            controls: isProjectChat(current)
              ? controls
              : {
                  ...controls,
                  effort: levelOf(levelsOf(info.provider, choice.model), controls.effort),
                },
            servers: serversOf(current),
          };

          const session = yield* adapterFor(info.provider, choice.credentialId, current).open(
            context,
          );

          yield* session.start;

          const opened = { key: liveKey, session, provider: info.provider, promptKey, prompt };
          // The start can take long: messages, a stop or a rewind may have come meanwhile.
          const latest = yield* meta;

          // A rewind under this start: the session belongs to the conversation it dropped.
          if ((latest.generation ?? 0) !== generation) return opened;

          if (latest.sessionKey !== key)
            yield* saveMeta(
              sessionId === null
                ? { ...withoutSession(latest), sessionKey: key }
                : { ...latest, sessionKey: key, sessionId },
            );

          live = opened;

          return opened;
        });

      /** The run in progress, opened when a turn is taken from the queue. */
      const openRun = (turn: Turn) =>
        Effect.gen(function* () {
          // The time before the turn is the thread's, not this run's.
          yield* countBox;

          const current = yield* meta;
          const choice = choiceOf(current);

          yield* kv.put(
            Runs.Draft,
            "run",
            Runs.start({
              requestId: turn.requestId,
              source: sourceOf(turn),
              author: turn.author,
              text: turn.text,
              model: choice?.model ?? "unknown",
              credentialId: choice?.credentialId ?? null,
              startedAt: Date.now(),
              lastEntryId: current.seq,
            }),
          );
          watched = Repeats.begin(turn.requestId);
        });

      const changeRun = (change: (draft: Runs.Draft) => Runs.Draft | null) =>
        Effect.gen(function* () {
          const draft = yield* kv.get(Runs.Draft, "run");

          if (Option.isNone(draft)) return;

          const next = change(draft.value);

          if (next !== null) yield* kv.put(Runs.Draft, "run", next);
        });

      /** End the run in progress: its record goes to the project's run history. */
      const closeRun = (stopped: boolean) =>
        Effect.gen(function* () {
          yield* countBox;

          const draft = yield* kv.get(Runs.Draft, "run");

          if (Option.isNone(draft)) return;

          yield* kv.remove("run");
          yield* closeCalls(draft.value);

          const ended = Runs.counted(draft.value, watched);

          watched = null;

          const current = yield* meta;
          const spend = current.summary.spend ?? NO_SPEND;
          const thread = yield* setSummary({ spend: { ...spend, runs: spend.runs + 1 } });

          yield* upcall(
            thread.projectId,
            UpcallBody.cases.Run.make({
              run: Runs.finish(ended, {
                thread,
                endedAt: Date.now(),
                lastEntryId: current.seq,
                stopped,
              }),
            }),
          );
        });

      /** One model call of the run in progress, for the session inspector. */
      const recordCall = (value: Extract<AgentEvent, { _tag: "ModelCall" }>) =>
        Effect.gen(function* () {
          const draft = Option.getOrNull(yield* kv.get(Runs.Draft, "run"));

          if (draft === null) return;

          const key = Inspect.callsKey(draft);
          const run = Option.getOrElse(yield* kv.get(RunCalls, key), () => Inspect.begin(draft));

          yield* kv.put(RunCalls, key, Inspect.noted(run, value));
        });

      /** The run ended: its calls stay, and those of the oldest runs go. */
      const closeCalls = (draft: Runs.Draft) =>
        Effect.gen(function* () {
          const key = Inspect.callsKey(draft);
          const run = yield* kv.get(RunCalls, key);

          if (Option.isNone(run)) return;

          yield* kv.put(RunCalls, key, Inspect.ended(run.value, draft, Date.now()));

          const all = yield* keptCalls;

          yield* Effect.forEach(all.slice(Inspect.RUNS_KEPT), ([old]) => kv.remove(old));
        });

      /** By key, the newest run first. */
      const keptCalls = kv.list(RunCalls, Inspect.CALLS, { reverse: true });

      const keepFilled = (parts: Inspect.Filled["parts"], counted: boolean) =>
        Effect.gen(function* () {
          const runs = (yield* keptCalls).map(([, run]) => run);

          yield* kv.put(Inspect.Filled, FILLED, {
            session: (yield* meta).sessionKey,
            call: Inspect.lastCall(runs)?.id ?? null,
            at: Date.now(),
            counted,
            parts,
          });
        });

      /** The call that Claude Code was asked about, so that each one is asked about once. */
      let countedAt: string | null = null;

      /**
       * Ask Claude Code what fills its context, for whoever looks at the inspector now: they do not
       * wait for it. Only while its workspace runs, and it costs nothing.
       */
      const countContext = (callId: string) =>
        Effect.sync(() => {
          if (countedAt === callId) return;

          countedAt = callId;

          const count = Effect.gen(function* () {
            if (!(yield* box.running)) return;

            const { exitCode, output } = yield* shIn("/opt/farstep/bin/chat-turn --context");
            const parts = exitCode === 0 ? Inspect.partsCounted(output) : null;

            if (parts !== null) yield* keepFilled(parts, true);
          });

          void Effect.runPromiseWith(runtime)(count.pipe(Effect.ignoreCause));
        });

      /** `beside`: a call that is not of the turn, with its model and who asked for it. */
      const recordUsage = (
        value: Omit<Extract<AgentEvent, { _tag: "Usage" }>, "_tag">,
        beside?: { readonly model: string; readonly author: Author | undefined },
      ) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const spend = current.summary.spend ?? NO_SPEND;

          yield* setSummary({
            spend: {
              ...spend,
              costUsd: spend.costUsd + value.costUsd,
              inputTokens:
                spend.inputTokens +
                value.inputTokens +
                value.cacheReadTokens +
                value.cacheWriteTokens,
              outputTokens: spend.outputTokens + value.outputTokens,
            },
          });

          const draft = yield* kv.get(Runs.Draft, "run");

          yield* upcall(
            current.summary.projectId,
            UpcallBody.cases.Usage.make({
              threadId: current.summary.id,
              ...Runs.authored(
                beside === undefined ? Option.getOrUndefined(draft)?.author : beside.author,
              ),
              model: beside?.model ?? choiceOf(current)?.model ?? "unknown",
              inputTokens: value.inputTokens,
              outputTokens: value.outputTokens,
              cacheReadTokens: value.cacheReadTokens,
              cacheWriteTokens: value.cacheWriteTokens,
              costUsd: value.costUsd,
            }),
          );
        });

      /** Calls that the chat does not show and that wait for their result. */
      const unseenCalls = new Set<string>();

      const recordEvent = (event: AgentEvent) =>
        AgentEvent.match(event, {
          TextDelta: () => Effect.void,
          Making: () => Effect.void,
          Usage: (value) => recordUsage(value),
          ModelCall: (value) => recordCall(value),
          Filled: ({ parts }) => keepFilled(parts, false),
          Text: (value) => {
            const text = value.text.trim();

            writing = null;
            makingPage = null;

            return text === ""
              ? Effect.void
              : append(
                  Entry.cases.Assistant.make({
                    id: "",
                    at: 0,
                    text,
                    ...(value.note === true && { note: true }),
                  }),
                );
          },
          Thinking: (value) =>
            append(Entry.cases.Thinking.make({ id: "", at: 0, text: value.text })),
          ToolCall: (value) => {
            makingPage = null;

            // Its draft had no text yet: the next text belongs to an entry after this call.
            if (writing?.sent === "") writing = null;

            // The emoji on the message shows it: a step would say it twice. And silence is silent.
            if (isCallOf(REACT_TOOL, value.name) || isCallOf(QUIET_TOOL, value.name)) {
              unseenCalls.add(value.callId);

              return Effect.void;
            }

            return append(
              Entry.cases.ToolCall.make({
                id: "",
                at: 0,
                callId: value.callId,
                name: value.name,
                input: value.input,
                ...(value.parent !== undefined && { parent: value.parent }),
              }),
            );
          },
          ToolResult: (value) =>
            unseenCalls.delete(value.callId)
              ? Effect.void
              : append(
                  Entry.cases.ToolResult.make({
                    id: "",
                    at: 0,
                    callId: value.callId,
                    output: value.output,
                    isError: value.isError,
                  }),
                  value.whole,
                ),
          Background: (value) => setBackground(value.tasks),
          Session: (value) =>
            meta.pipe(
              Effect.flatMap((current) => saveMeta(inSession(current, value.sessionId, value.at))),
            ),
          Context: (value) =>
            Effect.gen(function* () {
              const before = (yield* meta).summary.context;
              const usedTokens = value.usedTokens ?? before?.usedTokens ?? null;

              if (usedTokens === null) return;

              if (before != null && usedTokens < before.usedTokens * COMPACTED_SHARE)
                compacted = true;

              const context = {
                usedTokens,
                windowTokens: value.windowTokens ?? before?.windowTokens ?? null,
              };

              if (
                before?.usedTokens === context.usedTokens &&
                before.windowTokens === context.windowTokens
              )
                return;

              yield* setSummary({ context });
            }),
          Compacted: (value) => {
            compacted = true;

            // `/compact` says so in its own reply; a compaction the agent chose needs a line.
            return value.auto
              ? append(Entry.cases.Notice.make({ id: "", at: 0, text: AUTO_COMPACT_NOTICE }))
              : Effect.void;
          },
          TurnEnded: (value) => (value.error === null ? Effect.void : showEnded(value.error)),
        }).pipe(Effect.asVoid);

      /**
       * What the thread runs on with these sign-ins used up: its own, else the next one of the
       * owner's order that works. Null: none, so it waits.
       */
      const signInWith = (current: Meta, limits: ReadonlyArray<Fallback.Limit>) =>
        Effect.gen(function* () {
          const chosen = chosenOf(current);
          const now = Date.now();

          if (chosen === null || !Fallback.isUsedUp(limits, chosen.credentialId, now))
            return chosen;

          const space = current.context?.space;

          // Turned off, the person starts the work again.
          if (space === undefined || !controlsOf(current).goOn) return null;

          const owner = owners.getByName(space);
          const settings = yield* owner.modelSettings();
          const order = settings.fallbacks ?? [];

          if (order.length === 0) return null;

          const [ids, lists] = yield* Effect.all([owner.credentialIds(), owner.defaultLists()], {
            concurrency: 2,
          });

          const infos = yield* Effect.forEach(
            order.filter((id) => ids.includes(id) && !Fallback.isUsedUp(limits, id, now)),
            (id) => credentials.getByName(id).info(),
            { concurrency: 8 },
          );

          const ready = infos.flatMap((info) =>
            info === null || info.status === "failed" ? [] : [info],
          );

          return Fallback.next(chosen.model, ready, settings, lists);
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: no other sign-in found", cause).pipe(Effect.as(null)),
          ),
        );

      /** Say in the chat which sign-in the thread runs on from now. */
      const tellSignIn = (current: Meta, to: ModelChoice) =>
        Effect.gen(function* () {
          const account = yield* credentials
            .getByName(to.credentialId)
            .info()
            .pipe(Effect.catchCause(() => Effect.succeed(null)));

          const name =
            account === null
              ? "another sign-in"
              : account.provider.endsWith("-key")
                ? `your ${PROVIDER_CLI[account.provider]} API key`
                : PROVIDER_CLI[account.provider];

          const own = to.credentialId === chosenOf(current)?.credentialId;

          yield* noted((own ? Fallback.backText : Fallback.movedText)(to.model, name));
        });

      /** The meta of a thread that runs on `to`, which can be its own choice. */
      const runningOn = (
        current: Meta,
        to: ModelChoice | null,
        limits: ReadonlyArray<Fallback.Limit>,
      ): Meta => ({
        ...onItsOwn(current),
        ...(limits.length === 0 ? undefined : { limits: [...limits] }),
        ...(to === null || to.credentialId === chosenOf(current)?.credentialId
          ? undefined
          : { standIn: to }),
      });

      /** Before a turn: back to the thread's own sign-in after its reset, or on to another one. */
      const settleSignIn = Effect.gen(function* () {
        const before = yield* meta;

        if (before.limits === undefined || before.turn !== null || before.queue.length === 0)
          return;

        const limits = Fallback.standing(before.limits, Date.now());
        const to = yield* signInWith(before, limits);
        const now = yield* meta;

        // Someone chose a model meanwhile, or took the message back.
        if (now.limits === undefined || now.turn !== null) return;

        const next = runningOn(now, to, limits);
        const [was, runs] = [choiceOf(now), choiceOf(next)];

        yield* saveMeta(next);

        if (runs === null || was?.credentialId === runs.credentialId) return;

        live = null;
        yield* setSummary({ model: runs });

        // With none left, it asks its own again, and the answer says what is wrong.
        if (to !== null) yield* tellSignIn(next, to);
      });

      /** End the turn, and put it first in the queue as a new one. False when it was over already. */
      const runAgain = (turn: Turn, change: (current: Meta) => Meta = (current) => current) =>
        Effect.gen(function* () {
          // The kept turn: it knows where its entries start.
          const began = yield* hasBegun((yield* meta).turn ?? turn);
          const now = yield* meta;

          if (now.turn?.requestId !== turn.requestId) return false;

          live = null;

          // In one step: a restart in between must not lose the turn or run it twice.
          yield* saveMeta({
            ...change(now),
            turn: null,
            queue: [...againOf(now.turn, began), ...now.queue],
          });

          return true;
        });

      /** End the turn, and run it again at once with another sign-in. */
      const moveTurn = (turn: Turn, to: ModelChoice, limits: ReadonlyArray<Fallback.Limit>) =>
        Effect.gen(function* () {
          if (!(yield* runAgain(turn, (current) => runningOn(current, to, limits)))) return;

          moved = turn.requestId;
          yield* setSummary({ model: to });
        });

      /** No sign-in is left: say when the first one works again, and go on then. */
      const waitForReset = (error: string, limits: ReadonlyArray<Fallback.Limit>, times: number) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const resetsAt = Fallback.firstReset(limits, Date.now());

          const goesOn =
            resetsAt !== null &&
            current.turn !== null &&
            // A review that ends without a result is started again by its own rules.
            (current.summary.kind !== "reviewer" || isStep(current)) &&
            controlsOf(current).goOn &&
            times <= UsageLimit.GO_ON_LIMIT;

          const fault = Fault.limited(error, resetsAt, goesOn);

          yield* saveMeta({ ...current, limits: [...limits] });
          yield* showFault(fault);

          if (current.turn === null) return;

          limited = { requestId: current.turn.requestId, reason: Fault.textOf(fault) };

          if (!goesOn) return;

          yield* kv.put(GoOn, GO_ON, { requestId: current.turn.requestId, times });
          yield* goOnArm.at(resetsAt);
        });

      const limitsInARow = kv
        .get(GoOn, GO_ON)
        .pipe(Effect.map((kept) => (Option.getOrNull(kept)?.times ?? 0) + 1));

      /** Say that the turn ended with an error. The turn is kept, to run again. */
      const showFault = (fault: FaultShown) =>
        Effect.gen(function* () {
          faulted = (yield* meta).turn?.requestId ?? null;
          yield* append(Fault.notice(fault));
        });

      /** The agent or its model ended the turn with an error. */
      const showEnded = (error: string) =>
        Effect.gen(function* () {
          if (Stalled.isStall(error)) stalled = error;

          if (!UsageLimit.isUsageLimit(error)) return yield* showFault(Fault.ended(error));

          const current = yield* meta;
          const choice = choiceOf(current);

          const windows =
            choice === null
              ? []
              : yield* credentials
                  .getByName(choice.credentialId)
                  .planUsage(true)
                  .pipe(
                    Effect.map((usage) => usage?.windows ?? []),
                    Effect.timeout("15 seconds"),
                    Effect.catchCause(() => Effect.succeed([])),
                  );

          const resetsAt = UsageLimit.resetOf(error, windows, choice?.model ?? "", Date.now());

          if (choice === null) return yield* showFault(Fault.ended(error));

          const times = yield* limitsInARow;

          const limits = Fallback.withLimit(
            current.limits ?? [],
            choice.credentialId,
            resetsAt,
            Date.now(),
          );

          const to =
            current.turn === null ||
            // It compacts the session that it leaves.
            compactCommand(current.turn.text) !== null ||
            times > UsageLimit.GO_ON_LIMIT
              ? null
              : yield* signInWith(current, limits);

          if (current.turn === null || to === null)
            return yield* waitForReset(error, limits, times);

          yield* kv.put(GoOn, GO_ON, { requestId: current.turn.requestId, times });
          yield* tellSignIn(current, to);
          moving = { requestId: current.turn.requestId, to, limits };
        });

      /** Show partial text to the watchers. Nothing is stored. */
      const recordDelta = (text: string, page: string | null = null) =>
        Effect.gen(function* () {
          const before = writing ?? { entryId: String((yield* meta).seq + 1), raw: "", sent: "" };
          const raw = before.raw + text;
          // The finished entry has no space at its ends, so what is sent stays a start of it.
          const next = { ...before, raw, sent: raw.trim() };
          const send = next.sent.slice(before.sent.length);

          writing = next;

          if (send === "" && page === makingPage) return;

          makingPage = page;

          yield* PubSub.publish(
            events,
            ThreadEvent.cases.Delta.make({
              entryId: next.entryId,
              text: send,
              offset: next.sent.length - send.length,
              ...(page === null ? undefined : { making: page }),
            }),
          );
        });

      const record = (event: AgentEvent) => {
        if (AgentEvent.guards.TextDelta(event)) return recordDelta(event.text);

        return AgentEvent.guards.Making(event)
          ? recordDelta("", event.title)
          : Effect.andThen(
              changeRun((draft) => {
                const next = Runs.follow(draft, watched, event);

                watched = next.watched;

                return next.draft;
              }),
              recordEvent(event),
            );
      };

      // A look at a merge queues turns, so the turn code reaches its job through this holder.
      const landArm: LandHooks = { look: () => Effect.void };

      const noted = (text: string) => append(Entry.cases.Notice.make({ id: "", at: 0, text }));

      /** How to open a pull request, and whether the turn that wants it still counts. */
      interface Draft {
        readonly title: string;
        readonly body: string;
        /** The agent wrote `body` for this change. Else it is its last report, a text for want of one. */
        readonly written: boolean;
        /** The agent asks for it by name: work of a closed pull request then gets a new one. */
        readonly again?: boolean;
        readonly still: Effect.Effect<boolean, never, RuntimeContext>;
      }

      /**
       * The pull request of a branch: the one that the thread knows, one that is open for the
       * branch, one that the agent named and that is on the same commit, or a new one.
       */
      const pullFor = (
        repo: Repository,
        change: ThreadChange,
        known: ThreadChange | undefined,
        named: string | null,
        draft: Draft | null,
      ) =>
        Effect.gen(function* () {
          if (known !== undefined && known.url !== null && known.state === "open") return known.url;

          const host = hostOf("system", repo);
          const open = yield* host.find(repo.slug, change.branch);

          if (open !== null) return open.url;

          const other = named === null ? null : host.parse(named);

          if (other !== null && sameRepo(other.slug, repo.slug)) {
            const pull = yield* host.pull(other.slug, other.number);

            if (pull.head === change.head && pull.state !== "closed") return pull.url;
          }

          if (draft === null || !(yield* draft.still)) return null;

          const made = yield* host.openPull(repo.slug, {
            title: draft.title,
            body: draft.body,
            branch: change.branch,
            base: change.base,
          });

          return made.url;
        });

      interface Shipped {
        /** Null: there is no change to this repository to show yet. */
        readonly change: ThreadChange | null;
        /** What did not work, in words. */
        readonly problem: string | null;
      }

      /**
       * The workflow files that a commit in the workspace changes, proved by the hash of the commit.
       * Null: they cannot be read.
       */
      const changedWorkflows = (
        place: WorkTree.Place,
        { base, branch }: ThreadChange,
        head: string,
      ) =>
        Effect.gen(function* () {
          const { slug: repository } = place.repo;
          const host = hostOf("system", place.repo);

          const hashesOf = (path: string) =>
            host
              .folder(repository, path, WorkTree.WORKFLOWS)
              .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.path, row.hash]))));

          const [trees, main, own] = yield* Effect.all(
            [
              shIn(WorkTree.workflowTrees(place, branch, head)),
              hashesOf(base),
              // Empty when the branch is not on the host yet.
              hashesOf(branch),
            ],
            { concurrency: 3 },
          );

          const files = yield* WorkflowPush.filesAt(head, trees.output);

          if (files === null) return null;

          const paths = WorkflowPush.changedFrom(own.size === 0 ? [main] : [main, own], files);

          const hashes = paths.flatMap((path) => files.get(path) ?? []);

          const read =
            hashes.length === 0
              ? []
              : yield* shIn(WorkTree.blobs(place, branch, hashes, WorkflowPush.TEXT_LIMIT)).pipe(
                  Effect.flatMap(({ output }) => WorkflowPush.textsOf(hashes, output)),
                );

          if (read === null) return null;

          return yield* Effect.forEach(
            paths,
            (path) =>
              Effect.gen(function* () {
                const ref = own.has(path) ? branch : main.has(path) ? base : null;
                const before = ref === null ? null : yield* host.text(repository, ref, path);
                const hash = files.get(path);
                const after = hash === undefined ? null : (read[hashes.indexOf(hash)] ?? null);

                return { path, before, after };
              }),
            { concurrency: 4 },
          );
        });

      /** What auto mode thinks of the workflow files that this commit changes. Never fails. */
      const judgeWorkflows = (place: WorkTree.Place, change: ThreadChange, head: string) =>
        Effect.gen(function* () {
          const files = yield* changedWorkflows(place, change, head);

          if (files === null) return UNREAD_WORKFLOWS;

          // Only newer work of the default branch, which may run already.
          if (files.length === 0) return { opinion: { kind: "run" }, paths: [] } as const;

          const { grants } = yield* meta;

          const opinion = yield* WorkflowPush.judge(
            yield* checkModel,
            yield* evidenceFor({ allowed: [], denied: grants?.denied ?? [] }),
            place.repo.slug,
            files,
          );

          return { opinion, paths: files.map(({ path }) => path) };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("The changed workflow files could not be checked", cause).pipe(
              Effect.as(UNREAD_WORKFLOWS),
            ),
          ),
        );

      /** Whether auto mode may decide on a push of workflow files, or only the owner. */
      const mayJudgeWorkflows = meta.pipe(
        Effect.map((current) => {
          const rule = ruleFor(controlsOf(current), WORKFLOW_PUSH);

          return (
            rule !== "ask" &&
            rule !== "deny" &&
            !(current.grants?.denied ?? []).some(({ tool }) => tool === WORKFLOW_PUSH)
          );
        }),
      );

      /**
       * Push the branch. GitHub refuses changed workflow files, because a workflow runs with the
       * repository's secrets as soon as it is pushed. Then auto mode reads the change. When it sees a
       * risk or is not sure, the owner is asked, once for each commit. With a yes of either one,
       * exactly that commit goes out.
       */
      const pushWork = (place: WorkTree.Place, branch: string) =>
        Effect.gen(function* () {
          const push = (workflows: NonNullable<GitCaller["step"]>["workflows"]) =>
            asStep((env) => shIn(WorkTree.push(place, branch), env), workflows).pipe(
              Effect.map((out) => WorkTree.workOf(place.repo, branch, out.output)),
            );

          const work = yield* push(null);
          const file = WorkTree.refusedWorkflow(work?.problem ?? null);
          const head = work?.change.head;

          if (work === null || file === null || head === undefined) return work;

          const repository = place.repo.slug;
          const askedKey = `workflow-asked:${repository.toLowerCase()}`;
          const asked = Option.getOrNull(yield* kv.get(Schema.String, askedKey));

          const about = { repository, branch, commit: head, file };
          const input = JSON.stringify(about);

          // The owner has the question about this commit, or answered it: that answer counts.
          const judged =
            asked === head ||
            (yield* approvals.hasYes(WORKFLOW_PUSH, input)) ||
            !(yield* mayJudgeWorkflows)
              ? null
              : yield* judgeWorkflows(place, work.change, head);

          const opinion = judged?.opinion ?? null;

          if (judged !== null && opinion?.kind === "run") {
            const pushed = yield* push({ repository, head });

            if (pushed?.problem === null) {
              const older = yield* approvals.open;

              yield* approvals.close(
                older.flatMap((item) =>
                  item.tool === WORKFLOW_PUSH && ApprovalCards.isPushTo(repository, item.input)
                    ? [
                        {
                          id: item.approvalId,
                          done: false,
                          how: "A newer commit needs no question.",
                          tell: null,
                        },
                      ]
                    : [],
                ),
              );

              if (judged.paths.length > 0)
                yield* noted(
                  `The change to ${judged.paths.join(", ")} was pushed without a question: auto mode read it and saw no risk.`,
                );
            }

            return pushed;
          }

          const verdict = yield* approvals.approve(
            WORKFLOW_PUSH,
            input,
            asked !== head,
            opinion !== null && "reason" in opinion
              ? ApprovalCards.workflowPushCard(about, opinion.reason)
              : undefined,
          );

          // A push that fails after a yes may ask again.
          yield* kv.put(Schema.String, askedKey, verdict.ok ? "" : head);

          if (verdict.ok) return yield* push({ repository, head });

          return {
            ...work,
            problem: `it changes ${file}. A workflow can use the repository's secrets, so the owner must approve this push first. ${verdict.message}`,
          };
        });

      /** Keep what happened to a pull request on its host for the agent's next turn. */
      const keepPullNews = (text: string) =>
        Effect.gen(function* () {
          const current = yield* meta;

          yield* saveMeta({
            ...current,
            pullNews: [...(current.pullNews ?? []), text].slice(-PULL_NEWS_LIMIT),
          });
        });

      /** A change that the thread has as open, as its host has it now. */
      const asOnHost = (repo: Repository, known: ThreadChange | undefined) =>
        Effect.gen(function* () {
          if (known === undefined || known.state !== "open") return known;

          const found = pullAt([hostOf("system", repo)], known.url);

          if (found === null) return known;

          const pull = yield* found.host.pull(found.slug, found.number);
          const news = PullNews.newsOf(known, pull, found.host.noun);

          if (news === null) return known;

          yield* noted(news.text);
          yield* keepPullNews(news.text);
          // Newer work can replace it in a moment: then the thread keeps it as it ended.
          yield* editChange(repo.slug, { state: news.state });

          return { ...known, state: news.state };
        }).pipe(Effect.catchTag("HostRefused", () => Effect.succeed(known)));

      /** Keep the diff of a stored repository's change, with what the page of the change shows. */
      const keepDiff = (
        repository: string,
        { commits, patch }: WorkTree.Work,
        description: string | undefined,
      ) =>
        kv.put(StoredDiff, diffKey(repository), {
          patch: patch.slice(0, WorkTree.DIFF_LIMIT),
          truncated: patch.length > WorkTree.DIFF_LIMIT,
          commits,
          ...(description === undefined ? undefined : { description }),
        });

      /** Commit, push and propose the work in one repository. */
      const shipOne = (
        current: Meta,
        branch: string,
        place: WorkTree.Place,
        named: string | null,
        draft: Draft | null,
      ) =>
        Effect.gen(function* () {
          const { repo } = place;

          const last = changesOf(current.summary).find((item) =>
            sameRepo(item.repository, repo.slug),
          );

          const kept = yield* shIn(WorkTree.commit(place, branch, current.summary.title));
          const why = WorkTree.notCommitted(kept.output);

          // What the agent committed itself goes on all the same.
          const problem =
            why === null
              ? null
              : `The newest work in ${repo.slug} is not in its change, because the commit failed: ${why}`;

          const unchanged: Shipped = { change: last ?? null, problem };

          if (!/^work$/m.test(kept.output)) return unchanged;

          // The owner reads, and the checks test, the work on top of the newest base.
          yield* followBase(current, place);

          const work = yield* pushWork(place, branch);

          if (work === null) return unchanged;

          if (work.problem !== null)
            return { ...unchanged, problem: `The push to ${repo.slug} failed: ${work.problem}` };

          const { change } = work;

          const known = isStored(repo) ? last : yield* asOnHost(repo, last);
          const before: Shipped = { change: known ?? null, problem };
          const again = known?.state === "closed" && draft?.again === true;

          // A branch keeps its commits after a merge or a close: they are no new change.
          if (!again && PullNews.isOldWork(known, change)) return before;

          if (isStored(repo)) {
            if (last !== undefined && last.state !== "open" && changeKey(last) !== "")
              yield* kv.put(
                StoredDiff,
                endedDiffKey(repo.slug, changeKey(last)),
                yield* storedDiffOf(repo.slug),
              );

            // A later answer with no text of its own, such as "It merges now", leaves the one there is.
            const keptDescription =
              last?.state === "open" ? (yield* storedDiffOf(repo.slug)).description : undefined;

            yield* keepDiff(
              repo.slug,
              work,
              draft?.written === true ? draft.body : (keptDescription ?? draft?.body),
            );

            return { change, problem };
          }

          return yield* pullFor(repo, change, known, named, draft).pipe(
            Effect.map((url): Shipped => ({
              change: url !== null ? { ...change, url } : known?.state === "closed" ? known : null,
              problem,
            })),
            Effect.catchTag("HostRefused", (refused) =>
              Effect.succeed({
                ...before,
                problem: `The change to ${repo.slug} is pushed, but not open for review: ${refused.message}`,
              }),
            ),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`thread: ${place.repo.slug} not shipped`, cause).pipe(
              Effect.as({
                change:
                  changesOf(current.summary).find((item) =>
                    sameRepo(item.repository, place.repo.slug),
                  ) ?? null,
                problem: `The work in ${place.repo.slug} could not be pushed.`,
              }),
            ),
          ),
        );

      /**
       * Commit and push the work in progress, in every repository that has some: git is the
       * durable store. With a draft, each change that is not open yet gets its pull request.
       * `named`: a pull request that the agent spoke of.
       */
      const ship = (current: Meta, named: string | null, draft: Draft | null) =>
        Effect.gen(function* () {
          const { branch } = current.summary;
          const places = branch === null ? [] : placesIn(current);

          const shipped = yield* Effect.forEach(places, (place) =>
            shipOne(current, branch ?? "", place, named, draft),
          );

          // A repository that left the project keeps its change.
          const gone = changesOf(current.summary).filter(
            (change) => !places.some((place) => sameRepo(place.repo.slug, change.repository)),
          );

          return {
            changes: [
              ...shipped.flatMap(({ change }) => (change === null ? [] : [change])),
              ...gone,
            ],
            problems: shipped.flatMap(({ problem }) => (problem === null ? [] : [problem])),
          };
        });

      /** Resolve from the end of the ledger, even for messages queued across a restart. */
      const memorySources = (turn: Turn) =>
        Effect.map(ledger, (sql) =>
          [turn, ...(turn.joined ?? [])].flatMap((item) => {
            if (sourceOf(item) !== "person") return [];

            const [row] = sql
              .exec(
                "SELECT seq FROM events WHERE kind = 'User' AND json_extract(data, '$.requestId') = ? ORDER BY id DESC LIMIT 1",
                item.requestId,
              )
              .toArray();

            return row === undefined ? [] : [Number(row["seq"])];
          }),
        );

      /** Hand a finished turn in which a person wrote to the project, whose memory learns from it. */
      const learnTurn = (current: Meta, turn: Turn, answer: string) => {
        const person = [turn, ...(turn.joined ?? [])]
          .flatMap((item) => (sourceOf(item) === "person" ? [item.text] : []))
          .join("\n\n");

        return person.trim() === ""
          ? Effect.void
          : Effect.flatMap(memorySources(turn), (messages) =>
              upcall(
                current.summary.projectId,
                UpcallBody.cases.Turn.make({
                  threadId: current.summary.id,
                  person,
                  assistant: answer.trim(),
                  messages,
                }),
              ),
            );
      };

      /**
       * False once the owner stopped, rewound or resolved the thread under this turn. Storage
       * calls let no other request in, but a call to another object or the container does. So
       * after each such call the turn asks this, and reads `meta` again, before it writes.
       */
      const stands = (turn: Turn) =>
        meta.pipe(Effect.map((now) => now.turn?.requestId === turn.requestId));

      /** Take the turn away, and leave `queue`. The turn code sees it at its next `stands`. */
      const dropTurn = (
        queueOf: (current: Meta) => ReadonlyArray<Queued>,
        /** Runs before the first call to another object. */
        at: Effect.Effect<unknown, never, RuntimeContext> = Effect.void,
      ) =>
        Effect.gen(function* () {
          const { failedTurn: _failed, held: _held, ...current } = yield* meta;

          drops++;

          if (current.turn !== null) dropped = current.turn.requestId;

          yield* saveMeta({ ...current, turn: null, queue: queueOf(current) });
          yield* at;
          // The stop ends what runs in the background too, and the person knows.
          yield* kv.remove(LEFT);
          yield* setBackground([]);
          yield* drive.cancel("turn").pipe(Effect.ignore);
        });

      /**
       * Ends processes of the agent. The end of a turn shows before its last process is gone, and
       * the stop would end those of the next turn too, so that one starts after this.
       */
      const whileStopping = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.suspend(() => {
          stopping++;

          return calm.close.pipe(
            Effect.andThen(effect),
            Effect.ensuring(
              Effect.suspend(() => {
                stopping--;

                return stopping === 0 ? calm.open : Effect.void;
              }),
            ),
          );
        });

      /** What the agent wrote of an answer it did not finish stays in the transcript. */
      const keepWriting = Effect.suspend(() =>
        writing === null || writing.sent.trim() === ""
          ? Effect.void
          : append(Entry.cases.Assistant.make({ id: "", at: 0, text: writing.sent })).pipe(
              Effect.asVoid,
            ),
      );

      /** What to tell the running agent when the permission to merge changed in its turn. */
      const mergesUpdate = (current: Meta) => {
        const before = current.turn?.merges;
        const now = mergesOf(current);

        return before === undefined || now === before || now === ""
          ? ""
          : Prompt.changes(
              [{ key: MERGES_SECTION, text: before }],
              [{ key: MERGES_SECTION, text: now }],
            );
      };

      /** Put a message that waited in the transcript: the agent has it now. */
      const showWaited = (item: Queued) =>
        append(
          Entry.cases.User.make({
            id: "",
            at: 0,
            text: item.text,
            attachments: [...(item.attachments ?? [])],
            requestId: item.requestId,
            ...Runs.authored(item.author),
            ...passedOn(item.forwarded),
            ...Replies.kept(item.replyTo),
            ...Sent.kept(item.comments),
            ...relayedFrom(sourceOf(item), item.forwarded),
          }),
        ).pipe(Effect.andThen(setSummary({})), Effect.asVoid);

      /**
       * Give the running agent the first message that waits for it, where its provider can take one
       * between two steps. When it cannot, the message stays and is the next turn. Other news
       * of Farstep that came before it does not hold it up. `now`: only this one, and at once.
       */
      const joinWaiting = (
        session: Pick<AgentSession, "join">,
        turn: Turn,
        now: string | null = null,
      ) =>
        Effect.gen(function* () {
          const waits = yield* meta;

          // A project message owns its prompt and route ids. Never join it to another event.
          if (isProjectChat(waits)) return;

          const next = waits.queue.find(
            (item) => mayJoin(item) && (now === null || item.requestId === now),
          );

          if (session.join === undefined || next === undefined) return;

          // A command is a turn of its own.
          if (next.text.startsWith("/") || shellIn(waits, next) !== null) return;

          const taken = yield* session.join({
            text: `${mergesUpdate(waits)}${clockAt(waits, Date.now())}${spoken(next)}`,
            requestId: next.requestId,
            attachments: next.attachments ?? [],
            patience: now === null ? COMMAND_PATIENCE : 0,
          });

          if (!taken) return;

          if (watched !== null) watched = Repeats.newInput(watched);

          // A report from before this message says nothing about it.
          yield* kv.remove(REPORTED);

          const after = yield* meta;

          // The turn was stopped meanwhile: the message stays, for a turn of its own.
          if (after.turn?.requestId !== turn.requestId) return;

          yield* saveMeta({
            ...after,
            queue: after.queue.filter((item) => item.requestId !== next.requestId),
            turn: {
              ...after.turn,
              merges: mergesOf(waits),
              joined: [...(after.turn.joined ?? []), next],
            },
          });

          if (next.waiting === true) yield* showWaited(next);
        }).pipe(Semaphore.withPermit(offering));

      /** Asks a worker for its report when its context is full, once in a turn. */
      const tellFull = (session: AgentSession, turn: Turn) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const { summary } = current;

          if (
            session.join === undefined ||
            summary.kind !== "worker" ||
            !Handover.isFull(summary.context, choiceOf(current)?.model ?? "") ||
            (yield* state.storage.get<string>(FULL_TOLD).pipe(Effect.orDie)) === turn.requestId
          )
            return;

          const taken = yield* session.join({
            text: Handover.ASK,
            requestId: `full:${turn.requestId}`,
            attachments: [],
          });

          if (!taken) return;

          yield* kv.remove(REPORTED);
          yield* state.storage.put(FULL_TOLD, turn.requestId).pipe(Effect.orDie);
        }).pipe(Semaphore.withPermit(offering));

      /** Tells a worker in the middle of its work that the permission to merge changed. */
      const tellMerges = (session: AgentSession, turn: Turn) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const update = mergesUpdate(current);

          if (
            session.join === undefined ||
            update === "" ||
            current.summary.kind !== "worker" ||
            current.turn?.requestId !== turn.requestId ||
            // It is at its end: the next turn starts with the news.
            (yield* reportedIn(turn)) !== null
          )
            return;

          const taken = yield* session.join({
            text: `${update}Farstep wrote this, not the owner. Go on with your work, and write nothing about it now.`,
            requestId: `merges:${turn.requestId}:${Date.now()}`,
            attachments: [],
          });

          const after = yield* meta;

          if (!taken || after.turn?.requestId !== turn.requestId) return;

          yield* saveMeta({ ...after, turn: { ...after.turn, merges: mergesOf(current) } });
        }).pipe(Semaphore.withPermit(offering));

      const relatedMemory = (goal: string) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;

          return (
            (yield* upcallAsk(
              summary.projectId,
              UpcallBody.cases.Related.make({ goal, threadId: summary.id }),
            )) ?? ""
          );
        });

      /** This worker answers `next` in a new session. */
      const handOver = (next: Queued) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const said = yield* saidBeside(current, next);
          const memory = yield* relatedMemory(Handover.goalOf(said));
          const now = yield* meta;

          // The owner rewound the thread meanwhile: what was read is not its conversation any more.
          if (now.generation !== current.generation) return;

          const { context: _full, ...summary } = now.summary;

          yield* saveMeta({
            ...withoutSession(now),
            summary,
            generation: (now.generation ?? 0) + 1,
            carry: `${Handover.carryOf(said)}${memory}`,
          });
          yield* noted(Handover.NOTICE);
        });

      /** The project chat is done with a message. */
      const tellRouted = (current: Meta, turn: Turn) =>
        upcall(
          current.summary.projectId,
          UpcallBody.cases.Routed.make({
            threadId: current.summary.id,
            requestId: turn.requestId,
          }),
        );

      /** What the agent reported in this turn with `work_report`, or null. */
      const reportedIn = (turn: Turn) =>
        kv
          .get(Report.Kept, REPORTED)
          .pipe(
            Effect.map((kept) =>
              Option.isSome(kept) && kept.value.requestId === turn.requestId
                ? kept.value.report
                : null,
            ),
          );

      /** The questions from the project chat that this turn answered. */
      const answeredIn = (turn: Turn) =>
        kv
          .get(Answered, ANSWERED)
          .pipe(
            Effect.map((kept) =>
              Option.isSome(kept) && kept.value.requestId === turn.requestId
                ? kept.value.questions
                : [],
            ),
          );

      /** The end of another thread or of checks starts this thread's next turn. */
      const waitsForOthers = Effect.gen(function* () {
        return (yield* selfWake.awaited).length > 0 || (yield* selfWake.watching);
      });

      /** The end of a command that the agent left in the background starts its next turn. */
      const waitsForCommand = (turn: Turn) =>
        Effect.gen(function* () {
          if (!(yield* box.running)) return false;

          const { waits } = yield* Box.use(box).pipe(Effect.timeout("15 seconds"));

          const left = BackgroundWork.leftAfter({
            requestId: turn.requestId,
            before: Option.getOrNull(yield* kv.get(BackgroundWork.Left, LEFT)),
            waits,
            outcome: null,
          });

          return left !== null && BackgroundWork.mayTell(left);
        }).pipe(Effect.catchCause(() => Effect.succeed(false)));

      /** Nothing starts the next turn any more, so the thread must not look busy for ever. */
      const endWait = (next: "Idle" | "WaitingOnYou", reason: string | null = null) =>
        Effect.gen(function* () {
          const { queue, summary, turn } = yield* meta;

          if (summary.state !== "Working" || turn !== null || queue.length > 0) return;

          if (yield* waitsForOthers) return;

          if (Option.isSome(yield* kv.get(BackgroundWork.Left, LEFT))) return;

          yield* setState(next, reason);
        });

      /** The files that the agent showed after this entry, from the newest part of the thread. */
      const sharedAfter = (after: number) =>
        Effect.gen(function* () {
          const { seq } = yield* meta;

          return Report.sharedIn(yield* entriesAfter(Math.max(after, seq - READ_PAGE), READ_PAGE));
        });

      /** After a worker turn: push, build the typed report, set state from it. */
      const finishWorkerTurn = (session: AgentSession, turn: Turn) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const said = yield* session.answer.pipe(Effect.catch(() => Effect.succeed("")));
          const submitted = yield* reportedIn(turn);

          const answer =
            said.trim() === "" ? (submitted === null ? "" : Report.wordsOf(submitted)) : said;

          const extracted = Report.reportOf(submitted, answer);

          const { changes, problems } = yield* ship(
            current,
            extracted.prUrl,
            extracted.outcome === "done"
              ? {
                  title: submitted?.title?.trim().slice(0, 200) || current.summary.title,
                  body: (submitted?.body?.trim() || extracted.summary).slice(0, 60_000),
                  written: (submitted?.body?.trim() ?? "") !== "",
                  still: stands(turn),
                }
              : null,
          );

          const pulls = changes.filter((change) => change.url !== null);

          yield* keepTurnDiffs(current);

          if (!(yield* stands(turn))) {
            // The pull requests are open all the same: the thread keeps their links.
            if (pulls.length > 0) yield* setChanges(changes);

            return;
          }

          const report: WorkerReport = {
            ...extracted,
            branch: current.summary.branch,
            prUrl: mainChangeOf(pulls)?.url ?? extracted.prUrl,
            ...Report.filesOf({
              last: current.summary.report,
              picture: submitted?.picture
                ? Report.pictureAt(yield* sharedAfter(0), submitted.picture)
                : undefined,
              reply: submitted?.reply,
              shared: yield* sharedAfter(turn.startSeq ?? 0),
              source: turn.source,
              summary: extracted.summary,
            }),
          };

          yield* Effect.forEach(problems, noted, { discard: true });

          const { queue, summary } = yield* meta;

          yield* setChanges(changes, {
            report,
            since: Report.unreadWords(summary, queue),
            unread: Date.now(),
          });

          if (!(yield* stands(turn))) return;

          // The agent went on without these calls, and said so with its own report.
          if (submitted?.outcome === "done") yield* approvals.withdraw(() => true);

          yield* setState(
            stateOfReport(report, changes),
            limited?.requestId === turn.requestId ? limited.reason : Report.waitingReasonOf(report),
          );

          if (!(yield* stands(turn))) return;

          yield* learnTurn(current, turn, answer);
        });

      /** After an orchestrator turn. Its tool calls started and continued threads already. */
      const finishOrchestratorTurn = (session: AgentSession, turn: Turn) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const answer = yield* session.answer.pipe(Effect.catch(() => Effect.succeed("")));

          if (!(yield* stands(turn))) return;

          // The project chat repeats what its threads report, and those have the mark themselves.
          if (!isProjectChat(current) && answer.trim() !== "")
            yield* setSummary({ unread: Date.now() });

          // The answer is out: the chat is idle before anything learns from the turn.
          yield* setState("Idle");

          yield* tellRouted(current, turn);
          yield* learnTurn(current, turn, answer);
        });

      /** Keep the files as a turn finds them, so the owner can come back to them. */
      const markFiles = (current: Meta, seq: number) =>
        Effect.gen(function* () {
          const { branch, kind } = current.summary;

          if (kind !== "worker" || branch === null) return;

          const marks: Record<string, string> = {};
          const up = yield* box.running;

          for (const place of placesIn(current)) {
            const change = changesOf(current.summary).find((item) =>
              sameRepo(item.repository, place.repo.slug),
            );

            // With no workspace up, the files are those of the last push.
            const mark = up
              ? WorkTree.markOf((yield* shIn(WorkTree.mark(place, branch))).output)
              : (change?.head ?? WorkTree.NO_WORK);

            if (mark !== null) marks[place.repo.slug] = mark;
          }

          yield* kv.put(Marks, marksKey(seq), marks);
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("thread: files not marked", cause)),
          Semaphore.withPermit(filesLock),
        );

      /**
       * The files from before the owner message `from`. Null when they are not known, as for a
       * message that joined a turn in the middle of its work.
       */
      const marksBefore = (from: number) =>
        Effect.gen(function* () {
          const [found] = yield* kv.list(Marks, MARKS, { start: marksKey(from), limit: 1 });

          if (found === undefined) return null;

          const [key, marks] = found;
          const between = yield* entriesBetween(from, Number(key.slice(MARKS.length)));

          return SessionPoints.worked(between) ? null : marks;
        });

      /** The marks of the agent's last turn that started. A command with `!` is not one. */
      const lastMarks = Effect.gen(function* () {
        for (const [key, marks] of yield* kv.list(Marks, MARKS, { reverse: true, limit: 50 })) {
          const command = yield* state.storage
            .get<boolean>(shellMarkKey(Number(key.slice(MARKS.length))))
            .pipe(Effect.orDie);

          if (command !== true) return marks;
        }

        return null;
      });

      /** Keep what the turn changed: the workspace stops when nobody uses it. */
      const keepTurnDiffs = (current: Meta) =>
        Effect.gen(function* () {
          const { branch } = current.summary;
          const marks = yield* lastMarks;

          if (branch === null || marks === null) return;

          for (const place of placesIn(current)) {
            const mark = marks[place.repo.slug];

            if (mark !== undefined && (yield* box.running))
              yield* kv.put(
                StoredDiff,
                turnDiffKey(place.repo.slug),
                yield* readTurnDiff(place, branch, mark),
              );
          }
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("thread: turn diff not kept", cause)),
        );

      /** Bring a worker's files back to `marks` and push them. True when they are back. */
      const bringBack = (marks: typeof Marks.Type) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const { branch } = current.summary;
          const choice = choiceOf(current);

          const info =
            choice === null ? null : yield* credentials.getByName(choice.credentialId).info();

          if (branch === null || info === null) return false;

          yield* ensureContainer(info.provider);

          let failed = false;

          for (const place of placesIn(current)) {
            const mark = marks[place.repo.slug];

            const merged = changesOf(current.summary).some(
              (change) => sameRepo(change.repository, place.repo.slug) && change.state === "merged",
            );

            // Merged work is in the default branch now: a rewind does not take it out there.
            if (mark === undefined || merged) continue;

            const out = yield* asStep((env) => shIn(WorkTree.goBack(place, branch, mark), env));

            if (WorkTree.wentBack(out.output) === "failed") failed = true;
          }

          const { changes } = yield* ship(current, null, null);

          yield* setChanges(changes);

          return !failed;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: files did not go back", cause).pipe(Effect.as(false)),
          ),
          Semaphore.withPermit(filesLock),
        );

      /** The state that a turn found, for one that did no work. */
      const settleBack = (report: WorkerReport | null, changes: ReadonlyArray<ThreadChange>) =>
        report === null
          ? setState("Idle")
          : setState(stateOfReport(report, changes), Report.waitingReasonOf(report));

      /** Run a person's command in the workspace. The agent reads the output with the next message. */
      const runShell = (turn: Turn, command: string) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const choice = choiceOf(current);

          const info =
            choice === null ? null : yield* credentials.getByName(choice.credentialId).info();

          // It can have done its work before the crash, so it does not run twice.
          if (turn.attempt > 0) {
            yield* append(
              Entry.cases.Notice.make({
                id: "",
                at: 0,
                text: "The connection to the workspace broke while the command ran. It may have finished. Run it again if you need the output.",
              }),
            );

            yield* settleBack(current.summary.report, changesOf(current.summary));

            return;
          }

          active = { stop: shIn(ShellCommand.STOP).pipe(Effect.ignore) };

          yield* ensureContainer(info?.provider ?? "openrouter-key");

          if (!(yield* stands(turn))) return;

          yield* state.storage.put(shellMarkKey(current.seq), true).pipe(Effect.orDie);
          yield* markFiles(current, current.seq);

          const now = yield* meta;

          if (now.turn?.requestId !== turn.requestId) return;

          yield* saveMeta({ ...now, turn: { ...now.turn, attempt: 1 } });

          const { exitCode, output } = yield* shIn(
            ShellCommand.run(command),
            undefined,
            SHELL_LIMIT,
          );

          // A stopped command says so with the stop.
          if (!(yield* stands(turn))) return;

          const ran = { command, exitCode, output };

          yield* append(
            Entry.cases.Assistant.make({
              id: "",
              at: 0,
              text: ShellCommand.shown(ran),
              shell: true,
            }),
          );

          const after = yield* meta;

          yield* saveMeta({
            ...after,
            ran: [...(after.ran ?? []), ShellCommand.told(ran)].slice(-RAN_LIMIT),
          });
          yield* settleBack(after.summary.report, changesOf(after.summary));
        });

      /** Run the current turn to its end, or resume it after a crash. */
      const runTurn = (turn: Turn) =>
        Effect.gen(function* () {
          if (turn.refused === true) {
            yield* runAgain(turn);

            return;
          }

          const current = yield* meta;
          const shell = shellIn(current, turn);

          if (shell !== null) return yield* runShell(turn, shell);

          if (isProjectChat(current) && compactCommand(turn.text) !== null) {
            yield* append(Entry.cases.Assistant.make({ id: "", at: 0, text: NOTHING_TO_COMPACT }));

            return yield* settleBack(current.summary.report, changesOf(current.summary));
          }

          const fresh = startsFresh(current, turn);
          const ahead = fresh ? yield* aheadOf(turn) : "";

          // Read before the session, which starts the workspace again. A turn also comes again
          // after an error or a deploy, with the workspace still up.
          const boxStopped =
            turn.running === true && !(yield* box.running.pipe(Effect.orElseSucceed(() => true)));

          // The next start of the workspace forgets both.
          const stop = boxStopped ? Option.getOrNull(yield* kv.get(Restart.Stop, STOP_KEY)) : null;
          const savedBefore = boxStopped ? yield* savedSnapshot : null;

          if (boxStopped) startedFrom = undefined;

          const { session, provider, promptKey } = yield* sessionFor(current);

          active = session;

          const compacting = compactCommand(turn.text) !== null;
          // The agent does this work already, so it gets no message with the news.
          const follow = BackgroundWork.isWork(turn.requestId);

          // A command must open the message, so its turn leaves the news for the next one.
          const keeps = keepsPrompt(provider) && !isProjectChat(current);
          const tells = keeps && !turn.text.startsWith("/") && !follow;
          const promptOfTurn = promptNow(current, provider, choiceOf(current)?.model ?? "unknown");
          const heard = tells ? (yield* toldAt(promptKey))?.now : undefined;

          const update = turn.update ?? (tells ? Prompt.changes(heard ?? [], promptOfTurn) : "");

          const grantedAt = turn.grantedAt ?? Date.now();
          const allows = turn.merges ?? mergesOf(current);

          const clock =
            turn.text.startsWith("/") || follow || current.summary.kind === "reviewer"
              ? ""
              : clockAt(current, grantedAt);

          const message = `${clock}${spoken(turn)}`;
          const prefix = turn.prefix ?? "";

          const text = fresh
            ? Turns.inputOf(ahead, prefix, message, provider === "antigravity-subscription")
            : `${update}${prefix}${message}`;

          if (text === null) {
            yield* noted("This message is too long for the agent. Send it in parts or as a file.");

            return yield* settleBack(current.summary.report, changesOf(current.summary));
          }

          const input = {
            // A command goes alone: the CLI only reads it at the start of the prompt.
            text: compacting ? turn.text : text,
            requestId: turn.requestId,
            attachments: turn.attachments ?? [],
            newContext: fresh,
            follow,
          };

          // Check the credential before any work, so a failure lands in WaitingOnYou.
          const choice = choiceOf(current);

          if (choice !== null) {
            // Opening the session can have asked just now.
            if (
              knownNow(current, choice.credentialId) === null &&
              !(yield* mayUse(current, choice.credentialId))
            )
              return yield* new CredentialRejected({
                reason: ACCOUNT_GONE,
              });

            const grant = yield* grantOf(choice.credentialId).pipe(
              // The provider did not answer: the turn tries again, and the sign-in stands.
              Effect.mapError((error) =>
                error.retryable ? error : new CredentialRejected({ reason: error.message }),
              ),
            );

            granted = { credentialId: choice.credentialId, at: Date.now(), grant };
          }

          const now = yield* meta;

          if (now.turn?.requestId !== turn.requestId) return;

          const startSeq = turn.startSeq ?? current.seq;

          yield* saveMeta({
            ...now,
            turn: {
              ...turn,
              attempt: turn.attempt + 1,
              startSeq,
              update,
              grantedAt,
              merges: allows,
            },
          });

          // A chat that runs in this object alone has no workspace that can stop under it.
          const inBox = !inThread(provider) || current.summary.kind !== "orchestrator";

          const setRunning = (running: boolean) =>
            Effect.gen(function* () {
              const saved = yield* meta;

              if (inBox && saved.turn?.requestId === turn.requestId)
                yield* saveMeta({ ...saved, turn: { ...saved.turn, running } });
            });

          if (turn.attempt === 0) {
            yield* points.put(startSeq, pointOf(now));

            // The report belongs to the turn before it, and so do the changes that the owner sees.
            if (Report.askAfter(turn.requestId) !== null) yield* markFiles(current, startSeq);

            yield* session.send(input);
            yield* setRunning(true);
          } else {
            if (boxStopped) {
              // Our own agent starts it only with its next command.
              const from = startedFrom === undefined ? savedBefore : startedFrom;

              yield* append(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text: Restart.notice(stop, from?.at ?? null, Date.now()),
                }),
              );
              yield* setRunning(false);
            }

            yield* changeRun((draft) => {
              const next = Runs.resumed(draft, watched);

              watched = next.watched;

              return next.draft;
            });
            yield* session.resume(input);
            yield* setRunning(true);

            for (const item of turn.joined ?? [])
              yield* (
                session.join?.({
                  ...item,
                  text: `${clockAt(current, Date.now())}${spoken(item)}`,
                  attachments: item.attachments ?? [],
                }) ?? Effect.void
              );
          }

          // A stop that came while the agent started found nothing to end.
          if (!(yield* stands(turn))) return yield* session.stop;

          // Whether this delivery saw text from the model, or the turn's end with an error.
          let said = false;
          let failed = false;
          // The messages that it took and did not read.
          let unread: ReadonlyArray<string> = [];
          // Whether it used a tool other than `react`.
          let worked = false;
          // Whether it chose to say nothing.
          let quiet = false;

          compacted = compacting;

          /** The tool calls with no result yet. */
          const open = new Map<string, { readonly call: AgentEvent; readonly at: number }>();

          // A command that runs for a while is the step that people wait for. A short one is no news.
          const showSteps = Effect.gen(function* () {
            let task: ThreadNow | null = null;

            while (true) {
              yield* Effect.sleep(STEP_EVERY);

              const long = [...open].flatMap(([, { at, call }]) => {
                if (Date.now() - at < Pace.SHOWN_AFTER_MS || !AgentEvent.guards.ToolCall(call))
                  return [];

                const about = call.parent === undefined ? Pace.callOf(call.name, call.input) : null;

                return about === null ? [] : [{ at, ...about }];
              })[0];

              const before = (yield* meta).summary.now ?? null;

              if (before?.kind === "task") task = before;

              // An entry that is written at the same moment can undo this, so each look compares.
              if (long === undefined) {
                if (before?.kind === "command")
                  yield* setNow(task?.title === (yield* meta).summary.doing ? task : null);
              } else {
                const usualMs = long.key === null ? null : Pace.usual(yield* paces, long.key);

                yield* setNow({
                  kind: "command",
                  title: long.title,
                  startedAt: long.at,
                  ...(usualMs !== null && { usualMs }),
                });
              }
            }
          });

          /** Keep how long a command took, for the next time that it runs. */
          const closeCall = (result: AgentEvent) =>
            Effect.gen(function* () {
              if (!AgentEvent.guards.ToolResult(result)) return;

              const begun = open.get(result.callId);

              open.delete(result.callId);

              if (begun === undefined || !AgentEvent.guards.ToolCall(begun.call)) return;

              const ms = Date.now() - begun.at;

              // One that failed can have ended early.
              if (ms < Pace.SHOWN_AFTER_MS || result.isError) return;

              const key = Pace.callOf(begun.call.name, begun.call.input)?.key ?? null;

              if (key !== null) yield* notePace(key, ms);
            });

          // A message that comes during a long step goes to the agent then, not one step late.
          // The pause leaves its sender time to take it back or to send it at once.
          const offerDuringSteps = Effect.gen(function* () {
            let seen: string | undefined;

            while (true) {
              yield* Effect.sleep(OFFER_EVERY);

              const next = (yield* meta).queue.find(mayJoin)?.requestId;

              // Our own agent has no open step while its turn waits for a command in the background.
              // Once the agent has it, the thread must know, also when the turn ends just then.
              if (
                next !== undefined &&
                next === seen &&
                (open.size > 0 || (session.waits !== undefined && (yield* session.waits)))
              )
                yield* Effect.uninterruptible(joinWaiting(session, turn));

              seen = next;
            }
          });

          const reading = session.stream.pipe(
            Stream.runForEach((event) => {
              if (AgentEvent.guards.ToolCall(event))
                open.set(event.callId, { call: event, at: Date.now() });

              // The agent of a dropped turn talks until its stop arrives. Its cost still counts.
              if (dropped === turn.requestId && !AgentEvent.isAnyOf(["Usage", "ModelCall"])(event))
                return Effect.void;

              if (AgentEvent.guards.Text(event) && event.text.trim() !== "") said = true;

              if (AgentEvent.guards.ToolCall(event) && isCallOf(QUIET_TOOL, event.name))
                quiet = true;

              // What a subagent did between two turns comes at the start of the next one.
              if (
                AgentEvent.guards.ToolCall(event) &&
                !isCallOf(REACT_TOOL, event.name) &&
                event.parent === undefined
              )
                worked = true;

              if (AgentEvent.guards.ToolResult(event))
                return closeCall(event).pipe(
                  Effect.andThen(record(event)),
                  Effect.andThen(joinWaiting(session, turn)),
                  Effect.andThen(tellFull(session, turn)),
                  Effect.andThen(tellMerges(session, turn)),
                );

              if (!AgentEvent.guards.TurnEnded(event)) return record(event);

              unread = event.unread ?? [];

              if (event.error !== null) {
                said = true;
                failed = true;
              }

              // The end of a stopped turn is the stop itself, not a failure to show.
              return Effect.flatMap(stands(turn), (standing) =>
                standing ? record(event) : Effect.void,
              );
            }),
          );

          // The end of the turn ends these too.
          const beside = [
            ...(session.join === undefined ? [] : [offerDuringSteps]),
            ...(inBox ? [guardFiles(turn), noteEnd] : []),
            showSteps,
          ];

          yield* Effect.raceFirst(reading, Effect.all(beside, { concurrency: "unbounded" }));

          const why = failed ? stalled : null;

          stalled = null;

          // Before the push and the save, which would wait for it.
          const restarted = why !== null && (yield* dropHung);

          // A failed or stopped turn may not have reached the model: the next one tells it again.
          // A summary keeps the first prompt only, so what came later is told again too.
          if (keeps && !failed && (yield* stands(turn))) {
            const told = yield* toldAt(promptKey);
            const known = (yield* meta).turn?.merges ?? allows;

            const heardNow = promptOfTurn.map((section) =>
              section.key === MERGES_SECTION ? { ...section, text: known } : section,
            );

            if (told !== null)
              yield* kv.put(Prompt.Told, promptKey, {
                ...told,
                now: compacted ? told.first : tells ? heardNow : told.now,
              });
          }

          // Stopped turns end here: no report, no push, and the state the owner's action set.
          if (!(yield* stands(turn))) return;

          let returned = 0;

          // At a usage limit the whole turn runs again later, with all that joined it.
          if (unread.length > 0 && limited?.requestId !== turn.requestId) {
            const before = yield* meta;

            if (before.turn !== null) {
              const { back, turn: rest } = unreadOf(before.turn, unread);

              returned = back.length;
              yield* saveMeta({ ...before, turn: rest, queue: [...back, ...before.queue] });
            }
          }

          // The report is often all that the agent had to say: its words are then the last message.
          if (current.summary.kind === "worker") {
            const submitted = yield* reportedIn(turn);
            const { seq } = yield* meta;
            const recent = yield* entriesAfter(Math.max(startSeq, seq - LAST_STEPS));

            if (submitted !== null && Report.lacksLastWords(recent)) {
              yield* append(
                Entry.cases.Assistant.make({ id: "", at: 0, text: Report.wordsOf(submitted) }),
              );
              said = true;
            }
          }

          // A turn that ends with nothing to show must not look like a chat that never answered.
          const silent = !compacting && !said && !(yield* repliedAfter(startSeq));

          const unreported =
            current.summary.kind === "worker" &&
            !failed &&
            !compacting &&
            (yield* reportedIn((yield* meta).turn ?? turn)) === null &&
            // The owner's answer comes first: the thread goes on only with it.
            (yield* approvals.open).length === 0 &&
            (yield* selfWake.questions).length === 0;

          const waitsByItself =
            unreported &&
            // One that ended during this turn has its result in the queue already.
            ((yield* waitsForOthers) ||
              (yield* meta).queue.some(({ requestId }) => requestId.startsWith(HAND_BACK)) ||
              (yield* waitsForCommand(turn)));

          // Nothing starts its next turn, so the agent is asked for its report, once.
          const askId =
            unreported &&
            !waitsByItself &&
            (yield* meta).queue.length === 0 &&
            (yield* McpThread.openInputs(kv)).length === 0 &&
            !(yield* selfWake.reminding)
              ? Report.askAfter(turn.requestId)
              : null;

          const reacted =
            (yield* state.storage.get<string>(REACTED_IN).pipe(Effect.orDie)) === turn.requestId;

          // Only news and reminders can end with no words: a person who wrote waits for some.
          const asked = (yield* meta).turn ?? turn;

          const chosen =
            quiet && ![asked, ...(asked.joined ?? [])].some((item) => sourceOf(item) === "person");

          if (silent && !reacted && !waitsByItself && askId === null && !follow && !chosen)
            yield* showFault(Fault.NO_REPLY);

          if (!silent) yield* dropSeen;

          // `/compact` changes only the context: no report, push or memory, and the state goes back.
          // The same for an emoji as the whole answer; a delivery before this one may have worked.
          // The same for work that the turn of a message has in it.
          if (compacting || (silent && (reacted || follow) && !worked && turn.attempt === 0)) {
            if (!(yield* stands(turn))) return;

            return yield* settleBack(current.summary.report, changesOf(current.summary));
          }

          const handed = yield* reportedIn((yield* meta).turn ?? turn);

          // The next turn starts a new session only if the context is full then. The agent's own
          // program can have made room since the request, and a second summary would only lose more.
          if (
            handed !== null &&
            (handed.left?.trim() ?? "") !== "" &&
            !failed &&
            (yield* state.storage.get<string>(FULL_TOLD).pipe(Effect.orDie)) === turn.requestId
          ) {
            const { changes, problems } = yield* ship(current, null, null);

            yield* Effect.forEach(problems, noted, { discard: true });
            yield* setChanges(changes);

            if (!(yield* stands(turn))) return;

            const after = yield* meta;

            yield* saveMeta({
              ...after,
              queue: [
                {
                  requestId: `full:next:${crypto.randomUUID()}`,
                  source: "tool-result",
                  text: Handover.GO_ON,
                },
                ...after.queue,
              ],
            });

            return;
          }

          const move = moving?.requestId === turn.requestId ? moving : null;

          moving = null;

          if (move !== null) {
            const { limits, to } = move;

            // An agent that gave its report has finished: only the next turn needs the other one.
            if (current.summary.kind !== "worker" || handed === null)
              return yield* moveTurn(turn, to, limits);

            yield* saveMeta(runningOn(yield* meta, to, limits));
            yield* setSummary({ model: to });
          }

          const goOnId =
            why !== null &&
            current.summary.kind === "worker" &&
            (yield* meta).queue.length === returned &&
            // It had finished, or it waits for the owner.
            (yield* reportedIn((yield* meta).turn ?? turn)) === null &&
            (yield* approvals.open).length === 0 &&
            (yield* selfWake.questions).length === 0
              ? Stalled.goOnAfter(turn.requestId)
              : null;

          if (why !== null && goOnId !== null) {
            // A workspace that restarts has nothing to push now: the next turn does it.
            if (!restarted) {
              const { changes, problems } = yield* ship(current, null, null);

              yield* Effect.forEach(problems, noted, { discard: true });
              yield* setChanges(changes);
            }

            if (!(yield* stands(turn))) return;

            yield* noted(Stalled.NOTICE);

            const after = yield* meta;

            // The next turn is this one's repair, so this one is not kept to run again.
            faulted = null;
            yield* saveMeta({
              ...after,
              queue: [
                {
                  requestId: goOnId,
                  source: "tool-result",
                  text: Stalled.goOnText(why, restarted),
                },
                ...after.queue,
              ],
            });

            return;
          }

          // What it waits for starts its next turn: a thread, checks, or a command in the background.
          // Until then the work goes on, so the state stays Working and nobody is asked for anything.
          if (waitsByItself) {
            const { changes, problems } = yield* ship(current, null, null);

            yield* Effect.forEach(problems, noted, { discard: true });
            yield* setChanges(changes);

            return;
          }

          const done = (yield* meta).turn ?? turn;

          // A server of its own that ended says nothing about work that the agent reported as done.
          if (
            follow &&
            current.summary.kind === "worker" &&
            !failed &&
            (done.joined ?? []).length === 0 &&
            current.summary.report?.outcome === "done" &&
            (yield* reportedIn(done)) === null
          ) {
            const { changes, problems } = yield* ship(current, null, null);

            yield* Effect.forEach(problems, noted, { discard: true });

            const after = yield* setChanges(changes);

            // The push took calls: a person can have stopped or resolved the thread.
            if (!(yield* stands(turn))) return;

            return yield* settleBack(current.summary.report, changesOf(after));
          }

          // The owner has the answer in the project chat. The report and state from before stand.
          if (
            current.summary.kind === "worker" &&
            !failed &&
            (yield* reportedIn(done)) === null &&
            Routing.onlyAnswered([done, ...(done.joined ?? [])], yield* answeredIn(done))
          ) {
            if (!(yield* stands(turn))) return;

            return yield* settleBack(current.summary.report, changesOf(current.summary));
          }

          if (askId !== null) {
            const { changes, problems } = yield* ship(current, null, null);

            yield* Effect.forEach(problems, noted, { discard: true });
            yield* setChanges(changes);

            if (!(yield* stands(turn))) return;

            const answer = yield* session.answer.pipe(Effect.orElseSucceed(() => ""));

            yield* learnTurn(current, done, answer);
            yield* noted(Report.ASK_NOTICE);

            const after = yield* meta;

            if (after.turn?.requestId !== turn.requestId) return;

            yield* saveMeta({
              ...after,
              queue: [
                { requestId: askId, source: "tool-result", text: Report.ASK_TEXT },
                ...after.queue,
              ],
            });

            return;
          }

          if (current.summary.kind === "worker") yield* finishWorkerTurn(session, done);
          // Its result went to the project with `review_submit`, or as a page.
          else if (current.summary.kind === "reviewer") yield* setState("Idle");
          else yield* finishOrchestratorTurn(session, done);
        });

      /** Whether the workspace has its code. The setup can still run (`settingUp`). */
      const hasCode = Box.run(box, ["test", "-f", Prepare.READY_FILE], {
        limit: Box.SHORT_LIMIT,
      }).pipe(Effect.map(({ exitCode }) => exitCode === 0));

      /**
       * Save the workspace. The platform gives a stopped
       * workspace a fresh disk; the next start restores this in place of a clone and a
       * setup, and the vendor CLI still has its conversation. Only with `saveLock`.
       */
      const saveBox = (current: Meta) =>
        Effect.gen(function* () {
          const from = Date.now();
          const age = boxAge;

          // A start from this save would not finish the checkout or the setup.
          if (settingUp || (prepared === null && !(yield* hasCode))) return;

          const image = yield* state.storage.get<string>(IMAGE_KEY).pipe(Effect.orDie);
          const made = yield* Box.snapshot(box, current.summary.id);

          // The project was shared meanwhile: these are files of the time before.
          if (age !== boxAge) return;

          yield* state.storage
            .put(SNAP_KEY, { ...made, image: image ?? made.image })
            .pipe(Effect.orDie);
          yield* Box.sh(box, Box.MARK_SAVED, {}, Box.SHORT_LIMIT).pipe(Effect.ignore);
          yield* Effect.logInfo(
            `thread ${current.summary.id}: workspace saved ${JSON.stringify({ bytes: made.bytes, ms: Date.now() - from })}`,
          );
        });

      /** Keep what the platform says when the workspace ends under a turn. */
      const noteEnd = box.monitor().pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const known = Option.getOrNull(yield* kv.get(Restart.Stop, STOP_KEY));

            yield* kv.put(Restart.Stop, STOP_KEY, {
              moved: known?.moved === true,
              said: error.message,
            });
          }),
        ),
        Effect.ignore,
        // The turn sees the end by itself.
        Effect.andThen(Effect.never),
      );

      /** Save the workspace in the middle of its work when it is time (`Restart.next`). */
      const guardOnce = (
        /** When the last save was made or tried. */
        savedAt: number,
        /** The work may be cut now, because it goes on by itself after a start. */
        mayMove: boolean,
      ) =>
        Effect.gen(function* () {
          if (!(yield* box.running)) return savedAt;

          const stoppingAt = yield* Box.stoppingSince(box);

          if (stoppingAt !== null)
            yield* kv.put(Restart.Stop, STOP_KEY, { moved: true, said: null });

          const step = Restart.next({ now: Date.now(), savedAt, stoppingAt });

          if (step === "wait") return savedAt;

          const from = Date.now();

          const saved = yield* saveBox(yield* meta).pipe(
            Effect.as(true),
            Effect.catch((error) =>
              Effect.logWarning("workspace not saved during its work", error).pipe(
                Effect.as(false),
              ),
            ),
          );

          if (step === "move" && mayMove && saved) {
            yield* Effect.logInfo("thread: the workspace moves before Cloudflare ends it");
            yield* dropBox;
          }

          return from;
        }).pipe(
          Semaphore.withPermit(saveLock),
          Effect.catch((error) =>
            Effect.logWarning("workspace not looked at during its work", error).pipe(
              Effect.as(savedAt),
            ),
          ),
        );

      /** Look after the files of a turn while it runs: a stop of the workspace must not lose them. */
      const guardFiles = (turn: Turn) =>
        Effect.gen(function* () {
          let savedAt = Math.max(turn.grantedAt ?? Date.now(), (yield* savedSnapshot)?.at ?? 0);

          while (true) {
            yield* Effect.sleep(GUARD_EVERY);
            savedAt = yield* guardOnce(savedAt, true);
          }
        });

      const snap = yield* Alchemy.makeCallback(
        "snap",
        // A message that comes during the save starts its turn at once: a save of files that
        // change is good, as those in the middle of a turn are (`guardFiles`).
        () =>
          Effect.gen(function* () {
            const current = yield* meta;

            // A turn writes files; its end schedules the next save.
            if (current.turn !== null || current.queue.length > 0) return;

            if (!(yield* box.running)) return;

            yield* saveBox(current);
          }).pipe(Semaphore.withPermit(saveLock), apart),
      );

      const kickSnap = Effect.suspend(() =>
        // No workspace was set up by this object: nothing new to save.
        prepared === null
          ? Effect.void
          : savedSnapshot.pipe(
              Effect.flatMap((last) =>
                snap.schedule("idle", {
                  after: Math.max(SNAP_AFTER_MS, (last?.at ?? 0) + SNAP_EVERY_MS - Date.now()),
                  payload: null,
                }),
              ),
            ),
      ).pipe(Effect.ignore);

      /** A turn, a waiting message or a merge needs the workspace. */
      const needsBox = (current: Meta) =>
        // One that waits for a place can wait for long, and its files are saved.
        ((current.turn !== null || current.queue.length > 0) && current.held !== true) ||
        current.summary.state === "Landing";

      /**
       * Stop a workspace that nobody uses, with its files saved, so the next start goes on
       * from them. False when something needed it meanwhile. A save that fails is an error,
       * and the workspace stays up: its files are nowhere else.
       */
      const restBox = (
        saved: boolean,
        /** When it was seen unused: a use since then keeps it up. */
        from: number,
      ) =>
        Effect.gen(function* () {
          const ready = yield* hasCode;

          // A workspace without the mark was never set up (a merge started it): a save of it
          // would replace the save that has the agent's work.
          if (!saved && ready) {
            let whole = false;

            // A command that still runs can write during a save, which takes seconds.
            for (let tries = 0; !whole && tries < SAVE_TRIES; tries++) {
              yield* saveBox(yield* meta);

              // Someone came: the workspace stays up, so nothing is lost.
              if (usedAt > from || needsBox(yield* meta)) return false;

              whole = (yield* Box.use(box)).saved;
            }
          }

          return yield* Effect.gen(function* () {
            yield* countBox;

            // A save and the count take time: a message or a person can have come.
            if (usedAt > from || needsBox(yield* meta)) return false;

            yield* state.storage.put(RESTED_KEY, true).pipe(Effect.orDie);
            yield* dropBox;

            return true;
          }).pipe(Semaphore.withPermit(boxLock));
        }).pipe(Semaphore.withPermit(saveLock));

      /** Note what the agent left running in the background, for `tellCut`. */
      const noteLeft = (turn: Turn) =>
        Effect.gen(function* () {
          const current = yield* meta;

          // These say nothing about what the agent waits for.
          if (shellIn(current, turn) !== null || compactCommand(turn.text) !== null) return;

          const before = drops;
          const { waits } = yield* Box.use(box).pipe(Effect.timeout("15 seconds"));

          // A stop came while the workspace answered: nobody waits for anything now.
          if (drops !== before) return;

          if (!waits) yield* setBackground([]);

          const left =
            current.summary.kind === "reviewer" || faulted === turn.requestId
              ? null
              : BackgroundWork.leftAfter({
                  requestId: turn.requestId,
                  before: Option.getOrNull(yield* kv.get(BackgroundWork.Left, LEFT)),
                  waits,
                  outcome: (yield* reportedIn(turn))?.outcome ?? null,
                });

          yield* left === null ? kv.remove(LEFT) : kv.put(BackgroundWork.Left, LEFT, left);
        }).pipe(
          Effect.catchCause((cause) => Effect.logWarning("thread: background not read", cause)),
        );

      /** What the agent waited for in the background was cut off: it hears so, and goes on. */
      const tellCut = (unused: boolean, why: string | null = null) =>
        Effect.gen(function* () {
          yield* setBackground([]);

          const left = Option.getOrNull(yield* kv.get(BackgroundWork.Left, LEFT));

          // The workspace was too busy to say what it left, or it had nothing.
          if (left === null)
            return yield* endWait("WaitingOnYou", BackgroundWork.cutNotice(false, why, true));

          if ((yield* meta).summary.state !== "Resolved") {
            const tells = BackgroundWork.mayTell(left);

            const notice = Entry.cases.Notice.make({
              id: "",
              at: 0,
              text: BackgroundWork.cutNotice(tells, why),
            });

            if (tells)
              yield* enqueue("tool-result", left.id, BackgroundWork.cutText(unused), notice);
            else yield* append(notice);
          }

          yield* kv.remove(LEFT);
          // It was told, and then its message waits here. Else only the owner starts it again.
          yield* endWait("WaitingOnYou", BackgroundWork.cutNotice(false));
        });

      /** The looks in a row that got no answer. */
      let silentLooks = 0;

      /**
       * Stop the workspace after its idle time. The platform's own timer starts only when
       * this object goes quiet, and an open chat, the CI watch or auto-fix keeps it awake.
       * It runs beside the turns (`apart`), so after each wait it looks if one came.
       */
      const lookUnused = (since: number) =>
        Effect.gen(function* () {
          const from = Date.now();
          const up = yield* box.running;
          const current = yield* meta;

          // A turn that runs or comes hears of a stop in its own way.
          if (!up) {
            if (needsBox(current)) return;

            const stop = Option.getOrNull(yield* kv.get(Restart.Stop, STOP_KEY));

            return yield* tellCut(false, Restart.whyText(stop));
          }

          // Its end starts the idle time again; this is for a turn that ends in no usual way.
          if (needsBox(current)) return yield* touch;

          const seen = yield* Box.use(box).pipe(
            Effect.timeout("1 minute"),
            Effect.tapError((error) => Effect.logWarning("workspace not read; looks again", error)),
            Effect.option,
          );

          const now = yield* meta;

          // Someone used it while it answered, so what it said is old: look again later. The chat
          // is longer also when a whole turn ran meanwhile.
          if (usedAt > from || now.turn !== null || now.seq !== current.seq) return yield* touch;

          /** What still runs keeps the workspace up. A reviewer's result is delivered already. */
          const stays = (runs: { readonly busy: boolean; readonly waits: boolean }) =>
            Effect.map(
              kv.get(BackgroundWork.Left, LEFT),
              (left) =>
                current.summary.kind !== "reviewer" &&
                Date.now() - since <
                  BackgroundWork.staysFor({ ...runs, awaited: Option.isSome(left) }),
            );

          // Too busy to answer, for example. With no next look, the platform stops it soon.
          if (Option.isNone(seen)) {
            silentLooks++;

            // What it waited for will not come, so the agent hears of it now, not after hours.
            if (silentLooks >= SILENT_LOOKS && (yield* dropHung)) {
              silentLooks = 0;

              return yield* tellCut(false);
            }

            if (yield* stays({ busy: true, waits: true }))
              yield* idleArm.look(BUSY_AGAIN_MS, since);

            return;
          }

          silentLooks = 0;

          const { busy, saved, waits, gone } = seen.value;

          // Its process ended, or the workspace stopped and someone started it again.
          if (gone) yield* tellCut(false);
          // All that ran has ended, and the agent knows.
          else if (!waits) {
            yield* Effect.andThen(kv.remove(LEFT), setBackground([]));
            yield* endWait("WaitingOnYou", BackgroundWork.ENDED);
          }

          if (needsBox(yield* meta)) return;

          if (yield* stays({ busy, waits })) {
            yield* Effect.logInfo(
              `thread ${current.summary.id}: workspace unused, but still at work`,
            );

            // The results of a long command are nowhere else.
            if (!saved) yield* guardOnce((yield* savedSnapshot)?.at ?? since, false);

            return yield* idleArm.look(BUSY_AGAIN_MS, since);
          }

          const stopped = yield* restBox(saved, from).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("workspace not saved; it stays up", error),
            ),
            Effect.orElseSucceed(() => false),
          );

          if (!stopped) return yield* touch;

          yield* Effect.logInfo(`thread ${current.summary.id}: workspace stopped, unused`);
          yield* tellCut(true);
        }).pipe(Effect.ignore);

      /** A look runs now. */
      let looking = false;

      const stopUnused: Alchemy.Callback<number> = yield* Alchemy.makeCallback(
        "idle",
        Effect.fn(function* (since: number) {
          // It takes long, and its end can plan no next look.
          if (looking) return yield* idleArm.look(BUSY_AGAIN_MS, since);

          looking = true;

          // A restart of the object ends the look, and without a next one the workspace would
          // stay up, or stop with files that are not saved.
          yield* stopUnused
            .schedule("again", { after: BUSY_AGAIN_MS, payload: since, progress: Date.now() })
            .pipe(Effect.ignore);

          yield* lookUnused(since).pipe(
            Effect.ensuring(
              stopUnused
                .cancel("again")
                .pipe(Effect.ignore, Effect.ensuring(Effect.sync(() => void (looking = false)))),
            ),
            apart,
          );
        }),
      );

      idleArm.look = (after, since) =>
        stopUnused
          // `progress`: a look that plans the next one is not a failed try, so no backoff.
          .schedule("unused", { after, payload: since, progress: Date.now() })
          .pipe(Effect.ignore);

      /** The oldest open question holds a thread with no work left. False: there is none. */
      const waitWithQuestion = Effect.gen(function* () {
        const input = (yield* McpThread.openInputs(kv))[0];
        const approval = (yield* approvals.open)[0];
        const question = (yield* selfWake.questions)[0];

        if (approval !== undefined)
          yield* setState(
            "WaitingOnYou",
            (approval.card?.question ?? "A tool call is waiting for your approval.").slice(0, 300),
            null,
            Asks.ofApproval(approval),
          );
        else if (input !== undefined)
          yield* setState(
            "WaitingOnYou",
            "An MCP server needs your input to finish a tool call.",
            null,
            Asks.ofInput(input),
          );
        else if (question !== undefined)
          yield* setState(
            "WaitingOnYou",
            question.question.slice(0, 300),
            null,
            Asks.ofQuestion(question),
          );
        else return false;

        return true;
      });

      /**
       * The workspace beside a folder on a Mac has no repositories, and the session knows only the
       * folder. Between two turns both are replaced, and the conversation goes along.
       */
      const leaveFolder = Effect.gen(function* () {
        const current = yield* meta;

        if (current.turn !== null || current.queue.length === 0) return;

        if ((yield* state.storage.get<boolean>(FOLDER_LEFT_KEY).pipe(Effect.orDie)) !== true)
          return;

        live = null;
        boxAge++;

        // The messages that wait come after it, as the next turns.
        const said = (yield* entriesUpTo(current.seq)).filter(
          (entry) =>
            !Entry.guards.User(entry) ||
            !current.queue.some(({ requestId }) => requestId === entry.requestId),
        );

        yield* saveMeta({
          ...replaced(current),
          sessionKey: null,
          generation: (current.generation ?? 0) + 1,
          carry: carryOf(said, "switched", current.summary.kind),
        });
        yield* points.dropFrom(0);
        yield* state.storage.delete(SNAP_KEY).pipe(Effect.ignore);
        yield* dropBox;
        yield* state.storage.delete(FOLDER_LEFT_KEY).pipe(Effect.orDie);
      });

      /** The thread waits for a place no more. */
      const unhold = Effect.gen(function* () {
        const { held, ...rest } = yield* meta;

        if (held !== true) return;

        yield* saveMeta(rest);
        yield* setNow(null);
      });

      /** Whether the thread may start its next turn now. Else it says that it waits for a place. */
      const takePlace = Effect.gen(function* () {
        const { queue, seq, sessionId, sessionKey, summary, turn } = yield* meta;
        const [next] = queue;

        if (turn === null && next === undefined) {
          // The message that waited was taken back.
          if ((yield* meta).held === true) {
            yield* unhold;
            yield* setState("Idle");
          }

          return true;
        }

        if (summary.kind !== "worker") return true;

        const limit = yield* upcallAsk(
          summary.projectId,
          UpcallBody.cases.TakePlace.make({
            threadId: summary.id,
            now:
              // A person who wrote here or answered a question waits for nobody.
              queue.some((item) => ["person", "approval", "answer"].includes(sourceOf(item))) ||
              // The agent does this work already.
              BackgroundWork.isWork((turn ?? next)?.requestId ?? ""),
            begun: turn !== null || sessionId !== null || sessionKey !== null,
          }),
        );

        // No answer lets it start too: a fault here must not stop all work.
        if (limit === undefined || limit === "") {
          yield* unhold;

          return true;
        }

        const now = yield* meta;

        // A person wrote, stopped or resolved it meanwhile: look at it again.
        if (
          now.summary.state === "Resolved" ||
          now.queue.length !== queue.length ||
          now.seq !== seq
        )
          return null;

        yield* saveMeta({ ...now, held: true });

        if (now.summary.state !== "Working") yield* setState("Working");

        yield* setNow({
          // Older Mac apps do not show a thread with a kind of step that they do not know.
          kind: "thread",
          title: Places.waitTitle(Number(limit)),
          startedAt: now.held === true ? (now.summary.now?.startedAt ?? Date.now()) : Date.now(),
        });

        return false;
      });

      /**
       * The first turn of a CLI needs the workspace, so it boots while the turn is made. The turn
       * waits for it (`boxLock`) and shows what goes wrong. Our own agent starts it when it needs it.
       */
      const bootAhead = Effect.gen(function* () {
        const current = yield* meta;
        const choice = choiceOf(current);

        if (choice === null || current.summary.folder !== undefined) return;

        const info = yield* accountOf(current, choice.credentialId);

        if (info === null || info.status === "failed" || inThread(info.provider)) return;

        yield* ensureContainer(info.provider);
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("thread: no boot ahead of the turn", cause)),
      );

      const driveOnce = Effect.gen(function* () {
        yield* calm.await;
        yield* leaveFolder;
        yield* settleSignIn;

        if ((yield* meta).summary.state === "Resolved") return false;

        const place = yield* takePlace;

        if (place !== true) return place === null;

        yield* forgetChecked;

        const current = yield* meta;

        // The question about the place took a call.
        if (current.summary.state === "Resolved") return false;

        let turn = current.turn;

        if (turn === null) {
          const [next, ...rest] = current.queue;

          if (next === undefined) return false;

          turn = {
            requestId: next.requestId,
            source: sourceOf(next),
            ...(next.replyPath && { replyPath: next.replyPath }),
            text: next.text,
            attachments: next.attachments ?? [],
            ...Runs.authored(next.author),
            ...passedOn(next.forwarded),
            ...Replies.kept(next.replyTo),
            attempt: 0,
            failures: 0,
          };

          // `/compact`, `!` and work that goes on already leave the carry for the next real message.
          if (
            compactCommand(next.text) !== null ||
            shellIn(current, next) !== null ||
            BackgroundWork.isWork(next.requestId)
          ) {
            yield* saveMeta({ ...current, turn, queue: rest });

            if (next.waiting === true) yield* showWaited(next);
          } else if (
            current.summary.kind === "worker" &&
            !next.text.startsWith("/") &&
            (current.carry ?? "") === "" &&
            current.copies !== true &&
            Handover.isFull(current.summary.context, choiceOf(current)?.model ?? "")
          ) {
            yield* handOver(next);

            return true;
          } else {
            let knows = true;

            // Its context is made when it runs (`aheadOf`).
            if (startsFresh(current, next)) {
              if (next.again?.prefix !== undefined) turn = { ...turn, prefix: next.again.prefix };
            } else if (current.carry !== undefined && current.carry !== "")
              turn = { ...turn, prefix: current.carry };
            else {
              const choice = choiceOf(current);

              const infoOf = (credentialId: string) =>
                credentials
                  .getByName(credentialId)
                  .info()
                  .pipe(Effect.catchCause(() => Effect.succeed(null)));

              // Another model or credential (the owner's pick, or the routing between the
              // Anthropic key and the Claude subscription) can open a session that knows nothing.
              const key = choice === null ? null : sessionKeyOf(choice, current.generation ?? 0);
              const was = current.sessionKey;

              // A session id without its key is from a version that lost the key: same result.
              const switched =
                key !== null && (was !== null || current.sessionId !== null) && was !== key;

              const now = choice !== null && switched ? yield* infoOf(choice.credentialId) : null;

              const lost =
                switched &&
                !(
                  was !== null &&
                  ((current.sessionId !== null && sameTalk(now?.provider, was, key)) ||
                    // Mode A keeps one conversation per thread for all its providers.
                    (inThread(now?.provider) &&
                      inThread((yield* infoOf(was.split("|")[0] ?? ""))?.provider)))
                );

              knows = !lost;

              if (next.again !== undefined && !lost) turn = { ...turn, prefix: next.again.prefix };
              else if (lost)
                turn = {
                  ...turn,
                  prefix: carryOf(
                    yield* saidBeside(current, next),
                    "switched",
                    current.summary.kind,
                  ),
                };
            }

            if (
              current.summary.kind === "worker" &&
              current.sessionKey === null &&
              current.sessionId === null &&
              turn.prefix === undefined
            ) {
              yield* goBeside(bootAhead);
              turn = { ...turn, prefix: yield* relatedMemory(next.text) };
            }

            if (next.again?.began === true)
              turn = { ...turn, prefix: `${turn.prefix ?? ""}${Fault.AGAIN}` };

            const now = yield* meta;

            // The owner stopped, rewound or resolved the thread meanwhile: look at it again.
            if (now.summary.state === "Resolved" || now.queue[0]?.requestId !== next.requestId)
              return true;

            const { carry: _taken, note, ...withoutCarry } = now;
            // A command must open the message, so its turn leaves this for the next one.
            const hears = !next.text.startsWith("/");

            if (hears && knows && note !== undefined)
              turn = { ...turn, prefix: `${note}${turn.prefix ?? ""}` };

            if (hears && (now.heard ?? []).length > 0)
              turn = { ...turn, prefix: `${turn.prefix ?? ""}${Team.heardBlock(now.heard ?? [])}` };

            if (hears)
              turn = {
                ...turn,
                prefix: `${turn.prefix ?? ""}${Places.missedBlock(now.missed ?? [])}${PullNews.block(now.pullNews ?? [])}${ShellCommand.block(now.ran ?? [])}`,
              };

            const news = hears ? (now.reacted ?? []) : [];

            if (news.length > 0) {
              const on = new Map<string, Entry>();

              for (const { entryId } of news) {
                const entry = yield* kv.get(Entry, entryKey(Number(entryId)));

                if (Option.isSome(entry)) on.set(entryId, entry.value);
              }

              turn = { ...turn, prefix: `${turn.prefix ?? ""}${Reactions.block(news, on)}` };
            }

            // Another provider's session is of no use to the new one, also not for a copy.
            const taken = knows ? withoutCarry : withoutSession(withoutCarry);

            yield* saveMeta({
              ...(hears || note === undefined ? taken : { ...taken, note }),
              turn,
              queue: now.queue.slice(1),
              heard: hears ? [] : (now.heard ?? []),
              ran: hears ? [] : (now.ran ?? []),
              pullNews: hears ? [] : (now.pullNews ?? []),
              ...((now.missed ?? []).length > 0 && { missed: hears ? [] : (now.missed ?? []) }),
              reacted: hears ? [] : (now.reacted ?? []),
            });

            if (next.waiting === true) yield* showWaited(next);
          }

          yield* state.storage.delete(STOPPED).pipe(Effect.orDie);

          // The project was told of the message: a stop or a resolve can have come meanwhile.
          if (!(yield* stands(turn))) return true;

          yield* openRun(turn);
        }

        if (current.summary.state !== "Working") yield* setState("Working");

        if (!(yield* stands(turn))) return true;

        const began = Date.now();

        const ended = yield* runTurn(turn).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              active = null;
              // A list of files can be large, and the thread can stay in memory for long.
              lookedAt?.readers.clear();
            }),
          ),
          Effect.as(true),
          // A defect in a turn (storage, a library, a bug) is tried again like an adapter
          // failure, and after MAX_FAILURES the chat says so. Unbounded, the thread would
          // show Working for ever.
          Effect.catchDefect((defect) =>
            Effect.logError("turn defect", defect).pipe(
              Effect.andThen(
                Effect.fail(
                  new AdapterError({
                    message: `The turn failed: ${defect instanceof Error ? defect.message : String(defect)}`,
                    retryable: true,
                  }),
                ),
              ),
            ),
          ),
          Effect.catchTag("CredentialRejected", (error) =>
            Effect.gen(function* () {
              const failed = yield* meta;
              const choice = choiceOf(failed);

              live = null;

              const over = error.byProvider === true && failed.turn?.requestId === turn.requestId;

              if (over && failed.turn !== null)
                yield* saveMeta({ ...failed, turn: { ...failed.turn, refused: true } });

              // The key is good: the organization's money for the month is spent.
              if (error.reason === Team.LIMIT_REACHED) {
                if (yield* stands(turn)) yield* setState("WaitingOnYou", error.reason);

                return false;
              }

              // Nothing to sign in to: the account may even work, but not for this person.
              if (choice === null || error.reason === ACCOUNT_GONE) {
                if (yield* stands(turn)) yield* setState("WaitingOnYou", error.reason);

                return false;
              }

              const credential = credentials.getByName(choice.credentialId);

              yield* credential.reject(error.reason, failed.turn?.grantedAt ?? began);

              const account = yield* credential.info();

              if (!(yield* stands(turn))) return true;

              // The owner signed in again meanwhile: nobody has to wait.
              if (over && account !== null && account.status !== "failed") {
                yield* runAgain(turn);

                return true;
              }

              // It stood in for a used-up one: the thread must not wait for this sign-in too.
              if (failed.standIn !== undefined && failed.turn !== null) {
                const limits = failed.limits ?? [];
                const to = yield* signInWith(failed, limits);

                if (to !== null) {
                  yield* tellSignIn(failed, to);
                  yield* moveTurn(turn, to, limits);

                  return true;
                }

                yield* waitForReset(error.reason, limits, yield* limitsInARow);
                yield* setState("WaitingOnYou", limited?.reason ?? error.reason);

                return true;
              }

              yield* setState(
                "WaitingOnYou",
                account === null
                  ? ACCOUNT_GONE
                  : Fault.signedOut(
                      PROVIDER_CLI[account.provider],
                      account.provider.endsWith("-key"),
                      error.byProvider === true ? error.reason : null,
                    ),
                `/settings#credential-${choice.credentialId}`,
              );

              return false;
            }),
          ),
          Effect.catchTag("AdapterError", (error) =>
            Effect.gen(function* () {
              // Another try in a workspace that hangs would wait and fail the same way.
              if (/^(exec|container): /.test(error.message)) yield* dropHung;

              const now = yield* meta;
              const failures = (now.turn?.failures ?? 0) + 1;

              live = null;

              // The owner stopped the turn while it failed: the stop stands, with no notice.
              if (now.turn === null || now.turn.requestId !== turn.requestId) return true;

              if (error.retryable && failures < MAX_FAILURES) {
                yield* saveMeta({ ...now, turn: { ...now.turn, failures } });

                // A defect makes the durable callback redeliver with backoff.
                return yield* Effect.die(error);
              }

              const fault = Fault.gaveUp(
                error.message,
                // A project chat is not forked, and before the first message there is nothing to copy.
                now.summary.kind !== "reviewer" &&
                  !isProjectChat(now) &&
                  (now.turn.startSeq ?? now.seq) > 1,
              );

              if (!fault.retry) hopeless = turn.requestId;

              yield* showFault(fault);
              yield* changeRun((draft) => ({ ...draft, stop: "error", error: error.message }));
              yield* setState("WaitingOnYou", Fault.textOf(fault));

              return true;
            }),
          ),
        );

        if (ended) {
          const { failedTurn: _before, ...after } = yield* meta;
          const over: Meta = { ...after, turn: null };

          // A turn that ended well: the next limit is a new one.
          if (faulted !== turn.requestId && moved !== turn.requestId) yield* kv.remove(GO_ON);

          yield* saveMeta(
            faulted === turn.requestId && after.turn !== null
              ? { ...over, failedTurn: after.turn }
              : over,
          );
          yield* state.storage
            .delete([
              `off:${turn.requestId}`,
              `pi:cur:${turn.requestId}`,
              `pi:sub:${turn.requestId}`,
            ])
            .pipe(Effect.ignore);
          yield* closeRun(false);
          yield* kickSnap;

          // A chat that runs outside the workspace has none to stop.
          if (yield* box.running.pipe(Effect.orElseSucceed(() => false)))
            yield* Effect.andThen(
              current.summary.kind === "reviewer" ? stay(Box.REVIEWED_MS) : touch,
              after.turn === null ? Effect.void : noteLeft(turn),
            );

          const now = yield* meta;
          const idle = now.queue.length === 0 && now.summary.state !== "Resolved";

          if (idle && (yield* waitWithQuestion)) return ended;

          yield* showWait;

          if (
            idle &&
            now.failedTurn !== undefined &&
            now.summary.state === "WaitingOnYou" &&
            now.summary.reauthUrl === null &&
            // At a usage limit the same turn fails again.
            limited?.requestId !== turn.requestId &&
            hopeless !== turn.requestId
          ) {
            yield* changeSummary((summary) => ({ ...summary, retry: true }));
          }

          // Now, so that the next message does not wait for it.
          if (idle && isProjectChat(now))
            yield* trimmed(({ after: from }) =>
              Effect.map(entriesBetween(from, now.seq), Turns.turnsOf),
            ).pipe(Effect.catchCause((cause) => Effect.logWarning("thread: turns not cut", cause)));
        }

        return ended;
      });

      /** The question that the thread shows can be closed by now: show the next one, or rest. */
      const settleAsk = Effect.gen(function* () {
        const { queue, summary, turn } = yield* meta;
        const { ask } = summary;

        if (summary.state !== "WaitingOnYou" || ask === undefined) return;

        if (turn !== null || queue.length > 0) return;

        const open = [
          ...(yield* approvals.open).map((item) => item.approvalId),
          ...(yield* McpThread.openInputs(kv)).map((item) => item.id),
          ...(yield* selfWake.questions).map((item) => item.inputId),
        ];

        if (open.includes(ask.id)) return;

        if (!(yield* waitWithQuestion)) yield* setState(PullNews.restOf(summary));
      });

      /** The open questions of this chat's agent, but for the forms of MCP servers. */
      const openAsks = Effect.gen(function* () {
        const calls = (yield* approvals.open).map((item): Settled.Open => ({
          id: item.approvalId,
          tool: item.tool,
          input: item.input,
          question: item.card?.question ?? `Allow ${item.tool}?`,
          merge: item.merge ?? null,
          ...(item.rest === undefined ? undefined : { rest: item.rest }),
          secret: null,
        }));

        const questions = (yield* selfWake.questions).map((item): Settled.Open => ({
          id: item.inputId,
          tool: null,
          input: "",
          question: item.question,
          merge: null,
          secret: item.secret ?? null,
        }));

        return [...calls, ...questions];
      });

      const closeAsks = (over: ReadonlyArray<Settled.Over>) =>
        Effect.gen(function* () {
          yield* approvals.close(over);
          yield* selfWake.settle(over);
          yield* settleAsk;
        });

      /** Close the cards of this chat that ask to merge this change. Gives how many. */
      const closeMergeCards = (threadId: string, repository: string | null, end: Settled.End) =>
        Effect.gen(function* () {
          const about = (yield* openAsks).filter(
            ({ merge, rest = [] }) =>
              // One that merged leaves the others of its card to ask about.
              !(end.done && rest.length > 0) &&
              [...(merge === null ? [] : [merge]), ...rest].some(
                (one) =>
                  one.threadId === threadId &&
                  (repository === null || sameRepo(one.repository, repository)),
              ),
          );

          if (about.length > 0) yield* closeAsks(about.map(({ id }) => ({ id, ...end })));

          return about.length;
        });

      let askedCardsAt = 0;

      /** The cards to merge a pull request that no thread made: only its host knows its state. */
      const closeHostCards = (told: boolean) =>
        Effect.gen(function* () {
          const cards = (yield* openAsks).filter(
            ({ merge, tool }) => merge === null && tool === MERGE_KEY,
          );

          if (cards.length === 0) return;

          if (!told && Date.now() - askedCardsAt < PullNews.LOOK_MS) return;

          askedCardsAt = Date.now();

          const { context } = yield* meta;

          for (const { id, input } of cards) {
            const named = ChangeTools.pullIn(input);
            const repo = context?.repositories.find((item) => item.slug === named?.slug);

            if (named === null || repo === undefined || serverOf(repo) === null) continue;

            const end = yield* hostOf("system", repo)
              .pull(repo.slug, named.number)
              .pipe(
                Effect.map((pull) => Settled.ofChange(pull.state)),
                Effect.catchTag("HostRefused", () => Effect.succeed(null)),
              );

            if (end !== null) yield* closeAsks([{ id, ...end }]);
          }
        });

      const drive = yield* Alchemy.makeCallback(
        "drive",
        Effect.fn(function* () {
          yield* Effect.logInfo(`thread ${(yield* meta).summary.id}: drive started`);

          let more = yield* driveOnce;

          while (more) more = yield* driveOnce;

          const { held, summary } = yield* meta;

          if (summary.kind === "worker" && held !== true)
            yield* upcallChecked(
              summary.projectId,
              "place given back",
              UpcallBody.cases.LeavePlace.make({ threadId: summary.id }),
            );
        }),
      );

      const kick = drive.schedule("turn", { after: 0, payload: null }).pipe(Effect.orDie);

      /**
       * Stop the agent, also in a workspace that hangs. There its files cannot be read or saved,
       * so a restart from the last save loses nothing that waiting would keep.
       */
      const stopAgent = (stop: AgentSession["stop"]) =>
        Effect.gen(function* () {
          const inTime = stop.pipe(Effect.timeoutOption(STOP_LIMIT), Effect.map(Option.isSome));

          if (yield* inTime) return;

          const up = yield* box.running.pipe(Effect.orElseSucceed(() => false));

          if (!up) return;

          // Slow, but alive: a build can take all of its CPU for a while.
          if ((yield* Box.answers(box)) && (yield* inTime)) return;

          if (yield* Box.answers(box)) return;

          yield* Effect.logWarning("thread: the workspace did not answer Stop, so it restarts");
          yield* dropBox;
          yield* append(Fault.notice(Fault.HUNG));
        });

      /** End the CLI that stays open between turns, and what the agent left running. */
      const stopLeft = Effect.gen(function* () {
        if (!(yield* box.running.pipe(Effect.orElseSucceed(() => false)))) return;

        yield* shIn(BackgroundWork.STOP).pipe(Effect.ignore);
      });

      /** End the running turn for the owner: Stop, or a waiting message sent now. */
      const endTurn = (
        queueOf: (current: Meta) => ReadonlyArray<Queued>,
        said: boolean,
        by: string | null = null,
      ) =>
        Effect.gen(function* () {
          const running = active ?? live?.session;

          // The stop is saved before the agent hears of it, so no new work starts in between.
          yield* dropTurn(queueOf);

          if (said) yield* state.storage.put(STOPPED, true).pipe(Effect.orDie);

          yield* keepWriting;
          yield* dropSeen;

          // A stopped thread must not start again by itself.
          if (said) {
            yield* Effect.forEach(yield* selfWake.awaited, selfWake.forget);
            yield* selfWake.unwatch;
            yield* kv.remove(LEFT);
          }

          if (said)
            yield* append(
              Entry.cases.Notice.make({
                id: "",
                at: 0,
                text: by === null ? "Stopped." : `Stopped by ${by}.`,
              }),
            );

          const settle = Effect.gen(function* () {
            yield* closeRun(true);

            const now = yield* meta;

            // A message that waited goes on, and a thread resolved since then stays so.
            if (now.summary.state === "Resolved") return;

            if (now.queue.length > 0) yield* kick;
            else if (now.turn === null) yield* setState("Idle", null, null, null, said);
          });

          // A person ends the thread's work: also a command that the agent left after its turn.
          const stop = Effect.andThen(running?.stop ?? Effect.void, said ? stopLeft : Effect.void);

          yield* Effect.all(
            [settle, running === undefined && !said ? Effect.void : stopAgent(stop)],
            {
              concurrency: 2,
              discard: true,
            },
          );
        }).pipe(whileStopping);

      /** A paused turn (or queued work) that waits for the owner runs again, or one that failed. */
      const resumeWork = Effect.gen(function* () {
        const current = yield* meta;
        const { failedTurn: failed, ...rest } = current;

        if (
          failed !== undefined &&
          current.turn === null &&
          current.queue.length === 0 &&
          current.summary.state !== "Resolved"
        ) {
          const began = yield* hasBegun(failed);

          yield* saveMeta({ ...rest, queue: againOf(failed, began) });
          yield* setState("Working");

          return yield* kick;
        }

        if (current.summary.state !== "WaitingOnYou") return;

        if (current.turn === null && current.queue.length === 0) return;

        yield* kick;
      });

      /** The usage limit reset: run the turn that it ended again, unless something came between. */
      const goOn = yield* Alchemy.makeCallback(
        "go-on",
        Effect.fn(function* (requestId: string) {
          const current = yield* meta;

          if (current.failedTurn?.requestId !== requestId) return;

          // Turned off while it waited.
          if (!controlsOf(current).goOn) return;

          yield* resumeWork;
        }),
      );

      goOnArm.at = (resetsAt) =>
        Effect.gen(function* () {
          const waits = Option.getOrNull(yield* kv.get(GoOn, GO_ON));

          if (waits === null) return;

          yield* goOn
            .schedule("limit", {
              after: Math.max(0, resetsAt - Date.now()) + UsageLimit.SPARE_MS,
              payload: waits.requestId,
            })
            .pipe(Effect.orDie);
        });

      /**
       * Start the workspace of a thread that someone opened, so the platform's boot (up to
       * 20 s and more) runs while they read and type, not after they send. Only for an
       * agent that runs in the workspace, and only after a first turn: that turn's context
       * says what to clone. An unused workspace stops again after its idle time.
       */
      const warm = yield* Alchemy.makeCallback(
        "warm",
        // The start can take minutes with a setup. A message meanwhile starts its turn, which
        // waits for the workspace only when it needs it (`boxLock`).
        Effect.fn(function* () {
          const current = yield* meta;
          const choice = choiceOf(current);

          if (choice === null || current.context === null) return;

          if (current.summary.state === "Resolved" || current.turn !== null) return;

          const info = yield* credentials.getByName(choice.credentialId).info();

          if (info === null || info.status === "failed") return;

          if (
            info.provider !== "claude-subscription" &&
            info.provider !== "antigravity-subscription"
          )
            return;

          yield* ensureContainer(info.provider);
          yield* touch;
        }, apart),
      );

      const makeCopy = Effect.gen(function* () {
        const current = yield* meta;
        const primary = storedPrimary(current);

        if (primary === null) return;

        const from = Date.now();

        const proxy = yield* loopback(
          InterceptProps.cases.Egress.make({
            projectId: current.summary.projectId,
            threadId: current.summary.id,
            extraHosts: [],
          }),
        );

        const answer = yield* proxy.fetch(
          HttpClientRequest.get(
            `${codeForkRemote(primary.slug, current.summary.id)}/info/refs?service=git-upload-pack`,
          ),
        );

        yield* Effect.logInfo(
          `thread ${current.summary.id}: copy of ${primary.slug} ${answer.status} in ${Date.now() - from} ms`,
        );
      }).pipe(Effect.ignore);

      /**
       * Make the thread's copy of its stored repository as soon as the thread has its first
       * message, while the workspace still boots. A request for the copy makes it (codeHost).
       * The job only starts it: jobs run one after another, and the turn is the next one.
       */
      const copying = yield* Alchemy.makeCallback(
        "copy",
        Effect.fn(function* () {
          yield* goBeside(makeCopy);
        }),
      );

      /**
       * Once: the pull requests that ended before the thread kept them (`earlier`). Its host still
       * knows them by the thread's branch.
       */
      const findingEarlier = yield* Alchemy.makeCallback(
        "earlier",
        Effect.fn(
          function* () {
            const { context, summary } = yield* meta;
            const { branch } = summary;

            const found = yield* Effect.forEach(
              branch === null ? [] : changesOf(summary).filter((change) => change.url !== null),
              (change) =>
                Effect.gen(function* () {
                  const repo = context?.repositories.find((item) =>
                    sameRepo(item.slug, change.repository),
                  );

                  if (repo === undefined || isStored(repo)) return [];

                  const ended = yield* hostOf("system", repo).ended(repo.slug, branch ?? "");

                  return ended.map((pull): ThreadChange => ({
                    repository: change.repository,
                    branch: branch ?? "",
                    commits: 0,
                    files: 0,
                    insertions: 0,
                    deletions: 0,
                    ...pull,
                  }));
                }),
            );

            yield* kv.put(Schema.Boolean, EARLIER_FOUND, true);

            if (!found.flat().some((change) => isNewPull(summary, change))) return;

            yield* changeSummary((now) => {
              const { earlier: _earlier, ...rest } = now;

              return withEarlier(rest, [
                ...found.flat().filter((change) => isNewPull(now, change)),
                ...earlierOf(now),
              ]);
            }, true);
          },
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: earlier pull requests not found", cause),
          ),
        ),
      );

      const kickEarlier = Effect.gen(function* () {
        if ((yield* meta).summary.kind !== "worker") return;

        if (Option.isSome(yield* kv.get(Schema.Boolean, EARLIER_FOUND))) return;

        yield* findingEarlier.schedule("look", { after: 0, payload: null });
      }).pipe(Effect.ignore);

      const kickCopy = copying.schedule("make", { after: 0, payload: null }).pipe(Effect.ignore);

      const kickWarm = warm.schedule("open", { after: 0, payload: null }).pipe(Effect.ignore);

      /** Queue a turn from inside the thread. With `shown` null, the chat shows only the answer. */
      const enqueue = (
        source: MessageSource,
        requestId: string,
        text: string,
        shown: EntryDraft | null,
        first = false,
        soon = false,
      ) =>
        Effect.gen(function* () {
          const seen = yield* state.storage.get<boolean>(`req:${requestId}`).pipe(Effect.orDie);

          if (seen === true) return;

          yield* state.storage.put(`req:${requestId}`, true).pipe(Effect.orDie);

          if (shown !== null) yield* append(shown);

          const current = yield* meta;

          if (current.summary.state === "Resolved") return;

          const item = { requestId, source, text, ...(soon ? { soon } : undefined) };

          yield* saveMeta({
            ...current,
            queue: first ? [item, ...current.queue] : [...current.queue, item],
          });
          yield* kick;
        });

      /** Runs the small models that check what an agent wants to do. */
      const checkModel = Effect.gen(function* () {
        const binding = yield* ai.raw;
        const id = yield* ai.id;

        const run: AutoMode.RunModel<never> = (model, body) =>
          Effect.tryPromise(() =>
            // SAFETY: Workers AI accepts any JSON input for a catalog model; AutoMode decodes the answer.
            binding.run(model as Parameters<typeof binding.run>[0], body, { gateway: { id } }),
          );

        return run;
      });

      /** What auto mode knows of this chat. A rewind empties it. */
      let chatRecord = AutoMode.EMPTY;

      /** Calls that `permit` let through and that did not reach `mcpBridge` yet. */
      const permitted = Approvals.permits();

      /** What auto mode knows of this chat now, with the owner's answers about earlier calls. */
      const evidenceFor = (answers: Pick<AutoMode.Evidence, "allowed" | "denied">, app?: string) =>
        Effect.gen(function* () {
          const current = yield* meta;

          // Read only what is new: a long chat has thousands of entries.
          for (;;) {
            const page = yield* entriesAfter(chatRecord.upTo, 500);

            if (page.length === 0) break;

            chatRecord = AutoMode.recorded(chatRecord, page);
          }

          // What woke the agent is not in the transcript in full. An answer on a card is, as the
          // person's own words.
          const { turn } = current;

          const woken =
            turn === null ||
            ["person", "answer"].includes(sourceOf(turn)) ||
            turn.forwarded !== undefined
              ? []
              : [{ from: sourceOf(turn), text: turn.text }];

          return {
            repositories: (current.context?.repositories ?? []).map(
              (repo) => `${repo.slug} (default branch ${repo.defaultBranch})`,
            ),
            folder: current.summary.folder?.path,
            said: [...chatRecord.said, ...woken, ...(app === undefined ? [] : [pageOf(app)])],
            actions: chatRecord.actions,
            ...answers,
          };
        });

      const approvals = Approvals.make({
        kv,
        controls: meta.pipe(Effect.map(controlsOf)),
        grants: meta.pipe(Effect.map((current) => current.grants ?? { always: [], once: [] })),
        saveGrants: (grants) =>
          meta.pipe(Effect.flatMap((current) => saveMeta({ ...current, grants }))),
        append: (entry) => append(entry),
        unattended: meta.pipe(Effect.map(({ summary }) => summary.kind === "reviewer")),
        judge: (tool, input, answers, app) =>
          Effect.gen(function* () {
            const run = yield* checkModel;

            return yield* AutoMode.judge(run, yield* evidenceFor(answers, app), tool, input);
          }),
        enqueue: (requestId, text, shown) => enqueue("approval", requestId, text, shown),
      });

      /**
       * Whether a person can answer a question about a web page now. Not in a run that an
       * automation started by itself, until a person writes in that thread.
       */
      const someoneAnswers = Effect.gen(function* () {
        const { turn } = yield* meta;

        if (turn !== null && isByItself(turn)) return false;

        const first = (yield* entriesAfter(0, 20)).find(Entry.guards.User);

        if (
          first?.relayed === undefined ||
          !isByItself({ requestId: first.requestId ?? "", source: first.relayed })
        )
          return true;

        const { said } = yield* evidenceFor({ allowed: [], denied: [] });

        return said.some(({ from }) => from === undefined);
      });

      // The wake jobs are made before what they run, so they read it here.
      const waking: WakeHooks = {
        ring: () => Effect.void,
        ci: Effect.void,
      };

      const reminderJob = yield* Alchemy.makeCallback(
        "reminder",
        Effect.fn(function* (payload: { readonly id: string }) {
          yield* waking.ring(payload.id);
        }),
      );

      const setReminder = (reminder: ThreadReminder | null) =>
        changeSummary(
          ({ reminder: _before, ...summary }) =>
            reminder === null ? summary : { ...summary, reminder },
          true,
        );

      const markRead = (until: number) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;

          if (asRead(summary, until) !== summary)
            yield* changeSummary((now) => asRead(now, until), true);
        });

      /** The time of the person's own reminder came. A newer one, or none, has nothing to do here. */
      const asideJob = yield* Alchemy.makeCallback(
        "aside",
        Effect.fn(function* (payload: { readonly at: number }) {
          const { reminder } = (yield* meta).summary;

          if (reminder?.at === payload.at && !reminder.due)
            yield* setReminder({ at: payload.at, due: true });
        }),
      );

      const ciJob = yield* Alchemy.makeCallback(
        "ciwatch",
        Effect.fn(function* () {
          yield* waking.ci;
        }),
      );

      /** What `ci_status` says about a change of the project, whoever made it. */
      const askCi = (change: string, deploy = false) =>
        Effect.gen(function* () {
          const current = yield* meta;

          const gateway = yield* loopback(
            InterceptProps.cases.Mcp.make({
              projectId: current.summary.projectId,
              threadId: current.summary.id,
            }),
          );

          const response = yield* gateway.fetch(
            HttpClientRequest.post(`https://farstep.internal/${PROJECT_SERVER}`).pipe(
              HttpClientRequest.bodyText(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: { name: "ci_status", arguments: { change, ...(deploy && { deploy }) } },
                }),
                "application/json",
              ),
            ),
          );

          const { result } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CiAnswer))(
            yield* response.text,
          );

          return { ...result.structuredContent, text: result.content[0]?.text ?? "" };
        });

      /**
       * The checks of a change that the agent waits for. The thread reads its own pull requests;
       * the project tool server knows the changes of other threads and those stored in Farstep.
       */
      const ciNow = (change: string, deploy: boolean) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const { summary: thread } = current;

          for (const { url } of deploy ? [] : changesOf(thread)) {
            const found = pullAt(hostsFor("agent", current), url);

            if (found === null || `${found.slug}#${found.number}` !== change) continue;

            const { head: sha } = yield* found.host.pull(found.slug, found.number);
            const ci = { ...(yield* readChecks(found, url, sha)), sha, pipelineId: null };

            return { state: ci.state, text: ChangeTools.describeCi({ ...found, thread }, ci) };
          }

          return yield* askCi(change, deploy);
        }).pipe(Effect.catch(() => Effect.succeed(null)));

      const selfWake = SelfWake.make({
        kv,
        now: () => Date.now(),
        append: (entry) => append(entry),
        enqueue,
        scheduleReminder: (id, afterMs) =>
          reminderJob.schedule(id, { after: afterMs, payload: { id } }).pipe(Effect.orDie),
        startCi: ciJob.schedule("ci", { every: "1 minute", payload: null }).pipe(Effect.orDie),
        stopCi: ciJob.cancel("ci").pipe(Effect.ignore),
        ciNow,
        unmerged: (change) =>
          meta.pipe(
            Effect.map(({ summary }) =>
              changesOf(summary).some(
                (item) => item.state !== "merged" && namesOf(summary.id, item).includes(change),
              ),
            ),
          ),
        mergeNow: (change) => askCi(change).pipe(Effect.catch(() => Effect.succeed(null))),
        autoFixes: (change) =>
          meta.pipe(
            Effect.map(({ summary }) => autoFixes(summary) && refsOf(summary).includes(change)),
          ),
      });

      /** Between two turns: say what the thread waits for, and if a person has to act for it. */
      const showWait = Effect.gen(function* () {
        const { queue, summary, turn } = yield* meta;

        if (turn !== null || queue.length > 0) return;

        const item = yield* selfWake.waitsFor;
        const deploy = item?.kind === "deploy";
        const asks = summary.state === "WaitingOnYou" && summary.waitingReason === DEPLOY_WAITS;

        // Nothing runs then, so it must not look like work.
        if (deploy && item.waits) {
          if (summary.state === "Working" || summary.state === "Idle")
            yield* setState("WaitingOnYou", DEPLOY_WAITS);

          return;
        }

        // A thread that reported its work as done still goes on after the deploy.
        if (asks || (deploy && summary.state === "Idle"))
          yield* setState(item === null ? "Idle" : "Working");

        const now = (yield* meta).summary;

        if (now.state !== "Working") return;

        if (item !== null)
          return yield* setNow({
            kind: item.kind,
            title: WAIT_TITLE[item.kind],
            startedAt: item.startedAt,
            ...(item.usualMs !== null && { usualMs: item.usualMs }),
          });

        const awaited = yield* selfWake.awaited;

        if (awaited.length === 0) return yield* setNow(null);

        yield* setNow(
          now.now?.kind === "thread"
            ? now.now
            : {
                kind: "thread",
                title: awaited.every((id) => id.startsWith("wfr_"))
                  ? WAIT_TITLE.workflow
                  : WAIT_TITLE.thread,
                startedAt: Date.now(),
              },
        );
      });

      waking.ring = selfWake.ring;
      // Auto-fix takes a failure of its own changes, and only of a thread that does not work.
      waking.ci = autoFixArm.begin.pipe(
        Effect.andThen(selfWake.lookAtCi),
        Effect.andThen(endWait("Idle")),
        Effect.andThen(showWait),
      );

      // The poll callback is made before the MCP host that it runs, so it reads it here.
      const polling: McpPolling = { run: Effect.void };

      const mcpPoll = yield* Alchemy.makeCallback(
        "mcpPoll",
        Effect.fn(function* () {
          yield* polling.run;
        }),
      );

      const mcp = McpThread.make({
        kv,
        fetcher: Effect.gen(function* () {
          const current = yield* meta;

          return yield* loopback(
            InterceptProps.cases.Mcp.make({
              projectId: current.summary.projectId,
              clientId: current.summary.id,
            }),
          );
        }).pipe(Effect.mapError((cause) => new Mcp.McpError({ message: String(cause) }))),
        allowed: (server) =>
          Effect.map(meta, (current) => current.context?.mcpTools?.[server] ?? null),
        append: (entry) => append(entry),
        enqueue: (requestId, text, shown) => enqueue("tool-result", requestId, text, shown),
        gateApp: (appId, server, tool, input) => approvals.gateApp(appId, server, tool, input),
        schedulePoll: (afterMs) =>
          mcpPoll.schedule("poll", { after: afterMs, payload: null }).pipe(Effect.ignore),
        roots: meta.pipe(
          Effect.map((current) =>
            placesIn(current).map(({ repo, dir }) => ({
              uri: `file:///workspace/${dir}`,
              name: repo.slug,
            })),
          ),
        ),
        sample: (request) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const choice = choiceOf(current);

            if (choice === null)
              return yield* new McpThread.McpThreadError({ message: "No model is set." });

            const info = (yield* mayUse(current, choice.credentialId))
              ? yield* credentials.getByName(choice.credentialId).info()
              : null;

            if (
              info === null ||
              info.provider === "claude-subscription" ||
              info.provider === "antigravity-subscription"
            ) {
              return yield* new McpThread.McpThreadError({
                message: "Sampling needs an API-key or Codex credential on this thread.",
              });
            }

            return yield* sample(
              info.provider,
              choice.model,
              {
                grant: grantOf(choice.credentialId),
                runPromise: (effect) => Effect.runPromiseWith(runtime)(effect),
              },
              request,
            ).pipe(
              Effect.mapError((cause) => new McpThread.McpThreadError({ message: cause.message })),
            );
          }),
        // The next turn opens a new Pi session, which lists the tools again.
        toolsChanged: Effect.sync(() => {
          live = null;
        }),
      });

      polling.run = mcp.pollTasks.pipe(Effect.ignore);

      /**
       * One GitHub API request through this chat's Egress, which adds the token. The answer
       * comes back whatever its status. As the agent, the chat's controls apply; as the
       * system (a step the owner asked for), they do not.
       */
      const callAs =
        (who: "agent" | "system", server: GitServer): GitHubWork.Call =>
        (method, path, body) =>
          Effect.gen(function* () {
            const current = yield* meta;

            const props = {
              projectId: current.summary.projectId,
              threadId: current.summary.id,
              extraHosts: [],
            };

            const request = HttpClientRequest.make(method)(GitServers.apiUrl(server, path), {
              headers: {
                accept:
                  server.kind === "gitlab" ? "application/json" : "application/vnd.github+json",
                "user-agent": "farstep",
              },
            });

            const proxy = yield* loopback(
              InterceptProps.cases.Egress.make({ ...props, system: who === "system" }),
            );

            const response = yield* proxy.fetch(
              body === null
                ? request
                : HttpClientRequest.bodyText(request, JSON.stringify(body), "application/json"),
            );

            return { status: response.status, text: yield* response.text };
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({ status: 502, text: `The request failed: ${String(error)}` }),
            ),
          );

      /** The Git hosts of the project's repositories, for the agent or for the system. */
      const hostsFor = (who: "agent" | "system", current: Meta): ReadonlyArray<Host> =>
        GitServers.serversOf(current.context?.repositories ?? []).map((server) =>
          GitServers.hostOf(server, callAs(who, server)),
        );

      /** The host of a repository that is not stored in Farstep. */
      const hostOf = (who: "agent" | "system", repo: Repository) => {
        const server = serverOf(repo) ?? GITHUB;

        return GitServers.hostOf(server, callAs(who, server));
      };

      /** One request with this chat's access, for files. */
      const openFiles: CodeSource.Open = (url, body) =>
        Effect.gen(function* () {
          const current = yield* meta;

          const proxy = yield* loopback(
            InterceptProps.cases.Egress.make({
              projectId: current.summary.projectId,
              threadId: current.summary.id,
              extraHosts: [],
            }),
          );

          const {
            ok,
            status,
            headers,
            body: files,
          } = yield* Effect.promise(() =>
            proxy.raw.fetch(url, {
              method: body === null ? "GET" : "POST",
              headers: { host: new URL(url).host, "user-agent": "farstep" },
              body,
              redirect: "manual",
            }),
          );

          return {
            ok,
            status,
            location: headers.get("location"),
            // SAFETY: the body of a response from the network is a stream of bytes.
            body: files as ReadableStream<Uint8Array<ArrayBuffer>> | null,
          };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.as(Effect.logWarning("code: request failed", cause), {
              ok: false,
              status: 502,
              location: null,
              body: null,
            }),
          ),
        );

      /** Null for a host whose files are read in a workspace. */
      const codeSourceOf = (repo: Repository) => {
        if (isStored(repo)) return CodeSource.stored(openFiles, repo.slug);

        const server = serverOf(repo) ?? GITHUB;

        return server.kind === "gitlab"
          ? null
          : CodeSource.github(
              callAs("agent", server),
              openFiles,
              (path) => GitServers.apiUrl(server, path),
              repo.slug,
            );
      };

      /** Made at the first look: most threads read their code in a workspace. */
      let codeFiles: CodeFiles.CodeFiles | null = null;

      /**
       * The repositories looked at in the turn, and whether their files are here. `readers` has one
       * for each set of repositories: to make it reads their whole list of files.
       */
      let lookedAt: {
        readonly turn: string | null;
        readonly fits: Map<string, boolean>;
        readonly readers: Map<string, CodeFiles.Reader<RuntimeContext>>;
      } | null = null;

      const codeLock = yield* Semaphore.make(1);

      /**
       * The project's code for the project chat, as it is when the turn first looks at it. Between
       * turns `asker` stands for the turn: the side chat gives one for each question.
       */
      const codeAt = (path: string, asker: string | null = null) =>
        Effect.gen(function* () {
          const current = yield* meta;

          if (!readsCode(current)) return null;

          const places = placesIn(current);
          const needed = CodeFiles.rootsFor(places, path);

          if (needed === null) return null;

          codeFiles ??= CodeFiles.make(state.raw.storage.sql);

          const turn = current.turn?.requestId ?? asker;

          if (lookedAt === null || lookedAt.turn !== turn) {
            lookedAt = { turn, fits: new Map(), readers: new Map() };
            codeFiles.tidy(places.map(({ repo }) => repo.slug));
          }

          const key = JSON.stringify(needed);
          const made = lookedAt.readers.get(key);

          if (made !== undefined) return made;

          const roots: Array<CodeFiles.Root<RuntimeContext>> = [];

          for (const { repo, dir } of needed) {
            const source = codeSourceOf(repo);

            if (source === null) return null;

            const root = { slug: repo.slug, dir, source };

            const fits =
              lookedAt.fits.get(repo.slug) ??
              (yield* codeFiles.sync(root).pipe(
                Effect.timeout(CODE_WAIT),
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.as(
                    Effect.logInfo(
                      `thread ${current.summary.id}: code read in the workspace: ${error.message}`,
                    ),
                    false,
                  ),
                ),
              ));

            lookedAt.fits.set(repo.slug, fits);

            if (!fits) return null;

            roots.push(root);
          }

          const reader = codeFiles.reader(roots);

          lookedAt.readers.set(key, reader);

          return reader;
        }).pipe(Semaphore.withPermit(codeLock));

      /** The conversation as text, for a model that only reads it. */
      const conversationText = Effect.gen(function* () {
        const current = yield* meta;

        // A long thread's newest part is enough to answer from.
        const entries = yield* entriesAfter(Math.max(0, current.seq - 400), 500);

        return conversationLines(entries).join("\n\n");
      });

      const askBeside = (
        ask: { readonly question: string; readonly earlier: ReadonlyArray<AsideTurn> },
        candidates: ReadonlyArray<{
          readonly id: string;
          readonly provider: PiProvider;
          readonly model: string;
        }>,
        author: Author | undefined,
      ) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const controls = controlsOf(current);
          const choice = choiceOf(current);
          const { kind } = current.summary;
          const asker = crypto.randomUUID();

          // The agent's own sign-in, as the space has it now.
          const own =
            choice === null || !(yield* mayUse(current, choice.credentialId))
              ? null
              : yield* credentials.getByName(choice.credentialId).info();

          // A chat with no repository has files only when its agent made a workspace before.
          const files =
            decide(controls, "read") === "allow" &&
            current.context !== null &&
            current.summary.folder === undefined &&
            ((current.context.repositories ?? []).length > 0 ||
              (yield* box.running) ||
              (yield* savedSnapshot) !== null);

          // A question that nobody sees cannot be asked here, so "ask" leaves the tool out too.
          const web = decide(controls, "web_search") === "allow";
          const places = files && kind === "worker" ? placesIn(current) : [];

          const inWorkspace = (
            script: string,
            env: Readonly<Record<string, string>> | undefined = undefined,
          ) =>
            Effect.gen(function* () {
              // While the agent works its workspace is up, and is not to be touched.
              if (prepared === null || !(yield* box.running))
                yield* ensureContainer(own?.provider ?? "openrouter-key");

              yield* touch;

              return yield* shIn(script, env, Duration.seconds(Aside.ASIDE_SECONDS + 30));
            });

          const prompt = Aside.asidePrompt(yield* conversationText, ask.earlier, ask.question);

          if (files && choice !== null && own?.provider === "claude-subscription") {
            const said = yield* grantOf(choice.credentialId).pipe(
              Effect.flatMap((grant) =>
                AccessGrant.guards.ClaudeToken(grant)
                  ? inWorkspace(Aside.claudeScript({ model: choice.model, prompt, places, web }), {
                      CLAUDE_CODE_OAUTH_TOKEN: grant.token,
                      IS_SANDBOX: "1",
                    })
                  : Effect.fail(new AdapterError({ message: "wrong grant", retryable: false })),
              ),
              Effect.map(({ output }) => Aside.claudeAnswer(output)),
              Effect.catch((error) =>
                Effect.as(Effect.logWarning(`side chat: ${error.message}`), null),
              ),
            );

            if (said?.usage) yield* recordUsage(said.usage, { model: choice.model, author });

            if (said !== null && said.answer !== null)
              return { answer: said.answer, looked: said.looked };
          }

          const hooked = current.context?.claude?.hooks?.includes("PreToolUse") === true;

          for (const candidate of candidates) {
            // The thread's own model where its sign-in can be asked from here.
            const model =
              choice !== null && candidate.id === choice.credentialId
                ? choice.model
                : candidate.model;

            const looked: Array<string> = [];

            const tools = AsideTools.make(
              {
                code: (path) => codeAt(path, asker),
                sh: inWorkspace,
                blocked: (tool, input) =>
                  !hooked
                    ? Effect.succeed(null)
                    : inWorkspace(
                        Customize.hookCommand(
                          "PreToolUse",
                          tool,
                          JSON.stringify({
                            session_id: current.summary.id,
                            cwd: "/workspace",
                            hook_event_name: "PreToolUse",
                            tool_name: tool,
                            tool_input: input,
                          }),
                        ),
                      ).pipe(Effect.map(({ output }) => Customize.hookOutcome(output).block)),
                places,
                search: web
                  ? (query) =>
                      grantOf(candidate.id).pipe(
                        Effect.flatMap((grant) => Web.search(grant, model, query)),
                        Effect.catch((error) =>
                          Effect.succeed(`Web search failed: ${error.message}`),
                        ),
                      )
                  : null,
              },
              files,
            );

            const answer = yield* lookAndAnswer(candidate.provider, model, grantOf(candidate.id), {
              system: Aside.asideSystem(files ? "tools" : "none"),
              user: prompt,
              tools,
              seconds: Aside.ASIDE_SECONDS,
              onCall: (name, args) => void looked.push(Aside.lookedAt(name, args)),
              onUsage: (usage) => recordUsage(usage, { model, author }),
            }).pipe(
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning(`side chat: ${candidate.provider}: ${error.message}`),
                  "",
                ),
              ),
            );

            if (answer !== "") return { answer, looked };
          }

          return null;
        });

      const landMethod = kv
        .get(MergeMethodSetting, LAND_METHOD)
        .pipe(Effect.map(Option.getOrElse(() => "auto" as const)));

      const showRefused = (reason: string) =>
        Effect.gen(function* () {
          // A message waits, and its turn takes the state: the reason must not go with it.
          if ((yield* meta).queue.length > 0)
            yield* append(Entry.cases.Notice.make({ id: "", at: 0, text: reason }));

          yield* waitWithChange(reason, "host");
        });

      /** A merge ended with the change in: what the thread does next. */
      const closeLanded = Effect.gen(function* () {
        // Its deploy can begin now, and the thread goes on after it.
        const waits = yield* selfWake.merged;

        // An agent asked to merge one change, and another one still waits for the owner.
        const rest = changesOf((yield* meta).summary).some((change) => change.state === "open");

        if ((yield* meta).queue.length > 0) {
          yield* setState("Idle");
          yield* kick;

          return;
        }

        if (rest) {
          yield* setState("ReadyForReview");

          return;
        }

        if (waits) {
          yield* setState("Working");
          yield* showWait;

          return;
        }

        yield* setState("Resolved");
        yield* dropBox;
      });

      /** The change is merged or closed: no card of its own thread asks to merge it any more. */
      const closeOwnCards = (change: ThreadChange, now: ThreadChange["state"]) =>
        Effect.gen(function* () {
          const end = Settled.ofChange(now);

          if (end !== null)
            yield* closeMergeCards((yield* meta).summary.id, change.repository, end);
        });

      /** One change is in, with the commit that its host names. The others may still wait. */
      const markMerged = (change: ThreadChange, by: string | undefined, head = change.head) =>
        Effect.gen(function* () {
          const merged = {
            state: "merged" as const,
            ...(by === undefined ? undefined : { mergedBy: by }),
          };

          const summary = yield* editChange(
            change.repository,
            head === undefined ? merged : { ...merged, head },
          );

          yield* noted(
            changesOf(summary).length > 1
              ? `Merged the change to ${change.repository}.`
              : "Merged.",
          );
          yield* closeOwnCards(change, "merged");
        });

      /** Someone merged, closed or opened a pull request again on its host: follow that. */
      const followPull = (asked: ThreadChange, pull: Pull, noun: string) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;

          // The host took its time: the thread can have another change by now.
          const change = changesOf(summary).find((item) => item.url === asked.url);
          const news = change === undefined ? null : PullNews.newsOf(change, pull, noun);

          // A merge that Farstep does itself says how it ends.
          if (change === undefined || news === null || summary.state === "Landing") return;

          if (news.state === "merged") yield* markMerged(change, mergedOn(pull), pull.head);
          else {
            yield* editChange(change.repository, { state: news.state, head: pull.head });
            yield* noted(news.text);
            yield* closeOwnCards(change, news.state);
          }

          yield* keepPullNews(news.text);

          const now = yield* meta;

          const next = PullNews.nextOf(
            news,
            now.summary,
            now.turn !== null || now.queue.length > 0,
            (yield* stuckBy) !== null,
          );

          if (next === "land") yield* closeLanded;

          if (next === "ReadyForReview" || next === "Idle") yield* setState(next);

          if (news.state === "open") yield* autoFixArm.run;
        });

      /** The checks that the project's own code sets. With no answer, the merge asks the project again. */
      const actionChecks = (projectId: string, repository: string, sha: string) =>
        upcallAsk(projectId, UpcallBody.cases.ActionChecks.make({ repository, sha })).pipe(
          Effect.map((text) =>
            Option.getOrElse(
              Schema.decodeUnknownOption(Schema.fromJsonString(EventActions.ActionChecks))(text),
              () => [],
            ),
          ),
        );

      /**
       * The checks of a pull request's commit. All that asks its host reads them here, so what
       * one reader sees is on the change for the others, and for the lists of threads.
       */
      const readChecks = (at: PullAt, url: string | null, sha: string) =>
        Effect.gen(function* () {
          const ci = EventActions.withActions(
            yield* at.host.ci(at.slug, sha),
            yield* actionChecks((yield* meta).summary.projectId, at.slug, sha),
          );

          const checks = {
            sha,
            state: ci.state,
            at: Date.now(),
            ...(ci.state === "pending" && ci.waits ? { waits: true } : undefined),
          };

          const change = openAt((yield* meta).summary, url);

          if (change !== undefined && PullNews.isNewResult(change.checks, checks))
            yield* editChange(change.repository, { checks }, true);

          const open = changesOf((yield* meta).summary).filter((item) => item.state === "open");

          if (open.length > 0 && open.every((item) => item.checks?.state === "success"))
            yield* unstick("checks");

          return ci;
        });

      /** Keep what the checks of an open pull request say, when nothing read them lately. */
      const followChecks = (found: PullAt, url: string | null, sha: string, told: boolean) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;
          const change = openAt(summary, url);

          if (
            change !== undefined &&
            PullNews.checksDue(change.checks, sha, told, summary.updatedAt, Date.now())
          )
            yield* readChecks(found, url, sha);
        });

      let askedHostsAt = 0;

      /**
       * Read from their hosts what became of the thread's pull requests. `told`: a webhook says
       * that something changed. Without one, a look a moment ago is enough.
       */
      const lookAtPulls = (told: boolean) =>
        Effect.gen(function* () {
          if (!told && Date.now() - askedHostsAt < PullNews.LOOK_MS) return;

          askedHostsAt = Date.now();

          // A pull request from before auto-fix was on for every thread.
          yield* autoFixArm.begin;

          const current = yield* meta;
          const hosts = hostsFor("system", current);

          for (const change of changesOf(current.summary)) {
            const found = change.state === "merged" ? null : pullAt(hosts, change.url);

            if (found !== null)
              yield* found.host.pull(found.slug, found.number).pipe(
                Effect.tap((pull) => followPull(change, pull, found.host.noun)),
                Effect.flatMap((pull) => followChecks(found, change.url, pull.head, told)),
                Effect.catchTag("HostRefused", (refused) =>
                  Effect.logWarning(`thread: ${found.slug} not read`, refused.message),
                ),
              );
          }
        });

      /**
       * Merge the thread's change into the default branch of a repository stored
       * in Farstep, the way the project prefers, from a fresh clone of the repository in a
       * container that no agent uses. The branch comes from the thread's own copy (or
       * from the repository itself, for a thread from before the copies). Both stay until
       * the answer is saved (`dropMergedCopy`): when it is lost, the same merge runs again, finds
       * its work in the base and says so. The exit code says what stopped it: 4 a conflict,
       * 5 a push that the repository did not take, 6 another commit than `head`.
       */
      const mergeStored = (current: Meta, change: ThreadChange, head: string) =>
        Effect.gen(function* () {
          const by = current.context?.commit ?? DEFAULT_COMMIT;
          const message = `${current.summary.title}\n\n${current.summary.report?.summary.slice(0, 4000) ?? ""}`;
          const copy = codeForkRemote(change.repository, current.summary.id);

          const script = [
            `git clone -q ${quote(codeRemote(change.repository))} /tmp/farstep-land 2>&1 || exit 3`,
            "cd /tmp/farstep-land",
            `git checkout -q -B ${quote(change.base)} ${quote(`origin/${change.base}`)} 2>&1 || exit 3`,
            `git fetch -q ${quote(copy)} ${quote(change.branch)} 2>/dev/null || git fetch -q origin ${quote(change.branch)} 2>&1 || exit 3`,
            `[ "$(git rev-parse FETCH_HEAD)" = ${quote(head)} ] || exit 6`,
            ...MergeMethod.gitSteps(
              MergeMethod.localWay(yield* landMethod),
              `git -c user.name=${quote(by.name)} -c user.email=${quote(by.email)}`,
              quote(change.base),
              quote(message),
            ),
            `git push -q origin ${quote(`HEAD:refs/heads/${change.base}`)} 2>&1 || exit 5`,
            'echo "merged:$(git rev-parse HEAD)"',
          ].join("\n");

          const out = yield* merges.getByName(current.summary.id).run({
            projectId: current.summary.projectId,
            threadId: current.summary.id,
            size: current.context?.size,
            script,
          });

          return {
            exitCode: out.exitCode,
            commit: /^merged:([0-9a-f]{40,64})$/m.exec(out.stdout)?.[1] ?? null,
            detail: `${out.stdout}${out.stderr}`.trim().slice(0, 400),
          };
        });

      /** The change is in, and that is saved: its thread needs its copy of the repository no more. */
      const dropMergedCopy = (change: ThreadChange) =>
        Effect.gen(function* () {
          const { queue, summary, turn } = yield* meta;

          // It works again already, and pushes to that copy.
          if (turn !== null || queue.length > 0) return;

          const proxy = yield* loopback(
            InterceptProps.cases.Egress.make({
              projectId: summary.projectId,
              threadId: summary.id,
              extraHosts: [],
              system: true,
            }),
          );

          yield* proxy.fetch(
            HttpClientRequest.delete(codeForkRemote(change.repository, summary.id)),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: copy of a merged change stays", cause),
          ),
        );

      /** Keep what a push said about the change to one repository. */
      const keepWork = (repo: Repository, url: string | null, work: WorkTree.Work) =>
        Effect.gen(function* () {
          if (isStored(repo))
            yield* keepDiff(repo.slug, work, (yield* storedDiffOf(repo.slug)).description);

          yield* editChange(repo.slug, { ...work.change, url });
        });

      /** Bring a change up to date with its base, in the thread's own checkout. */
      const followFor = (change: ThreadChange) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const { branch } = current.summary;

          const place = placesIn(current).find((item) =>
            sameRepo(item.repo.slug, change.repository),
          );

          if (place === undefined || branch === null || change.head === undefined)
            return {
              state: "failed" as const,
              reason: `${change.repository} is not in the project any more.`,
            };

          // No model runs: the key names the hosts that the workspace may reach.
          yield* ensureContainer("openrouter-key");

          const { head } = change;
          const out = yield* asStep((env) => shIn(WorkTree.catchUp(place, branch, head), env));
          const said = WorkTree.caughtUp(out.output);

          switch (said) {
            case "current":
            case "later":
              return { state: said };
            case "conflict":
              yield* editChange(change.repository, { baseState: "conflict" });

              return { state: said, base: change.base || place.repo.defaultBranch };
            case "updated":
            case "moved": {
              const work = yield* pushWork(place, branch);

              if (work === null || work.problem !== null)
                return {
                  state: "failed" as const,
                  reason: `The change could not be brought up to date: ${work?.problem ?? "it has no commits."}`,
                };

              yield* keepWork(place.repo, change.url, work);

              return said === "moved"
                ? { state: said }
                : { state: said, head: work.change.head ?? "" };
            }

            case "branch":
            case "dirty":
            case null:
              return {
                state: "failed" as const,
                reason: `The change could not be brought up to date: the workspace has other work in ${change.repository}.`,
              };
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: change not brought up to date", cause).pipe(
              Effect.as({ state: "later" as const }),
            ),
          ),
        );

      /** The checks of one commit, as the system: the chat's controls are about the agent. */
      const checksOf = (
        repository: string,
        url: string | null,
        sha: string,
      ): Effect.Effect<After | null, never, RuntimeContext> =>
        Effect.gen(function* () {
          const { projectId } = (yield* meta).summary;
          const pull = pullAt(hostsFor("system", yield* meta), url);

          const {
            state: found,
            checks,
            waits,
          }: SomeCi = pull === null
            ? yield* Schema.decodeUnknownEffect(Schema.fromJsonString(CheckSummary))(
                yield* upcallAsk(
                  projectId,
                  UpcallBody.cases.CommitChecks.make({ repository, sha }),
                ),
              )
            : yield* readChecks(pull, url, sha);

          return {
            state: found,
            waits: waits === true,
            text: checks
              .filter((check) => check.state === "failure")
              .map((check) => `- ${check.name} failed`)
              .join("\n"),
          };
        }).pipe(Effect.catch(() => Effect.succeed(null)));

      /** One try to merge exactly this commit, for the merge queue. */
      const mergeQueued = (
        change: ThreadChange,
        { head: commit, asIs = false }: Ticket,
      ): Effect.Effect<MergeTicket.Merging, never, RuntimeContext> =>
        Effect.gen(function* () {
          if (change.url === null) {
            const out = yield* mergeStored(yield* meta, change, commit);

            switch (out.exitCode) {
              case 0:
                return { state: "merged" as const, commit: out.commit };
              case 4:
                yield* editChange(change.repository, { baseState: "conflict" });

                return { state: "conflict" as const, base: change.base };
              case 6:
                return { state: "moved" as const };
              default:
                return {
                  state: "refused" as const,
                  reason: `The merge did not finish: ${out.detail || `exit ${out.exitCode}`}`,
                };
            }
          }

          const found = pullAt(hostsFor("system", yield* meta), change.url);

          if (found === null)
            return { state: "refused" as const, reason: `Farstep cannot merge ${change.url}.` };

          const pull = yield* found.host.pull(found.slug, found.number);

          if (pull.state === "merged")
            return { state: "merged" as const, commit: pull.mergeCommit };

          if (pull.state !== "open")
            return {
              state: "refused" as const,
              reason: `The ${found.host.noun} ${pull.url} is ${pull.state === "draft" ? "a draft" : "closed"}.`,
            };

          // The host may merge it later only for a person who insists: a grant can be over then.
          const outcome = yield* found.host.merge(pull, yield* landMethod, commit, !asIs);

          return outcome === "waiting"
            ? { state: "waiting" as const }
            : { state: "merged" as const, commit: yield* mergeCommitOf(found) };
        }).pipe(
          Effect.catchTag("HostRefused", (refused) =>
            Effect.succeed({
              state: "refused" as const,
              reason: `The merge of the change to ${change.repository} was refused: ${refused.message}`,
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("thread: queued merge failed", cause).pipe(
              Effect.as({ state: "waiting" as const }),
            ),
          ),
        );

      const notLater: MergeTicket.Deps["notLater"] = ({ repository }) =>
        Effect.gen(function* () {
          const current = yield* meta;

          const change = changesOf(current.summary).find((item) =>
            sameRepo(item.repository, repository),
          );

          const found = pullAt(hostsFor("system", current), change?.url ?? null);

          if (found === null) return null;

          const stays = (why: string) =>
            `${found.host.name} can still merge ${change?.url} by itself. Turn off its auto-merge there. Farstep could not: ${why}`;

          return yield* found.host.notLater(found.slug, found.number).pipe(
            Effect.as(null),
            Effect.catchTag("HostRefused", (refused) => Effect.succeed(stays(refused.message))),
            Effect.catchCause((cause) =>
              Effect.logWarning("thread: auto-merge not turned off", cause).pipe(
                Effect.as(stays(`${found.host.name} did not answer.`)),
              ),
            ),
          );
        });

      const queued = MergeTicket.make({
        kv,
        now: () => Date.now(),
        thread: Effect.gen(function* () {
          const { summary, turn, queue } = yield* meta;

          return { summary, busy: turn !== null || queue.length > 0 };
        }),
        follow: followFor,
        checks: (change, commit) => checksOf(change.repository, change.url, commit),
        mayMerge: (ticket, last) =>
          Effect.gen(function* () {
            const { summary } = yield* meta;

            const answer = yield* upcallAsk(
              summary.projectId,
              UpcallBody.cases.MayMerge.make({
                threadId: summary.id,
                repository: ticket.repository,
                ticket: ticket.id,
                last,
              }),
            );

            return answer === "" ? null : answer;
          }),
        merge: mergeQueued,
        notLater,
        ended: (ticket, head, result) =>
          Effect.gen(function* () {
            const { summary } = yield* meta;

            return yield* upcallChecked(
              summary.projectId,
              "merge upcall",
              UpcallBody.cases.MergeEnded.make({
                threadId: summary.id,
                repository: ticket.repository,
                ticket: ticket.id,
                head,
                result,
              }),
            );
          }),
        showLanding: (on) => Effect.asVoid(setState(on ? "Landing" : "ReadyForReview")),
        finish: (change, { by }) =>
          markMerged(change, by).pipe(
            Effect.andThen(closeLanded),
            Effect.andThen(change.url === null ? dropMergedCopy(change) : Effect.void),
          ),
        refused: showRefused,
        later: (after) => landArm.look(after),
      });

      const landing = yield* Alchemy.makeCallback(
        "land",
        // Checks can take a while. Each look is a job of its own, because an object runs one job
        // at a time: a turn runs between two.
        Effect.fn(function* () {
          if (yield* queued.look) return;

          // A merge from before the queue: nothing merges it any more, so it must not look so.
          yield* state.storage.delete(OLD_LANDING);

          if ((yield* meta).summary.state === "Landing") yield* setState("ReadyForReview");
        }, Effect.orDie),
      );

      /** The change to a repository, or the one that stands for all. */
      const changeIn = (current: Meta, repository: string | undefined) => {
        const changes = changesOf(current.summary);

        return repository === undefined
          ? mainChangeOf(changes)
          : changes.find((change) => sameRepo(change.repository, repository));
      };

      const storedDiffOf = (repository: string) =>
        Effect.gen(function* () {
          const kept = yield* kv.get(StoredDiff, diffKey(repository));

          return Option.getOrElse(
            Option.isSome(kept) ? kept : yield* kv.get(StoredDiff, OLD_DIFF),
            (): typeof StoredDiff.Type => ({ patch: "", truncated: false }),
          );
        });

      /**
       * The branch's diff for review. With a pull request, its files (they stay
       * after a merge deletes the branch); without one, the branch against the
       * repository's default branch.
       */
      /** What the last turn changed. Read from the workspace, where work in progress is too. */
      const turnDiff = (current: Meta, repository: string | undefined) =>
        Effect.gen(function* () {
          const { branch } = current.summary;
          const places = placesIn(current);
          const wanted = repository ?? changeIn(current, undefined)?.repository;

          const place =
            wanted === undefined
              ? places[0]
              : places.find((item) => sameRepo(item.repo.slug, wanted));

          if (place === undefined || branch === null)
            return { diff: null, problem: "This thread has no repository." };

          const mark = (yield* lastMarks)?.[place.repo.slug];

          const kept =
            mark !== undefined && (yield* box.running)
              ? yield* readTurnDiff(place, branch, mark)
              : Option.getOrNull(yield* kv.get(StoredDiff, turnDiffKey(place.repo.slug)));

          if (kept === null)
            return { diff: null, problem: "The last turn's changes are not known yet." };

          const change = { repository: place.repo.slug, base: "your last message", branch };

          return { diff: Diff.ofPatch(change, kept.patch, kept.truncated), problem: null };
        }).pipe(
          Effect.catch(() =>
            Effect.succeed({ diff: null, problem: "The workspace did not answer. Try again." }),
          ),
        );

      /** `key`: one change of all that the thread made, as `changeKey` names it. */
      const readDiff = (
        current: Meta,
        repository: string | undefined,
        key: string | undefined = undefined,
      ) =>
        Effect.gen(function* () {
          const earlier = earlierOf(current.summary).find((item) => changeKey(item) === key);

          const change =
            key === undefined
              ? changeIn(current, repository)
              : (earlier ?? changesOf(current.summary).find((item) => changeKey(item) === key));

          if (key !== undefined && change === undefined)
            return { diff: null, problem: "This thread has no such change." };

          const pull = pullAt(hostsFor("agent", current), change?.url ?? null);

          if (pull !== null)
            return { diff: yield* pull.host.pullDiff(pull.slug, pull.number), problem: null };

          // A repository stored in Farstep: the diff the thread kept at its last push.
          if (change !== undefined && change.url === null) {
            const stored =
              earlier === undefined
                ? yield* storedDiffOf(change.repository)
                : Option.getOrNull(
                    yield* kv.get(StoredDiff, endedDiffKey(change.repository, changeKey(change))),
                  );

            if (stored === null)
              return { diff: null, problem: "Farstep did not keep the diff of this change." };

            return { diff: Diff.ofPatch(change, stored.patch, stored.truncated), problem: null };
          }

          const primary = current.context?.repositories[0];
          const branch = current.summary.branch;

          if (primary === undefined)
            return { diff: null, problem: "This thread has no repository." };

          if (repositoryHost(primary) !== "github")
            return { diff: null, problem: "There are no pushed changes to review yet." };

          if (branch === null) return { diff: null, problem: "This thread has no branch yet." };

          const diff = yield* hostOf("agent", primary).branchDiff(
            primary.slug,
            primary.defaultBranch,
            branch,
          );

          return { diff, problem: null };
        });

      /** `readDiff` for the page of the change: its text and commits, and the files without lines. */
      const readAbout = (current: Meta, repository: string | undefined, key: string | undefined) =>
        Effect.gen(function* () {
          const read = yield* readDiff(current, repository, key);
          const files = read.diff?.files.map((file) => ({ ...file, patch: null })) ?? [];
          const answer = { ...read, diff: read.diff === null ? null : { ...read.diff, files } };

          const earlier = earlierOf(current.summary).find((item) => changeKey(item) === key);

          const change =
            key === undefined
              ? changeIn(current, repository)
              : (earlier ?? changesOf(current.summary).find((item) => changeKey(item) === key));

          if (change === undefined) return answer;

          const pull = pullAt(hostsFor("agent", current), change.url);

          if (pull !== null) {
            const [found, commits] = yield* Effect.all(
              [
                pull.host.pull(pull.slug, pull.number),
                pull.host.commits(pull.slug, pull.number).pipe(Effect.orElseSucceed(() => [])),
              ],
              { concurrency: 2 },
            );

            return { ...answer, about: { description: found.body, commits } };
          }

          const stored =
            earlier === undefined
              ? yield* storedDiffOf(change.repository)
              : Option.getOrNull(
                  yield* kv.get(StoredDiff, endedDiffKey(change.repository, changeKey(change))),
                );

          const { report } = current.summary;
          // A change from before its text was kept has the words of the thread's last report.
          const said = earlier === undefined && report?.outcome === "done" ? report.summary : "";

          return {
            ...answer,
            about: { description: stored?.description ?? said, commits: stored?.commits ?? [] },
          };
        });

      /** Do what auto-fix decided about one change, and remember it. "stop": `ended` says why. */
      const autoFixStep = <E>(
        repository: string,
        decision: AutoFix.Decision,
        ended: Effect.Effect<void, E, RuntimeContext>,
      ) => {
        const keep = (seen: AutoFix.Seen) =>
          meta.pipe(
            Effect.tap((latest) => saveMeta(withSeen(latest, repository, seen))),
            Effect.map((latest) => changesOf(latest.summary).length > 1),
          );

        return Match.valueTags(decision, {
          Stop: () => ended.pipe(Effect.as("stop" as const)),
          Wait: ({ seen }) => keep(seen).pipe(Effect.as("again" as const)),
          GiveUp: ({ seen }) =>
            Effect.gen(function* () {
              const several = yield* keep(seen);
              const text = `Auto-fix tried ${AutoFix.MAX_CI_ROUNDS} times and the checks still fail${several ? ` in ${repository}` : ""}.`;

              yield* noted(text);
              yield* waitWithChange(text, "checks");

              return "again" as const;
            }),
          Fix: ({ seen, requestId, prompt, notice }) =>
            Effect.gen(function* () {
              yield* keep(seen);
              yield* enqueue(
                "auto-fix",
                requestId,
                prompt,
                Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
              );

              return "again" as const;
            }),
        });
      };

      /** One look at one pull request for auto-fix. "stop": it is merged or closed. */
      const takenComments = kv
        .get(Schema.Array(Schema.String), TAKEN_COMMENTS)
        .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])));

      const autoFixPull = (current: Meta, change: ThreadChange, found: PullAt) =>
        Effect.gen(function* () {
          const { host } = found;
          const { repository } = change;
          const seen = seenOf(current, repository);
          const pull = yield* host.pull(found.slug, found.number);

          const [ci, remarks] = yield* Effect.all(
            [
              readChecks(found, change.url, pull.head),
              host.remarks(found.slug, found.number, seen.since),
            ],
            { concurrency: 2 },
          );

          const taken = yield* takenComments;

          const decision = AutoFix.decide(
            {
              pull,
              checks: ci.checks,
              // A comment that called the agent is a message of its own.
              remarks: remarks.filter((remark) => !taken.includes(commentKey(remark))),
            },
            seen,
            pull.url,
          );

          // The host took its time: the owner may have turned this off, resolved the thread or written.
          const now = yield* meta;

          if (!autoFixes(now.summary) || now.summary.state === "Resolved") return "stop" as const;

          if (
            seenOf(now, repository).since !== seen.since ||
            now.turn !== null ||
            now.queue.length > 0 ||
            now.summary.state === "Landing"
          )
            return "again" as const;

          // Stop: someone merged or closed it on the host.
          return yield* autoFixStep(repository, decision, followPull(change, pull, host.noun));
        }).pipe(Effect.catch(() => Effect.succeed("again" as const)));

      /** One look at the pull requests for auto-fix; queues a turn when CI failed or a review came in. */
      const autoFixOnce = Effect.gen(function* () {
        const first = yield* meta;
        const { summary } = first;
        const hosts = hostsFor("agent", first);

        const pulls = changesOf(summary).flatMap((change) => {
          const found = change.state === "open" ? pullAt(hosts, change.url) : null;

          return found === null ? [] : [{ change, found }];
        });

        if (!autoFixes(summary) || summary.kind !== "worker" || summary.state === "Resolved")
          return "stop" as const;

        let next: "stop" | "again" = "stop";

        // At a usage limit the turn would fail, and the failure or comment would count as handled.
        if (
          summary.state === "WaitingOnYou" &&
          summary.waitingReason?.startsWith(Fault.LIMIT_TITLE) === true
        )
          return "again" as const;

        for (const { change, found } of pulls) {
          const current = yield* meta;

          // Look again after the running turn (or the merge) ends.
          if (
            current.turn !== null ||
            current.queue.length > 0 ||
            current.summary.state === "Working" ||
            current.summary.state === "Landing"
          )
            return "again" as const;

          if ((yield* autoFixPull(current, change, found)) === "again") next = "again";
        }

        return next;
      });

      const autoFixJob = yield* Alchemy.makeCallback(
        "autofix",
        Effect.fn(function* () {
          if ((yield* autoFixOnce) === "stop") yield* autoFixArm.stop;
        }),
      );

      autoFixArm.run = Effect.gen(function* () {
        const current = yield* meta;
        const { summary } = current;

        if (
          summary.kind !== "worker" ||
          summary.state === "Resolved" ||
          !autoFixes(summary) ||
          !changesOf(summary).some((change) => change.state === "open" && change.url !== null)
        )
          return;

        // Now, not at the first look: a comment from before that look must count.
        if (current.autoFix === undefined)
          yield* saveMeta({ ...current, autoFix: AutoFix.fresh(Date.now()) });

        yield* autoFixJob
          .schedule("watch", { every: AutoFix.INTERVAL, payload: null })
          .pipe(Effect.ignore);
      });
      autoFixArm.begin = Effect.flatMap(meta, (current) =>
        current.autoFix === undefined ? autoFixArm.run : Effect.void,
      );
      autoFixArm.stop = autoFixJob.cancel("watch").pipe(Effect.ignore);

      /** Auto-fix after a restore: from now on, and only here if no other Farstep does the same. */
      const lookAgain = (elsewhere: boolean) =>
        Effect.gen(function* () {
          const current = yield* meta;
          const open = changesOf(current.summary).filter(({ state: now }) => now === "open");

          if (current.summary.kind !== "worker" || open.length === 0) return;

          if (elsewhere && open.some(({ url }) => url !== null))
            yield* setSummary({ autoFix: false });

          const now = Date.now();

          yield* saveMeta({
            ...(yield* meta),
            autoFix: AutoFix.fresh(now),
            autoFixOf: open.map(({ head, repository, url }) => ({
              repository,
              seen: AutoFix.afterRestore(now, url === null ? (head ?? null) : null),
            })),
          });
          yield* autoFixArm.run;
        });

      /** The thread is at work again after it was resolved, with the messages that wait in it. */
      const openAgain = (next: ThreadState) =>
        Effect.gen(function* () {
          yield* setState(next);
          yield* autoFixArm.run;

          if ((yield* meta).queue.length > 0) yield* kick;
        });

      /** Starts a message that is in the queue. A person who writes in a resolved thread opens it. */
      const startSent = (source: MessageSource) =>
        Effect.gen(function* () {
          const { summary } = yield* meta;

          if (summary.state === "Resolved" && (source === "person" || source === "app"))
            yield* openAgain("Idle");
          else yield* kick;
        });

      landArm.look = (after) =>
        landing
          // `progress`: a look that plans the next one is not a failed try, so no backoff.
          .schedule("land", { after, payload: null, progress: Date.now() })
          .pipe(Effect.orDie);

      const resolveNow = Effect.gen(function* () {
        const running = active ?? live?.session;

        live = null;

        // Resolved from the start: news that comes while the run closes starts no turn.
        yield* dropTurn(() => [], setState("Resolved"));
        yield* Effect.all([closeRun(true), running?.stop ?? Effect.void], {
          concurrency: 2,
          discard: true,
        });
        // The queue must hear that this change does not merge now.
        yield* queued.lookNow;
        yield* autoFixJob.cancel("watch").pipe(Effect.ignore);
        yield* dropBox;
      }).pipe(whileStopping);

      return {
        ...BackupParts.make(state),

        /**
         * Its data came from a backup of the time `from`. The work of that time does not go on by
         * itself: the world is another one now, and it can cost money. The workspace starts from Git.
         * `elsewhere`: the Farstep that made the backup can still run, and looks at the same pull requests.
         */
        restored: (from: number, elsewhere: boolean) =>
          Effect.gen(function* () {
            yield* state.storage.delete(SNAP_KEY).pipe(Effect.orDie);

            const { failedTurn, queue, summary, turn } = yield* meta;
            const unsent = queue.flatMap((item) => (item.waiting === true ? [item.text] : []));
            const goingOn = Option.getOrNull(yield* kv.get(GoOn, GO_ON));

            const worked =
              turn !== null ||
              queue.length > 0 ||
              atWork(summary.state) ||
              // It waited for the reset of its usage limit, to go on by itself.
              (failedTurn !== undefined && goingOn?.requestId === failedTurn.requestId) ||
              (summary.state === "WaitingOnYou" && summary.waitingReason === DEPLOY_WAITS);

            const left = Option.isSome(yield* kv.get(BackgroundWork.Left, LEFT));
            const awaited = yield* selfWake.reset;
            const called = yield* mcp.reset;
            const waited = summary.state !== "Resolved" && (left || awaited || called);

            yield* kv.remove(GO_ON);
            yield* kv.remove(LEFT);
            yield* setBackground([]);

            if (worked) yield* dropTurn(() => []);

            if (worked || waited)
              yield* append(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text: [
                    `This chat came back from a backup of ${new Date(from).toISOString().slice(0, 16).replace("T", " ")} UTC. What the agent did or waited for at that time was stopped. Send a message to go on.`,
                    ...(unsent.length === 0
                      ? []
                      : [
                          "These messages still waited, and the agent did not get them:",
                          ...unsent,
                        ]),
                  ].join("\n\n"),
                }),
              );

            if (worked) yield* setState("Idle", null, null, null, true);

            yield* lookAgain(elsewhere);

            const { reminder } = summary;

            if (reminder !== undefined && !reminder.due)
              yield* asideJob
                .schedule("aside", {
                  after: Math.max(0, reminder.at - Date.now()),
                  payload: { at: reminder.at },
                })
                .pipe(Effect.orDie);
          }),

        init: (args: ThreadInit) =>
          Effect.gen(function* () {
            const existing = yield* loadMeta;

            if (Option.isSome(existing)) return existing.value.summary;

            const summary: ThreadSummary = {
              id: args.id,
              projectId: args.projectId,
              kind: args.kind,
              title: args.title,
              state: "Idle",
              waitingReason: null,
              reauthUrl: null,
              branch:
                args.kind === "worker" ? `farstep/${slug(args.title)}-${args.id.slice(-6)}` : null,
              prUrl: null,
              model: null,
              report: null,
              updatedAt: Date.now(),
              ...(args.attempt === undefined ? undefined : { attempt: args.attempt }),
            };

            yield* saveMeta({
              summary,
              override: null,
              context: null,
              sessionId: null,
              sessionKey: null,
              turn: null,
              queue: [],
              seq: 0,
            });

            return summary;
          }),

        summary: () =>
          loadMeta.pipe(
            Effect.map(Option.match({ onNone: () => null, onSome: (value) => value.summary })),
          ),

        /** Queue a message from the owner (or routed by the orchestrator). Idempotent on requestId. */
        /** Queue a turn. `shown` replaces the User entry, as for a message from another thread. */
        send: (
          given: string,
          requestId: string,
          context: TurnContext,
          shown: EntryDraft | undefined,
          attachments: ReadonlyArray<Attachment>,
          author: Author | undefined,
          source: MessageSource,
          forwarded?: Forwarded,
          /** End the running turn, whose work nobody needs any more, and run this one next. */
          instead = false,
          replyTo?: ReplyTo,
          comments?: SentComments,
          replyPath?: ReadonlyArray<string>,
        ) =>
          Effect.gen(function* () {
            const seen = yield* state.storage.get<boolean>(`req:${requestId}`).pipe(Effect.orDie);

            if (seen === true) {
              // A restart can have come after the message was saved and before it started.
              if ((yield* meta).queue.some((item) => item.requestId === requestId))
                yield* startSent(source);

              return;
            }

            const round = source === "review" ? ReviewAgents.roundOf(requestId) : null;

            if (round !== null) yield* kv.put(Schema.Number, ROUND_KEY, round);

            // The owner's own words answer open questions, and let the thread wake itself again.
            if (source === "person" || isPassedOn(source, forwarded)) yield* selfWake.ownerWrote;

            const before = yield* meta;
            const text = isProjectChat({ ...before, context }) ? Routing.goalWords(given) : given;

            // An edited or repeated message keeps what the project chat added to it, and what it answers.
            const passed = {
              ...passedOn(forwarded ?? (source === "person" ? before.rewoundForward : undefined)),
              ...Replies.kept(replyTo ?? (source === "person" ? before.rewoundReply : undefined)),
              ...Sent.kept(
                comments ??
                  (source === "person" ? Sent.again(before.rewoundComments, text) : undefined),
              ),
            };

            // An owner message waits for the turn before it, and can be taken back until then.
            const waiting =
              shown === undefined && (before.turn !== null || before.queue.length > 0);

            // A restart cut an earlier try off after this step, and the app sent it again.
            const inChat = (yield* entriesAfter(Math.max(0, before.seq - 20))).some(
              (entry) => Entry.guards.User(entry) && entry.requestId === requestId,
            );

            if (!waiting && !inChat) {
              yield* append(
                shown ??
                  Entry.cases.User.make({
                    id: "",
                    at: 0,
                    text,
                    attachments: [...attachments],
                    requestId,
                    ...Runs.authored(author),
                    ...passed,
                    ...relayedFrom(source, forwarded),
                  }),
              );
            }

            const current = yield* meta;

            const {
              rewoundForward: _used,
              rewoundReply: _too,
              rewoundComments: _also,
              ...rest
            } = current;

            // With the message, not before it: a restart in between would lose the message.
            yield* state.storage.put(`req:${requestId}`, true).pipe(Effect.orDie);
            yield* saveMeta({
              ...rest,
              context,
              queue: [
                ...current.queue,
                {
                  requestId,
                  source,
                  text,
                  attachments: [...attachments],
                  waiting,
                  ...(replyPath && { replyPath }),
                  ...Runs.authored(author),
                  ...passed,
                },
              ],
            });
            yield* setSummary({ model: choiceOf({ ...current, context }) });

            if (before.context === null && current.summary.kind === "worker") yield* kickCopy;

            yield* startSent(source);
            yield* Effect.logInfo(`thread ${current.summary.id}: turn scheduled for ${requestId}`);

            // The person is back in the thread. Only now: these call the project, and a restart
            // before the message is saved would lose it.
            if (source === "person" && before.summary.reminder?.due === true)
              yield* setReminder(null);

            if (source === "person") yield* markRead(Date.now());

            if (instead && before.turn !== null)
              yield* endTurn(
                (now) => now.queue.filter((item) => item.requestId === requestId),
                false,
              );
            // The running agent must not take the message between the two steps.
          }).pipe(
            (take) => takeOnce(requestId, take),
            instead ? Semaphore.withPermit(offering) : (same) => same,
          ),

        /**
         * A message that people wrote to each other in a shared project's chat. The agent gets
         * it with its next turn, and does not answer it. Idempotent on requestId.
         */
        hear: (
          text: string,
          requestId: string,
          attachments: ReadonlyArray<Attachment>,
          author: Author,
          replyTo?: ReplyTo,
        ) =>
          Effect.gen(function* () {
            const seen = yield* state.storage.get<boolean>(`req:${requestId}`).pipe(Effect.orDie);

            if (seen === true) return;

            yield* state.storage.put(`req:${requestId}`, true).pipe(Effect.orDie);
            yield* append(
              Entry.cases.User.make({
                id: "",
                at: 0,
                text,
                attachments: [...attachments],
                requestId,
                author,
                ...Replies.kept(replyTo),
                unanswered: true,
              }),
            );

            const current = yield* meta;
            const files = attachments.map((file) => file.name).join(", ");
            const line = `${Team.withAuthor(text, author)}${files === "" ? "" : ` (with files: ${files})`}${Replies.told(replyTo, false)}`;

            yield* saveMeta({
              ...current,
              heard: [...(current.heard ?? []), line].slice(-HEARD_LIMIT),
            });
            yield* setSummary({});
          }),

        /**
         * A person puts an emoji on a message or takes it off. The agent hears of the ones on
         * its messages with its next turn. A yes or no to the question that it just asked
         * starts that turn. False when there is no such message.
         */
        react: (entryId: string, emoji: string, on: boolean, author?: Author) =>
          Effect.gen(function* () {
            const reaction: Reaction = { emoji, by: "person", ...Runs.authored(author) };
            const entry = yield* setReaction(entryId, reaction, on);

            if (entry === null) return false;

            if (Entry.guards.User(entry)) return true;

            const news: Reactions.News = {
              entryId,
              emoji,
              userId: author?.userId ?? null,
              name: author?.name ?? null,
            };

            // One turn for each message, also when someone changes the answer.
            const requestId = `react:${entryId}`;
            const before = yield* meta;

            // Taken off before the agent got it: the answer is open again.
            if (!on && before.queue.some((item) => item.requestId === requestId)) {
              yield* state.storage.delete(`req:${requestId}`).pipe(Effect.orDie);
              yield* saveMeta({
                ...before,
                queue: before.queue.filter((item) => item.requestId !== requestId),
              });
            }

            const current = yield* meta;

            const others = (current.reacted ?? []).filter(
              (item) =>
                item.entryId !== entryId || item.emoji !== emoji || item.userId !== news.userId,
            );

            const recent = yield* entriesAfter(Math.max(0, current.seq - 60), 60);
            const newest = recent.findLast((item) => Reactions.textOf(item) !== null);
            const seen = yield* state.storage.get<boolean>(`req:${requestId}`).pipe(Effect.orDie);

            const starts =
              on &&
              seen !== true &&
              newest?.id === entryId &&
              Reactions.answers(emoji, entry) &&
              current.context !== null &&
              // Behind a turn that still runs: a worker reports and pushes after its last text.
              current.queue.length === 0 &&
              current.summary.kind !== "reviewer" &&
              current.summary.state !== "Resolved";

            if (!starts) {
              yield* saveMeta({
                ...current,
                reacted: (on ? [...others, news] : others).slice(-Reactions.NEWS_LIMIT),
              });

              return true;
            }

            yield* state.storage.put(`req:${requestId}`, true).pipe(Effect.orDie);
            yield* saveMeta({
              ...current,
              reacted: others,
              queue: [
                {
                  requestId,
                  source: "reaction",
                  text: Reactions.answerText(news, entry),
                  ...Runs.authored(author),
                },
              ],
            });
            yield* kick;

            return true;
          }),

        /** Keep the agent's report until its turn ends; the last one counts. A string is why not. */
        keepReport: (given: Report.Submitted, wantsPage: boolean) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const { summary, turn } = current;

            if (turn === null) return "No turn runs.";

            const report = Report.complete(given, summary.report);

            if (report === null) return "Give a `result`, a `summary` or a `reply`.";

            if (
              report.picture?.trim() &&
              Report.pictureAt(yield* sharedAfter(0), report.picture) === undefined
            )
              return `This thread shows no picture ${report.picture}. Show it with \`share_files\` first, or leave \`picture\` out.`;

            yield* kv.put(Report.Kept, REPORTED, { requestId: turn.requestId, report });

            if (report.outcome === "done" && askedAbout !== turn.requestId) {
              const open = yield* approvals.leftOver;

              if (open.length > 0) {
                askedAbout = turn.requestId;

                return Approvals.stillAsks(
                  open.map(({ card, tool }) => card?.question ?? `May the agent use ${tool}?`),
                );
              }
            }

            // Only work that is new has a summary: "Merge it" needs no page.
            if (
              !wantsPage ||
              given.outcome !== "done" ||
              !given.summary?.trim() ||
              summary.kind !== "worker"
            )
              return null;

            if (Option.isSome(yield* kv.get(Schema.Boolean, EXPLAIN_ASKED))) return null;

            if (!(yield* madeLargeChange(current))) return null;

            yield* kv.put(Schema.Boolean, EXPLAIN_ASKED, true);

            return Explanations.ASK;
          }),

        /**
         * Whether a question gets to the agent soon: not in a turn that waits for the owner, or
         * with a provider that takes no message before its turn ends.
         */
        canAnswer: () =>
          meta.pipe(
            Effect.map(
              ({ summary, turn }) =>
                turn === null ||
                (summary.state !== "WaitingOnYou" &&
                  (active === null || active.join !== undefined)),
            ),
          ),

        /** The project chat's questions in the running turn with no answer yet, oldest first. */
        openQuestions: () =>
          Effect.gen(function* () {
            const { turn } = yield* meta;

            return turn === null
              ? []
              : Routing.questionsIn([turn, ...(turn.joined ?? [])], yield* answeredIn(turn));
          }),

        /** The project chat shows the answer to these questions. */
        answered: (questions: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const { turn } = yield* meta;

            if (turn === null) return;

            yield* kv.put(Answered, ANSWERED, {
              requestId: turn.requestId,
              questions: [...(yield* answeredIn(turn)), ...questions],
            });
          }),

        memorySources: () =>
          Effect.flatMap(meta, ({ turn }) =>
            turn === null ? Effect.succeed([]) : memorySources(turn),
          ),

        /** The agent's emoji on the message of the running turn. A string is why not. */
        agentReact: (emoji: string, on: boolean) =>
          Effect.gen(function* () {
            if (!isEmoji(emoji)) return "Give exactly one emoji character.";

            const current = yield* meta;
            const turn = current.turn;

            if (turn === null) return "No turn runs.";

            if (sourceOf(turn) !== "person" && (turn.joined ?? []).length === 0)
              return "No person's message started this turn, so there is none to react to.";

            const recent = yield* entriesAfter(Math.max(0, current.seq - 500), 500);

            const message = recent.findLast(
              (entry) => Entry.guards.User(entry) && entry.unanswered !== true,
            );

            if (message === undefined) return "The message is not there any more.";

            yield* setReaction(message.id, { emoji, by: "agent" }, on);

            if (on) yield* state.storage.put(REACTED_IN, turn.requestId).pipe(Effect.orDie);

            if (emoji === Reactions.SEEN)
              yield* (
                on ? state.storage.put(SEEN_ON, message.id) : state.storage.delete(SEEN_ON)
              ).pipe(Effect.orDie);

            return null;
          }),

        /** The last messages, and whether anyone but this person wrote in the chat. */
        recent: (userId: string) =>
          Effect.gen(function* () {
            const said = (yield* entriesAfter(Math.max(0, (yield* meta).seq - 60), 60)).filter(
              (entry) => Entry.guards.User(entry) || Entry.guards.Assistant(entry),
            );

            return {
              lines: conversationLines(said).slice(-8),
              others: said.some(
                (entry) =>
                  Entry.guards.User(entry) &&
                  entry.author !== undefined &&
                  entry.author.userId !== userId,
              ),
            };
          }),

        /**
         * The project moved to the organization. What the thread had of its sharer goes: the
         * model pick, the workspace with its files and sign-ins, and the prompt. The
         * conversation stays, and goes ahead of the next message to a new session.
         */
        joinTeam: (context: TurnContext) =>
          Effect.gen(function* () {
            const { failedTurn: _failed, folderKey: _key, ...current } = replaced(yield* meta);
            const { folder: _folder, ...withoutFolder } = current.summary;

            live = null;
            boxAge++;

            const said = yield* entriesUpTo(current.seq);

            yield* folderCalls.close;
            yield* saveMeta({
              ...onItsOwn(current),
              summary: withoutFolder,
              override: null,
              turn: null,
              context: current.context === null ? null : context,
              sessionKey: null,
              generation: (current.generation ?? 0) + 1,
              carry: carryOf(said, "switched", current.summary.kind),
              grants: { always: [], once: [] },
            });
            yield* points.dropFrom(0);
            yield* kv.remove(LEFT);
            yield* setBackground([]);
            yield* state.storage.delete(SNAP_KEY).pipe(Effect.ignore);
            yield* state.storage.delete(FOLDER_LEFT_KEY).pipe(Effect.ignore);
            yield* setSummary({ model: context.model });
            yield* dropBox;
          }),

        /** The owner answered an MCP server's request for input. False: nobody may keep the words. */
        answerMcp: (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
          Effect.gen(function* () {
            const isKept = SelfWake.isQuestion(inputId)
              ? yield* selfWake.answer(inputId, answers)
              : yield* mcp.answer(inputId, answers).pipe(Effect.as(true));

            yield* settleAsk;

            return isKept;
          }),

        /** The secret that an open question asks for, by name and host. */
        askedSecret: (inputId: string) =>
          selfWake.questions.pipe(
            Effect.map((open) => open.find((item) => item.inputId === inputId)?.secret ?? null),
          ),

        /** The person gave the secret of this question. Its value is never sent here. */
        secretGiven: (inputId: string, name: string, hosts: ReadonlyArray<string>) =>
          closeAsks([{ id: inputId, ...Settled.secretThere(name, hosts) }]),

        mcpApp: (appId: string) => mcp.app(appId),

        /** Prompts, resources and templates of the thread's MCP servers, for the composer. */
        mcpCatalog: () =>
          Effect.gen(function* () {
            const current = yield* meta;
            const all = yield* mcp.catalog(serversOf(current));

            return all.map((item): McpCatalog => ({
              server: item.server,
              prompts: item.prompts.map((prompt) => ({
                name: prompt.name,
                title: prompt.title ?? null,
                description: prompt.description ?? null,
                arguments: (prompt.arguments ?? []).map((arg) => ({
                  name: arg.name,
                  description: arg.description ?? null,
                  required: arg.required ?? false,
                })),
              })),
              resources: item.resources.map((resource) => ({
                uri: resource.uri,
                name: resource.title ?? resource.name,
                description: resource.description ?? null,
                mimeType: resource.mimeType ?? null,
              })),
              templates: item.templates.map((template) => ({
                uriTemplate: template.uriTemplate,
                name: template.title ?? template.name,
                description: template.description ?? null,
              })),
            }));
          }),

        /** An MCP prompt's messages as text, for the composer. */
        mcpPrompt: (server: string, name: string, args: Readonly<Record<string, string>>) =>
          mcp.prompt(server, name, args),

        /** Suggestions for a prompt argument or a template variable. */
        mcpComplete: (
          server: string,
          ref: McpCompletionRef,
          argument: { readonly name: string; readonly value: string },
          context: Readonly<Record<string, string>>,
        ) =>
          mcp.complete(
            server,
            ref.kind === "prompt"
              ? { type: "ref/prompt", name: ref.name }
              : { type: "ref/resource", uri: ref.name },
            argument,
            context,
          ),

        /** This chat's layer of agent controls. */
        controls: () => meta.pipe(Effect.map((current): Controls => current.controls ?? {})),

        /** What this chat's agent may do in Linear, for the MCP gateway and egress proxy. */
        linearAccess: () => meta.pipe(Effect.map((current) => linearAccess(controlsOf(current)))),

        /** A request to a Git host's API as this chat's agent. */
        gitRequest: (
          server: GitServer,
          method: GitHubWork.Method,
          path: string,
          body: Schema.JsonObject | null,
        ) => callAs("agent", server)(method, path, body),

        /**
         * What a request of this chat may do on GitHub and the other Git hosts, for the egress
         * proxy. `key` is the one that the request came with, if any.
         */
        gitCaller: (key: string | null) =>
          meta.pipe(
            Effect.map((current): GitCaller => ({
              ...githubAccess(controlsOf(current)),
              step: key === null ? null : (steps.get(key) ?? null),
            })),
          ),

        setControls: (patch: ControlsPatch) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const next = patchControls(current.controls ?? {}, patch);

            yield* saveMeta({ ...current, controls: next });
            // A new rule can answer a question that waits.
            yield* approvals.closeRuled;
            yield* settleAsk;

            return next;
          }),

        /**
         * Close the questions that a finished piece of work left behind, from before Farstep did
         * so at the end of the turn. Only when the agent reported after it asked.
         */
        closeLeftOver: () =>
          Effect.gen(function* () {
            const { queue, seq, summary, turn } = yield* meta;

            if (
              turn !== null ||
              queue.length > 0 ||
              summary.state !== "WaitingOnYou" ||
              summary.report?.outcome !== "done"
            )
              return;

            const before = Report.askedBefore(yield* entriesUpTo(seq));
            const closed = yield* approvals.withdraw(({ approvalId }) => before.has(approvalId));

            // Another question can still hold it.
            if (closed > 0 && !(yield* waitWithQuestion))
              yield* settleBack(summary.report, changesOf(summary));
          }),

        /** The owner answered a tool approval. */
        answerApproval: (
          approvalId: string,
          decision: Approvals.Decision,
          reason?: string,
          /** Why a yes to a merge does not count. */
          lost: string | null = null,
        ) =>
          approvals.answer(approvalId, decision, reason, lost).pipe(
            // "Allow in this chat" answers the other cards about the same tool.
            Effect.andThen(approvals.closeRuled),
            Effect.andThen(settleAsk),
          ),

        /** The questions of this chat that wait for the person. */
        openAsks: () => openAsks,

        /**
         * Close the questions that something else answered. `controls` are the rules above this
         * chat's own as they are now; `told`: a pull request changed on its host.
         */
        settle: (
          over: ReadonlyArray<Settled.Over>,
          controls: ReadonlyArray<Controls>,
          told: boolean,
        ) =>
          Effect.gen(function* () {
            const current = yield* meta;

            // A turn that runs keeps the rules that it began with.
            if (current.context !== null && current.turn === null)
              yield* saveMeta({ ...current, context: { ...current.context, controls } });

            yield* closeAsks(over);
            yield* closeHostCards(told);
            yield* approvals.closeRuled;
            yield* settleAsk;
          }),

        /** Nobody wants this change merged now: no card asks for it. Gives how many did. */
        callOffMerge: (threadId: ThreadId, end: Settled.End) =>
          closeMergeCards(threadId, null, end),

        /** The agent takes one of its questions back. */
        withdrawAsk: (id: string) =>
          closeAsks([{ id, done: false, how: "The agent took this back.", tell: null }]),

        /** No finding on this thread's change is open any more. */
        noProblems: () => unstick("review"),

        /** The CLI works by itself (lib/BackgroundWork.ts). False: that conversation is over. */
        followWork: (work: BackgroundWork.Work) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const choice = choiceOf(current);

            // It asked just before a person's Stop ended it.
            const isStopped = yield* state.storage.get<boolean>(STOPPED).pipe(Effect.orDie);

            const goesOn =
              isStopped !== true &&
              current.summary.state !== "Resolved" &&
              current.sessionId === work.session &&
              current.copies !== true &&
              choice !== null &&
              current.sessionKey !== null &&
              sameTalk(
                "claude-subscription",
                current.sessionKey,
                sessionKeyOf(choice, current.generation ?? 0),
              );

            // Ahead of a message that waits: that one can join it.
            if (goesOn)
              yield* enqueue("tool-result", work.id, BackgroundWork.textOf(work), null, true);

            return goesOn;
          }),

        /** A CLI's permission step: may this call run? */
        permit: (toolName: string, input: string) =>
          Effect.gen(function* () {
            if (!toolName.startsWith(AgyHook.PREFIX)) {
              const verdict = yield* approvals.gate(Approvals.claudeKey(toolName), input);

              if (verdict.ok) permitted.add(toolName, input);

              return verdict;
            }

            const call = AgyHook.callOf(toolName.slice(AgyHook.PREFIX.length), input);

            const current = yield* meta;

            // The CLI has no flag that turns its own tools off, and they do not reach the folder.
            if (current.summary.folder !== undefined && ["bash", "edit"].includes(call.tool ?? ""))
              return {
                ok: false,
                message: `This thread works in a folder on the owner's Mac. Use the tools of the "${FolderMcp.FOLDER_SERVER}" MCP server.`,
              } as const;

            // `mcpBridge` gates the calls to these servers.
            const bridged = call.server !== null && serversOf(current).includes(call.server);

            return call.tool === null || bridged
              ? ({ ok: true } as const)
              : yield* approvals.gate(call.tool, call.input);
          }),

        /** The connected servers that Claude Code's programs can call; none when code mode is off. */
        programServers: () =>
          meta.pipe(
            Effect.map((current) => {
              const servers = serversOf(current);

              return CodeMode.usefulWith(servers, current.summary.kind) &&
                decide(controlsOf(current), CodeMode.CODE_KEY) !== "deny"
                ? servers
                : [];
            }),
          ),

        /** Run one program of Claude Code (code mode). */
        runProgram: (code: string) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const controls = controlsOf(current);

            if (decide(controls, CodeMode.CODE_KEY) === "deny")
              return { text: "Programs are turned off for this chat.", isError: true };

            const program = crypto.randomUUID();

            const groups = yield* Effect.forEach(
              serversOf(current).filter((server) => server !== CARDS_SERVER),
              (server) =>
                mcp.listTools(server).pipe(
                  Effect.map((tools) => ({ server, tools })),
                  Effect.orElseSucceed((): ToolSearch.ServerTools => ({ server, tools: [] })),
                ),
              { concurrency: 4 },
            );

            return yield* CodeMode.run(
              {
                sandbox: (options) => sandboxOf(current.summary.id, options),
                groups,
                gate: (tool, input) => approvals.gate(tool, input, program),
                call: (server, tool, args) => mcp.call(server, tool, args, true),
              },
              code,
            );
          }),

        mcpAppRequest: (
          appId: string,
          method: "tools/call" | "resources/read",
          params: Schema.JsonObject,
        ) => mcp.appRequest(appId, method, params),

        /**
         * One connected server as this thread's CLI agent sees it (lib/McpBridge.ts). The
         * thread is the server's client, so forms, tasks and Apps work as in other chats.
         * Null: nothing to answer. A body that is not JSON-RPC gets `invalidRequest`.
         */
        mcpBridge: (server: string, body: string) =>
          Effect.gen(function* () {
            const parsed = Schema.decodeUnknownOption(McpBridge.BodyText)(body);

            if (Option.isNone(parsed)) return McpServer.invalidRequest;

            const current = yield* meta;

            if (!serversOf(current).includes(server))
              return yield* new McpThread.McpThreadError({
                message: `no MCP connection named ${server}`,
              });

            // Any program in the workspace can call this address, so the controls are applied here
            // for every agent: a tool that is off is not listed, and each call passes the gate.
            // Claude Code asked `permit` about its call, which must not ask the owner once more.
            const controls = controlsOf(current);

            return yield* McpBridge.handle(
              {
                server,
                tools: mcp
                  .listTools(server)
                  .pipe(
                    Effect.map((tools) =>
                      tools.filter(
                        (tool) =>
                          decide(controls, FolderMcp.keyOf(mcpToolKey(server, tool.name))) !==
                          "deny",
                      ),
                    ),
                  ),
                call: (tool, args) =>
                  Effect.gen(function* () {
                    const key = mcpToolKey(server, tool.name);
                    const input = JSON.stringify(args);

                    if (!permitted.take(key, input)) {
                      const verdict = yield* approvals.gate(key, input);

                      if (!verdict.ok) return { text: `error: ${verdict.message}`, result: null };
                    }

                    const whole: Array<Schema.JsonObject> = [];

                    const text = yield* mcp.callSoon(server, tool, args, (result) => {
                      whole.push(result);
                    });

                    return { text, result: whole[0] ?? null };
                  }),
                catalog: mcp.serverCatalog(server),
                prompt: (name, args) => mcp.prompt(server, name, args),
                contents: (uri) => mcp.contents(server, uri),
                complete: (ref, argument, context) => mcp.complete(server, ref, argument, context),
              },
              parsed.value,
            );
          }),

        /**
         * Add a system entry (routing, reports, notices) without running a turn. A caller that
         * may try again gives a `noteId`, and the entry is added once.
         */
        /** Something happened that this chat's agent must look at: run a turn on it. */
        wake: (
          source: MessageSource,
          requestId: string,
          text: string,
          /** The line that the chat shows of it. Null: only the answer shows. */
          notice: string | null,
          context: TurnContext,
        ) =>
          Effect.gen(function* () {
            yield* saveMeta({ ...(yield* meta), context });
            yield* enqueue(
              source,
              requestId,
              text,
              notice === null ? null : Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
            );
          }),

        /** What allows a merge changed: the agent hears it in this turn, or ahead of the next message. */
        mergesChanged: (text: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.context === null || mergesOf(current) === text) return;

            const section = { key: MERGES_SECTION, text };
            const { sections } = current.context;

            yield* saveMeta({
              ...current,
              context: {
                ...current.context,
                sections: sections.some(({ key }) => key === MERGES_SECTION)
                  ? sections.map((item) => (item.key === MERGES_SECTION ? section : item))
                  : [...sections, section],
              },
            });
          }),

        /** Wait for the result of a thread that this one's agent starts. A string is why not. */
        awaitThread: (threadId: string) => selfWake.awaitThread(threadId),

        /** The owner kept another attempt at what this thread waits for. False: it waits no more. */
        awaitInstead: (from: string, to: string) => selfWake.awaitInstead(from, to),

        /**
         * Say how far the thing is that this thread waits for with `awaitThread`. False when it waits
         * for it no more, because a person stopped or resolved the thread.
         */
        showAwaited: (id: string, title: string) =>
          Effect.gen(function* () {
            const { queue, summary, turn } = yield* meta;

            if (summary.state === "Resolved" || !(yield* selfWake.awaited).includes(id))
              return false;

            if (turn === null && queue.length === 0 && summary.state === "Working")
              yield* setNow({
                kind: "thread",
                title,
                startedAt: summary.now?.kind === "thread" ? summary.now.startedAt : Date.now(),
              });

            return true;
          }),

        /** Whether nothing runs here and nothing is left to run. */
        atRest: () =>
          meta.pipe(Effect.map(({ queue, turn }) => turn === null && queue.length === 0)),

        /** There is a place for this thread now. False: it has nothing to do any more. */
        placeFree: () =>
          Effect.gen(function* () {
            const { queue, summary, turn } = yield* meta;

            if (summary.state === "Resolved" || (turn === null && queue.length === 0)) return false;

            yield* unhold;
            yield* kick;

            return true;
          }),

        /** Whether it runs a turn, or is about to. */
        worksNow: () =>
          Effect.map(
            meta,
            ({ held, queue, summary, turn }) =>
              held !== true &&
              summary.state !== "Resolved" &&
              summary.state !== "WaitingOnYou" &&
              (turn !== null || queue.length > 0),
          ),

        /**
         * A thread that this one waits for has a result: run a turn on it. False when this one
         * waits no more, because a person stopped or resolved it.
         */
        handedBack: (
          threadId: string,
          requestId: string,
          text: string,
          shown: EntryDraft,
          final: boolean,
          context: TurnContext,
        ) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.summary.state === "Resolved") return false;

            if (!(yield* selfWake.awaited).includes(threadId)) return false;

            yield* saveMeta({ ...current, context });
            yield* enqueue("thread", requestId, text, shown);

            if (final) yield* selfWake.forget(threadId);

            return true;
          }),

        /** The pipeline of this thread's change ended. A failure gets a turn, unless auto-fix is off. */
        checksEnded: (ended: Lifecycle.Ended) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const { summary } = current;

            const { repository } = ended.pipeline;
            const change = changeIn(current, repository);

            // The merge queue can wait for these checks.
            yield* queued.lookNow;

            if (
              change?.url === null &&
              change.head === ended.pipeline.sha &&
              ended.pipeline.state === "success"
            )
              yield* unstick("checks");

            if (
              change?.state !== "open" ||
              // A pull request's checks run on its Git host. Only its preview is built here.
              (change.url !== null && ended.pipeline.state !== "failure") ||
              summary.state === "Resolved" ||
              summary.state === "Landing" ||
              !autoFixes(summary)
            )
              return;

            const decision = Lifecycle.forThread(ended, {
              head: change.head,
              seen: seenOf(current, repository),
            });

            yield* autoFixStep(repository, decision, Effect.void);
          }),

        note: (draft: EntryDraft, noteId?: string) =>
          Effect.gen(function* () {
            if (noteId !== undefined) {
              const seen = yield* state.storage.get<boolean>(`note:${noteId}`).pipe(Effect.orDie);

              if (seen === true) return;

              yield* state.storage.put(`note:${noteId}`, true).pipe(Effect.orDie);
            }

            yield* append(draft);
          }),

        /** Queue what a review or a check of a page found. With no notice, the chat shows only the answer. */
        ask: (requestId: string, text: string, notice: string | null, soon = false) =>
          enqueue(
            "review",
            requestId,
            text,
            notice === null ? null : Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
            false,
            soon,
          ),

        /** The same, but the turn that runs ends first. With no turn there is nothing to end. */
        askInstead: (requestId: string, text: string, notice: string) =>
          Effect.gen(function* () {
            const seen = yield* state.storage.get<boolean>(`req:${requestId}`).pipe(Effect.orDie);

            // Asked again after a call that failed: the turn that runs can be the answer already.
            if (seen === true || (yield* meta).turn === null) return;

            yield* enqueue(
              "review",
              requestId,
              text,
              Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
              true,
            );
            yield* endTurn((now) => now.queue, false);
            // The running agent must not take the message between the two steps.
          }).pipe(Semaphore.withPermit(offering)),

        /** Tell the owner in the chat why it waits, when no turn runs. */
        waitForOwner: (reason: string, by: (typeof Stuck.Type)["by"]) =>
          Effect.gen(function* () {
            yield* append(Entry.cases.Notice.make({ id: "", at: 0, text: reason }));

            const current = yield* meta;

            if (current.turn === null && current.queue.length === 0)
              yield* waitWithChange(reason, by);
          }),

        entries: (after: number) => entriesAfter(after),

        /** The text of the first owner message, or null before there is one. */
        firstUserText: () =>
          entriesAfter(0, 20).pipe(
            Effect.map((entries) => entries.find(Entry.guards.User)?.text ?? null),
          ),

        /** A person read as far as this entry. It only goes forward. */
        readTo: (reader: string, entryId: string) =>
          Effect.gen(function* () {
            const seq = Number(entryId);
            const key = readToKey(reader);
            const before = Option.getOrElse(yield* kv.get(Schema.Number, key), () => 0);

            if (Number.isSafeInteger(seq) && seq > before && seq <= (yield* meta).seq)
              yield* kv.put(Schema.Number, key, seq);
          }),

        /** Entries above `before`: one page, or all from `from` on. Then it ends. */
        older: (before: string, from: string | null) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const end = seqOf(before) - 1;

              const start = yield* partFrom(entriesAfter, Math.min(end, seqOf(from ?? before)), {
                above: from === null ? PAGE_OF_OLDER : MESSAGES_ABOVE,
              });

              return Stream.fromIterable([
                ThreadEvent.cases.Beat.make({
                  replay: "started",
                  part: { from: String(start.from), older: start.older, above: [] },
                }),
              ]).pipe(
                Stream.concat(
                  allAfter(entriesAfter, start.from - 1).pipe(
                    Stream.takeWhile((entry) => Number(entry.id) <= end),
                    Stream.filter((entry) => !isAgentNote(entry)),
                    Stream.map((entry) => ThreadEvent.cases.Appended.make({ entry })),
                  ),
                ),
                Stream.concat(
                  Stream.fromIterable([ThreadEvent.cases.Beat.make({ replay: "ended" })]),
                ),
              );
            }),
          ),

        /**
         * With `beats`, it also says all the time that the connection is alive. With `part`, the
         * transcript starts near the place that `reader` read to, or at `from`.
         */
        watch: (beats: boolean, part: { from: string | null; reader: string } | null) =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Subscribe before the replay is read: an entry written between the read and the
              // subscription would reach this watcher only on its next connection.
              const subscription = yield* PubSub.subscribe(events);

              // The answer in progress as it is now: the subscription has what comes after.
              const draft =
                writing === null || (writing.sent === "" && makingPage === null)
                  ? []
                  : [
                      ThreadEvent.cases.Delta.make({
                        entryId: writing.entryId,
                        text: writing.sent,
                        offset: 0,
                        ...(makingPage === null ? undefined : { making: makingPage }),
                      }),
                    ];

              yield* numberOld;
              yield* kickEarlier;

              const current = yield* meta;

              // A workspace that stopped unused waits for a person: a chat left open connects
              // again by itself. Opening the chat or its message box starts it (`warm`).
              if ((yield* state.storage.get<boolean>(RESTED_KEY).pipe(Effect.orDie)) !== true)
                yield* kickWarm;

              const beat = ThreadEvent.cases.Beat.make({});

              const news = beats
                ? Stream.merge(
                    Stream.fromSubscription(subscription),
                    Stream.fromSchedule(Schedule.spaced(BEAT_EVERY_MS)).pipe(
                      Stream.map(() => beat),
                    ),
                    { haltStrategy: "left" },
                  )
                : Stream.fromSubscription(subscription);

              // The chat of a reviewer lists all of its runs, so it needs all of its tasks.
              const shown =
                part === null || !beats || current.summary.kind === "reviewer"
                  ? null
                  : yield* partOf(current, part);

              const head = [
                ...(beats
                  ? [
                      ThreadEvent.cases.Beat.make({
                        replay: "started",
                        ...(shown !== null && { part: shown }),
                      }),
                    ]
                  : []),
                ThreadEvent.cases.Summary.make({ thread: current.summary }),
                ...(current.rewoundFrom === undefined
                  ? []
                  : [ThreadEvent.cases.Rewound.make({ from: String(current.rewoundFrom) })]),
              ];

              // An entry can come twice: its id says so, and the later one has the newer reactions.
              return Stream.fromIterable(head).pipe(
                Stream.concat(
                  allAfter(entriesAfter, shown === null ? 0 : seqOf(shown.from) - 1).pipe(
                    Stream.filter((entry) => !isAgentNote(entry)),
                    Stream.map((entry) => ThreadEvent.cases.Appended.make({ entry })),
                  ),
                ),
                Stream.concat(Stream.fromIterable(draft)),
                Stream.concat(
                  Stream.fromIterable(
                    beats ? [ThreadEvent.cases.Beat.make({ replay: "ended" })] : [],
                  ),
                ),
                Stream.concat(news),
              );
            }),
          ),

        /** End the running turn. What waits in the queue goes on after it. */
        /** Gives the messages that wait here: the thread goes on with them. */
        stop: (by: string | null) =>
          Effect.gen(function* () {
            const current = yield* meta;

            // It waits for a place, so what waits here is the very work that the person stops.
            if (current.held === true && current.turn === null) {
              const missed = current.queue.flatMap(({ requestId, text }) =>
                Stalled.isGoOn(requestId) ? [] : [text],
              );

              yield* saveMeta({ ...current, missed: [...(current.missed ?? []), ...missed] });
              yield* endTurn(() => [], true, by);

              return [];
            }

            const queue = withoutGoOn(current);

            yield* endTurn(withoutGoOn, true, by);

            return queue.map(({ text }) => text);
          }),

        /**
         * Start the workspace ahead of a message. A thread that never ran a turn has no
         * context, and a workspace made without one would lack the repositories: it
         * answers true, and the caller comes back with the context of a first message.
         */
        warm: (context: TurnContext | null) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.context === null && context === null) return true;

            if (current.context === null && current.turn === null && current.queue.length === 0)
              yield* saveMeta({ ...current, context });

            // Known at once: a stop for no use that is under way then leaves the workspace up.
            usedAt = Date.now();

            // A thread in a folder on a Mac has a workspace only for a CLI, which starts it itself.
            if (current.summary.folder === undefined) yield* kickWarm;

            return false;
          }),

        /**
         * The agent reads this waiting message now, and a command that runs goes on in the
         * background. Where the agent cannot do that, its turn ends and the message is the next one.
         */
        sendNow: (requestId: string) =>
          Effect.gen(function* () {
            const { turn } = yield* meta;

            if (turn !== null && active !== null) yield* joinWaiting(active, turn, requestId);

            const current = yield* meta;

            if (!current.queue.some((item) => item.requestId === requestId)) return;

            yield* endTurn(
              (now) => [
                ...now.queue.filter((item) => item.requestId === requestId),
                ...now.queue.filter((item) => item.requestId !== requestId),
              ],
              false,
            );
          }),

        /** Take a waiting message back; false when the agent already has it. */
        removeWaiting: (requestId: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            const queue = current.queue.filter(
              (item) => item.requestId !== requestId || item.waiting !== true,
            );

            if (queue.length === current.queue.length) return false;

            yield* saveMeta({ ...current, queue });
            yield* setSummary({});

            if (current.held === true) yield* kick;

            return true;
          }).pipe(Semaphore.withPermit(offering)),

        resolve: () => resolveNow,

        /** The first message and what people asked after it, for another thread that does the same. */
        task: () =>
          Effect.gen(function* () {
            const { seq } = yield* meta;
            const first = (yield* entriesAfter(0, 20)).find(Entry.guards.User);

            if (first === undefined) return null;

            const from = Math.max(0, seq - READ_PAGE * READ_PAGES);

            return {
              first: {
                text: first.text,
                attachments: first.attachments ?? [],
                relayed: first.relayed,
                forwarded: first.forwarded,
                replyTo: first.replyTo,
              },
              later: ReviewAgents.laterRequests(yield* entriesBetween(from, seq), first.id),
            };
          }),

        /** This thread is now one of several attempts at its task, or the one that was kept. */
        setAttempt: (attempt: Attempt, title: string, notice: string) =>
          Effect.gen(function* () {
            const { summary } = yield* meta;

            if (JSON.stringify(summary.attempt) === JSON.stringify(attempt)) return;

            yield* setSummary({ attempt, title });
            yield* noted(notice);
          }),

        /**
         * The owner kept another attempt at the task: stop, and close the open changes. The branches
         * stay. A string is why one is still open. `last`: nobody tries again, so the chat says it.
         */
        setAside: (last: boolean) =>
          Effect.gen(function* () {
            const before = (yield* meta).summary;

            if (before.attempt !== undefined && before.attempt.kept !== false)
              yield* setSummary({ attempt: { ...before.attempt, kept: false } });

            if (before.state !== "Resolved") yield* resolveNow;

            const problems: Array<string> = [];

            for (const change of changesOf((yield* meta).summary)) {
              if (change.state !== "open") continue;

              const pull = pullAt(hostsFor("system", yield* meta), change.url);

              let merged = false;

              const problem =
                pull === null
                  ? change.url === null
                    ? null
                    : `${change.url} is not on a Git host of this project.`
                  : yield* Effect.gen(function* () {
                      const found = yield* pull.host.pull(pull.slug, pull.number);

                      if (found.state === "open" || found.state === "draft")
                        yield* pull.host.close(pull.slug, pull.number);

                      merged = found.state === "merged";

                      return null;
                    }).pipe(Effect.catch((error) => Effect.succeed(error.message)));

              if (problem !== null) problems.push(problem);
              // It merged on its Git host at the same moment, and nothing here can close it.
              else if (merged) yield* noted(`${change.url} merged before it could be closed.`);
              else {
                yield* editChange(change.repository, { state: "closed" });
                yield* closeOwnCards(change, "closed");
              }
            }

            if (before.attempt?.kept !== false)
              yield* noted("Another attempt at this task was kept, so this one stopped.");

            if (problems.length > 0 && last)
              yield* noted(`A change of this attempt is still open: ${problems.join(" ")}`);

            return problems.length === 0 ? null : problems.join(" ");
          }),

        /** `forMerge`: finished work is ready again, because the merge queue takes only that. */
        reopen: (forMerge = false) =>
          Effect.gen(function* () {
            const { summary } = yield* meta;

            yield* openAgain(forMerge ? PullNews.restOf(summary) : "Idle");
          }),

        /** A new title or pin; the project's list follows through the upcall. */
        relabel: (patch: { readonly title?: string; readonly starred?: boolean }) =>
          setSummary(patch).pipe(Effect.asVoid),

        /** The thread stays aside until `at`; null ends that, or the reminder that is due. */
        remindAt: (at: number | null) =>
          Effect.gen(function* () {
            yield* setReminder(at === null ? null : { at, due: false });

            if (at === null) yield* asideJob.cancel("aside").pipe(Effect.ignore);
            else
              yield* asideJob
                .schedule("aside", { after: Math.max(0, at - Date.now()), payload: { at } })
                .pipe(Effect.orDie);
          }),

        markRead,

        hideAttachments: (attachmentsHidden: boolean) =>
          changeSummary((summary) => ({ ...summary, attachmentsHidden }), true).pipe(Effect.asVoid),

        /* ---------- a folder on the person's Mac (lib/FolderMcp.ts) ---------- */

        openFolder: (folder: ThreadFolder, folderKey: string) =>
          Effect.gen(function* () {
            // The agent must not go on in the new folder with what it was told of the old one.
            yield* folderCalls.close;
            yield* saveMeta({ ...(yield* meta), folderKey });

            return yield* changeSummary((summary) => ({ ...summary, folder }));
          }),

        /** False: the thread has another folder, or none. */
        closeFolder: (folderId: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.summary.folder?.id !== folderId) return false;

            const { folderKey: _, ...rest } = current;

            yield* saveMeta(rest);
            yield* changeSummary(({ folder: _closed, ...summary }) => summary);
            yield* folderCalls.close;

            if (current.summary.kind === "worker")
              yield* state.storage.put(FOLDER_LEFT_KEY, true).pipe(Effect.orDie);

            return true;
          }),

        takeFolderCall: (folderId: string, folderKey: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (!holdsFolder(current, folderId, folderKey)) return null;

            const working = current.turn !== null || current.queue.length > 0;

            if (!working) return { call: null, working };

            const call = yield* folderCalls.take;

            // It may have been taken away while this waited.
            return holdsFolder(yield* meta, folderId, folderKey) ? { call, working } : null;
          }),

        answerFolderCall: (
          folderId: string,
          folderKey: string,
          callId: string,
          answer: FolderAnswer,
        ) =>
          Effect.gen(function* () {
            if (!holdsFolder(yield* meta, folderId, folderKey)) return false;

            yield* folderCalls.answer(callId, answer);

            return true;
          }),

        folderMcp: (body: McpServer.Body) =>
          Effect.gen(function* () {
            const { folder } = (yield* meta).summary;

            return yield* FolderMcp.handle(folder ?? null, folderCalls, body);
          }),

        /** Stop everything and wipe this thread's storage. The thread no longer exists after. */
        erase: () =>
          Effect.gen(function* () {
            yield* (active ?? live?.session)?.stop ?? Effect.void;

            live = null;

            yield* drive.cancel("turn").pipe(Effect.ignore);
            yield* dropBox;
            // SAFETY: the raw storage is this object's own; nothing reads it after the wipe.
            yield* Effect.promise(() => state.raw.storage.deleteAlarm());
            yield* Effect.promise(() => state.raw.storage.deleteAll());
          }),

        /** Entries 1 to `upTo` (all when null), for a fork or a shared link. */
        entriesUpTo: (upTo: number | null) =>
          meta.pipe(Effect.flatMap((current) => entriesUpTo(upTo ?? current.seq))),

        /** The newest entry id. */
        lastEntryId: () => meta.pipe(Effect.map((current) => current.seq)),

        /**
         * Drop the owner message `entryId` and everything after it, stop any work, and start a
         * new provider session that gets the earlier turns. Null when the id is not an owner
         * message; else the dropped message's text. With `files`, a worker's files go back too.
         */
        rewind: (entryId: string, files: boolean) =>
          Effect.gen(function* () {
            const from = Number(entryId);

            if (!Number.isSafeInteger(from) || from < 1) return null;

            const target = yield* kv.get(Entry, entryKey(from));

            if (Option.isNone(target) || !Entry.guards.User(target.value)) return null;

            const running = active ?? live?.session;

            const marks = files ? yield* marksBefore(from) : null;
            const chat = isProjectChat(yield* meta);
            const point = chat ? null : yield* pointBefore(yield* meta, from);
            const cut = chat ? yield* cutNow : null;

            live = null;

            yield* dropTurn(() => []);

            const kept = yield* entriesUpTo(from - 1);

            History.rewind(yield* ledger, from, Date.now());
            yield* dropEntriesFrom(from);

            if (cut !== null) yield* kv.put(Turns.Cut, CUT, Turns.rewound(cut, from));

            const later = yield* kv.list(Marks, MARKS, { start: marksKey(from) });

            for (const [key] of later) yield* kv.remove(key);

            yield* points.dropFrom(from);

            const {
              rewoundForward: _older,
              rewoundReply: _too,
              rewoundComments: _also,
              ...current
            } = replaced(yield* meta);

            const { comments, forwarded, replyTo, text } = target.value;
            const generation = (current.generation ?? 0) + 1;
            const copy = point === null ? null : copyOf(point, generation);

            if (point !== null && copy !== null) yield* copyPrompt(point.key, copy.sessionKey);

            chatRecord = AutoMode.EMPTY;

            const rewound: Meta = {
              ...current,
              summary: { ...current.summary, since: [] },
              generation,
              ...(copy ?? { carry: carryOf(kept, "rewound", current.summary.kind) }),
              ran: [],
              reacted: (current.reacted ?? []).filter((item) => Number(item.entryId) < from),
              rewoundFrom: Math.min(current.rewoundFrom ?? from, from),
            };

            yield* saveMeta({
              ...rewound,
              ...(forwarded !== undefined && { rewoundForward: forwarded }),
              ...(replyTo !== undefined && { rewoundReply: replyTo }),
              ...(comments !== undefined && { rewoundComments: { text, comments } }),
            });
            yield* PubSub.publish(events, ThreadEvent.cases.Rewound.make({ from: String(from) }));
            yield* Effect.all([setState("Idle"), running?.stop ?? Effect.void], {
              concurrency: 2,
              discard: true,
            });

            const back = marks !== null && (yield* bringBack(marks));

            if (back) {
              const now = yield* meta;

              if (now.carry !== undefined)
                yield* saveMeta({ ...now, carry: carryOf(kept, "rewoundFiles", now.summary.kind) });
              else if (now.note !== undefined)
                yield* saveMeta({ ...now, note: noteOf("rewoundFiles") });
            }

            yield* noted(
              back
                ? "Rewound to an earlier message. The files went back too. The later work stays in the branch's history."
                : files && (yield* meta).summary.kind === "worker"
                  ? "Rewound to an earlier message. The files could not go back, so they did not change."
                  : "Rewound to an earlier message. Files and branches did not change.",
            );

            return target.value.text;
          }).pipe(whileStopping),

        /**
         * Fill a new thread with a copy of another thread's entries. Call once, right after
         * init and before any message. The first turn gets the copied conversation.
         */
        importFork: (
          entries: ReadonlyArray<Entry>,
          baseBranch: string | null,
          baseThread: string | null = null,
        ) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.seq > 0) return;

            const sql = yield* ledger;
            const taken = entries.filter(forkable);
            const ids = new Map(taken.map((entry, index) => [entry.id, String(index + 1)]));
            const copied = taken.map((entry) => Replies.copied(entry, ids));
            let seq = 0;

            for (const entry of copied) {
              seq += 1;

              const own = { ...entry, id: String(seq) };

              yield* kv.put(Entry, entryKey(seq), own);
              History.append(sql, own);
            }

            yield* saveMeta({
              ...current,
              seq,
              generation: 1,
              carry: carryOf(copied, "forked", current.summary.kind),
              baseBranch,
              baseThread,
            });
          }),

        lookAtPulls,

        /** Another change went into the repository: this one is behind until its next turn or its merge. */
        baseMoved: (repository: string) =>
          Effect.gen(function* () {
            const change = changeIn(yield* meta, repository);

            if (change === undefined || change.state !== "open") return;

            if (change.baseState === "behind" || change.baseState === "conflict") return;

            yield* editChange(repository, { baseState: "behind" });
          }),

        /**
         * See ProbeWork in the contract: one worker turn with the agent left out. The copy,
         * the workspace, the push and the change are the real ones.
         */
        probeWork: (context: TurnContext, files: Readonly<Record<string, string>>) =>
          Effect.gen(function* () {
            const before = yield* meta;
            const startedAt = Date.now();

            yield* saveMeta({ ...before, context });

            if (before.context === null) yield* kickCopy;

            yield* ensureContainer("openrouter-key");

            const readyMs = Date.now() - startedAt;
            const current = yield* meta;

            const followMs = yield* timed(followBases(current, placesIn(current)));

            const seen = yield* shIn("git ls-files");

            for (const [path, content] of Object.entries(files))
              yield* shIn(
                `mkdir -p "$(dirname ${quote(path)})" && printf %s ${quote(content)} > ${quote(path)}`,
              );

            const { changes } = yield* ship(current, null, null);

            // As an agent would try it, without the thread's key: must be refused.
            // After the commit, so that there is something to push.
            const direct = yield* shIn(
              `git push -q base HEAD:${quote(storedPrimary(current)?.defaultBranch ?? "main")} 2>&1 && echo pushed-default || true`,
            );

            const probed = yield* setChanges(changes);

            yield* setState("ReadyForReview");

            return {
              threadId: current.summary.id,
              change: probed.change ?? null,
              files: seen.output.split("\n").filter((line) => line !== ""),
              defaultBranchOpen: direct.output.includes("pushed-default"),
              readyMs,
              followMs,
            };
          }),

        /** Merge one change for the project's queue. False: the thread works on something now. */
        takeTicket: (ticket: Ticket, method: MergeMethodSetting) =>
          Effect.gen(function* () {
            const taken = yield* queued.take(ticket);

            if (taken) yield* kv.put(MergeMethodSetting, LAND_METHOD, method);

            return taken;
          }),

        /** The ticket can be gone: look at it now. */
        lookAtTicket: () => queued.lookNow,

        /** The checks of a commit on a Git host, such as the one that a merge left. */
        /** Whether the checks of the default branch of a repository on a Git host pass now. */
        branchPasses: (repository: string) =>
          Effect.gen(function* () {
            const { context } = yield* meta;
            const repo = context?.repositories.find((item) => item.slug === repository);

            if (repo === undefined || serverOf(repo) === null) return false;

            const ci = yield* hostOf("system", repo).ci(repo.slug, repo.defaultBranch);

            return ci.state === "success" && ci.problem === null;
          }).pipe(Effect.catchTag("HostRefused", () => Effect.succeed(false))),

        commitChecks: (repository: string, commit: string) =>
          meta.pipe(
            Effect.flatMap(({ summary }) =>
              checksOf(
                repository,
                changesOf(summary).find((change) => sameRepo(change.repository, repository))?.url ??
                  null,
                commit,
              ),
            ),
          ),

        /** The files that are not the same in two commits; null when its host cannot say. */
        changedBetween: (repository: string, from: string, to: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            const pull = pullAt(
              hostsFor("system", current),
              changeIn(current, repository)?.url ?? null,
            );

            return pull === null ? null : yield* pull.host.changedFiles(pull.slug, from, to);
          }).pipe(Effect.catch(() => Effect.succeed(null))),

        /**
         * Put a review's result on its pull request, as this thread's agent: its controls count.
         * Gives the comment's id, or null when there is none.
         */
        commentReview: (review: Review, url: string, before: number | null) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const found = pullAt(hostsFor("agent", current), url);

            // With "ask", a card for each comment would be worse than no comment.
            if (found === null || githubAccess(controlsOf(current)).write !== "allow")
              return before;

            return yield* ReviewComment.post(
              found.host,
              found.slug,
              found.number,
              review,
              before,
            ).pipe(
              Effect.catch((error) =>
                Effect.logWarning("review comment not written", error.message).pipe(
                  Effect.as(before),
                ),
              ),
            );
          }),

        /** Merge a change that no thread made. The owner approved it at this commit. */
        mergePull: (repository: string, number: number, head: string, method: MergeMethodSetting) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (githubAccess(controlsOf(current)).write === "deny")
              return { isError: true, text: "This chat may not write to a Git host." };

            const repo = current.context?.repositories.find((item) => item.slug === repository);

            if (repo === undefined || serverOf(repo) === null)
              return { isError: true, text: `${repository} is not on a Git host of this project.` };

            const host = hostOf("system", repo);

            const outcome = yield* host.merge(yield* host.pull(repository, number), method, head);

            return {
              isError: false,
              text:
                outcome === "merged"
                  ? "Merged."
                  : `${host.name} merges it by itself when its checks and reviews allow.`,
            };
          }).pipe(
            Effect.catchTag("HostRefused", (refused) =>
              Effect.succeed({ isError: true, text: `Not merged: ${refused.message}` }),
            ),
          ),

        /**
         * Push the agent's commits and open a change for each repository that has some, or for
         * one of them.
         */
        openChange: (title: string, body: string, repository: string | null) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const { branch } = current.summary;

            const places = placesIn(current).filter(
              (place) => repository === null || sameRepo(place.repo.slug, repository),
            );

            if (branch === null || places.length === 0)
              return notOpened(
                repository === null
                  ? "This thread has no repository, so it has no change to open."
                  : `${repository} is not a repository of this project.`,
              );

            const mayWrite = githubAccess(controlsOf(current)).write === "allow";
            const allowed = places.filter((place) => mayWrite || isStored(place.repo));

            if (allowed.length === 0)
              return notOpened(
                "Changes on Git hosts are off for this chat (Agent controls: Change GitHub). Ask the owner to allow them.",
              );

            const unsaved = yield* Effect.filter(allowed, (place) =>
              shIn(WorkTree.dirty(place, branch)).pipe(
                Effect.map((out) => /^dirty$/m.test(out.output)),
              ),
            );

            if (unsaved.length > 0)
              return notOpened(
                `There are changes that are not committed in ${unsaved.map((place) => place.repo.slug).join(" and ")}. Commit them first.`,
              );

            const known = changesOf(current.summary);

            const shipped = yield* Effect.forEach(allowed, (place) =>
              shipOne(current, branch, place, null, {
                title,
                body,
                written: body.trim() !== "",
                again: true,
                still: Effect.succeed(true),
              }),
            );

            const opened = yield* withNumbers(
              shipped.flatMap(({ change }) => (change === null ? [] : [change])),
            );

            const problems = shipped.flatMap(({ problem }) => (problem === null ? [] : [problem]));

            const others = known.filter(
              (item) => !opened.some((change) => sameRepo(change.repository, item.repository)),
            );

            // The first repository's change stays first.
            const order = placesIn(current).map((place) => place.repo.slug);

            if (opened.length > 0)
              yield* setChanges(
                [...opened, ...others].toSorted(
                  (a, b) => order.indexOf(a.repository) - order.indexOf(b.repository),
                ),
              );

            const lines = opened.map((change) => {
              const size = `${change.files} files, +${change.insertions} -${change.deletions}, ${change.branch} into ${change.base}`;

              if (change.url === null)
                return `The change request ${change.number === undefined ? "" : `#${change.number} `}to ${change.repository} is open: ${size}. Its text for the owner is your report at the end of this turn.`;

              return known.some((item) => item.url === change.url)
                ? `Pushed to ${change.url}.`
                : `Opened ${change.url} (${size}).`;
            });

            if (opened.length === 0 && problems.length === 0)
              return notOpened("The branch has no commits of its own yet.");

            return { text: [...lines, ...problems].join("\n"), isError: problems.length > 0 };
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                text: `The change was not opened: ${String(error)}`,
                isError: true,
              }),
            ),
          ),

        /**
         * What the running turn was asked, for the work it hands to a thread. `words` is what
         * people wrote, empty when Farstep or a thread started the turn. Null between turns.
         */
        asked: () =>
          meta.pipe(
            Effect.map(({ turn }) =>
              turn === null
                ? null
                : {
                    requestId: turn.requestId,
                    replyPath: Routing.currentPath([turn, ...(turn.joined ?? [])]),
                    words: [turn, ...(turn.joined ?? [])]
                      .flatMap((item) => (sourceOf(item) === "person" ? [item.text] : []))
                      .join("\n\n"),
                    attachments: askedIn(turn).attachments,
                    author: turn.author,
                    replyTo: [turn, ...(turn.joined ?? [])].find(
                      (item) => sourceOf(item) === "person" && item.replyTo !== undefined,
                    )?.replyTo,
                  },
            ),
          ),

        /** What a reply to the entry `id` keeps of it. Null when no message has this id. */
        replyTo: (id: string) =>
          Effect.gen(function* () {
            const seq = Number(id);

            if (!Number.isSafeInteger(seq) || seq < 1) return null;

            const entry = yield* kv.get(Entry, entryKey(seq));

            return Option.isNone(entry) ? null : Replies.of(entry.value);
          }),

        /** The newest messages before entry `before`, for an agent of another thread. */
        conversation: (before: number | null) =>
          Effect.gen(function* () {
            const { seq } = yield* meta;
            let end = Math.min(before ?? seq + 1, seq + 1);
            const lines: Array<Conversation.Line> = [];

            for (let page = 0; page < READ_PAGES && end > 1; page += 1) {
              const start = Math.max(0, end - 1 - READ_PAGE);
              const last = end;
              const entries = yield* entriesAfter(start, READ_PAGE);

              lines.unshift(
                ...Conversation.linesOf(entries.filter((entry) => Number(entry.id) < last)),
              );
              end = start + 1;

              if (Conversation.newest(lines).full) break;
            }

            const { kept, full } = Conversation.newest(lines);

            return {
              text: kept.map((line) => line.text).join("\n\n"),
              /** Where the next read goes on, or null at the start of the thread. */
              before: full ? (kept[0]?.id ?? null) : end > 1 ? end : null,
            };
          }),

        /** The tool `search_history`: words to find, or one event to read. */
        searchHistory: (query: string, event: number | null, page: number, messagesOnly = false) =>
          Effect.gen(function* () {
            const sql = yield* ledger;
            const { seq, turn } = yield* meta;

            return event === null
              ? History.search(
                  sql,
                  query,
                  messagesOnly ? seq + 1 : (turn?.startSeq ?? seq + 1),
                  messagesOnly,
                )
              : History.read(sql, event, page, messagesOnly);
          }),

        /** Copy a file from the workspace to project storage, to show it. */
        storeShared: (path: string) =>
          Effect.gen(function* () {
            const current = yield* meta;
            const choice = choiceOf(current);

            const info =
              choice === null ? null : yield* credentials.getByName(choice.credentialId).info();

            if (
              current.summary.kind !== "worker" &&
              !runsChange(current) &&
              inThread(info?.provider)
            )
              return {
                ok: false as const,
                reason: "This chat has no workspace: give the path of a project file.",
              };

            const name = path.split("/").at(-1) ?? "file";
            const id = crypto.randomUUID().slice(0, 8);
            const stored = attachmentPath(current.summary.id, id, name);
            const out = yield* shIn(Share.uploadScript(path, stored));

            return out.exitCode === 0
              ? { ok: true as const, path: stored }
              : { ok: false as const, reason: Share.problemOf(path, out) };
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({ ok: false as const, reason: `${path}: ${String(error)}` }),
            ),
          ),

        /** What the verifier must play, or why its result cannot be taken now. */
        proofFor: (
          given:
            | { readonly result: Acceptance.Submission }
            | { readonly failure: typeof Acceptance.Failure.Type },
        ) =>
          Effect.gen(function* () {
            const target = (yield* meta).context?.review;

            if (target === undefined) return proofRefused("This thread has no change to check.");

            const saved = yield* kv.get(Schema.Array(Acceptance.Scenario), SCENARIOS_KEY);

            if (Option.isNone(saved))
              return proofRefused("The acceptance checks were not read yet.");

            const facts = yield* changeFacts;

            const problem =
              "failure" in given
                ? Acceptance.failureProblem(saved.value, given.failure)
                : Acceptance.submissionProblem(
                    saved.value,
                    given.result,
                    facts.files,
                    facts.since === undefined
                      ? new Set()
                      : Acceptance.stillPassed(saved.value, target.passed ?? []),
                  );

            if (problem !== null) return proofRefused(problem);

            const nothingNew = target.passed !== undefined && Acceptance.onlyFromBase(facts);

            // Where the verifier has no choice, only new work from elsewhere may leave the app off.
            if (
              target.maySkip !== true &&
              !nothingNew &&
              "result" in given &&
              Acceptance.isNotRun(given.result)
            )
              return proofRefused(Acceptance.MUST_RUN);

            // Proof is about one commit, so that commit must be what is on the disk.
            const at = yield* Box.sh(
              box,
              `git -C /workspace/${quote(WorkTree.placesOf([target.repository])[0]?.dir ?? "repo")} rev-parse HEAD`,
            );

            return at.stdout.trim() === target.head
              ? {
                  ok: true as const,
                  scenarios: saved.value,
                  head: target.head,
                  repository: target.repository.slug,
                  /** The project does not say yet how to run it. */
                  newSkill: !facts.skill,
                  /** The author did nothing new that runs since the last result. */
                  nothingNew,
                }
              : proofRefused(
                  `The checkout is not at ${target.head}. Go back to that commit and play the scenarios there.`,
                );
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(proofRefused(`The workspace did not answer: ${String(error)}`)),
            ),
          ),

        /** The agent shows files in the chat. A string is why not. */
        agentShare: (files: ReadonlyArray<Attachment>, note: string) =>
          Effect.gen(function* () {
            if ((yield* meta).turn === null) return "No turn runs.";

            yield* append(
              Entry.cases.Assistant.make({
                id: "",
                at: 0,
                text: note,
                attachments: [...files],
              }),
            );

            return null;
          }),

        /** What an agent of a workflow did so far (Workflows.ts). */
        stepState: () =>
          Effect.gen(function* () {
            const { failedTurn, queue, seq, summary, turn } = yield* meta;
            const stuck = summary.state === "WaitingOnYou";

            // The same turn goes on when the usage limit resets.
            const waits =
              failedTurn !== undefined && !stuck && Option.isSome(yield* kv.get(GoOn, GO_ON));

            const recent = yield* entriesAfter(Math.max(0, seq - READ_PAGE), READ_PAGE);
            const notice = recent.findLast((entry) => Entry.guards.Notice(entry));

            return {
              rest: stuck || (turn === null && queue.length === 0 && !waits),
              text: Report.lastWordsIn(recent),
              problem: stuck
                ? (summary.waitingReason ?? "It waits for the owner.")
                : failedTurn === undefined
                  ? null
                  : notice !== undefined && Entry.guards.Notice(notice)
                    ? notice.text
                    : "Its turn ended with an error.",
            };
          }),

        /** What the agent said last since the newest message to it, or null. */
        saidLately: () =>
          Effect.gen(function* () {
            const { seq } = yield* meta;
            const recent = yield* entriesAfter(Math.max(0, seq - READ_PAGE), READ_PAGE);

            return Report.lastWordsIn(recent);
          }),

        /** A comment on GitHub comes here as a message, so auto-fix leaves it alone. */
        takeComment: (who: string, at: string) =>
          Effect.gen(function* () {
            const key = commentKey({ who, at });
            const taken = yield* takenComments;

            if (!taken.includes(key))
              yield* kv.put(Schema.Array(Schema.String), TAKEN_COMMENTS, [
                ...taken.slice(-49),
                key,
              ]);
          }),

        /**
         * For each of these messages: whether its turn began (one that is not here yet has none), and what the agent said last, when
         * that can only be about the message.
         */
        saidTo: (requestIds: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const { seq, queue } = yield* meta;
            const recent = yield* entriesAfter(Math.max(0, seq - READ_PAGE), READ_PAGE);

            return yield* Effect.forEach(requestIds, (requestId) =>
              Effect.gen(function* () {
                const came = yield* state.storage
                  .get<boolean>(`req:${requestId}`)
                  .pipe(Effect.orDie);

                return {
                  requestId,
                  begun: came === true && !queue.some((item) => item.requestId === requestId),
                  said: GitHubMention.saidIn(recent, requestId),
                };
              }),
            );
          }),

        /** Answer a comment on GitHub as this thread's agent: its controls count. */
        answerOnGithub: (place: GitHubMention.Place, reply: GitHubMention.Reply) =>
          Effect.gen(function* () {
            const current = yield* meta;

            // As for the comment of a review: no card for each comment.
            if (githubAccess(controlsOf(current)).write !== "allow") return;

            const call = callAs("agent", GITHUB);

            const open = yield* GitServers.hostOf(GITHUB, call)
              .isPublic(place.slug)
              .pipe(Effect.orElseSucceed(() => true));

            const { status, text } = yield* GitHubMention.answer(
              call,
              place,
              open ? reply.short : (reply.full ?? reply.short),
            );

            if (status >= 300)
              yield* Effect.logWarning(
                `comment on GitHub not written: ${status}`,
                text.slice(0, 300),
              );
          }),

        /** Ask the owner about a call of a tool in ALWAYS_ASKED. */
        approveCall: (
          tool: string,
          input: string,
          about?: AskCard,
          wanted?: ReadonlyArray<MergeAsked>,
        ) => approvals.approve(tool, input, true, about, wanted),

        /** A person answers a card: what Farstep does for a yes, before `answerApproval`. */
        takeApproval: (approvalId: string, decision: Approvals.Decision) =>
          approvals.take(approvalId, decision),

        /** A person said yes to a merge, here or elsewhere: the cards about it are answered. */
        mergeAnswered: (
          threadId: ThreadId,
          repository: string | null,
          wake: boolean,
          settled: Parameters<typeof approvals.merging>[3],
        ) => approvals.merging(threadId, repository, wake, settled),

        /**
         * What was said here about the merge or the setting that `input` names. Null: a person
         * wrote something that no agent read yet.
         */
        heardOf: (tool: string, input: string) =>
          Effect.gen(function* () {
            const current = yield* meta;

            // A newer message that the agent has not read can say something else.
            if (current.queue.some((item) => sourceOf(item) === "person")) return null;

            const entries: Array<Entry> = [];

            for (let page = 0, end = current.seq; page < READ_PAGES && end > 0; page += 1) {
              const start = Math.max(0, end - READ_PAGE);

              entries.unshift(...(yield* entriesAfter(start, end - start)));
              end = start;
            }

            return MergeWords.heardIn(entries, tool, input);
          }),

        /** What this thread was asked to do, for the agents that review its change. */
        requests: (): Effect.Effect<ReviewAgents.Asked, never, RuntimeContext> =>
          Effect.gen(function* () {
            const { seq } = yield* meta;
            const first = (yield* entriesAfter(0, 20)).find(Entry.guards.User);
            const from = Math.max(0, seq - READ_PAGE * READ_PAGES);
            const entries = yield* entriesBetween(from, seq);

            return {
              task: first?.text ?? null,
              later: ReviewAgents.laterRequests(entries, first?.id),
              shots: ReviewAgents.shotsIn(entries),
            };
          }),

        /** What people wrote to this thread since this time, also what no agent read yet. */
        saidSince: (since: number) =>
          Effect.gen(function* () {
            const current = yield* meta;

            const waiting = current.queue.flatMap((item) =>
              item.waiting === true && sourceOf(item) === "person" ? [item.text] : [],
            );

            const said: Array<string> = [];

            for (let page = 0, end = current.seq; page < READ_PAGES && end > 0; page += 1) {
              const start = Math.max(0, end - READ_PAGE);
              const entries = yield* entriesAfter(start, end - start);

              said.unshift(
                ...entries.flatMap((entry) =>
                  Entry.guards.User(entry) && entry.at > since && entry.relayed === undefined
                    ? [entry.text]
                    : [],
                ),
              );

              if ((entries[0]?.at ?? 0) <= since) break;

              end = start;
            }

            return [...said, ...waiting];
          }),

        /**
         * The words with which a person asked for the merge that `input` names, or null. This
         * chat's open cards about it are answered then.
         */
        mergeWords: (
          tool: string,
          input: string,
          thread: string,
          task: string,
          lines: ReadonlyArray<MergeWords.Line>,
          reviewers: ReadonlyArray<string>,
          protectedFiles: ReadonlyArray<string> | null,
        ) =>
          Effect.gen(function* () {
            if (Approvals.refusal(controlsOf(yield* meta), tool) !== null) return null;

            const words = yield* MergeWords.wordsFor(
              yield* checkModel,
              lines,
              { input, thread, task, reviewers, protectedFiles },
              Date.now(),
            );

            if (words !== null)
              yield* approvals.saidYes(tool, (other) => MergeWords.sameSubject(other, input));

            return words;
          }),

        /** The same for a change of a setting. Null too when a yes on its card waits for the call. */
        settingWords: (
          tool: string,
          input: string,
          wanted: SettingWords.Wanted,
          lines: ReadonlyArray<MergeWords.Line>,
          timeZone: string | null,
        ) =>
          Effect.gen(function* () {
            if (Approvals.refusal(controlsOf(yield* meta), tool) !== null) return null;

            if (yield* approvals.hasYes(tool, input)) return null;

            const words = yield* SettingWords.wordsFor(
              yield* checkModel,
              lines,
              wanted,
              Date.now(),
              timeZone,
            );

            if (words !== null)
              yield* approvals.saidYes(tool, (other) => MergeWords.sameSubject(other, input));

            return words;
          }),

        /** Why this chat's controls turn a tool off, or null. */
        refusalOf: (tool: string) =>
          meta.pipe(Effect.map((current) => Approvals.refusal(controlsOf(current), tool))),

        remind: (minutes: number, note: string) => selfWake.remind(minutes, note),

        watchCi: (change: string, deploy = false) => selfWake.watch(change, deploy),

        /** Wake this thread when the owner can be asked to merge these. A string: ask them now. */
        askLater: (changes: ReadonlyArray<SelfWake.Asking>) => selfWake.askLater(changes),

        askOwner: (question: string, options: ReadonlyArray<AskChoice>, secret?: NetworkSecret) =>
          selfWake.ask(question, options, secret),

        /** Turn auto-fix on or off for the thread's pull request. */
        setAutoFix: (on: boolean) =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.summary.kind !== "worker") return current.summary;

            // Turning it on starts fresh: only comments and CI runs from now on count.
            yield* saveMeta({ ...current, autoFix: AutoFix.fresh(Date.now()), autoFixOf: [] });

            const summary = yield* setSummary({ autoFix: on });

            if (!on) yield* autoFixJob.cancel("watch").pipe(Effect.ignore);
            else yield* autoFixArm.run;

            return summary;
          }),

        /** Fault test: the container goes away mid-turn; thread state is left as it is. */
        killContainer: () => dropBox,

        /* ---------- the workspace browser (see lib/BrowserBox.ts) ---------- */

        browserState: (at?: BrowserPoint) =>
          at === undefined
            ? BrowserBox.state(box)
            : touchOften.pipe(Effect.andThen(BrowserBox.stateAt(box, at))),

        browserStart: () => touchOften.pipe(Effect.andThen(BrowserBox.start(box))),

        browserFrame: (after: number) => BrowserBox.frame(box, after),

        /** Take over or hand back; the transcript says so, and the agent reads it next turn. */
        browserControl: (controller: BrowserController) =>
          Effect.gen(function* () {
            yield* touchOften;

            const before = yield* BrowserBox.state(box);
            const after = yield* BrowserBox.control(box, controller);

            if (after.running && before.controller !== after.controller) {
              yield* append(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text:
                    controller === "human"
                      ? "The browser is under a person's control. The agent waits until it is handed back."
                      : "The agent has the browser again.",
                }),
              );
            }

            return after;
          }),

        browserInput: (event: BrowserInput) =>
          touchOften.pipe(Effect.andThen(BrowserBox.input(box, event))),

        /** Fetch a web page for the web fetch tool. `named`: see Props.ts. */
        fetchPage: (url: string, named: boolean) =>
          Effect.gen(function* () {
            const { summary } = yield* meta;

            const proxy = yield* loopback(
              InterceptProps.cases.Egress.make({
                projectId: summary.projectId,
                threadId: summary.id,
                extraHosts: [],
                page: named,
              }),
            );

            const page = yield* Web.fetchPage(proxy, url, render);

            return { ok: true as const, page };
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed({
                ok: false as const,
                reason: error instanceof Web.WebError ? error.message : String(error),
                refused: error instanceof Web.WebError ? (error.refused ?? null) : null,
                unnamed: error instanceof Web.WebError && error.unnamed === true,
              }),
            ),
          ),

        /** Whether the agent may read a page whose address nobody named (Pages.ts). */
        openPage: (url: string) =>
          Effect.flatMap(someoneAnswers, (attended) => approvals.openPage(url, attended)),

        /** See ProbeContainer in the contract. Runs no agent and needs no credential. */
        probe: (canary: string, listedHost: string, unlistedHost: string, size?: WorkspaceSize) =>
          Effect.gen(function* () {
            const startedAt = Date.now();

            probeSize = size;

            yield* ensureContainer("openrouter-key");

            const coldStartMs = Date.now() - startedAt;
            const cold = lastStart;

            const warmStartMs = yield* timed(ensureContainer("openrouter-key"));
            const execMs = yield* timed(Box.sh(box, "true"));
            const cliVersionMs = yield* timed(Box.sh(box, "claude --version"));

            // A turn as the Claude adapter starts it, with a token that is no sign-in: the
            // CLI starts, reads its MCP servers, is refused and exits. No model runs.
            const cliTurn = `probe-cli-${startedAt}`;
            const cliFrom = Date.now();

            yield* Box.sh(
              box,
              `cd /workspace/scratch && /opt/farstep/bin/turn ${quote(cliTurn)} claude -p hi --output-format stream-json --verbose --mcp-config /var/farstep/mcp.json`,
              { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-speedprobe", IS_SANDBOX: "1" },
            );

            const cliLines = yield* turnLines(
              (script) =>
                Box.sh(box, script).pipe(
                  Effect.map((out) => ({ output: out.stdout })),
                  Effect.mapError(
                    (cause) => new AdapterError({ message: String(cause), retryable: true }),
                  ),
                ),
              cliTurn,
              1,
            ).pipe(
              Stream.map((line) => ({ log: line.log, at: Date.now() - cliFrom })),
              Stream.runCollect,
              Effect.timeout("60 seconds"),
              Effect.catch(() => Effect.succeed([])),
            );

            yield* Box.sh(box, "pkill -f 'claude -p hi' || true").pipe(Effect.ignore);

            const cliFirstLineMs = [...cliLines].find((line) => line.log)?.at ?? null;
            const cliExitMs = [...cliLines].find((line) => !line.log)?.at ?? null;

            // The same on the process that stays open: how long a turn takes when the CLI
            // is already up. The refused sign-in ends each turn with an error result.
            const chatTurn = (turn: string) =>
              timed(
                Box.sh(
                  box,
                  `cd /workspace/scratch && /opt/farstep/bin/chat-turn ${quote(turn)} hi '' claude -p --input-format stream-json --output-format stream-json --verbose --mcp-config /var/farstep/mcp.json`,
                  { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-speedprobe", IS_SANDBOX: "1" },
                ).pipe(
                  Effect.andThen(
                    turnLines(
                      (script) =>
                        Box.sh(box, script).pipe(
                          Effect.map((out) => ({ output: out.stdout })),
                          Effect.mapError(
                            (cause) =>
                              new AdapterError({ message: String(cause), retryable: true }),
                          ),
                        ),
                      turn,
                      1,
                    ).pipe(Stream.runDrain),
                  ),
                  Effect.timeout("60 seconds"),
                ),
              ).pipe(Effect.catch(() => Effect.succeed(null)));

            const chatFirstMs = yield* chatTurn(`probe-chat-a-${startedAt}`);
            const chatNextMs = yield* chatTurn(`probe-chat-b-${startedAt}`);

            yield* Box.sh(box, "/opt/farstep/bin/chat-turn --end || true").pipe(Effect.ignore);

            // Code mode on the real sandbox: the program's call must come back to this object.
            const programTry = yield* CodeMode.run(
              {
                sandbox: (options) => sandboxOf("probe", options),
                groups: [{ server: "probe", tools: [{ name: "numbers" }] }],
                gate: () => Effect.succeed({ ok: true }),
                call: () => Effect.succeed("[1, 2, 3]"),
              },
              "const all = await tools.probe__numbers({}); return `${all.length} ${typeof fetch}`;",
            ).pipe(Effect.map(({ text }) => text));

            // A turn's command as the Antigravity adapter builds it, with no sign-in: a flag
            // that a newer CLI refuses shows here, not first in a person's chat.
            const agyTry = yield* Box.sh(
              box,
              "cd /workspace/scratch && export AGY_CLI_DISABLE_AUTO_UPDATE=true; timeout 20 agy -p hi --output-format stream-json --model gemini-3-pro --dangerously-skip-permissions --conversation none </dev/null 2>&1 | head -c 400; echo; echo ---; timeout 20 agy --help </dev/null 2>&1 | head -c 5000",
            ).pipe(
              Effect.map((out) => out.stdout),
              Effect.catch(() => Effect.succeed("")),
            );

            // A workspace cannot write hooks as a file, and `customize` is the way in.
            const callProject = (id: number, name: string, args: Schema.JsonObject) =>
              `curl -s --max-time 90 -H 'content-type: application/json' --data ${quote(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  method: "tools/call",
                  params: { name, arguments: args },
                }),
              )} http://${Box.MCP_HOST}/${PROJECT_SERVER}`;

            const customize = (id: number, target: string, content: string) =>
              `${callProject(id, CUSTOMIZE_TOOL, {
                target,
                content,
                reason: "The probe asks for it.",
              })} >/dev/null || true`;

            const claudeWriteStatus = yield* Box.sh(
              box,
              [
                customize(1, ".claude/skills/probe/SKILL.md", PROBE_SKILL),
                customize(2, ".claude/settings.json", PROBE_HOOKS),
                customize(3, BUTTONS_TARGET, PROBE_BUTTONS),
                `${callProject(4, "automation_create", {
                  title: "Probe",
                  prompt: "Do nothing.",
                  event: "deploy.failed",
                })} >/dev/null || true`,
                `curl -s -o /dev/null -w '%{http_code}' --max-time 20 -X PUT --data '{}' http://${CONTEXT_HOST}/files/.claude/settings.json || true`,
              ].join("\n"),
            ).pipe(
              Effect.map((out) => Number(out.stdout.trim()) || 0),
              Effect.catch(() => Effect.succeed(0)),
            );

            const search = yield* Box.sh(
              box,
              [
                `( env | grep -F -l -- ${quote(canary)} >/dev/null && echo env ) || true`,
                `grep -rlF -- ${quote(canary)} /workspace /var/farstep /root /tmp /etc /opt/farstep 2>/dev/null | head -20 || true`,
              ].join("\n"),
            );

            const status = (host: string) =>
              Box.sh(
                box,
                `curl -s -o /dev/null -D /tmp/probe-headers -w '%{http_code}' --max-time 20 ${quote(`https://${host}/`)} || true; echo; grep -i -c '^x-farstep-denied' /tmp/probe-headers || true`,
              ).pipe(
                Effect.map((out) => {
                  const [code = "0", denied = "0"] = out.stdout.trim().split("\n");

                  return { status: Number(code) || 0, denied: Number(denied) > 0 };
                }),
              );

            const listed = yield* status(listedHost);
            const unlisted = yield* status(unlistedHost);

            // The project's instructions name the host's front page, and nothing names the other.
            const pageTry = yield* Effect.forEach(["", "?made=up"], (query, index) =>
              Box.sh(
                box,
                `${callProject(5 + index, FETCH_TOOL.name, {
                  url: `https://${unlistedHost}/${query}`,
                  question: "What is this site for?",
                })} || true`,
              ).pipe(Effect.map((out) => out.stdout.slice(0, 2000))),
            );

            // A turn's output path with a writer that is known to flush: five lines, a second apart.
            const probeTurn = `probe-${startedAt}`;

            yield* Box.sh(
              box,
              `/opt/farstep/bin/turn ${quote(probeTurn)} sh -c 'for i in 1 2 3 4 5; do echo "{\\"n\\":$i}"; sleep 1; done'`,
            );

            const arrivals = yield* turnLines(
              (script) =>
                Box.sh(box, script).pipe(
                  Effect.map((out) => ({ output: out.stdout })),
                  Effect.mapError(
                    (cause) => new AdapterError({ message: String(cause), retryable: true }),
                  ),
                ),
              probeTurn,
              1,
            ).pipe(
              Stream.map((line) => line.text),
              Stream.filter((line) => line.includes('"n"')),
              Stream.map(() => Date.now()),
              Stream.take(5),
              Stream.runCollect,
              Effect.timeout("30 seconds"),
              Effect.catch(() => Effect.succeed([])),
            );

            const [firstArrival = 0] = arrivals;

            yield* dropBox;

            const restartedAt = Date.now();

            yield* ensureContainer("openrouter-key");

            const restartMs = Date.now() - restartedAt;

            // Save the workspace and stop it, as `stopUnused` does, and start it from the save: how
            // long each takes, and whether a file written before the save is there after.
            yield* Box.sh(box, "echo kept > /workspace/scratch/probe-kept");

            const savingAt = Date.now();

            const rested = yield* Box.use(box).pipe(
              Effect.flatMap(({ saved }) => restBox(saved, savingAt)),
              Effect.orElseSucceed(() => false),
            );

            const snapshotMs = Date.now() - savingAt;
            const made = rested ? Option.fromNullishOr(yield* savedSnapshot) : Option.none();

            yield* dropBox;

            const restore = yield* Option.match(made, {
              onNone: () => Effect.succeed({}),
              onSome: (saved) =>
                Effect.gen(function* () {
                  probeRestore = true;

                  const restoringAt = Date.now();

                  yield* ensureContainer("openrouter-key");

                  const restoreMs = Date.now() - restoringAt;
                  const file = yield* Box.sh(box, "cat /workspace/scratch/probe-kept");

                  probeRestore = false;
                  yield* dropBox;

                  return {
                    snapshotMs,
                    snapshotBytes: saved.bytes,
                    restoreMs,
                    restoreBootMs: lastStart?.bootMs ?? 0,
                    restorePrepareMs: lastStart?.prepareMs ?? 0,
                    restoreKept: file.stdout.trim() === "kept",
                  };
                }),
            });

            return {
              coldStartMs,
              restartMs,
              agyTry,
              programTry,
              claudeWriteStatus,
              canaryFound: search.stdout
                .split("\n")
                .map((line) => line.trim())
                .filter((line) => line !== ""),
              listedStatus: listed.status,
              unlistedStatus: unlisted.status,
              pageTry,
              unlistedDeniedByProxy: unlisted.denied,
              streamLagMs: [...arrivals].map((at) => at - firstArrival),
              speed: {
                ...(cold ?? { armMs: 0, bootMs: 0, trustMs: 0, prepareMs: 0 }),
                warmStartMs,
                execMs,
                cliVersionMs,
                cliFirstLineMs,
                cliExitMs,
                chatFirstMs,
                chatNextMs,
                ...restore,
              },
            };
          }).pipe(Effect.ensuring(dropBox)),

        /** CI checks on the pull request, read through Egress so the GitHub token stays there. */
        checks: () =>
          Effect.gen(function* () {
            const now = yield* meta;
            const hosts = hostsFor("agent", now);

            const pulls = changesOf(now.summary).flatMap(({ url }) => {
              const found = pullAt(hosts, url);

              return found === null ? [] : [{ found, url }];
            });

            const lists = yield* Effect.forEach(
              pulls,
              ({ found, url }) =>
                Effect.gen(function* () {
                  const pull = yield* found.host.pull(found.slug, found.number);
                  const ci = yield* readChecks(found, url, pull.head);

                  return ci.checks.map((check): PullRequestCheck => ({
                    name: check.name,
                    state: check.state,
                    seconds: check.seconds,
                    repository: found.slug,
                    ...(check.waits === true ? { waits: true } : undefined),
                    ...(check.startedAt === undefined ? undefined : { startedAt: check.startedAt }),
                  }));
                }).pipe(Effect.orElseSucceed((): ReadonlyArray<PullRequestCheck> => [])),
              { concurrency: 4 },
            );

            return lists.flat();
          }),

        /** The conversation as text, for a model that only reads it. */
        conversationText: () => conversationText,

        /**
         * The answer to a question of the side chat, or null when no sign-in gave one. Nothing of
         * it goes in the thread but what it cost.
         */
        aside: (
          ask: { readonly question: string; readonly earlier: ReadonlyArray<AsideTurn> },
          candidates: ReadonlyArray<{
            readonly id: string;
            readonly provider: PiProvider;
            readonly model: string;
          }>,
          author: Author | undefined,
        ) => askBeside(ask, candidates, author),

        /** What the session inspector shows. */
        inspect: () =>
          Effect.gen(function* () {
            const current = yield* meta;
            const choice = choiceOf(current);

            const provider =
              choice === null
                ? null
                : ((yield* credentials
                    .getByName(choice.credentialId)
                    .info()
                    .pipe(Effect.orElseSucceed(() => null)))?.provider ?? null);

            const key = choice === null ? null : sessionKeyOf(choice, current.generation ?? 0);

            // An agent that gets the whole prompt with each message was told nothing that lasts.
            const told =
              key === null || provider === null || !keepsPrompt(provider) || isProjectChat(current)
                ? null
                : yield* toldAt(`prompt:${inThread(provider) ? inThreadKey(key) : key}`);

            const prompt = Inspect.promptOf(
              told,
              provider === null || choice === null
                ? []
                : promptNow(current, provider, choice.model),
            );

            const runs = (yield* keptCalls).map(([, run]) => run);
            const last = Inspect.lastCall(runs);
            const context = current.summary.context ?? null;
            const usedTokens = context?.usedTokens ?? Inspect.usedBy(last);
            const kept = Option.getOrNull(yield* kv.get(Inspect.Filled, FILLED));

            const known =
              kept !== null &&
              kept.session === current.sessionKey &&
              // Our own agent is read at the end of each turn, and has nothing better in between.
              (kept.call === (last?.id ?? null) || inThread(provider ?? undefined))
                ? kept
                : null;

            // Between the turns: during one, each step would be a new count.
            if (
              provider === "claude-subscription" &&
              known === null &&
              last !== undefined &&
              current.turn === null
            )
              yield* countContext(last.id);

            const parts =
              known?.parts ??
              (usedTokens === null
                ? []
                : Inspect.partsOfChat(
                    prompt.sections,
                    yield* entriesAfter(Math.max(0, current.seq - 500)),
                    usedTokens,
                  ));

            return {
              prompt: { ...prompt, unseen: Inspect.unseenBy(provider) },
              context: {
                usedTokens,
                windowTokens: context?.windowTokens ?? null,
                parts,
                at: parts.length === 0 ? null : (known?.at ?? Date.now()),
                note: Inspect.noteOf(
                  known === null ? "chat" : known.counted ? "counted" : "request",
                  provider,
                ),
              },
              runs,
            } satisfies ThreadInspection;
          }),

        /** The guess at the owner's next message after `after`: undefined when none was made. */
        suggestion: (after: string) =>
          kv
            .get(Suggestion, "suggestion")
            .pipe(
              Effect.map((kept) =>
                Option.isSome(kept) && kept.value.after === after ? kept.value.text : undefined,
              ),
            ),

        keepSuggestion: (after: string, text: string | null) =>
          kv.put(Suggestion, "suggestion", { after, text }),

        /** The files of the thread's first repository on GitHub, for the composer's @ menu. */
        repoFiles: () =>
          Effect.gen(function* () {
            const current = yield* meta;
            const primary = current.context?.repositories[0];

            if (primary === undefined || repositoryHost(primary) !== "github") return [];

            const read = (ref: string) => hostOf("agent", primary).files(primary.slug, ref);

            // The branch exists only once the agent has pushed it.
            const main = read(primary.defaultBranch);
            const branch = current.summary.branch;

            return yield* branch === null ? main : read(branch).pipe(Effect.catch(() => main));
          }).pipe(Effect.catch(() => Effect.succeed([]))),

        /** The files on the default branch of a repository on a Git host; null: it cannot be read. */
        pathsOf: (repo: Repository) =>
          hostOf("system", repo)
            .files(repo.slug, repo.defaultBranch)
            .pipe(Effect.catch(() => Effect.succeed(null))),

        /**
         * The agent files, the workflows and the CI file on a repository's default branch. The project asks, not an agent, so the
         * chat's controls do not count. Null: they cannot be read now.
         */
        agentFiles: (repo: Repository, known: ReadonlyArray<AgentFiles.AgentText>) =>
          Effect.gen(function* () {
            if (isStored(repo)) {
              const source = CodeSource.stored(openFiles, repo.slug);

              return yield* AgentFiles.readAll(
                source.tree.pipe(Effect.map(({ files }) => files.filter(({ link }) => !link))),
                ({ hash }) =>
                  source.blob(hash).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes))),
                known,
              );
            }

            return yield* AgentFiles.readFrom(hostOf("system", repo), repo.slug, "HEAD", known, [
              WORKFLOW_DIR,
            ]);
          }).pipe(
            Effect.timeout("20 seconds"),
            Effect.catchCause((cause) =>
              Effect.as(Effect.logWarning(`agent files of ${repo.slug} not read`, cause), null),
            ),
          ),

        /** The files of an extension at one commit (Extensions.ts). A string is why they cannot be read. */
        extensionFiles: (source: string, ref: string | null) =>
          Effect.gen(function* () {
            const call = callAs("system", GITHUB);
            const repositories = (yield* meta).context?.repositories ?? [];
            const at = yield* Extensions.locate(call, source, ref, repositories);
            const host = GitServers.hostOf(GITHUB, call);

            return {
              ...at,
              files: yield* Extensions.readFiles(host, at.source, at.commit),
            };
          }).pipe(
            Effect.timeout("20 seconds"),
            Effect.catchTags({
              HostRefused: ({ message }) => Effect.succeed(message),
              TimeoutError: () => Effect.succeed("GitHub did not answer in time."),
            }),
          ),

        /** The text of a file on the default branch of a GitHub repository; null: it cannot be read. */
        textOf: (repo: Repository, path: string) =>
          GitHubWork.fileText(callAs("system", GITHUB), repo.slug, repo.defaultBranch, path).pipe(
            Effect.catch(() => Effect.succeed(null)),
          ),

        /** The branch's diff for the review pane; a problem instead when it cannot be read. */
        diff: (repository?: string, scope?: DiffScope, change?: string, about?: boolean) =>
          meta.pipe(
            Effect.flatMap((current): Effect.Effect<ThreadDiff, HostRefused, RuntimeContext> =>
              scope === "turn"
                ? turnDiff(current, repository)
                : about === true
                  ? readAbout(current, repository, change)
                  : readDiff(current, repository, change),
            ),
            Effect.catch(() =>
              Effect.succeed({
                diff: null,
                problem:
                  "The diff could not be read. The branch may not be pushed yet, or access to the Git host is off for this thread.",
              }),
            ),
          ),

        /** The diff of a change request of the thread, as last pushed. */
        changeDiff: (repository?: string) =>
          Effect.gen(function* () {
            const change = changeIn(yield* meta, repository);

            return change === undefined
              ? { patch: "", truncated: false }
              : yield* storedDiffOf(change.repository);
          }),

        /** A paused turn (or queued work) waiting on the owner runs again, or one that failed. */
        resume: () => resumeWork,

        setModel: (choice: ModelChoice | null) =>
          Effect.gen(function* () {
            const current = yield* meta;

            live = null;

            yield* saveMeta({ ...onItsOwn(current), override: choice });

            return yield* setSummary({ model: choice ?? current.context?.model ?? null });
          }),

        /**
         * The owner changed this chat's model in the project's settings: the chat's own pick
         * of it goes.
         */
        followProject: (model: ModelChoice | null) =>
          Effect.gen(function* () {
            const current = yield* meta;

            live = null;

            yield* saveMeta({
              ...onItsOwn(current),
              override: null,
              context: current.context === null ? null : { ...current.context, model },
            });

            yield* setSummary({ model });
          }),

        /** After a re-auth: resume the turn that was waiting on the credential. */
        retry: () =>
          Effect.gen(function* () {
            const current = yield* meta;

            if (current.turn !== null || current.queue.length > 0) yield* kick;
          }),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }).pipe(
    Effect.provide(Cloudflare.AI.QueryGatewayBinding),
    Effect.provide(Cloudflare.R2.ReadWriteBucketBinding),
    Effect.provide(Cloudflare.BrowserBinding),
  ),
) {}
