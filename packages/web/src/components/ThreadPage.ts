import type { WorkflowList } from "@farstep/contract/Workflow";
import type { AgentEditRef } from "@farstep/contract/AgentEdit";
import type { PullRequestCheck } from "@farstep/contract/Api";
import {
  chipStatus,
  isInReview,
  type Standing,
  standing,
  storedCommits,
  threadStatus,
} from "@farstep/contract/ChangeStatus";
import {
  type Check,
  type CheckSummary,
  checksResult,
  isDeploying,
  isWaiting,
  WAITS_FOR_APPROVAL,
} from "@farstep/contract/Checks";
import { hasOpenChange } from "@farstep/contract/Issue";
import {
  briefOf,
  type ChatRun,
  chatRuns,
  pickRun,
  runName,
  isRunning,
  openProblems,
  type Review,
  reviewLabel,
  runsAbout,
} from "@farstep/contract/ReviewAgent";
import {
  EMPTY_MERGES,
  forceProblem,
  type MergeRecord,
  type QueuedMerge,
  recordLabel,
  recordOf,
  withMerged,
} from "@farstep/contract/Merge";
import { resizer } from "../ui/Resizer.ts";
import { Inspector } from "./Inspector.ts";
import { LiveCard } from "./LiveCard.ts";
import { said } from "./SentComments.ts";
import {
  type Credential,
  EMPTY_MODEL_SETTINGS,
  type ModelEfforts,
  type ModelSettings,
} from "@farstep/contract/Credential";
import { ArtifactId } from "@farstep/contract/Artifact";
import { CredentialId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { COMMON_EFFORTS, Effort, levelOf, resolveControls } from "@farstep/contract/Controls";
import {
  hueOf,
  iconOf,
  isPinned,
  modelOf,
  type Project,
  ProjectIcon,
  type ProjectRef,
  type ProjectScreen,
  type ProjectTab,
  isOnGitHub,
  tabOf,
} from "@farstep/contract/Project";
import {
  ATTACHMENTS_FOLDER,
  type Attachment,
  type ArtifactTabChange,
  ATTEMPT_LIMIT,
  attemptsProblem,
  Entry,
  type Fault,
  type ChangeRequest,
  type ThreadChange,
  changeKey,
  changesOf,
  earlierOf,
  mainChangeOf,
  type ThreadSummary,
  morePicturesLabel,
  outcomeLabel,
  type WorkerReport,
  type Author,
  type Forwarded,
  QUICK_REACTIONS,
  type Reaction,
  type ReplyTo,
  snippetOf,
  WaitingMessage,
  type Origin,
  autoFixes,
  originOf,
  sameRepo,
  takesMessages,
  type ThreadStatus,
} from "@farstep/contract/Thread";
import {
  type ExportDetail,
  transcriptFileName,
  transcriptJson,
  transcriptMarkdown,
} from "@farstep/contract/Export";
import type { Card } from "@farstep/contract/Card";
import { hostOf, isFetchTool, isSearchTool, sourcesOf, type Source } from "@farstep/contract/Web";
import {
  apart,
  groupSteps,
  stepGroupLabel,
  stepKindOf,
  stepNameOf,
  stepsLive,
  stepsSummary,
} from "../ui/Steps.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import {
  Command,
  Component,
  Head,
  Mount,
  Router,
  Subscription,
  UiSchema,
  type View,
} from "effect/ui";
import { Html, HtmlFiles, HtmlSubscription, Markdown, MarkdownParser } from "effect/ui/html";
import {
  Detail,
  detail,
  detailLabel,
  nextDetail,
  SaveDetail,
  suggests,
} from "../client/Reading.ts";
import { FocusField } from "./Focus.ts";
import {
  Answering,
  joinDrafts,
  keepAnswering,
  keepDraft,
  readAnswering,
  readDraft,
} from "../client/Drafts.ts";
import { wordsFor } from "../client/Words.ts";
import {
  filesOfPaste,
  SendInstead,
  SendWithFiles,
  StagedFile,
  GoOnInCopy,
  stagedAgain,
  StageFiles,
  UnstageFile,
} from "../client/Attachments.ts";
import { ForgetMessages } from "../client/Transcripts.ts";
import { knownEntries, ThreadFeed, type ThreadView } from "../client/Feeds.ts";
import { FilesNear } from "../client/FilesNear.ts";
import { GlideOnGrowth, JumpToLatest } from "../client/Glide.ts";
import { isLoading } from "../client/Loading.ts";
import { firstRow, LoadOlder, NearOldest, OLDEST } from "../client/Older.ts";
import { ReadingPlace, readToOf, ScrollToFoot } from "../client/Place.ts";
import { once } from "../client/Once.ts";
import { bubble } from "./Bubble.ts";
import { CopyForAMoment, codeBlock, codeSpans } from "./Code.ts";
import { languageOfPath } from "../ui/Code.ts";
import { tasksOf } from "../ui/Tasks.ts";
import { backgroundChip } from "./Background.ts";
import { taskList } from "./Tasks.ts";
import { clipMarkdown, steadyMarkdown } from "../ui/LiveText.ts";
import { dropHint, messageAttachments, stagedFiles } from "./Attachments.ts";
import { CHAT_GONE, failedScreen, failureOf, PROJECT_GONE, threadGone } from "./LoadFailed.ts";
import {
  activityLine,
  chatTitle,
  PendingMessage,
  pendingBlock,
  pendingThread,
  workingTime,
} from "./PendingChat.ts";
import { ScreenPanel } from "./Screen.ts";
import { ArtifactPanel } from "./Artifact.ts";
import { AttemptsPanel } from "./Attempts.ts";
import { type Passage, Sought } from "../client/Passage.ts";
import { AutoNoticeCard } from "./AutoNotice.ts";
import { PrinciplesOffer } from "./Principles.ts";
import { IssuesPanel } from "./Issues.ts";
import { WorkflowsPanel, workflowsOf } from "./Workflows.ts";
import { AgentEditCard } from "./AgentEdits.ts";
import { ReviewPanel } from "./Review.ts";
import { Dropdown } from "./Dropdown.ts";
import { ChangePreview } from "./Preview.ts";
import { ChangeDetails } from "./ChangeDetails.ts";
import { ReviewerBar, ReviewFindings, runRows } from "./ReviewAgents.ts";
import { BrowserPanel } from "./Browser.ts";
import { SIDE_CHAT } from "../client/SideChat.ts";
import { SideChat } from "./SideChat.ts";
import { ContextPanel } from "./ContextPanel.ts";
import type * as Scope from "effect/Scope";
import type { ApiClient } from "../client/ApiClient.ts";
import { AuthFlow } from "./Credentials.ts";
import {
  ComposerFocus,
  FocusOnOpen,
  isAlmostFull,
  PlusMenu,
  UsageRing,
  slashMenu,
} from "./Composer.ts";
import { ApprovalCard } from "./Controls.ts";
import { clockOf, MergeButton, mergeFailure, mergePress } from "./Merging.ts";
import { forPerson, ThreadsPanel } from "./ThreadsPanel.ts";
import { McpAppFrame, McpInputCard } from "./McpThread.ts";
import {
  ForkThread,
  CompleteMcpArgument,
  DeleteThread,
  RenameThread,
  ReadThread,
  StarThread,
  GetControls,
  GetMcpPrompt,
  GetModelSettings,
  ListModelEfforts,
  GetProject,
  GetThreadShare,
  LandThread,
  QueueMerge,
  GetChangeDiff,
  DisconnectFolder,
  SetAutoFix,
  ListCustomizations,
  ListFiles,
  ListMcpCatalog,
  ListRepoFiles,
  SuggestNext,
  ListCredentials,
  ListTeamCredentials,
  GetMe,
  GetMerges,
  ListChecks,
  ListPullRequestChecks,
  ListReviews,
  ListThreads,
  ListWorkflows,
  ResolveThread,
  ResumeThread,
  SetControls,
  SetThreadModel,
  ShareThread,
  StopThread,
  WarmThread,
  SendNow,
  RemoveWaiting,
  React,
  UnshareThread,
  ReadPagesAgain,
  SetArtifactTab,
  UpdateProject,
} from "../client/Rpc.ts";
import {
  AppRoute,
  ATTEMPTS_HASH,
  changesHash,
  changesIn,
  type ChangesPlace,
  runIn,
} from "../routes.ts";
import { groupsOf, isMine } from "../ui/Reactions.ts";
import { askElsewhere, askingThreads, projectLink, THREAD_ASKS, threadsOf } from "../ui/AskCard.ts";
import { shareSheet } from "../ui/ShareSheet.ts";
import {
  type ApprovalDone,
  type InputDone,
  type ThreadLink,
  asksOf,
  type ChatItem,
  cardIn,
  chatItemsOf,
  endOf,
  isAnswered,
  saysAgain,
  waitsHere,
} from "../ui/Chat.ts";
import {
  PromptArgument,
  promptCommand,
  replaceToken,
  rowsOf,
  SlashItem,
  tokenOf,
} from "../ui/Slash.ts";
import { levelsFor, ModelMenu, type ModelOption, modelOptions } from "./ModelMenu.ts";
import { pictureLinks } from "./Picture.ts";
import { writtenWords } from "./Words.ts";
import { VoiceInput, hasVoiceInput, hearsWith, withHeard } from "./VoiceInput.ts";
import { firstName } from "../ui/Greeting.ts";
import { type IconName, icon, spinner, stateGlyph } from "../ui/Icons.ts";
import {
  ago,
  duration,
  modelLabel,
  modelName,
  money,
  hostName,
  prNumber,
  providerLogo,
  providerName,
  statePill,
  tokenCount,
} from "../ui/View.ts";
import { LayerFocus } from "./LayerFocus.ts";

/** The side panel's own tabs in the project chat. */
const OwnTab = Schema.Literals(["threads", "issues", "context"]);

type OwnTab = typeof OwnTab.Type;

/** What the side panel shows: one of its own tabs, a page that has a tab, or a screen of an extension. */
const RailTab = Schema.Union([
  OwnTab,
  /** Only in a project that has one. */
  Schema.Literal("workflows"),
  Schema.TemplateLiteral(["page:", Schema.String]),
  Schema.TemplateLiteral(["screen:", Schema.String]),
]);

type RailTab = typeof RailTab.Type;

const WARM_EVERY_MS = 60_000;

/** A message on its way to the server. It shows at once, until the server sends it back. */
const Sending = Schema.Struct({
  text: Schema.String,
  files: Schema.Array(StagedFile),
  answering: Schema.NullOr(Answering),
  requestId: Schema.String,
  /** The sent message whose place it takes. It shows once that one is gone. */
  instead: Schema.optionalKey(Schema.String),
});

type Sending = typeof Sending.Type;

export const ThreadPageMessage = UiSchema.TaggedEnum({
  ChangedDraft: { text: Schema.String },
  /** The person types: the new text, and when. */
  TypedDraft: { text: Schema.String, at: Schema.Number },
  /** The message box got the focus, at this time. */
  FocusedComposer: { at: Schema.Number },
  Warmed: {},
  Dictated: { text: Schema.String, error: Schema.NullOr(Schema.String) },
  /** Words from search, for the message box. */
  GotWords: { text: Schema.String },
  SubmittedDraft: {},
  /** Up in an empty composer: the last message again, or the one that still waits. */
  RecalledLast: {},
  SucceededSend: { requestId: Schema.String },
  FailedSend: { reason: Schema.String },
  /** A send failed: the text and the files go back in the composer. */
  FailedSendFiles: { reason: Schema.String, ...Sending.fields },
  ClickedSendNow: { requestId: Schema.String },
  /** Take a waiting message back; with `edit`, its text and files go in the composer. */
  ClickedTakeBack: { message: WaitingMessage, edit: Schema.Boolean },
  TookBack: { message: WaitingMessage, edit: Schema.Boolean, removed: Schema.Boolean },
  AddedFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  StagedFiles: { files: Schema.Array(StagedFile), error: Schema.NullOr(Schema.String) },
  RemovedFile: { file: StagedFile },
  DraggedOver: { over: Schema.Boolean },
  /** Files are dragged somewhere over the window, or no more. */
  DraggedFiles: { here: Schema.Boolean },
  ClickedStop: {},
  ClickedCompact: {},
  /** A button of the project, over the message box. */
  ClickedButton: { message: Schema.String },
  /** The plus menu opens the "/" or "@" list. */
  StartedToken: { text: Schema.String },
  /** A way to begin a new project: its text takes the message box. */
  PickedStarter: { text: Schema.String },
  OpenedContext: {},
  /** A thread of this project started here, and opens. */
  OpenedThread: { threadId: Schema.String },
  /** The person deleted a thread in the Threads panel. */
  DeletedOther: { threadId: Schema.String },
  /** Show more or less of the agent's work. */
  CycledDetail: {},
  /** The reader comes near the oldest row on the page, or needs them all to search. */
  NearedOldest: {
    all: Schema.Boolean,
    /** All rows that are here are on the page: older ones are on the server. */
    last: Schema.Boolean,
  },
  ClickedResolve: { resolved: Schema.Boolean },
  MergedFromReview: { now: Schema.Boolean },
  ToggledAutoFix: { threadId: ThreadId, on: Schema.Boolean },
  DisconnectedFolder: { threadId: ThreadId, folderId: Schema.String },
  PickedModel: { value: Schema.String },
  /** Go on with the failed turn on this model. */
  PickedOtherModel: { value: Schema.String },
  PickedEffort: { effort: Effort },
  FinishedAction: {},
  ClickedSignIn: {},
  ClosedSignIn: {},
  SignedIn: {},
  OpenedArtifact: { artifactId: Schema.String, version: Schema.Number },
  /** A comment in the chat: its document opens at the passage. */
  OpenedPassage: {
    artifactId: Schema.String,
    version: Schema.Number,
    quote: Schema.String,
    nth: Schema.Number,
  },
  ClosedArtifact: {},
  ToggledArtifactFull: {},
  /** Null: the only change of the thread, or its branch. */
  OpenedReview: {
    repository: Schema.NullOr(Schema.String),
    /** One that newer work replaced, as `changeKey` names it. */
    change: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
  /** Show one run of the reviewer whose chat is on show; null: always the newest. */
  PickedReviewer: { threadId: Schema.String },
  PickedRun: { run: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])) },
  ClosedReview: {},
  /** Only the chat, with nothing beside it but the thread's own panel. */
  ClosedPanes: {},
  /** Show the thread's pull requests, in place of the chat. */
  OpenedPulls: {},
  OpenedAttempts: {},
  ToggledInspector: {},
  ToggledBrowser: {},
  ClosedBrowser: {},
  ToggledSide: {},
  ClosedSide: {},
  PickedRailTab: { tab: RailTab },
  /** Give a page its tab back, or take it away (null). */
  ChangedPageTab: {
    artifactId: Schema.String,
    tab: Schema.NullOr(Schema.Struct({ name: Schema.String, icon: ProjectIcon })),
  },
  /** A card of a page that was saved just now came on the screen. */
  SawNewPage: {},
  /** A thread that explains a change shows its newest page. */
  ToggledPanel: {},
  /** A thread's own panel, with its change and reviews. */
  SetDetails: { open: Schema.Boolean },
  ToggledPanelFull: {},
  ClickedPin: { pinned: Schema.Boolean },
  ToggledMenu: { id: Schema.String },
  ClosedMenu: {},
  PickedReaction: { entryId: Schema.String, emoji: Schema.String, on: Schema.Boolean },
  ClickedReply: Answering.fields,
  /** The next message answers no message any more. */
  RemovedReply: {},
  /** Go to the message that another one answers. */
  ClickedAnswered: { id: Schema.String },
  /** It is above the rows on the page, or gone. */
  MissedAnswered: { id: Schema.String },
  ClickedCopy: { id: Schema.String, text: Schema.String },
  ClickedCopyLink: { id: Schema.String },
  /** The "Copied" mark has shown long enough. */
  CopiedPassed: { id: Schema.String },
  ClickedShare: {},
  ClosedShare: {},
  ClickedViewChange: {},
  ClosedChange: {},
  ClickedMakeLink: {},
  ClickedUnshare: {},
  ClickedCopyShare: { url: Schema.String },
  ClickedStar: { starred: Schema.Boolean },
  SawAnswer: { until: Schema.Number },
  /** The person read the chat down to this entry. */
  ReadTo: { id: Schema.String },
  /** Get the messages from this one on, for a link to it. */
  WantedLinked: { id: Schema.String },
  ClickedRename: {},
  ChangedTitle: { text: Schema.String },
  SubmittedTitle: {},
  CancelledRename: {},
  AskedDelete: {},
  /** The menu shows how many attempts at the task there can be. */
  AskedAttempts: {},
  PickedAttempts: { total: Schema.Number },
  ClickedDelete: {},
  Deleted: {},
  /** Save the thread to this device as Markdown or JSON. */
  ClickedExport: { name: Schema.String, text: Schema.String, type: Schema.String },
  ClickedFork: { upTo: Schema.NullOr(Schema.String) },
  Forked: { projectId: Schema.String, threadId: Schema.String, chat: Schema.Boolean },
  /** Go on in a copy, because the last turn cannot start here. */
  ClickedGoOnInCopy: {},
  /** Edit an earlier message in its place; sending it drops what came after. */
  StartedEdit: { entryId: Schema.String, text: Schema.String },
  ChangedEdit: { text: Schema.String },
  ChangedEditFiles: { files: Schema.Boolean },
  CancelledEdit: {},
  SubmittedEdit: {},
  /** Put an earlier message in the composer again, as a new message. */
  ClickedReuse: { text: Schema.String, answering: Schema.NullOr(Answering) },
  ClickedRetry: {},
  /** Give the agent the turn that ended with an error again. */
  ClickedTryAgain: {},
  Failed: { reason: Schema.String },
  MovedSlash: { delta: Schema.Number },
  PickedSlash: { item: SlashItem },
  ClosedSlash: {},
  ChangedPromptArg: { name: Schema.String, value: Schema.String },
  GotSuggestions: { name: Schema.String, values: Schema.Array(Schema.String) },
  SubmittedPrompt: {},
  GotPrompt: { text: Schema.String },
  FailedPrompt: { reason: Schema.String },
  CancelledPrompt: {},
});

const Navigation = Router.navigable(AppRoute);

type Msg = typeof ThreadPageMessage.Type;

type H = Html.H<Msg>;

type Content = View.Content<Msg, never>;

/** Transcript content: MCP App frames call the Api from their mount, and a live step has a timer. */
type TranscriptContent = View.Content<Msg, ApiClient | Scope.Scope>;

type ToolCall = Extract<Entry, { _tag: "ToolCall" }>;

type ToolResult = Extract<Entry, { _tag: "ToolResult" }>;

type Routed = Extract<Entry, { _tag: "Routed" }>;

/* ---------- Transcript blocks ---------- */

/**
 * The transcript as people read it: consecutive tool calls fold into one
 * "Searched the web, read a page" block, consecutive started workers into one list.
 */
type Block =
  | { readonly kind: "user"; readonly entry: Extract<Entry, { _tag: "User" }> }
  | { readonly kind: "agent"; readonly entry: Extract<Entry, { _tag: "Assistant" }> }
  | {
      readonly kind: "steps";
      readonly id: string;
      readonly calls: ReadonlyArray<ToolCall>;
      /** What the model thought between the calls, one text for each time. */
      readonly thoughts: ReadonlyArray<string>;
      readonly from: number;
      readonly to: number;
    }
  | { readonly kind: "started"; readonly id: string; readonly routes: ReadonlyArray<Routed> }
  | { readonly kind: "followed"; readonly entry: Routed }
  | { readonly kind: "report"; readonly entry: Extract<Entry, { _tag: "Report" }> }
  | {
      readonly kind: "notice";
      readonly entry: Extract<Entry, { _tag: "Notice" }>;
      /** How many times in a row Farstep said it. */
      readonly times: number;
    }
  | { readonly kind: "artifact"; readonly entry: Extract<Entry, { _tag: "Artifact" }> }
  | {
      readonly kind: "card";
      readonly entry: ToolResult;
      readonly card: Card;
      readonly input: string;
    }
  | { readonly kind: "message"; readonly entry: Extract<Entry, { _tag: "Message" }> }
  | {
      readonly kind: "input";
      readonly entry: Extract<Entry, { _tag: "McpInput" }>;
      readonly done: InputDone | null;
    }
  | { readonly kind: "app"; readonly entry: Extract<Entry, { _tag: "McpApp" }> }
  /** What a person answered on a card that is not loaded here. */
  | { readonly kind: "said"; readonly id: string; readonly text: string }
  | {
      readonly kind: "approval";
      readonly entry: Extract<Entry, { _tag: "Approval" }>;
      readonly done: ApprovalDone | null;
    };

const blocksOf = once((entries: ReadonlyArray<Entry>): ReadonlyArray<Block> => {
  const blocks: Array<Block> = [];

  const pushStep = (id: string, at: number, call: ToolCall | null, thought: string) => {
    const last = blocks.at(-1);

    if (last !== undefined && last.kind === "steps") {
      blocks[blocks.length - 1] = {
        ...last,
        calls: call === null ? last.calls : [...last.calls, call],
        thoughts: call === null ? [...last.thoughts, thought] : last.thoughts,
        to: at,
      };

      return;
    }

    blocks.push({
      kind: "steps",
      id,
      calls: call === null ? [] : [call],
      thoughts: call === null ? [thought] : [],
      from: at,
      to: at,
    });
  };

  const asks = asksOf(entries);

  // What a subagent does is in the row of the call that started it.
  const { inside } = apart(entries.filter(Entry.guards.ToolCall));
  const nested = new Set([...inside.values()].flat().map(({ callId }) => callId));

  // A card reads its facts again with the input of the tool call that made it.
  const inputs = new Map<string, string>();

  for (const entry of entries)
    if (Entry.guards.ToolCall(entry)) inputs.set(entry.callId, entry.input);

  for (const entry of entries) {
    Entry.match(entry, {
      User: (item) => blocks.push({ kind: "user", entry: item }),
      Assistant: (item) => blocks.push({ kind: "agent", entry: item }),
      Thinking: (item) => pushStep(item.id, item.at, null, item.text),
      ToolCall: (item) => {
        if (!nested.has(item.callId)) pushStep(item.id, item.at, item, "");
      },
      ToolResult: (item) => {
        if (nested.has(item.callId)) return;

        const last = blocks.at(-1);
        const card = cardIn(item);

        if (Option.isNone(card)) {
          if (last !== undefined && last.kind === "steps")
            blocks[blocks.length - 1] = { ...last, to: item.at };

          return;
        }

        // The card stands for its own step: the step leaves the folded block.
        if (last !== undefined && last.kind === "steps") {
          const calls = last.calls.filter((call) => call.callId !== item.callId);

          if (calls.length === 0 && last.thoughts.length === 0) blocks.pop();
          else blocks[blocks.length - 1] = { ...last, calls, to: item.at };
        }

        blocks.push({
          kind: "card",
          entry: item,
          card: card.value,
          input: inputs.get(item.callId) ?? "",
        });
      },
      Routed: (item) => {
        const last = blocks.at(-1);

        if (item.action === "followed-up") blocks.push({ kind: "followed", entry: item });
        else if (last !== undefined && last.kind === "started")
          blocks[blocks.length - 1] = { ...last, routes: [...last.routes, item] };
        else blocks.push({ kind: "started", id: item.id, routes: [item] });
      },
      Report: (item) => blocks.push({ kind: "report", entry: item }),
      StateChanged: () => undefined,
      Artifact: (item) => blocks.push({ kind: "artifact", entry: item }),
      Notice: (item) => {
        const last = blocks.at(-1);

        if (last?.kind === "notice" && saysAgain(last.entry, item))
          blocks[blocks.length - 1] = { ...last, times: last.times + 1 };
        else blocks.push({ kind: "notice", entry: item, times: 1 });
      },
      Message: (item) => blocks.push({ kind: "message", entry: item }),
      McpInput: (item) => blocks.push(...asks.question(item)),
      McpInputDone: (item) => blocks.push(...asks.answer(item)),
      McpApp: (item) => blocks.push({ kind: "app", entry: item }),
      Approval: (item) => blocks.push(...asks.question(item)),
      ApprovalDone: (item) => blocks.push(...asks.answer(item)),
    });
  }

  return blocks;
});

const blockKey = (block: Block) => {
  if (block.kind === "steps" || block.kind === "started" || block.kind === "said") return block.id;

  return block.entry.id;
};

/* ---------- Pieces ---------- */

const parse = (text: string) => MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document;

/** Code blocks with a copy button, which needs a key of its own on the whole page. */
const codeViews = (id: string): Partial<Markdown.Views<Msg>> => ({
  ...pictureLinks(),
  CodeBlock: (h, block, index) => codeBlock(h, block, `${id}-${index}`),
});

const storedProse = (h: H, id: string, text: string) =>
  Markdown.view(h, parse(text), { views: codeViews(id) }).class("prose");

/** Prose that does not change: built once, not on each frame of the answer under it. */
const prose = (h: H, id: string, text: string) => h.lazy(storedProse, id, text);

/** Each word of the text that was written last is an element of its own, so it fades in once. */
const fadingWords = {
  Text: (h: H, { value }: { readonly value: string }) =>
    h.span.children(
      (value.match(/\s*\S+|\s+$/g) ?? []).map((word, index) =>
        h.span.key(String(index)).class("word").children(word),
      ),
    ),
};

/** How many blocks at the end of an answer can still have words that fade in. */
const FADING_BLOCKS = 2;

/** An answer while the model writes it. */
const liveProse = (h: H, id: string, text: string) => {
  const document = parse(steadyMarkdown(text));
  const from = Math.max(0, document.blocks.length - FADING_BLOCKS);

  return h.div
    .class("prose")
    .children(
      Markdown.viewBlocks(
        h,
        { ...document, blocks: document.blocks.slice(0, from) },
        { views: codeViews(id) },
      ),
      Markdown.viewBlocks(
        h,
        { ...document, blocks: document.blocks.slice(from) },
        { views: { ...codeViews(`${id}-end`), ...fadingWords } },
      ),
    );
};

/**
 * What the agent does now, for the line under the transcript. The line stays for the whole
 * turn, so the working time next to it is always in the same place.
 */
const activityOf = (view: ThreadView): string => {
  // A page can take minutes to write, and the answer shows none of it: say what is made.
  if (view.making !== undefined) return `Making ${view.making}`;

  if (view.live !== null && !view.live.quiet) return "Writing";

  const last = blocksOf(view.entries).at(-1);

  if (last === undefined || last.kind !== "steps") return stepsLive([], false);

  const over = new Set(view.entries.filter(Entry.guards.ToolResult).map((result) => result.callId));

  const running = last.calls.findLast((call) => !over.has(call.callId));

  return running === undefined ? stepsLive([], false) : stepsLive([stepNameOf(running)], true);
};

/** How many times the agents of this thread changed the saved data of a page, or answered a comment. */
const dataChanges = (entries: ReadonlyArray<Entry>) => {
  const calls = new Set(
    entries.flatMap((entry) =>
      Entry.guards.ToolCall(entry) &&
      /^mcp__artifacts__(data_set|data_delete|page_use|comment_reply)$/.test(entry.name)
        ? [entry.callId]
        : [],
    ),
  );

  return entries.filter((entry) => Entry.guards.ToolResult(entry) && calls.has(entry.callId))
    .length;
};

/** When the turn that runs now started: the last thing that sets a thread to work. */
const turnStart = (entries: ReadonlyArray<Entry>) =>
  entries.findLast(
    (entry) =>
      Entry.guards.User(entry) ||
      Entry.guards.Report(entry) ||
      (Entry.guards.Message(entry) && entry.direction === "in") ||
      (Entry.guards.StateChanged(entry) && entry.state === "Working"),
  )?.at ?? null;

const verbs = new Map([
  ["bash", "Ran"],
  ["shell", "Ran"],
  ["run", "Ran"],
  ["read", "Read"],
  ["read_file", "Read"],
  ["view", "Read"],
  ["write", "Wrote"],
  ["write_file", "Wrote"],
  ["edit", "Edited"],
  ["edit_file", "Edited"],
  ["multiedit", "Edited"],
  ["grep", "Searched"],
  ["glob", "Searched"],
  ["search", "Searched"],
  ["ls", "Listed"],
  ["fetch", "Fetched"],
  ["webfetch", "Fetched"],
  ["websearch", "Searched"],
  ["todowrite", "Planned"],
  ["tool_search", "Looked for"],
  ["toolsearch", "Looked for"],
  ["codemode", "Ran"],
  ["run_program", "Ran"],
]);

const verbOf = (name: string) => {
  if (isSearchTool(name)) return "Searched";

  if (isFetchTool(name)) return "Fetched";

  const short = name.split("__").at(-1) ?? name;

  return verbs.get(short.toLowerCase()) ?? short;
};

/** The fields of a tool input that name what the step touched, most telling first. */
const ToolTarget = Schema.fromJsonString(
  Schema.Struct({
    command: Schema.optional(Schema.String),
    file_path: Schema.optional(Schema.String),
    path: Schema.optional(Schema.String),
    pattern: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    url: Schema.optional(Schema.String),
    code: Schema.optional(Schema.String),
  }),
);

const decodeTarget = Schema.decodeUnknownOption(ToolTarget);

const oneLine = (text: string) => text.replaceAll(/\s+/g, " ").trim();

/** The most telling field of a tool input, on one line. */
const targetOf = (input: string) =>
  Option.match(decodeTarget(input), {
    onNone: () => oneLine(input),
    onSome: (fields) =>
      oneLine(
        fields.command ??
          fields.file_path ??
          fields.path ??
          fields.pattern ??
          fields.query ??
          fields.url ??
          fields.code ??
          input,
      ),
  });

const resultOf = (result: ToolResult | undefined) => {
  if (result === undefined) return "running";

  if (result.isError) return "failed";

  const lines = result.output.split("\n").filter((line) => line.trim() !== "");

  return lines.length <= 1 ? (lines[0] ?? "done").slice(0, 40) : `${lines.length} lines`;
};

const isDiff = (text: string) => /^@@ /m.test(text);

const diffView = (h: H, text: string, language: string | null) =>
  h.div.class("diff").children(
    h.div.class("diff-body").children(
      text.split("\n").map((line, index) => {
        const sign = line.startsWith("+") ? "+" : line.startsWith("-") ? "−" : "";

        return h.div
          .key(String(index))
          .class(
            "diff-line",
            sign === "+" && "diff-add",
            sign === "−" && "diff-del",
            line.startsWith("@@") && "diff-hunk",
          )
          .children(
            h.span.class("diff-sign").children(sign),
            ...(sign === "" && !line.startsWith(" ")
              ? [line]
              : codeSpans(h, line.slice(1), language)),
          );
      }),
    ),
  );

/* ---------- Web search and fetch steps ---------- */

/** Every source the block's search steps found, in order, once each. */
const blockSources = (
  block: Pick<Extract<Block, { kind: "steps" }>, "calls">,
  results: ReadonlyMap<string, ToolResult>,
) => {
  const seen = new Set<string>();

  return block.calls
    .filter((call) => isSearchTool(call.name))
    .flatMap((call) => {
      const result = results.get(call.callId);

      return result === undefined || result.isError ? [] : sourcesOf(result.output);
    })
    .filter((source) => {
      if (seen.has(source.url)) return false;
      seen.add(source.url);

      return true;
    });
};

/** Where a site's icon comes from: Google's favicon service, by host name only. */
const faviconOf = (host: string) =>
  `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(host)}`;

/** The site's favicon; its first letter shows when the site has none or it cannot load. */
const monogram = (h: H, url: string) => {
  const host = hostOf(url);

  // A broken image with an empty alt draws nothing, so the letter below it shows.
  return h.span.class("source-mark").children(
    h.span.class("source-letter").children(host.slice(0, 1).toUpperCase()),
    h.span.class("source-icon").children(
      h.img.attrs({
        src: faviconOf(host),
        alt: "",
        loading: "lazy",
        referrerpolicy: "no-referrer",
      }),
    ),
  );
};

/** "· [G][M][W] 12 sources" beside the steps label, as Claude shows it. */
const sourceStrip = (h: H, sources: ReadonlyArray<Source>) =>
  sources.length === 0
    ? null
    : h.span
        .class("source-strip")
        .children(
          h.span
            .class("source-marks")
            .children(sources.slice(0, 4).map((source) => monogram(h, source.url).key(source.url))),
          `${sources.length} ${sources.length === 1 ? "source" : "sources"}`,
        );

const sourceLink = (h: H, source: Source) =>
  h.a
    .key(source.url)
    .class("source")
    .attr("href", source.url)
    .attr("target", "_blank")
    .attr("rel", "noreferrer")
    .children(
      monogram(h, source.url),
      h.span.class("source-title").children(source.title),
      h.span.class("source-host").children(hostOf(source.url)),
    );

const UrlInput = Schema.fromJsonString(Schema.Struct({ url: Schema.optional(Schema.String) }));

const decodeUrlInput = Schema.decodeUnknownOption(UrlInput);

/** A search step lists its sources; a fetch step links the page. No raw JSON. */
const webStepView = (h: H, call: ToolCall, result: ToolResult | undefined) => {
  const search = isSearchTool(call.name);
  const sources = search && result !== undefined && !result.isError ? sourcesOf(result.output) : [];

  const url = Option.match(decodeUrlInput(call.input), {
    onNone: () => "",
    onSome: (fields) => fields.url ?? "",
  });

  const status =
    result === undefined
      ? "running"
      : result.isError || /^(Web search|Fetch) failed/.test(result.output)
        ? "failed"
        : search
          ? `${sources.length} ${sources.length === 1 ? "result" : "results"}`
          : "done";

  return h.details
    .key(call.id)
    .class("step", "step-web", status === "failed" && "step-failed")
    .children(
      h.summary
        .class("step-row")
        .children(
          h.span
            .class("step-verb")
            .children(search ? "Searched the web" : url === "" ? "Read" : `Read ${hostOf(url)}`),
          h.span
            .class("step-target", "step-target-web")
            .children(search || url === "" ? targetOf(call.input) : url),
          status === "running" || status === "failed"
            ? h.span.class("step-result").children(status)
            : null,
          icon(h, "chevronRight", 12, 2.4),
        ),
      search
        ? sources.length === 0
          ? h.pre.class("code").children(result?.output ?? "")
          : h.div.class("sources").children(
              h.div.class("sources-head").children("Results"),
              sources.map((source) => sourceLink(h, source)),
            )
        : h.div
            .class("sources")
            .children(
              url === "" ? null : sourceLink(h, { title: url, url }),
              result === undefined
                ? null
                : h.pre.class("code").children(result.output.slice(0, 4000)),
            ),
    );
};

/**
 * One step, opening to its input and output. `abstract` rows name only the kind of step
 * (and the file, for file steps): a command's text is detail for whoever opens the row.
 */
const stepRow = (h: H, call: ToolCall, result: ToolResult | undefined, abstract: boolean) => {
  const kind = stepKindOf(stepNameOf(call));
  const failed = result?.isError === true;

  return h.details
    .key(call.id)
    .class("step", failed && "step-failed")
    .children(
      h.summary
        .class("step-row")
        .children(
          h.span
            .class("step-verb")
            .children(abstract ? stepGroupLabel(kind, 1) : verbOf(call.name)),
          abstract && kind !== "file" && kind !== "edit"
            ? null
            : h.span.class("step-target").children(targetOf(call.input)),
          abstract
            ? result === undefined || failed
              ? h.span.class("step-result").children(failed ? "failed" : "running")
              : null
            : h.span.class("step-result").children(resultOf(result)),
          icon(h, "chevronRight", 12, 2.4),
        ),
      h.pre.class("code").children(call.input),
      result === undefined
        ? null
        : isDiff(result.output)
          ? diffView(h, result.output, languageOfPath(targetOf(call.input)))
          : h.pre.class("code").children(result.output),
    );
};

/** What the steps of a thread have beside their calls. */
interface StepFacts {
  /** By call. A call has none while it runs, also in the background. */
  readonly results: ReadonlyMap<string, ToolResult>;
  /** The calls of each subagent, by the call that started it. */
  readonly inside: ReadonlyMap<string, ReadonlyArray<ToolCall>>;
  readonly level: Detail;
}

const SubagentInput = Schema.fromJsonString(
  Schema.Struct({
    description: Schema.optional(Schema.String),
    prompt: Schema.optional(Schema.String),
  }),
);

const decodeSubagentInput = Schema.decodeUnknownOption(SubagentInput);

const stepCount = (count: number) => (count === 1 ? "1 step" : `${count} steps`);

/** A subagent: what it was asked, its own steps, and what it gave back. */
const subagentRow = (h: H, call: ToolCall, facts: StepFacts): Content => {
  const result = facts.results.get(call.callId);
  const own = facts.inside.get(call.callId) ?? [];
  const asked = Option.getOrNull(decodeSubagentInput(call.input));
  const failed = result?.isError === true;
  const word = result === undefined ? "running" : failed ? "failed" : null;

  const says = [word, own.length === 0 ? null : stepCount(own.length)]
    .filter((part) => part !== null)
    .join(", ");

  return h.details
    .key(call.id)
    .class("step", "step-subagent", failed && "step-failed")
    .attr("open", facts.level === "verbose" ? "" : undefined)
    .children(
      h.summary
        .class("step-row")
        .children(
          h.span.class("step-verb").children("Subagent"),
          h.span.class("step-target", "step-target-web").children(asked?.description ?? ""),
          says === "" ? null : h.span.class("step-result").children(says),
          icon(h, "chevronRight", 12, 2.4),
        ),
      h.pre.class("code").children(asked?.prompt ?? call.input),
      own.length === 0 ? null : h.div.class("step-group-list").children(stepRows(h, own, facts)),
      result === undefined ? null : h.pre.class("code").children(result.output),
    );
};

/** One row for each step, or for several of one kind. */
const stepRows = (
  h: H,
  calls: ReadonlyArray<ToolCall>,
  facts: StepFacts,
): ReadonlyArray<Content | null> => {
  const { level, results } = facts;

  return groupSteps(calls).map((group) => {
    const [first] = group.steps;

    if (first === undefined) return null;

    if (group.kind === "search" || group.kind === "page")
      return webStepView(h, first, results.get(first.callId));

    if (group.kind === "subagent") return subagentRow(h, first, facts);

    // At full detail every step says what it did.
    if (level === "verbose")
      return h.div
        .key(`all-${first.id}`)
        .class("step-group-list")
        .children(group.steps.map((call) => stepRow(h, call, results.get(call.callId), false)));

    // One step reads as its kind ("Ran a command"); its text shows when it is opened.
    if (group.steps.length === 1) return stepRow(h, first, results.get(first.callId), true);

    const failed = group.steps.some((call) => results.get(call.callId)?.isError === true);
    const running = group.steps.some((call) => !results.has(call.callId));

    return h.details
      .key(`group-${first.id}`)
      .class("step", "step-group", failed && "step-failed")
      .children(
        h.summary
          .class("step-row")
          .children(
            h.span.class("step-verb").children(stepGroupLabel(group.kind, group.steps.length)),
            running || failed
              ? h.span.class("step-result").children(running ? "running" : "failed")
              : null,
            icon(h, "chevronRight", 12, 2.4),
          ),
        h.div
          .class("step-group-list")
          .children(group.steps.map((call) => stepRow(h, call, results.get(call.callId), false))),
      );
  });
};

/** What a block of steps shows. */
type Steps = Pick<Extract<Block, { kind: "steps" }>, "id" | "calls" | "thoughts">;

const stepsView = (h: H, block: Steps, facts: StepFacts) => {
  const { level, results } = facts;
  const names = block.calls.map(stepNameOf);

  const thoughts =
    level === "normal" ? [] : block.thoughts.filter((thought) => thought.trim() !== "");

  // The level is in the key: a block that the reader opened keeps its state otherwise.
  const steps = h.details
    .key(`${block.id}-${level}`)
    .class("steps")
    .attr("open", level === "verbose" ? "" : undefined)
    .children(
      h.summary
        .class("steps-summary")
        .children(
          stepsSummary(names),
          sourceStrip(h, blockSources(block, results)),
          icon(h, "chevronRight", 12, 2.4),
        ),
      h.div.class("steps-list").children(stepRows(h, block.calls, facts)),
    );

  return thoughts.length === 0
    ? steps
    : h.div.class("steps-and-thoughts").children(
        thoughts.map((thought, index) =>
          h.p.key(String(index)).class("thought").children(thought.trim()),
        ),
        steps,
      );
};

/** The calls with their results, also those of subagents: all that a block of steps shows. */
const withResults = (
  calls: ReadonlyArray<ToolCall>,
  facts: StepFacts,
): ReadonlyArray<ToolCall | ToolResult> =>
  calls.flatMap((call) => {
    const result = facts.results.get(call.callId);

    return [
      call,
      ...(result === undefined ? [] : [result]),
      ...withResults(facts.inside.get(call.callId) ?? [], facts),
    ];
  });

const partsOf = (block: Extract<Block, { kind: "steps" }>, facts: StepFacts) => [
  ...block.thoughts,
  ...withResults(block.calls, facts),
];

/** A block of steps from its parts, so that `h.lazy` builds it again only when one of them changed. */
const storedSteps = (
  h: H,
  id: string,
  level: Detail,
  ...parts: ReadonlyArray<string | ToolCall | ToolResult>
) => {
  const entries = parts.filter((part) => !Predicate.isString(part));
  const { inside, main } = apart(entries.filter(Entry.guards.ToolCall));

  const results = new Map(
    entries.filter(Entry.guards.ToolResult).map((result) => [result.callId, result]),
  );

  return stepsView(
    h,
    { id, calls: main, thoughts: parts.filter(Predicate.isString) },
    { results, inside, level },
  );
};

const testsLabel = (report: WorkerReport) => {
  if (report.testsPassed === null && report.testsFailed === null) return "Not run";

  const failed = report.testsFailed ?? 0;

  return failed > 0 ? `${failed} failed` : `${report.testsPassed ?? 0} passed`;
};

const reportCard = (
  h: H,
  projectId: string,
  entry: Extract<Entry, { _tag: "Report" }>,
  title: string,
  now: number,
) => {
  const report = entry.report;

  return h.div.class("report-card").children(
    h.div.class("report-head").children(
      icon(h, "report", 14, 2),
      h.span.children("Report from"),
      h.a
        .class("report-thread")
        .attr("href", AppRoute.Thread.href({ params: { projectId, threadId: entry.threadId } }))
        .children(title),
      h.span.class("spacer"),
      h.span.children(`${ago(entry.at, now)} ago`),
    ),
    h.div.class("report-facts").children(
      h.div
        .class("fact")
        .children(
          h.span.class("fact-key").children("Outcome"),
          h.span
            .class("fact-value", report.outcome !== "done" && "danger")
            .children(outcomeLabel(report)),
        ),
      h.div.class("fact").children(
        h.span.class("fact-key").children("Pull request"),
        report.prUrl === null
          ? h.span.class("fact-value").children("None")
          : h.a
              .class("fact-value")
              .attr("href", report.prUrl)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .children(`#${prNumber(report.prUrl)}`),
      ),
      h.div
        .class("fact")
        .children(
          h.span.class("fact-key").children("Tests"),
          h.span.class("fact-value").children(testsLabel(report)),
        ),
    ),
    Markdown.view(h, parse(clipMarkdown(report.failureCause ?? report.summary, 600)), {
      views: codeViews(entry.id),
    }).class("prose", "report-summary"),
  );
};

const workerCard = (
  h: H,
  projectId: string,
  route: Routed,
  thread: ThreadSummary | undefined,
  status: ThreadStatus | null,
  credentials: ReadonlyArray<Credential>,
) =>
  h.a
    .key(route.id)
    .class("worker-card")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId: route.threadId } }))
    .children(
      icon(h, "arrowRight", 16),
      h.span
        .class("worker-card-text")
        .children(
          h.span.class("worker-card-title").children(thread?.title ?? route.title),
          h.span
            .class("worker-card-sub")
            .children(
              thread?.model == null
                ? "New thread"
                : `New thread · ${modelLabel(thread.model, credentials)}`,
            ),
        ),
      h.span.class("worker-card-state").children(status?.text ?? ""),
    );

/** What failed and what to do. The error as the machine said it opens on demand. */
const faultCard = (
  h: H,
  fault: Fault,
  times: number,
  again: boolean,
  others: ReadonlyArray<ModelOption>,
) => {
  const copies = fault.copy === true;

  const tryAgain = again
    ? h.button
        .class("button button-small")
        .attr("type", "button")
        .disabled(copies && h.isRunning(GoOnInCopy))
        .on(
          "click",
          copies ? ThreadPageMessage.ClickedGoOnInCopy() : ThreadPageMessage.ClickedTryAgain(),
        )
        .children(copies ? "Go on in a copy" : "Try again")
    : null;

  const offers = again && fault.otherModel === true && others.length > 0;

  return h.div
    .class("fault")
    .attr("role", again ? "alert" : undefined)
    .children(
      icon(h, "info", 16, 2),
      h.div.class("fault-body").children(
        h.div.class("fault-title").children(fault.title, times > 1 ? repeated(h, times) : null),
        h.div
          .class("fault-hint")
          .children(
            fault.resetsAt === undefined
              ? fault.hint
              : `It resets at ${clockOf(fault.resetsAt, Date.now())}. ${fault.hint}`,
          ),
        fault.detail === null
          ? null
          : h.details
              .class("fault-detail")
              .children(
                h.summary.children("Details", icon(h, "chevronRight", 12, 2.4)),
                h.pre.class("code").children(fault.detail),
              ),
        offers
          ? h.div.class("fault-actions").children(
              ModelMenu(h, {
                key: "fault-model",
                props: {
                  options: others,
                  current: "",
                  note: "The work goes on at once with the model that you pick.",
                  ariaLabel: "Continue with another model",
                  effort: null,
                  button: "Continue with another model",
                },
                onEmit: {
                  Picked: ({ value }) => ThreadPageMessage.PickedOtherModel({ value }),
                  PickedEffort: () => undefined,
                },
              }),
              tryAgain,
            )
          : null,
      ),
      offers ? null : tryAgain,
    );
};

const repeated = (h: H, times: number) =>
  h.span.class("notice-times").children(` · ${times} times`);

/** A line from Farstep, an error, or the change to how agents work that it tells of. */
const noticeLine = (
  h: H,
  entry: {
    readonly text: string;
    readonly edit?: AgentEditRef | undefined;
    readonly fault?: Fault | undefined;
  },
  times: number,
  /** Nothing came after it and the thread does not work: a failed turn can run again. */
  last: boolean,
  /** The models that a failed turn can go on with. */
  others: ReadonlyArray<ModelOption>,
) => {
  if (entry.edit !== undefined)
    return AgentEditCard(h, {
      key: `edit-${entry.edit.editId}`,
      props: { ...entry.edit, text: entry.text },
    });

  return entry.fault === undefined
    ? h.div
        .class("notice")
        .children(
          ...(times > 1 ? [entry.text.replace(/\.$/, ""), repeated(h, times)] : [entry.text]),
        )
    : faultCard(h, entry.fault, times, last && hasButton(entry.fault), others);
};

const hasButton = (fault: Fault | undefined) => fault?.retry === true || fault?.copy === true;

/** Whether the chat ends with an error that has a button. */
const endsWithFault = (entries: ReadonlyArray<Entry>) => {
  const last = entries.findLast((entry) => !Entry.guards.StateChanged(entry));

  return last !== undefined && Entry.guards.Notice(last) && hasButton(last.fault);
};

/**
 * What a copy takes when a turn cannot start: all before the message of that turn, which goes to the
 * copy as a new one. When the message is not from a person, or is the first, the copy takes it too.
 */
const copyOf = (entries: ReadonlyArray<Entry>) => {
  const at = entries.findLastIndex(
    (entry) =>
      Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in"),
  );

  const last = entries[at];
  const before = entries[at - 1];

  return last !== undefined && before !== undefined && Entry.guards.User(last)
    ? { upTo: before.id, again: last }
    : { upTo: entries.findLast((entry) => !Entry.guards.Notice(entry))?.id ?? null, again: null };
};

const ArtifactAppeared = Mount.make("ArtifactAppeared", {}, (_card: HTMLElement) => Effect.void);

/** A card this new can be ahead of what the page knows about the project's tabs and pages. */
const JUST_SAVED_MS = 60_000;

/**
 * The thread put a page in the side panel, or took it out. The button turns that around,
 * whoever changed the tab since: it goes by the tabs the project has now.
 */
const tabCard = (
  h: H,
  entry: Extract<Entry, { _tag: "Artifact" }>,
  change: ArtifactTabChange,
  project: Project | null,
  panel: boolean,
) => {
  const on = project !== null && tabOf(project, entry.artifactId) !== undefined;
  const added = change.change === "added";

  return h.div.class("artifact-card artifact-card-tab").children(
    h.button
      .class("artifact-card-main")
      .attr("type", "button")
      .on(
        "click",
        on && panel
          ? ThreadPageMessage.PickedRailTab({ tab: `page:${entry.artifactId}` })
          : ThreadPageMessage.OpenedArtifact({
              artifactId: entry.artifactId,
              version: entry.version,
            }),
      )
      .children(
        h.span.class("artifact-card-tile").children(icon(h, change.icon, 18)),
        h.span
          .class("artifact-card-text")
          .children(
            h.span.class("artifact-card-title").children(change.name),
            h.span
              .class("artifact-card-sub")
              .children(
                project === null
                  ? entry.title
                  : on
                    ? "Tab in the side panel"
                    : "Tab removed from the side panel",
              ),
          ),
      ),
    project === null
      ? null
      : h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on(
            "click",
            ThreadPageMessage.ChangedPageTab({
              artifactId: entry.artifactId,
              tab: on ? null : { name: change.name, icon: change.icon },
            }),
          )
          .children(on === added ? "Undo" : added ? "Put back" : "Remove"),
  );
};

/** An artifact the thread saved: opens it in the panel beside the chat. */
const artifactCard = (
  h: H,
  entry: Extract<Entry, { _tag: "Artifact" }>,
  open: { readonly artifactId: string; readonly version: number } | null,
  project: Project | null,
  /** The side panel with the tabs is on this page: only in the project's own chat. */
  panel: boolean,
) => {
  const card =
    entry.tab === undefined
      ? pageCard(h, entry, open)
      : tabCard(h, entry, entry.tab, project, panel);

  return Date.now() - entry.at > JUST_SAVED_MS
    ? card
    : card.onMount(ArtifactAppeared().pipe(Mount.map(() => ThreadPageMessage.SawNewPage())));
};

/** Whether the review pane can offer a page for the change, and the commit to compare it with. */
const explainable = (summary: ThreadSummary | null, repository: string | null) => {
  const changes = summary === null ? [] : changesOf(summary);

  const change =
    repository === null
      ? mainChangeOf(changes)
      : changes.find((item) => item.repository === repository);

  return {
    open: change?.state === "open" && change.head !== undefined && summary?.state !== "Resolved",
    head: change?.head ?? null,
  };
};

/** Which change the review pane shows: of several, the first open one until the person picks. */
const reviewedOf = (summary: ThreadSummary | null, picked: string | null) => {
  const changes = summary === null ? [] : changesOf(summary);

  return picked ?? (changes.length > 1 ? (mainChangeOf(changes)?.repository ?? null) : null);
};

const kindOf = (entry: Extract<Entry, { _tag: "Artifact" }>) =>
  entry.format === "markdown" ? "Document" : "Artifact";

/** The newest card of a document follows its newest version, which can be a person's own edit. */
const versionToOpen = (
  entries: ReadonlyArray<Entry>,
  open: { readonly artifactId: string; readonly version: number },
) =>
  entries.some(
    (entry) =>
      Entry.guards.Artifact(entry) &&
      entry.format === "markdown" &&
      entry.artifactId === open.artifactId &&
      entry.version === open.version,
  ) &&
  !entries.some(
    (entry) =>
      Entry.guards.Artifact(entry) &&
      entry.artifactId === open.artifactId &&
      entry.version > open.version,
  )
    ? null
    : open.version;

const pageCard = (
  h: H,
  entry: Extract<Entry, { _tag: "Artifact" }>,
  open: { readonly artifactId: string; readonly version: number } | null,
) =>
  h.button
    .class(
      "artifact-card",
      open?.artifactId === entry.artifactId && open.version === entry.version && "selected",
    )
    .attr("type", "button")
    .on(
      "click",
      ThreadPageMessage.OpenedArtifact({ artifactId: entry.artifactId, version: entry.version }),
    )
    .children(
      h.span
        .class("artifact-card-tile")
        .children(icon(h, entry.format === "markdown" ? "file" : "artifact", 18)),
      h.span
        .class("artifact-card-text")
        .children(
          h.span.class("artifact-card-title").children(entry.title),
          h.span
            .class("artifact-card-sub")
            .children(
              entry.version === 1 ? kindOf(entry) : `${kindOf(entry)} · version ${entry.version}`,
            ),
        ),
      h.span.class("artifact-card-open").children("Open"),
    );

/* ---------- Header and rails ---------- */

/** On a shared project or chat: that others read along, and a way to see who. */
const sharedMark = (h: H, project: Project | null) =>
  project === null || project.sharing === undefined
    ? null
    : h.a
        .class("shared-mark")
        .attr("href", AppRoute.ProjectPeople.href({ params: { projectId: project.id } }))
        .attr("title", "See who is in it")
        .children(
          icon(h, "people", 14),
          project.sharing.access === "everyone"
            ? "Everyone"
            : `${project.sharing.members.length} ${project.sharing.members.length === 1 ? "person" : "people"}`,
        );

/**
 * Whose change a reviewer reads, by the reviewer's thread. Its page asks for the same reviews as
 * the page before it, so the bar, the tabs and the panel are there at once.
 */
const authorOf = new Map<string, ThreadId>();

/** The thread that a page is about: for the thread of a reviewer, the one whose change it reads. */
const originalOf = (
  threadId: string,
  reviews: ReadonlyArray<Review>,
  threads: ReadonlyArray<ThreadSummary>,
): ThreadSummary | null => {
  const review = reviews.find((item) => item.reviewerId === threadId);

  return threads.find(({ id }) => id === review?.threadId) ?? null;
};

/**
 * The address of a thread. `changes`: with its diff open, of this repository when the thread changed
 * several.
 */
const threadAddress = (thread: ThreadSummary, changes: ChangesPlace | null) =>
  `${AppRoute.Thread.href({ params: { projectId: thread.projectId, threadId: thread.id } })}${changes === null ? "" : changesHash(changes)}`;

const threadLink = (h: H, thread: ThreadSummary, changes: ChangesPlace | null = null) =>
  h.a.attr("href", threadAddress(thread, changes));

/** A reviewer's name in the navigation of its thread: with the repository, when there are several. */
const reviewerName = (review: Review, reviews: ReadonlyArray<Review>) =>
  reviews.some(({ repository }) => repository !== review.repository)
    ? `${review.agentName}, ${review.repository.split("/").at(-1) ?? ""}`
    : review.agentName;

/** The reviews that have a chat to look at, each in the same place when it runs again. */
const reviewersOf = (reviews: ReadonlyArray<Review>) =>
  reviews.filter(({ state }) => state !== "skipped").toSorted((a, b) => a.id.localeCompare(b.id));

/**
 * The bar is a path: the project, the thread and, on the tab of a reviewer, that reviewer. Each part
 * before the last one leads up to it. Beside the chat it is slim: Back, the title, the tabs and the
 * menu, which has the rest.
 */
const header = (
  h: H,
  summary: ThreadSummary,
  /** The name of the reviewer whose chat is on show; null: the thread's own chat is. */
  reviewer: string | null,
  projectId: string,
  project: Project | null,
  projectName: string,
  conversation: boolean,
  panel: ReadonlyArray<Content | null> | null,
  edit: ThreadEdit,
  beside: boolean,
  browser: boolean,
  inspector: boolean,
  side: boolean,
  /** The thread's tabs, when they stand in this bar. */
  tabs: Content | null,
  /** Null: not known yet. What this browser kept can be old. */
  status: ThreadStatus | null,
) => {
  const worker = summary.kind !== "orchestrator";
  // A reviewer's thread belongs to its change: it is not renamed, resolved or deleted by hand.
  const own = summary.kind === "worker";

  if (conversation)
    return h.header.class("thread-head").children(
      h.a
        .class("icon-button thread-back")
        .attr("href", AppRoute.Home.href())
        .attr("aria-label", "New chat")
        .children(icon(h, "back", 18)),
      h.div
        .class("thread-title-block")
        .children(
          h.h1.class("thread-title").children(projectName),
          h.span.class("thread-mobile-sub").children("Chat"),
        ),
      sharedMark(h, project),
      folderMark(h, summary, edit.folderOpen),
      h.span.class("spacer"),
      threadTools(h, true),
    );

  return h.header.class("thread-head").children(
    h.a
      .class("icon-button thread-back")
      .attr(
        "href",
        reviewer !== null
          ? AppRoute.Thread.href({ params: { projectId, threadId: summary.id } })
          : worker
            ? AppRoute.Project.href({ params: { projectId } })
            : AppRoute.Projects.href(),
      )
      .attr(
        "aria-label",
        reviewer !== null ? "Back to the thread" : worker ? "Back to the project" : "Projects",
      )
      .children(icon(h, "back", 18)),
    // Beside the chat the width goes to the title.
    project === null || beside
      ? null
      : h.span.class("project-icon", `hue-${hueOf(project)}`).children(icon(h, iconOf(project))),
    worker
      ? h.a
          .class("crumb")
          .attr("href", AppRoute.Project.href({ params: { projectId } }))
          .children(projectName)
      : null,
    worker ? h.span.class("crumb-sep").children(icon(h, "forward", 12, 2)) : null,
    h.div.class("thread-title-block").children(
      worker && edit.renaming !== null
        ? h.form
            .class("thread-rename")
            .on("submit", ThreadPageMessage.SubmittedTitle(), { preventDefault: true })
            .children(
              h.input
                .class("input thread-rename-input")
                .attr("aria-label", "Thread title")
                .attr("maxlength", "200")
                .onMount(FocusField())
                .value(edit.renaming)
                .on("input", ({ value }) => ThreadPageMessage.ChangedTitle({ text: value }))
                .on("keydown", ({ key }) =>
                  key === "Escape" ? ThreadPageMessage.CancelledRename() : undefined,
                ),
            )
        : h.h1
            .class("thread-title")
            .attr("title", worker ? summary.title : projectName)
            .children(
              reviewer !== null
                ? threadLink(h, summary).class("thread-up").children(summary.title)
                : worker
                  ? summary.title
                  : projectName,
              summary.starred === true
                ? h.span
                    .class("thread-pin-mark")
                    .attr("aria-label", "Pinned")
                    .children(icon(h, "pin", 14))
                : null,
            ),
      worker && status !== null ? statePill(h, status) : null,
      h.span
        .class("thread-mobile-sub")
        .children(reviewer ?? (!worker ? "Project chat" : (status?.text ?? "Loading"))),
    ),
    reviewer === null ? null : h.span.class("thread-leaf-sep").children(icon(h, "forward", 12, 2)),
    reviewer === null
      ? null
      : h.span
          .class("thread-leaf")
          .attr("aria-current", "page")
          .attr("title", reviewer)
          .children(reviewer),
    sharedMark(h, project),
    own ? folderMark(h, summary, edit.folderOpen) : null,
    worker || project === null ? null : projectMenu(h, project, edit.menuOpen),
    h.span.class("spacer"),
    tabs,
    own && !beside
      ? h.button
          .class("button-quiet")
          .on("click", ThreadPageMessage.ClickedResolve({ resolved: summary.state !== "Resolved" }))
          .children(summary.state === "Resolved" ? "Reopen" : "Resolve")
      : null,
    own ? (beside ? null : shareButton(h)) : worker ? threadTools(h, false) : null,
    own
      ? threadMenu(h, summary, edit, { beside, browser, inspector, side })
      : worker
        ? null
        : h.a
            .class("icon-button")
            .attr("href", AppRoute.ProjectSettings.href({ params: { projectId } }))
            .attr("aria-label", "Project settings")
            .attr("title", "Project settings")
            .children(icon(h, "gear", 17)),
    own && beside ? null : panel,
  );
};

/** What a thread's tabs show, and which one is on. */
/**
 * Whether the thread works on a branch. Each thread has a name for one, but no code is behind it in
 * a project with no repository, or in a folder on a Mac.
 */
const onBranch = ({ branch, folder }: ThreadSummary, project: Project | null) =>
  branch !== null && folder === undefined && project !== null && project.repositories.length > 0;

interface TabsOf {
  /** The thread that the page is about. */
  readonly thread: ThreadSummary;
  readonly project: Project | null;
  /** The thread whose chat is on show: `thread`, or that of one of its reviewers. */
  readonly shown: string;
  readonly reviews: ReadonlyArray<Review>;
  /** What stands beside the chat, or in its place (`pulls`, `attempts`, `inspector`); null: the chat is alone. */
  readonly pane:
    | "attempts"
    | "pulls"
    | "changes"
    | "browser"
    | "side"
    | "page"
    | "inspector"
    | null;
}

/** The tab of a pane that is open now, and has no other way back. */
const PANE_TABS = {
  page: { name: "Artifact", title: "The open artifact", icon: "report" },
  browser: { name: "Browser", title: "The agent's browser", icon: "globe" },
  side: { name: "Side chat", title: "Ask about this thread, beside its chat", icon: "chat" },
  inspector: {
    name: "Session",
    title: "The prompt, the context and the model calls",
    icon: "chart",
  },
} as const;

/** How a review stands: it found a problem, also when it still works, it works, or it is good. */
const reviewGlyph = (h: H, review: Review) => {
  if (review.failing !== true && isRunning(review, Date.now())) return spinner(h, 13);

  const good = review.state === "done" && openProblems(review) === 0;

  return h.span
    .class("thread-tab-mark", openProblems(review) > 0 && "danger")
    .children(icon(h, good ? "ready" : "info", 15));
};

/** What the tab with all changes of a thread is called: only a Git host has pull requests. */
const pullsName = (all: ReadonlyArray<ThreadChange>) =>
  `${all.every(({ url }) => url === null) ? "Change request" : "Pull request"}${all.length === 1 ? "" : "s"}`;

/** On a phone the row is longer than the screen: the tab on show is in view. */
const TabInView = Mount.make("TabInView", {}, (tab: HTMLElement) =>
  Effect.sync(() => {
    const row = tab.parentElement;

    if (row !== null && tab.getAttribute("aria-current") === "page")
      row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;

    return Component.noop;
  }),
);

/**
 * The one navigation of a thread, under its bar, or in it beside the chat. The bar and the panel are
 * of the thread on every tab; a tab changes only what is between them. A new part of a thread gets a
 * tab here, not a link of its own. All review agents share one, so the row stays short. What opens
 * beside the chat (a page, the browser) has a tab while it is open, and so has the session inspector,
 * which few people need.
 */
const threadTabs = (h: H, { pane, project, reviews, shown, thread }: TabsOf) => {
  const now = Date.now();
  const home = shown === thread.id;
  const reviewers = reviewersOf(reviews);

  /** What the tab stands for: a problem first, then a review that works. */
  const first =
    reviewers.find((review) => openProblems(review) > 0) ??
    reviewers.find((review) => isRunning(review, now)) ??
    reviewers.find(({ state }) => state !== "done") ??
    reviewers[0];

  const changes = changesOf(thread);
  const all = [...changes, ...earlierOf(thread)];
  const hasChanges = changes.length > 0 || onBranch(thread, project);
  const read = reviews.find(({ reviewerId }) => reviewerId === shown)?.repository;

  /** From a reviewer's tab: the change that it reads. A thread with one change does not name it. */
  const repository =
    read === undefined || changes.length < 2
      ? null
      : (changes.find((change) => sameRepo(change.repository, read))?.repository ?? null);

  /** The chat of the thread, or of one of its reviewers. */
  const chat = (id: ThreadId) => ({
    on: pane === null && shown === id,
    element:
      shown === id
        ? h.button.attr("type", "button").on("click", ThreadPageMessage.ClosedPanes())
        : threadLink(h, { ...thread, id }),
  });

  const parts = [
    { key: "chat", name: "Chat", title: "Chat", glyph: icon(h, "chat", 15), ...chat(thread.id) },
    ...(thread.attempt === undefined
      ? []
      : [
          {
            key: "attempts",
            name: "Attempts",
            title: "Compare the attempts at this task and keep one",
            glyph: icon(h, "fork", 15),
            on: pane === "attempts",
            element: h.button
              .attr("type", "button")
              .on("click", ThreadPageMessage.OpenedAttempts()),
          },
        ]),
    ...(all.length > 0
      ? [
          {
            key: "pulls",
            name: pullsName(all),
            count: all.length,
            title: "The checks, the reviews and the merge",
            glyph: icon(h, "pullRequest", 15),
            on: pane === "pulls",
            // It is about the thread, so a reviewer's page can show it too.
            element: h.button.attr("type", "button").on("click", ThreadPageMessage.OpenedPulls()),
          },
        ]
      : []),
    ...(hasChanges
      ? [
          {
            key: "changes",
            name: "Changes",
            title: "Read the diff and comment on lines",
            glyph: icon(h, "codeBlock", 15),
            on: pane === "changes",
            element: home
              ? h.button
                  .attr("type", "button")
                  .on("click", ThreadPageMessage.OpenedReview({ repository: null }))
              : threadLink(h, thread, { repository, change: null }),
          },
        ]
      : []),
    ...(first === undefined
      ? []
      : [
          {
            key: "reviews",
            name: reviewers.length > 1 ? "Reviews" : first.agentName,
            title: reviewers
              .map((review) => `${reviewerName(review, reviews)}: ${reviewLabel(review, now)}`)
              .join("\n"),
            // Several agents have a list of their own, and each its runs.
            count: reviewers.length > 1 ? 0 : (first.runs?.length ?? 0) + 1,
            glyph: reviewGlyph(h, first),
            // The one on show stays: the bar over its chat has the way to the others.
            ...chat(
              reviewers.find(({ reviewerId }) => reviewerId === shown)?.reviewerId ??
                first.reviewerId,
            ),
          },
        ]),
    ...(pane === "page" || pane === "browser" || pane === "side" || pane === "inspector"
      ? [
          {
            key: pane,
            ...PANE_TABS[pane],
            glyph: icon(h, PANE_TABS[pane].icon, 15),
            on: true,
            element: h.span,
          },
        ]
      : []),
  ];

  // One tab has nowhere to go.
  return parts.length < 2
    ? null
    : h.nav
        .class("thread-tabs")
        .attr("aria-label", "Parts of this thread")
        .children(
          parts.map(({ element, glyph, key, name, on, title, ...part }) =>
            element
              .key(key)
              .class("rail-tab", on && "rail-tab-on")
              // On a narrow thread the name of a tab does not show.
              .attr("aria-label", name)
              .attr("title", title)
              .attr("aria-current", on ? "page" : "false")
              .onMount(TabInView())
              .children(
                glyph,
                h.span.class("rail-tab-name").children(name),
                "count" in part && part.count > 1
                  ? h.span.class("rail-tab-count").children(String(part.count))
                  : null,
              ),
          ),
        );
};

/** What the header needs to rename, pin or delete the thread. */
type ThreadEdit = {
  readonly menuOpen: boolean;
  /** The menu of the folder on a Mac that the chat works in. */
  readonly folderOpen: boolean;
  readonly renaming: string | null;
  readonly confirmDelete: boolean;
  /** The menu asks how many attempts at the task there should be. */
  readonly attempts: boolean;
  /** The thread's own panel is open, which the menu says beside the chat. */
  readonly details: boolean;
};

/** How many attempts at a task a person can ask for, with the one that is there. */
const ATTEMPT_TOTALS = Array.from({ length: ATTEMPT_LIMIT - 1 }, (_, index) => index + 2);

/** The menu when it asks how many attempts at the task there should be. */
const attemptsMenu = (h: H) =>
  h.div
    .class("msg-menu thread-menu")
    .onMount(LayerFocus())
    .attr("role", "menu")
    .children(
      h.p
        .class("thread-menu-warn")
        .children(
          "Other threads do this task again from the start, and you keep the best one. Each costs about as much as this one.",
        ),
      ATTEMPT_TOTALS.map((total) =>
        h.button
          .key(`attempts-${total}`)
          .class("msg-menu-item")
          .attr("type", "button")
          .attr("role", "menuitem")
          .on("click", ThreadPageMessage.PickedAttempts({ total }))
          .children(`${total} attempts, with this one`),
      ),
    );

/** The header's "more" menu on a worker thread: the actions without their own button, then pin, rename, delete. */
const threadMenu = (
  h: H,
  summary: ThreadSummary,
  edit: ThreadEdit,
  shown: {
    readonly beside: boolean;
    readonly browser: boolean;
    readonly inspector: boolean;
    readonly side: boolean;
  },
) => {
  const starred = summary.starred === true;
  const resolved = summary.state === "Resolved";

  return h.div.class("thread-menu-anchor").children(
    h.button
      .class("icon-button")
      .attr("type", "button")
      .attr("aria-label", "More thread actions")
      .attr("aria-haspopup", "menu")
      .attr("aria-expanded", edit.menuOpen ? "true" : "false")
      .on("click", ThreadPageMessage.ToggledMenu({ id: THREAD_MENU }))
      .children(icon(h, "more", 17)),
    edit.menuOpen && edit.attempts ? attemptsMenu(h) : null,
    edit.menuOpen && !edit.attempts
      ? h.div
          .class("msg-menu thread-menu")
          .onMount(LayerFocus())
          .attr("role", "menu")
          .children(
            edit.confirmDelete
              ? [
                  h.p
                    .class("thread-menu-warn")
                    .children("Delete this thread and its transcript? This cannot be undone."),
                  h.button
                    .class("msg-menu-item danger")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .on("click", ThreadPageMessage.ClickedDelete())
                    .children(icon(h, "trash", 15), "Delete thread"),
                ]
              : [
                  shown.beside
                    ? h.button
                        .class("msg-menu-item")
                        .attr("type", "button")
                        .attr("role", "menuitem")
                        .on("click", ThreadPageMessage.SetDetails({ open: !edit.details }))
                        .children(
                          icon(h, "panelRight", 15),
                          edit.details ? "Hide details" : "Show details",
                        )
                    : null,
                  shown.beside
                    ? h.button
                        .class("msg-menu-item")
                        .attr("type", "button")
                        .attr("role", "menuitem")
                        .on("click", ThreadPageMessage.ClickedResolve({ resolved: !resolved }))
                        .children(icon(h, "check", 15), resolved ? "Reopen" : "Resolve")
                    : null,
                  h.button
                    .class("msg-menu-item")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .attr(
                      "title",
                      "Watch the agent's browser, comment on your app, or take it over",
                    )
                    .on("click", ThreadPageMessage.ToggledBrowser())
                    .children(
                      icon(h, "globe", 15),
                      shown.browser ? "Close browser" : "Open browser",
                    ),
                  h.button
                    .class("msg-menu-item")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .attr("title", "The prompt, the context and the model calls")
                    .on("click", ThreadPageMessage.ToggledInspector())
                    .children(
                      icon(h, "chart", 15),
                      shown.inspector ? "Close session inspector" : "Inspect session",
                    ),
                  SIDE_CHAT
                    ? h.button
                        .class("msg-menu-item")
                        .attr("type", "button")
                        .attr("role", "menuitem")
                        .attr("title", "Ask about this thread and its code, beside its chat")
                        .on("click", ThreadPageMessage.ToggledSide())
                        .children(
                          icon(h, "chat", 15),
                          shown.side ? "Close side chat" : "Open side chat",
                        )
                    : null,
                  h.button
                    .class("msg-menu-item")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .attr("title", "A new thread with a copy of this one")
                    .on("click", ThreadPageMessage.ClickedFork({ upTo: null }))
                    .children(icon(h, "fork", 15), "Fork thread"),
                  attemptsProblem(summary) === null
                    ? h.button
                        .class("msg-menu-item")
                        .attr("type", "button")
                        .attr("role", "menuitem")
                        .attr("title", "Let several threads do this task, and keep the best")
                        .on("click", ThreadPageMessage.AskedAttempts())
                        .children(icon(h, "threads", 15), "Try several times")
                    : null,
                  shown.beside
                    ? h.button
                        .class("msg-menu-item")
                        .attr("type", "button")
                        .attr("role", "menuitem")
                        .on("click", ThreadPageMessage.ClickedShare())
                        .children(icon(h, "share", 15), "Share or export")
                    : null,
                  h.button
                    .class("msg-menu-item")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .on("click", ThreadPageMessage.ClickedStar({ starred: !starred }))
                    .children(icon(h, "pin", 15), starred ? "Unpin" : "Pin"),
                  h.button
                    .class("msg-menu-item")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .on("click", ThreadPageMessage.ClickedRename())
                    .children(icon(h, "pen", 15), "Rename"),
                  h.button
                    .class("msg-menu-item danger")
                    .attr("type", "button")
                    .attr("role", "menuitem")
                    .on("click", ThreadPageMessage.AskedDelete())
                    .children(icon(h, "trash", 15), "Delete"),
                ],
          )
      : null,
  );
};

const THREAD_MENU = "thread";

const FOLDER_MENU = "folder";

/** The folder on a Mac that a chat works in. Only the Mac app opens one; this takes it away. */
const folderMark = (h: H, { folder, id }: ThreadSummary, open: boolean) =>
  folder === undefined
    ? null
    : h.div.class("thread-menu-anchor").children(
        h.button
          .class("button-quiet folder-mark")
          .attr("type", "button")
          .attr("aria-label", `Works in ${folder.name} on ${folder.mac}`)
          .attr("title", `Works in ${folder.path} on ${folder.mac}`)
          .attr("aria-haspopup", "menu")
          .attr("aria-expanded", open ? "true" : "false")
          .on("click", ThreadPageMessage.ToggledMenu({ id: FOLDER_MENU }))
          .children(icon(h, "laptop", 15), h.span.children(folder.name)),
        open
          ? h.div
              .class("msg-menu thread-menu project-menu")
              .onMount(LayerFocus())
              .attr("role", "menu")
              .children(
                h.p.class("thread-menu-warn").children(`${folder.path} on ${folder.mac}`),
                h.button
                  .class("msg-menu-item danger")
                  .attr("type", "button")
                  .attr("role", "menuitem")
                  .on(
                    "click",
                    ThreadPageMessage.DisconnectedFolder({ threadId: id, folderId: folder.id }),
                  )
                  .children("Disconnect"),
              )
          : null,
      );

/** The menu beside the name of a project: what is not needed often enough for its own button. */
const projectMenu = (h: H, project: Project, open: boolean) => {
  const pinned = isPinned(project);

  return h.div.class("thread-menu-anchor").children(
    h.button
      .class("icon-button")
      .attr("type", "button")
      .attr("aria-label", "More project actions")
      .attr("aria-haspopup", "menu")
      .attr("aria-expanded", open ? "true" : "false")
      .on("click", ThreadPageMessage.ToggledMenu({ id: THREAD_MENU }))
      .children(icon(h, "more", 17)),
    open
      ? h.div
          .class("msg-menu thread-menu project-menu")
          .onMount(LayerFocus())
          .attr("role", "menu")
          .children(
            h.button
              .class("msg-menu-item")
              .attr("type", "button")
              .attr("role", "menuitem")
              .on("click", ThreadPageMessage.ClickedPin({ pinned: !pinned }))
              .children(icon(h, "pin", 15), pinned ? "Unpin" : "Pin"),
            h.button
              .class("msg-menu-item")
              .attr("type", "button")
              .attr("role", "menuitem")
              .on("click", ThreadPageMessage.ClickedShare())
              .children(icon(h, "share", 15), "Share or export"),
          )
      : null,
  );
};

/** Browser, Fork and Share in the header of a chat; a reviewer's thread has only Share. */
const threadTools = (h: H, forkable: boolean) => [
  SIDE_CHAT && forkable
    ? h.button
        .class("icon-button")
        .attr("type", "button")
        .attr("aria-label", "Side chat")
        .attr("title", "Side chat: ask about this chat, and add nothing to it")
        .on("click", ThreadPageMessage.ToggledSide())
        .children(icon(h, "chat", 17))
    : null,
  // Threads with a workspace (the forkable ones) have a browser.
  forkable
    ? h.button
        .class("icon-button")
        .attr("type", "button")
        .attr("aria-label", "Browser")
        .attr("title", "Browser: watch the agent's browser, comment on your app, or take it over")
        .on("click", ThreadPageMessage.ToggledBrowser())
        .children(icon(h, "globe", 17))
    : null,
  forkable
    ? h.button
        .class("icon-button")
        .attr("type", "button")
        .attr("aria-label", "Fork thread")
        .attr("title", "Fork: a new thread with a copy of this one")
        .on("click", ThreadPageMessage.ClickedFork({ upTo: null }))
        .children(icon(h, "fork", 17))
    : null,
  shareButton(h),
];

const shareButton = (h: H) =>
  h.button
    .class("icon-button")
    .attr("type", "button")
    .attr("aria-label", "Share or export thread")
    .attr("title", "Share a read-only link or export")
    .on("click", ThreadPageMessage.ClickedShare())
    .children(icon(h, "share", 17));

/** An icon button under a message. */
const turnTool = (h: H, glyph: IconName, label: string, onClick: Msg) =>
  h.button
    .key(label)
    .class("turn-tool")
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", label)
    .on("click", onClick)
    .children(icon(h, glyph, 15));

/** What the reaction menu and the chips need. */
type ReactUi = { readonly menu: string | null; readonly me: string | null };

/** The emoji to pick from, under the React button. */
const reactionMenu = (
  h: H,
  ui: ReactUi,
  id: string,
  reactions: ReadonlyArray<Reaction> | undefined,
) =>
  ui.menu === `react:${id}`
    ? h.div
        .class("msg-menu msg-reactions")
        .onMount(LayerFocus())
        .attr("role", "menu")
        .attr("aria-orientation", "horizontal")
        .children(
          QUICK_REACTIONS.map((emoji) => {
            const mine = (reactions ?? []).some(
              (item) => item.emoji === emoji && isMine(item, ui.me),
            );

            return h.button
              .key(emoji)
              .class("msg-reaction-pick", mine && "msg-reaction-mine")
              .attr("type", "button")
              .attr("role", "menuitemcheckbox")
              .attr("aria-checked", mine ? "true" : "false")
              .on("click", ThreadPageMessage.PickedReaction({ entryId: id, emoji, on: !mine }))
              .children(emoji);
          }),
        )
    : null;

/** The emoji on a message. A press adds one's own, or takes it off. */
const reactionChips = (
  h: H,
  id: string,
  reactions: ReadonlyArray<Reaction> | undefined,
  me: string | null,
) =>
  reactions === undefined || reactions.length === 0
    ? null
    : h.div.class("msg-reacted").children(
        groupsOf(reactions, me).map(({ emoji, count, mine, names }) =>
          h.button
            .key(emoji)
            .class("msg-reacted-chip", mine && "msg-reacted-mine")
            .attr("type", "button")
            .attr("title", names)
            .attr("aria-pressed", mine ? "true" : "false")
            .attr("aria-label", `${emoji} from ${names}`)
            .on("click", ThreadPageMessage.PickedReaction({ entryId: id, emoji, on: !mine }))
            .children(
              emoji,
              count > 1 ? h.span.class("msg-reacted-count").children(String(count)) : null,
            ),
        ),
      );

/** The React button under a message of a thread. */
const reactTool = (h: H, ui: ReactUi, id: string, reactions: ReadonlyArray<Reaction> | undefined) =>
  h.span
    .key("react")
    .class("turn-react")
    .children(
      turnTool(h, "smile", "React", ThreadPageMessage.ToggledMenu({ id: `react:${id}` })),
      reactionMenu(h, ui, id, reactions),
    );

const copyTool = (h: H, ui: TurnUi, id: string, text: string) =>
  ui.copied === id
    ? turnTool(h, "check", "Copied", ThreadPageMessage.CopiedPassed({ id }))
    : turnTool(h, "copy", "Copy", ThreadPageMessage.ClickedCopy({ id, text }));

/** The message that the newest answer is for. */
const answered = (entries: ReadonlyArray<Entry>) =>
  entries
    .filter((entry) => Entry.guards.User(entry))
    .findLast((entry) => entry.unanswered !== true);

/** An earlier message that is being edited. */
const Editing = Schema.Struct({
  entryId: Schema.String,
  text: Schema.String,
  /** Whether the files go back too; null in a chat, which has none. */
  files: Schema.NullOr(Schema.Boolean),
});

/** What the tools under a message show: the "Copied" mark, and the message being edited. */
/** Where another thread of the project stands (`threadStatus`). Null: not known yet. */
type StatusOf = (thread: ThreadSummary | undefined) => ThreadStatus | null;

type TurnUi = {
  readonly detail: Detail;
  /** As in the page's model. */
  readonly older: number;
  /** The newest entry that was read when the chat opened; null: all. */
  readonly readTo: string | null;
  readonly copied: string | null;
  /** The open menu, as in the page's model. */
  readonly menu: string | null;
  readonly editing: typeof Editing.Type | null;
  /** The id of the person signed in: in a shared project, others' messages are not theirs to edit. */
  readonly me: string | null;
  /** For the tabs its pages have. */
  readonly project: Project | null;
  readonly statusOf: StatusOf;
  /** A reviewer's thread (`takesMessages`): it is not answered, edited or forked. */
  readonly readOnly: boolean;
  /** The models that a failed turn can go on with. */
  readonly others: ReadonlyArray<ModelOption>;
};

/** Whether a message may be edited here: sent again, it has the name of the person who edits it. */
const isOwn = (author: Author | null | undefined, me: string | null) =>
  author === null || author === undefined || author.userId === me;

/** The name over a message of another person in a shared project. */
const authorLine = (h: H, author: Author | null | undefined, me: string | null) =>
  author === null || author === undefined || author.userId === me
    ? null
    : h.span.class("msg-author").children(
        h.span
          .class("avatar msg-author-mark")
          .attr("aria-hidden", "true")
          .children((author.name.trim()[0] ?? "·").toUpperCase()),
        author.name,
      );

/** Under the newest message, when the agent read it and did not answer. */
const unansweredLine = (h: H) =>
  h.span
    .class("msg-unanswered")
    .children("Farstep read this and did not reply. Write @Farstep for an answer.");

/** The task that Farstep gives a reviewer: one line, which opens to the whole text. */
const briefCard = (h: H, id: string, text: string) => {
  const { title, parts } = briefOf(text);

  return h.div
    .class("thread-message")
    .children(
      h.div.class("thread-message-head").children(h.span.children("Task from Farstep")),
      h.div.class("brief-title").children(title),
      parts.length === 0
        ? null
        : h.details
            .class("steps")
            .children(
              h.summary
                .class("steps-summary")
                .children("Show the full task", icon(h, "chevronRight", 12, 2.4)),
              h.div
                .class("brief-parts")
                .children(
                  parts.map((part, index) =>
                    h.section
                      .key(String(index))
                      .children(
                        part.heading === null
                          ? null
                          : h.h3.class("brief-heading").children(part.heading),
                        prose(h, `${id}-${index}`, part.text),
                      ),
                  ),
                ),
            ),
    );
};

/** A task that another agent gave to this thread: a card that starts with where it is from. */
const originCard = (
  h: H,
  id: string,
  projectId: string,
  { outside, text, thread }: Origin,
  titleOf: (threadId: string) => string | undefined,
) =>
  h.div.class("thread-message thread-origin").children(
    h.div.class("thread-message-head").children(
      icon(h, outside === undefined ? "fork" : "plug", 16, 2),
      outside === undefined
        ? h.span.children(
            thread === null ? "From the agent in " : "Started by the agent in ",
            h.a
              .class("routed-link")
              .attr(
                "href",
                thread === null
                  ? AppRoute.Project.href({ params: { projectId } })
                  : AppRoute.Thread.href({ params: { projectId, threadId: thread.id } }),
              )
              .children(
                thread === null ? "the project chat" : (titleOf(thread.id) ?? thread.title),
              ),
          )
        : h.span.children(`From ${outside}, an agent outside Farstep`),
    ),
    prose(h, id, text),
  );

/** Opens the document that sent comments are on. */
const openCommented = (
  { id, version }: { readonly id: string; readonly version: number },
  passage: Passage | null,
) =>
  passage === null
    ? ThreadPageMessage.OpenedArtifact({ artifactId: id, version })
    : ThreadPageMessage.OpenedPassage({ artifactId: id, version, ...passage });

/** Below a message that the project chat passed on: where it is from. It opens to the chat's note. */
const forwardedLine = (h: H, id: string, forwarded: Forwarded | null | undefined) =>
  forwarded === null || forwarded === undefined
    ? null
    : h.div
        .class("msg-forwarded")
        .children(
          forwarded.note === ""
            ? "Forwarded from project chat"
            : h.details
                .class("steps")
                .children(
                  h.summary
                    .class("steps-summary")
                    .children("Forwarded from project chat", icon(h, "chevronRight", 12, 2.4)),
                  h.div
                    .class("msg-forwarded-note")
                    .children(prose(h, `${id}-note`, forwarded.note)),
                ),
        );

/** Above a message that answers another one: the start of that one. A press goes to it. */
const answeredLine = (h: H, replyTo: ReplyTo | null | undefined) => {
  if (replyTo === null || replyTo === undefined) return null;

  const { id, text } = replyTo;
  const inside = [icon(h, "reply", 14), h.span.children(`“${snippetOf(text)}”`)];

  // A forwarded message answers one in the project chat, which is not on this page.
  return id === undefined
    ? h.div.class("msg-answered").children(inside)
    : h.button
        .class("msg-answered")
        .attr("type", "button")
        .attr("title", "Go to this message")
        .on("click", ThreadPageMessage.ClickedAnswered({ id }))
        .children(inside);
};

/** In the message box: the message that the next one answers. */
const answeringCard = (h: H, { text }: Answering) =>
  h.div
    .class("composer-answering")
    .key("answering")
    .children(
      icon(h, "reply", 16),
      h.span.children(`“${text}”`),
      h.button
        .class("composer-answering-remove")
        .attr("type", "button")
        .attr("aria-label", "Do not reply to this message")
        .on("click", ThreadPageMessage.RemovedReply())
        .children(icon(h, "close", 16)),
    );

/** The same message for the message box again, when it is in this chat. */
const answeringAgain = (replyTo: ReplyTo | null | undefined): Answering | null =>
  replyTo?.id === undefined ? null : { id: replyTo.id, text: snippetOf(replyTo.text) };

/** Below a message: copy it, edit it (the person's own), try again (the last reply) or fork. */
const turnTools = (
  h: H,
  block: Block,
  ui: TurnUi,
  /** The newest reply; `again` when the message it answers is the person's own. */
  last: boolean,
  again: boolean,
): Content | null => {
  if (block.kind === "user") {
    const origin = originOf(block.entry);

    return h.div.class("turn-tools").children(
      h.span.class("turn-time").children(clockTime(block.entry.at)),
      ui.readOnly ? null : reactTool(h, ui, block.entry.id, block.entry.reactions),
      copyTool(h, ui, block.entry.id, origin?.text ?? block.entry.text),
      // An agent's task is not the person's to edit.
      !ui.readOnly && origin === null && isOwn(block.entry.author, ui.me)
        ? turnTool(
            h,
            "pen",
            "Edit",
            ThreadPageMessage.StartedEdit({ entryId: block.entry.id, text: block.entry.text }),
          )
        : null,
    );
  }

  if (block.kind === "agent")
    return h.div
      .class("turn-tools", last && "turn-tools-shown")
      .children(
        ui.readOnly ? null : reactTool(h, ui, block.entry.id, block.entry.reactions),
        copyTool(h, ui, block.entry.id, block.entry.text),
        last && again && !ui.readOnly
          ? turnTool(h, "reload", "Retry", ThreadPageMessage.ClickedRetry())
          : null,
        !ui.readOnly
          ? turnTool(
              h,
              "fork",
              "Fork from here",
              ThreadPageMessage.ClickedFork({ upTo: block.entry.id }),
            )
          : null,
        h.span.class("turn-time").children(clockTime(block.entry.at)),
      );

  return null;
};

/** An owner message while it is edited, in its own place. */
const editBox = (h: H, text: string, files: boolean | null) =>
  h.div.class("turn-edit").children(
    h.textarea
      .class("turn-edit-input")
      .onMount(FocusOnOpen())
      .attr("rows", "2")
      .attr("aria-label", "Edit message")
      .value(text)
      .on("input", ({ value }) => ThreadPageMessage.ChangedEdit({ text: value }))
      .on(
        "keydown",
        ({ key, shift, composing }) => {
          if (composing) return undefined;

          if (key === "Escape") return ThreadPageMessage.CancelledEdit();

          return key === "Enter" && !shift ? ThreadPageMessage.SubmittedEdit() : undefined;
        },
        { preventDefault: true },
      ),
    h.div.class("turn-edit-foot").children(
      h.span.class("turn-edit-note").children(
        "Removes the messages after this one.",
        files === null
          ? null
          : h.label.class("check-row").children(
              h.input
                .attr("type", "checkbox")
                .prop("checked", files)
                .on("change", ({ checked }) =>
                  ThreadPageMessage.ChangedEditFiles({ files: checked }),
                ),
              h.span.children("Bring the files back to that point too"),
            ),
      ),
      h.button
        .class("button button-small")
        .attr("type", "button")
        .on("click", ThreadPageMessage.CancelledEdit())
        .children("Cancel"),
      h.button
        .class("button button-small button-primary")
        .attr("type", "button")
        .disabled(text.trim() === "")
        .on("click", ThreadPageMessage.SubmittedEdit())
        .children("Send"),
    ),
  );

/** One export button: builds the file from the entries the page already shows. */
const exportButton = (
  h: H,
  label: string,
  title: string,
  entries: ReadonlyArray<Entry>,
  format: ExportDetail | "json",
) => {
  const exportedAt = Date.now();

  return h.button
    .class("button-quiet")
    .attr("type", "button")
    .on(
      "click",
      format === "json"
        ? ThreadPageMessage.ClickedExport({
            name: transcriptFileName(title, "json"),
            text: transcriptJson({ title, exportedAt, entries }),
            type: "application/json",
          })
        : ThreadPageMessage.ClickedExport({
            name: transcriptFileName(title, "md"),
            text: transcriptMarkdown({ title, exportedAt, entries, detail: format }),
            type: "text/markdown",
          }),
    )
    .children(icon(h, "download", 14), label);
};

/** The export of the thread, in the share dialog. */
const exportRow = (h: H, title: string, { entries, older, settled }: ThreadView) =>
  h.div
    .class("share-export")
    .attr("role", "group")
    .attr("aria-label", "Export")
    .children(
      // The file has all messages, so the older ones come first.
      ...(older || !settled
        ? [h.span.class("share-export-label").children("Export: loading all messages")]
        : [
            h.span.class("share-export-label").children("Export"),
            exportButton(h, "Markdown", title, entries, "messages"),
            exportButton(h, "Markdown with tools", title, entries, "full"),
            exportButton(h, "JSON", title, entries, "json"),
          ]),
    );

/** Why the thread waits, as Markdown. What the agent's last message says is not said again. */
const waitingWords = (
  reason: string,
  report: ThreadSummary["report"],
  entries: ReadonlyArray<Entry>,
) => {
  const last = entries.findLast(
    (entry) => Entry.guards.Assistant(entry) && entry.text.trim() !== "",
  );

  const words = last !== undefined && Entry.guards.Assistant(last) ? last.text.trim() : null;

  if (words === null) return reason;

  if (reason.trim() === words) return "Answer the message above to go on.";

  return report?.missing === true && reason.trim().endsWith(words)
    ? "The agent ended its turn with no report. Check its message above to see if the work is done."
    : reason;
};

const waitingBanner = (
  h: H,
  summary: ThreadSummary,
  entries: ReadonlyArray<Entry>,
  inPlace: boolean,
  /** In a shared project the keys are the organization's: only an admin can renew one. */
  team: { readonly admin: boolean } | null,
) =>
  // The card in the chat asks already: a second copy over it says nothing new.
  summary.state !== "WaitingOnYou" ||
  summary.waitingReason === null ||
  (summary.ask ?? null) !== null
    ? null
    : h.div
        .class("banner")
        .attr("role", "status")
        .children(
          stateGlyph(h, "WaitingOnYou", summary.reauthUrl !== null),
          h.div
            .class("banner-text")
            .children(
              h.div.class("banner-title").children("Waiting on you"),
              prose(h, "waiting", waitingWords(summary.waitingReason, summary.report, entries)),
            ),
          summary.reauthUrl === null
            ? null
            : team !== null
              ? team.admin
                ? h.a
                    .class("button button-small")
                    .attr("href", AppRoute.Team.href())
                    .children("Organization keys")
                : h.span.class("muted").children("An admin can fix the key.")
              : inPlace
                ? h.button
                    .class("button button-small")
                    .on("click", ThreadPageMessage.ClickedSignIn())
                    .children("Sign in again")
                : h.a
                    .class("button button-small")
                    .attr("href", summary.reauthUrl)
                    .children("Sign in again"),
        );

const runsHref = (summary: ThreadSummary) =>
  AppRoute.ThreadRuns.href({ params: { projectId: summary.projectId, threadId: summary.id } });

const factRow = (h: H, key: string, value: string) =>
  h.div
    .key(key)
    .class("rail-fact")
    .children(h.span.class("rail-fact-key").children(key), h.span.children(value));

const prStatus: Record<ThreadSummary["state"], string> = {
  WaitingOnYou: "Open",
  ReadyForReview: "Open",
  Working: "Open",
  Landing: "Merging",
  Idle: "Open",
  Resolved: "Merged",
};

/** Where one change is. The state of its thread says it for an open one. */
const changeWord = (summary: ThreadSummary, change: ThreadChange) =>
  ({ merged: "Merged", closed: "Closed", open: prStatus[summary.state] })[change.state];

type ShownCheck = PullRequestCheck & Pick<Check, "preview">;

const checkGlyph: Record<PullRequestCheck["state"], IconName> = {
  success: "check",
  failure: "close",
  pending: "clock",
  neutral: "arrowRight",
};

/** How a check goes in words. The time beside it says how long it ran, or has run until now. */
const checkNote = (check: ShownCheck) => {
  if (isDeploying(check)) return "Deploying preview";

  if (isWaiting(check)) return WAITS_FOR_APPROVAL;

  if (check.state === "pending") return "Running";

  if (check.state === "failure") return "Failed";

  return check.state === "neutral" ? "Skipped" : "";
};

const checkTime = (h: H, check: ShownCheck) => {
  if (check.state === "pending")
    return isWaiting(check) || check.startedAt === undefined
      ? null
      : workingTime(h, check.startedAt);

  return check.seconds === null || check.state === "neutral"
    ? null
    : h.span.class("working-time").children(duration(check.seconds * 1000));
};

const checkRows = (h: H, checks: ReadonlyArray<ShownCheck>) =>
  checks.length === 0
    ? null
    : h.ul.class("pr-checks").children(
        checks.map((check, index) =>
          h.li
            // Two workflows can have a check of the same name.
            .key(`${check.name}-${index}`)
            .class("pr-check", `pr-check-${check.state}`)
            .children(
              check.state === "pending" && !isWaiting(check)
                ? spinner(h, 13)
                : icon(h, checkGlyph[check.state], 13, 2),
              h.span.class("pr-check-name").children(check.name),
              h.span.class("pr-check-note").children(checkNote(check), checkTime(h, check)),
            ),
        ),
      );

/**
 * The checks of a change in one line that opens. The list is open while one runs or after one
 * failed. Those that failed are always on show. Null: not read yet.
 */
const checkList = (h: H, key: string, checks: ReadonlyArray<ShownCheck> | null) => {
  if (checks === null)
    return h.div
      .key(key)
      .class("review-agent")
      .children(
        h.div
          .class("review-agent-head")
          .children(
            icon(h, "clock", 13, 2),
            h.span.class("fold-name").children("Checks"),
            h.span.class("spacer"),
            h.span.class("review-agent-state").children("Loading"),
          ),
      );

  if (checks.length === 0) return null;

  const { state, label } = checksResult(checks);
  const failed = checks.filter((check) => check.state === "failure");
  const others = checks.filter((check) => check.state !== "failure");
  const running = checks.some((check) => check.state === "pending" && !isWaiting(check));

  const line = [
    running && failed.length === 0
      ? spinner(h, 13)
      : icon(h, state === "failure" ? "failed" : checkGlyph[state], 13, 2),
    h.span.class("fold-name").children("Checks"),
    h.span.class("spacer"),
    h.span.class("review-agent-state").children(label),
  ];

  return h.div
    .key(key)
    .class("review-agent", state === "failure" && "review-agent-bad")
    .children(
      others.length === 0
        ? h.div.class("review-agent-head").children(line)
        : h.details
            .class("checks-all")
            .attr("open", running || failed.length > 0 ? "" : undefined)
            .children(
              h.summary
                .class("review-agent-head fold-line")
                .children(line, icon(h, "chevronRight", 12, 2)),
              checkRows(h, [...failed, ...others]),
            ),
      // The styles take this copy away while the whole list is open.
      checkRows(h, failed),
    );
};

/** Auto-fix switch: the thread fixes failing CI and answers review comments by itself. */
const autoFixRow = (h: H, summary: ThreadSummary) => {
  const on = autoFixes(summary);
  const stored = changesOf(summary).every((change) => change.url === null);

  return h.div.class("pr-autofix").children(
    h.div
      .class("pr-autofix-text")
      .children(
        h.span.class("pr-autofix-label").children("Auto-fix"),
        h.span.class("pr-autofix-hint").children(stored ? "Failing checks" : "CI and comments"),
      ),
    h.button
      .class("switch", on && "on")
      .attr("type", "button")
      .attr("role", "switch")
      .attr("aria-checked", on ? "true" : "false")
      .attr("aria-label", "Auto-fix")
      .attr(
        "title",
        stored
          ? "Your agent fixes the checks of this change when they fail"
          : "Fix failing CI and answer review comments on the pull requests",
      )
      .on("click", ThreadPageMessage.ToggledAutoFix({ threadId: summary.id, on: !on }))
      .children(h.span.class("switch-knob")),
  );
};

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** How the change stands against newer work on its base; null when there is nothing to say. */
const baseNote = (change: Pick<ThreadChange, "base" | "baseState">, press: PullFacts["press"]) => {
  if (change.baseState === "conflict") {
    const what = `Conflicts with newer work on ${change.base}.`;

    if (press === undefined) return what;

    return `${what} Your agent fixes them ${press === null ? "before the merge" : `when you press “${press}”`}.`;
  }

  return change.baseState === "behind"
    ? `${change.base} has newer work. The merge puts the two together.`
    : null;
};

/** The words of the owner's merge button, for all changes of a thread, and what it does. */
const mergeWords = (changes: ReadonlyArray<ThreadChange>) => {
  const open = changes.filter((change) => change.state === "open");

  return {
    label: open.length > 1 ? "Merge all" : "Merge",
    title: `Merge ${open.length > 1 ? `the changes to ${open.map((change) => change.repository).join(" and ")}` : "it"} when the checks pass. If they failed already, it merges at once.`,
  };
};

/**
 * `reviewing`: a review of one of its changes runs. Null while that is not known yet: a button that
 * merges at once must not show and then change.
 */
const mergeButton = (
  h: H,
  summary: ThreadSummary,
  reviewing: boolean | null,
  place: "rail" | "chip",
  /** Something holds the merge that a person can force. */
  held = false,
) =>
  reviewing === null
    ? null
    : MergeButton(h, {
        // The button is on the page more than once, and a key is used once.
        key: `merge-${summary.id}-${place}`,
        props: {
          projectId: summary.projectId,
          threadId: summary.id,
          state: summary.state,
          ...mergeWords(changesOf(summary)),
          reviewing,
          chip: place === "chip",
          force: held && forceProblem(summary) === null,
        },
      });

/** The name of a change at the top of its card. `alone`: the thread changed one repository. */
const changeName = (h: H, change: ThreadChange, alone: boolean) =>
  h.span
    .class("pr-card-name")
    // The branch itself is one of the facts of the thread.
    .attr("title", change.base === "" ? change.branch : `${change.branch} → ${change.base}`)
    .children(
      change.url === null
        ? `Change ${change.number === undefined ? "" : `#${change.number} `}to ${change.repository}`
        : alone
          ? `Pull request #${prNumber(change.url)}`
          : `${change.repository} #${prNumber(change.url)}`,
    );

/** Over a reviewer's chat: which reviewer and which of its runs is on show, and the way to the others. */
const runBar = (
  h: H,
  {
    past,
    reviews,
    run,
    runs,
    shown,
  }: {
    readonly runs: ReadonlyArray<ChatRun>;
    readonly run: ChatRun | null;
    readonly past: boolean;
    readonly reviews: ReadonlyArray<Review>;
    /** The reviewer on show. */
    readonly shown: string;
  },
) => {
  const reviewers = reviewersOf(reviews);
  const several = reviewers.length > 1 && reviewers.some(({ reviewerId }) => reviewerId === shown);

  return run === null && !several
    ? null
    : h.div
        .key("run-bar")
        .class("run-bar")
        .children(
          several
            ? Dropdown(h, {
                key: "reviewers",
                props: {
                  label: "Review agent to show",
                  options: reviewers.map((review) => ({
                    value: review.reviewerId,
                    label: reviewerName(review, reviews),
                  })),
                  value: shown,
                },
                onEmit: {
                  Picked: ({ value }) => ThreadPageMessage.PickedReviewer({ threadId: value }),
                },
              })
            : null,
          run === null
            ? null
            : runs.length < 2
              ? h.span.class("run-bar-name").children(runName(run))
              : Dropdown(h, {
                  key: "runs",
                  props: {
                    label: "Run to show",
                    options: runs
                      .toReversed()
                      .map((item) => ({ value: item.id, label: runName(item) })),
                    value: run.id,
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      ThreadPageMessage.PickedRun({
                        run: value === runs.at(-1)?.id ? null : value,
                      }),
                  },
                }),
          run === null
            ? null
            : h.span.class("run-bar-time").children(`${ago(run.at, Date.now())} ago`),
          past
            ? h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .on("click", ThreadPageMessage.PickedRun({ run: null }))
                .children("Go to the newest")
            : null,
        );
};

/** The changes that the Changes tab can show, the newest first: those now, then the earlier ones. */
const changesToRead = (summary: ThreadSummary | null) => {
  if (summary === null) return [];

  const now = changesOf(summary);
  const earlier = earlierOf(summary).toReversed();
  const all = [...now, ...earlier];
  const alone = all.every(({ repository }) => sameRepo(repository, all[0]?.repository ?? ""));

  const row = (change: ThreadChange, old: boolean) => ({
    value: changeKey(change),
    label: [
      change.url === null ? `Change ${changeKey(change)}` : `Pull request #${prNumber(change.url)}`,
      ...(alone ? [] : [change.repository]),
      changeWord(summary, change),
    ].join(" · "),
    repository: now.length < 2 && !old ? null : change.repository,
    change: old ? changeKey(change) : null,
  });

  return [
    ...now.map((change) => row(change, false)),
    // One with no number has no name to ask for it by.
    ...earlier.filter((change) => changeKey(change) !== "").map((change) => row(change, true)),
  ];
};

/** Which of `changesToRead` the Changes tab shows. */
const pickedChange = (
  summary: ThreadSummary | null,
  repository: string | null,
  change: string | null,
) => {
  if (change !== null || summary === null) return change ?? "";

  const changes = changesOf(summary);

  const now =
    repository === null
      ? mainChangeOf(changes)
      : changes.find((item) => sameRepo(item.repository, repository));

  return now === undefined ? "" : changeKey(now);
};

const changeStats = (h: H, change: ThreadChange) =>
  // A pull request from before these numbers were kept has none.
  change.commits === 0
    ? null
    : h.div
        .class("change-stats")
        .children(
          h.span.children(plural(change.commits, "commit")),
          h.span.children(plural(change.files, "file")),
          h.span.class("change-add").children(`+${change.insertions}`),
          h.span.class("change-del").children(`−${change.deletions}`),
        );

/** Who or what allowed the merge of a change, and how the default branch is after it. */
const mergedLine = (
  h: H,
  summary: ThreadSummary,
  change: ThreadChange,
  records: ReadonlyArray<MergeRecord>,
  now: number,
) => {
  const record = recordOf(records, summary, change);

  // An older merge, or one on the Git host, has no record in the project.
  if (record === undefined)
    return change.mergedBy === undefined
      ? null
      : h.div.class("change-base").children(change.mergedBy);

  const when = ago(record.at, now);

  return h.div
    .class("change-base")
    .children(`${recordLabel(record)} · ${when}${when === "now" ? "" : " ago"}`);
};

/** The last row of a change's card: the change on its Git host. */
const hostLink = (h: H, url: string) =>
  h.a
    .class("pr-card-link")
    .attr("href", url)
    .attr("target", "_blank")
    .attr("rel", "noreferrer")
    .children(`View on ${hostName(url)}`, icon(h, "external", 13, 2));

/** Where the card of a change is. */
interface CardPlace {
  /** The reviewer whose thread is on show; null: the thread that made the change is. */
  readonly reviewer: string | null;
}

/** What the page of the changes shows, besides the thread itself. */
interface PullFacts {
  /** Null: not read yet. */
  readonly checks: ReadonlyArray<ShownCheck> | null;
  readonly records: ReadonlyArray<MergeRecord>;
  readonly reviews: ReadonlyArray<Review>;
  /** Where the open changes stand, as the chip over the message box says it. */
  readonly standing: Standing;
  readonly reviewing: boolean | null;
  /** The name of the button that merges now. Null: there is none. Undefined: not known yet. */
  readonly press: string | null | undefined;
}

/** The name of a change with its number, its state, its branches and its size. */
const pullHead = (
  h: H,
  summary: ThreadSummary,
  change: ThreadChange,
  alone: boolean,
  at: CardPlace,
) => {
  const number = change.url === null ? change.number : prNumber(change.url);
  const word = changeWord(summary, change);

  const title = alone
    ? at.reviewer === null
      ? summary.title
      : threadLink(h, summary).children(summary.title)
    : change.repository;

  return h.header.class("pull-head").children(
    h.div.class("pull-title-line").children(
      h.h2
        .class("pull-title", !alone && "pull-title-part")
        .children(
          title,
          number === undefined || number === ""
            ? null
            : h.span.class("pull-number").children(` #${number}`),
        ),
      change.url === null
        ? null
        : h.a
            .class("button button-small")
            .attr("href", change.url)
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children(`View on ${hostName(change.url)}`, icon(h, "external", 12, 2)),
    ),
    h.div
      .class("pull-facts")
      .children(
        h.span
          .class("pill", change.state === "open" && "pull-open")
          .children(icon(h, change.state === "merged" ? "merge" : "pullRequest", 13, 2), word),
        h.span
          .class("pull-branch")
          .children(change.base === "" ? change.branch : `${change.branch} → ${change.base}`),
        alone ? h.span.class("pull-repository").children(change.repository) : null,
        changeStats(h, change),
      ),
  );
};

const standingGlyph = ({ tone }: Standing): IconName => {
  if (tone === null) return "clock";

  return tone === "danger" ? "failed" : "check";
};

/** The top of the first card: where the changes stand, and the merge. */
const standingLine = (
  h: H,
  summary: ThreadSummary,
  { press, records, reviewing, standing: now }: PullFacts,
  at: number,
) => {
  const changes = changesOf(summary);
  const [change] = changes;
  const isOpen = hasOpenChange(summary);
  const merged = !isOpen && changes.some(({ state }) => state === "merged");

  const [glyph, text]: readonly [IconName, string] = isOpen
    ? [standingGlyph(now), now.text]
    : merged
      ? ["merge", "Merged"]
      : ["close", "Closed without a merge"];

  return h.div
    .class("pull-standing", isOpen && now.tone === "danger" && "pull-standing-bad")
    .children(
      icon(h, glyph, 17, 2),
      h.div.class("pull-standing-text").children(
        h.div.class("pull-standing-name").attr("role", "status").children(text),
        merged && changes.length === 1 && change !== undefined
          ? mergedLine(h, summary, change, records, at)
          : null,
        changes.map((item) => {
          const note = item.state === "open" ? baseNote(item, press) : null;

          return note === null
            ? null
            : h.div
                .key(item.repository)
                .class("change-base", item.baseState === "conflict" && "change-base-conflict")
                .children(changes.length === 1 ? note : `${item.repository}: ${note}`);
        }),
      ),
      isOpen
        ? h.div
            .class("pull-merge")
            .children(mergeButton(h, summary, reviewing, "rail", now.tone !== "ready"))
        : null,
    );
};

/** The rows of a card that say what holds or helps the merge of one change. */
const mergeRows = (
  h: H,
  summary: ThreadSummary,
  change: ThreadChange,
  checks: ReadonlyArray<ShownCheck> | null,
  at: CardPlace,
) => {
  const alone = changesOf(summary).length === 1;
  const open = change.state === "open";

  const own = checks?.filter(({ repository }) => alone || repository === change.repository) ?? null;

  return [
    checkList(h, `checks-${summary.id}`, own),
    ReviewFindings(h, {
      key: `findings-${summary.id}-${change.repository}`,
      props: {
        projectId: summary.projectId,
        threadId: summary.id,
        repository: alone ? null : change.repository,
        head: change.head ?? null,
        change: changeKey(change),
        open: open && change.head !== undefined && summary.state !== "Resolved",
        ...at,
      },
      onEmit: { PickedRun: ({ run }) => ThreadPageMessage.PickedRun({ run }) },
    }),
    open && summary.state !== "Resolved"
      ? ChangePreview(h, {
          key: `preview-${summary.id}-${change.repository}`,
          props: { threadId: summary.id, repository: change.repository },
        })
      : null,
    alone && open ? autoFixRow(h, summary) : null,
    change.url !== null || own === null || own.length === 0
      ? null
      : h.a
          .class("pr-card-link")
          .attr(
            "href",
            AppRoute.Checks.href({
              params: { projectId: summary.projectId, repository: change.repository },
            }),
          )
          .children("View the logs of the checks", icon(h, "chevronRight", 12, 2)),
  ];
};

const changeDetails = (
  h: H,
  summary: ThreadSummary,
  change: ThreadChange,
  alone: boolean,
  at: CardPlace,
) => {
  const repository = alone ? null : change.repository;

  return ChangeDetails(h, {
    key: `details-${summary.id}-${change.repository}`,
    props: {
      projectId: summary.projectId,
      threadId: summary.id,
      repository,
      head: change.head ?? null,
      open: change.state === "open" && change.head !== undefined && summary.state !== "Resolved",
      files: change.files,
      // The comments go to the thread that made the change, so its chat is beside them.
      diffHref: at.reviewer === null ? null : threadAddress(summary, { repository, change: null }),
    },
    onEmit: {
      Reviewed: () => ThreadPageMessage.OpenedReview({ repository }),
      OpenedPage: (page) => ThreadPageMessage.OpenedArtifact(page),
    },
  });
};

/**
 * The thread's changes, as a Git host shows a pull request: its name, where it stands with the
 * merge, then what it is. Several changes share one merge at the top, and each has its own part.
 */
const changeParts = (
  h: H,
  summary: ThreadSummary,
  facts: PullFacts,
  at: CardPlace,
  now: number,
) => {
  const changes = changesOf(summary);
  const [only] = changes;

  if (only !== undefined && changes.length === 1)
    return [
      pullHead(h, summary, only, true, at),
      h.section
        .key("merge")
        .class("pr-card pull-card")
        .children(
          standingLine(h, summary, facts, now),
          mergeRows(h, summary, only, facts.checks, at),
        ),
      changeDetails(h, summary, only, true, at),
    ];

  return changes.length === 0
    ? []
    : [
        h.h2
          .key("title")
          .class("pull-title")
          .children(
            at.reviewer === null ? summary.title : threadLink(h, summary).children(summary.title),
          ),
        h.section
          .key("merge")
          .class("pr-card pull-card")
          .children(
            standingLine(h, summary, facts, now),
            hasOpenChange(summary) ? autoFixRow(h, summary) : null,
          ),
        ...changes.map((change) =>
          h.section
            .key(change.repository)
            .class("pull-part")
            .children(
              pullHead(h, summary, change, false, at),
              h.div
                .class("pr-card pull-card pull-card-rows")
                .children(
                  mergedLine(h, summary, change, facts.records, now),
                  mergeRows(h, summary, change, facts.checks, at),
                ),
              changeDetails(h, summary, change, false, at),
            ),
        ),
      ];
};

/** A change that newer work of the thread replaced: how it ended, and the runs that checked it. */
const earlierCard = (
  h: H,
  summary: ThreadSummary,
  change: ThreadChange,
  records: ReadonlyArray<MergeRecord>,
  reviews: ReadonlyArray<Review>,
  at: CardPlace,
  now: number,
) => {
  const alone = changesOf(summary).length < 2;
  const key = changeKey(change);

  const checked = reviews.flatMap((review) => {
    const runs = sameRepo(review.repository, change.repository)
      ? runsAbout(review, key, false, now)
      : [];

    return runs.length === 0 ? [] : [{ review, runs }];
  });

  return h.section
    .key(`${change.repository} ${changeKey(change)} ${change.head ?? ""}`)
    .class("pr-card")
    .children(
      h.div
        .class("pr-card-head")
        .children(
          icon(h, "pullRequest", 14, 2),
          changeName(h, change, alone),
          h.span.class("spacer"),
          h.span.children(changeWord(summary, change)),
        ),
      changeStats(h, change),
      mergedLine(h, summary, change, records, now),
      key === ""
        ? null
        : h.div.class("pr-card-actions").children(
            (at.reviewer === null
              ? h.button
                  .attr("type", "button")
                  .on(
                    "click",
                    ThreadPageMessage.OpenedReview({ repository: change.repository, change: key }),
                  )
              : threadLink(h, summary, {
                  repository: change.repository,
                  change: key,
                })
            )
              .class("button")
              .attr("title", "Read the diff of this one")
              .children("View changes"),
          ),
      checked.map(({ review, runs }) =>
        h.div
          .key(review.id)
          .class("review-agent")
          .children(
            h.div
              .class("review-agent-head")
              .children(h.span.class("fold-name").children(review.agentName)),
            runRows(h, runs, now, {
              href: AppRoute.Thread.href({
                params: { projectId: summary.projectId, threadId: review.reviewerId },
              }),
              here: review.reviewerId === at.reviewer,
              opens: (run) => ThreadPageMessage.PickedRun({ run }),
            }),
          ),
      ),
      change.url === null ? null : hostLink(h, change.url),
    );
};

/** The tab with all changes of a thread: those that it works on, then the earlier ones. */
const pullsPage = (h: H, summary: ThreadSummary, facts: PullFacts, at: CardPlace, now: number) => {
  const { records, reviews } = facts;
  const earlier = earlierOf(summary).toReversed();

  return h.div
    .key("pulls")
    .class("thread-main thread-pulls")
    .children(
      h.div.class("pulls-column").children(
        changeParts(h, summary, facts, at, now),
        earlier.length === 0
          ? null
          : h.h2
              .key("earlier")
              .class("pulls-label")
              .children(`Earlier ${pullsName(earlier).toLowerCase()}`),
        earlier.map((change) => earlierCard(h, summary, change, records, reviews, at, now)),
      ),
    );
};

/** The tab with the attempts at the thread's task. */
const attemptsPage = (h: H, { id, projectId }: ThreadSummary) =>
  AttemptsPanel(h, { key: `attempts-${id}`, props: { projectId, threadId: id } });

/** One file of a patch: its path and the hunks, without git's header lines. */
const patchFiles = (patch: string) =>
  patch
    .split(/^diff --git /m)
    .filter((part) => part.trim() !== "")
    .map((part) => {
      const lines = part.split("\n");
      const path = / b\/(.+)$/.exec(lines[0] ?? "")?.[1] ?? lines[0] ?? "";
      const start = lines.findIndex((line) => line.startsWith("@@"));

      const note = lines.some((line) => line.startsWith("new file"))
        ? "new"
        : lines.some((line) => line.startsWith("deleted file"))
          ? "deleted"
          : lines.some((line) => line.startsWith("Binary files"))
            ? "binary"
            : "";

      return { path, note, body: start === -1 ? "" : lines.slice(start).join("\n").trimEnd() };
    });

/** The diff of a change request, file by file. */
const changeSheet = (
  h: H,
  change: ChangeRequest,
  diff: { readonly patch: string; readonly truncated: boolean } | null,
) =>
  h.div.class("sheet-layer").children(
    h.button
      .class("sheet-scrim")
      .attr("aria-label", "Close")
      .on("click", ThreadPageMessage.ClosedChange()),
    h.div
      .class("auth-sheet change-sheet")
      .onMount(LayerFocus())
      .attr("role", "dialog")
      .attr("aria-modal", "true")
      .attr("aria-labelledby", "change-sheet-title")
      .children(
        h.span.class("sheet-grip").attr("aria-hidden", "true"),
        h.div.class("change-sheet-head").children(
          h.div.children(
            h.h2
              .class("auth-sheet-title")
              .attr("id", "change-sheet-title")
              .children(`Changes in ${change.repository}`),
            h.p
              .class("pr-card-branch")
              .children(
                `${change.branch} → ${change.base} · ${plural(change.files, "file")} · `,
                h.span.class("change-add").children(`+${change.insertions}`),
                " ",
                h.span.class("change-del").children(`−${change.deletions}`),
              ),
          ),
          h.button
            .class("icon-button")
            .attr("aria-label", "Close")
            .on("click", ThreadPageMessage.ClosedChange())
            .children(icon(h, "close", 16)),
        ),
        h.div.class("change-files").children(
          diff === null
            ? h.p.class("muted").children("Loading")
            : diff.patch.trim() === ""
              ? h.p.class("muted").children("No diff is saved for this change yet.")
              : patchFiles(diff.patch).map((file) =>
                  h.section
                    .key(file.path)
                    .class("change-file")
                    .children(
                      h.div
                        .class("change-file-head")
                        .children(
                          h.span.class("change-file-path").children(file.path),
                          file.note === "" ? null : h.span.class("repo-host").children(file.note),
                        ),
                      file.body === "" ? null : diffView(h, file.body, languageOfPath(file.path)),
                    ),
                ),
          diff !== null && diff.truncated
            ? h.p.class("muted").children("The diff is long: only its first part is shown here.")
            : null,
        ),
      ),
  );

const jumpToLatest = (h: H) =>
  h.button
    .key("jump-latest")
    .class("jump-latest")
    .attr("type", "button")
    .attr("aria-label", "Jump to the latest message")
    .attr("title", "Jump to the latest message")
    .onMount(JumpToLatest())
    .children(icon(h, "arrowDown", 17), h.span.class("jump-label").children("New messages"));

/**
 * The thread's change over the message box, with one status. It opens the tab with all the rest:
 * reviews, checks, the way out of the merge queue and the page on the Git host.
 */
const changeChip = (
  h: H,
  summary: ThreadSummary,
  checks: ReadonlyArray<CheckSummary>,
  reviews: ReadonlyArray<Review>,
  queue: ReadonlyArray<QueuedMerge>,
) => {
  const changes = changesOf(summary);
  const main = mainChangeOf(changes);

  if (main === undefined) return null;

  const open = hasOpenChange(summary);

  const status = open
    ? chipStatus(summary, checks, reviews, queue, Date.now())
    : { text: changeWord(summary, main), danger: false, note: null };

  const key = main.url === null ? changeKey(main) : `#${prNumber(main.url)}`;
  const several = changes.length > 1 ? `${changes.length} ${pullsName(changes).toLowerCase()}` : "";

  // A change from before Farstep gave numbers has its size for a name.
  const name =
    several !== "" || key !== ""
      ? [several === "" ? key : several]
      : [
          h.span.class("change-add").children(`+${main.insertions}`),
          " ",
          h.span.class("change-del").children(`−${main.deletions}`),
        ];

  return h.button
    .key("change-chip")
    .class("pr-chip", open && "pr-chip-open")
    .attr("type", "button")
    .attr("title", status?.note ?? `Show the ${pullsName(changes).toLowerCase()}`)
    .on("click", ThreadPageMessage.OpenedPulls())
    .children(
      icon(h, "pullRequest", 15, 2),
      h.span.children(...name),
      status === null
        ? null
        : h.span
            .class("pr-chip-status", status.danger && "pr-chip-failed")
            .attr("role", "status")
            .children(status.text),
    );
};

/**
 * The buttons that open and close a thread's own panel. The styles show the one that fits: only
 * they know if the panel has a place beside the chat.
 */
const detailsToggles = (h: H) =>
  [false, true].map((open) => {
    const label = open ? "Show details" : "Hide details";

    return h.button
      .key(open ? "details-show" : "details-hide")
      .class("icon-button", open ? "details-show" : "details-hide")
      .attr("type", "button")
      .attr("aria-label", label)
      .attr("title", label)
      .on("click", ThreadPageMessage.SetDetails({ open }))
      .children(icon(h, "panelRight", 17));
  });

/** Who started a thread: the thread whose agent did, or the name of an outside agent. */
type Starter = Omit<Origin, "text">;

/** Who started this thread; a thread has the title that it has now. */
const starterOf = (
  entries: ReadonlyArray<Entry>,
  threads: ReadonlyArray<ThreadSummary>,
): Starter => {
  const first = entries.find(Entry.guards.User);
  const origin = first === undefined ? null : originOf(first);

  if (origin === null) return { thread: null };

  const { thread } = origin;

  return { ...origin, thread: threads.find(({ id }) => id === thread?.id) ?? thread };
};

/** The panel with the facts of a thread, also beside the chat of a reviewer. */
const workerRail = (
  h: H,
  summary: ThreadSummary,
  project: Project | null,
  credentials: ReadonlyArray<Credential>,
  now: number,
  /** The project or the sign-ins are not here yet. */
  loading: boolean,
  /** As for `header`. */
  known: boolean,
  { outside, thread: starter }: Starter = { thread: null },
) => {
  const none = loading ? "Loading" : "Not chosen yet";
  const runsOn = summary.model ?? (project === null ? null : modelOf(project, summary.kind));
  const credential = credentials.find((item) => item.id === runsOn?.credentialId);

  return h.aside.class("rail rail-details").children(
    // Before there is a pull request, the pushed branch can be reviewed.
    changesOf(summary).length === 0 && onBranch(summary, project)
      ? h.button
          .class("button rail-review")
          .attr("type", "button")
          .attr("title", "Read the diff and comment on lines")
          .attr("data-review", "")
          .on("click", ThreadPageMessage.OpenedReview({ repository: null }))
          .children("Review changes")
      : null,
    h.section.class("rail-section").children(
      h.h2.class("rail-label").children("Thread"),
      starter === null
        ? factRow(
            h,
            "Started by",
            outside ?? project?.name ?? (loading ? "Loading" : "Project chat"),
          )
        : contextRow(
            h,
            AppRoute.Thread.href({
              params: { projectId: summary.projectId, threadId: starter.id },
            }),
            "Started by",
            starter.title,
          ),
      factRow(h, "Model", runsOn === null ? none : modelName(runsOn.model)),
      factRow(h, "Credential", credential === undefined ? none : providerName[credential.provider]),
      summary.kind !== "reviewer" && onBranch(summary, project)
        ? factRow(h, "Branch", summary.branch ?? "")
        : null,
      summary.folder === undefined
        ? factRow(
            h,
            "Container",
            !known
              ? "Loading"
              : summary.state === "Working"
                ? "Running"
                : takesMessages(summary.kind)
                  ? "Asleep, resumes on reply"
                  : "Asleep",
          )
        : factRow(h, "Folder", `${summary.folder.name} on ${summary.folder.mac}`),
      summary.kind === "reviewer"
        ? null
        : factRow(
            h,
            "Report",
            summary.report === null ? "Not sent yet" : `Sent ${ago(summary.updatedAt, now)} ago`,
          ),
    ),
    h.section
      .class("rail-section")
      .children(
        h.h2.class("rail-label").children("Spend"),
        factRow(h, "Cost", summary.spend === undefined ? "None yet" : money(summary.spend.costUsd)),
        summary.spend?.containerUsd === undefined
          ? null
          : factRow(h, "Container", money(summary.spend.containerUsd)),
        factRow(
          h,
          "Tokens",
          summary.spend === undefined
            ? "None yet"
            : `${tokenCount(summary.spend.inputTokens)} in, ${tokenCount(summary.spend.outputTokens)} out`,
        ),
        contextRow(h, runsHref(summary), "Runs", `${summary.spend?.runs ?? 0}, view history`),
      ),
  );
};

/** Drafts for a new project's first message. The person reads and sends them. */
const startersOf = (project: Project) => {
  const github = project.repositories.find(isOnGitHub);
  const [first] = project.repositories;

  const plan = {
    glyph: "overview" as const,
    label: "Make a plan",
    text: `Help me plan ${project.name}. Ask me what you need to know, then propose the first threads.`,
  };

  if (first === undefined)
    return [
      {
        glyph: "chat" as const,
        label: "Talk through an idea",
        text: "I have an idea that I want to think through with you: ",
      },
      plan,
    ];

  const tour = {
    glyph: "search" as const,
    label: "Look through the code",
    text: `Read through ${first.slug}. Tell me how it is organized, what looks unfinished, and what you would do first.`,
  };

  return github === undefined
    ? [tour, plan]
    : [
        tour,
        {
          glyph: "pullRequest" as const,
          label: "Pick up open work",
          text: `Look at the open issues and pull requests of ${github.slug}, and suggest which to pick up first.`,
        },
        plan,
      ];
};

/** The first screen of a project's chat: a greeting, and a few ways to begin. */
const projectStart = (h: H, project: Project, person: string) => {
  const name = firstName(person);

  const context = (glyph: "plus" | "pen", label: string) =>
    h.button
      .key(label)
      .class("button project-start-way")
      .attr("type", "button")
      .on("click", ThreadPageMessage.OpenedContext())
      .children(icon(h, glyph, 15), label);

  return h.div.class("project-start").children(
    h.p.children(
      `${name === "" ? "Hi" : `Hi ${name}`}, ${project.name} is ready. Say what to work on, or begin with one of these.`,
    ),
    h.div.class("project-start-ways").children(
      startersOf(project).map((way) =>
        h.button
          .key(way.label)
          .class("button project-start-way")
          .attr("type", "button")
          .on("click", ThreadPageMessage.PickedStarter({ text: way.text }))
          .children(icon(h, way.glyph, 15), way.label),
      ),
      project.repositories.length === 0 ? context("plus", "Add a repository") : null,
      project.instructions.trim() === "" ? context("pen", "Add instructions") : null,
    ),
  );
};

const contextRow = (h: H, href: string, key: string, value: string) =>
  h.a
    .key(key)
    .class("rail-fact rail-link")
    .attr("href", href)
    .children(h.span.class("rail-fact-key").children(key), h.span.children(value));

/**
 * The time for the side panels, in steps of ten seconds. A panel with the same props is not drawn
 * again, and with the exact time each frame of an answer drew all of its rows.
 */
const PANEL_STEP_MS = 10_000;

const panelTime = (now: number) => Math.floor(now / PANEL_STEP_MS) * PANEL_STEP_MS;

/** The project chat's Threads panel. */
const threadsRail = (h: H, projectId: string, picked: boolean, now: number) =>
  h.aside
    .class("rail rail-threads", picked && "rail-picked")
    .attr("aria-label", "Threads")
    .children(
      ThreadsPanel(h, {
        key: `threads-${projectId}`,
        props: { projectId, now: panelTime(now) },
        onEmit: {
          OpenedPage: ({ artifactId, version }) =>
            ThreadPageMessage.OpenedArtifact({ artifactId, version }),
          Deleted: ({ threadId }) => ThreadPageMessage.DeletedOther({ threadId }),
        },
      }),
    );

/** The project chat's Context panel, and the line around it while files are dragged (`styles.css`). */
const contextRail = (h: H, projectId: string, picked: boolean, now: number) => [
  h.aside
    .class("rail rail-context", picked && "rail-picked")
    .attr("aria-label", "Context")
    .children(
      ContextPanel(h, { key: `ctx-${projectId}`, props: { projectId, now: panelTime(now) } }),
    ),
  h.div
    .class("drop-hint ctx-drop-hint")
    .attr("aria-hidden", "true")
    .children(
      h.span.class("ctx-drop-text").children(icon(h, "plus", 16, 2), "Drop to add to the project"),
    ),
];

/** The project chat's Issues panel. */
const issuesRail = (h: H, projectId: string, picked: boolean, now: number) =>
  h.aside
    .class("rail rail-context", picked && "rail-picked")
    .attr("aria-label", "Issues")
    .children(
      IssuesPanel(h, {
        key: `issues-${projectId}`,
        props: { projectId, now: panelTime(now) },
        onEmit: { Opened: ({ threadId }) => ThreadPageMessage.OpenedThread({ threadId }) },
      }),
    );

/** The project chat's Workflows panel. */
const workflowsRail = (h: H, projectId: string, picked: boolean, now: number) =>
  h.aside
    .class("rail rail-context", picked && "rail-picked")
    .attr("aria-label", "Workflows")
    .children(
      WorkflowsPanel(h, {
        key: `workflows-${projectId}`,
        props: { projectId, now: panelTime(now) },
      }),
    );

/** A page an agent made, in the side panel. */
const pageRail = (h: H, projectId: string, tab: ProjectTab, picked: boolean) =>
  h.aside
    .key(`page-${tab.artifactId}`)
    .class("rail rail-page", picked && "rail-picked")
    .attr("aria-label", tab.name)
    .children(
      ArtifactPanel(h, {
        key: `tab-${tab.artifactId}`,
        props: {
          projectId,
          artifactId: tab.artifactId,
          version: null,
          standalone: false,
          tab: true,
        },
      }),
    );

/** A screen of an extension, in the side panel. */
const screenRail = (h: H, projectId: string, screen: ProjectScreen, picked: boolean) =>
  h.aside
    .key(`screen-${screen.id}`)
    .class("rail rail-page", picked && "rail-picked")
    .attr("aria-label", screen.tab?.name ?? screen.name)
    .children(
      ScreenPanel(h, { key: `tab-${screen.id}`, props: { projectId, screen, file: null } }),
    );

/** The tab on show. A page or a screen whose tab is gone gives its place to Threads. */
const tabOnShow = (tab: RailTab | null, added: ReadonlyArray<AddedTab>): RailTab | null =>
  tab === null ||
  OwnTab.literals.some((own) => own === tab) ||
  added.some(({ item }) => item === tab)
    ? tab
    : "threads";

/** A tab after the panel's own ones. */
interface AddedTab {
  readonly item: RailTab;
  readonly name: string;
  readonly glyph: IconName;
}

/** The workflows, if there are any, the pages of agents that have a tab, then the screens of extensions. */
const addedTabs = (project: Project | null, workflows: WorkflowList): ReadonlyArray<AddedTab> => [
  ...(workflows.runs.length + workflows.saved.length === 0
    ? []
    : [{ item: "workflows" as const, name: "Workflows", glyph: "numberList" as const }]),
  ...(project?.tabs ?? []).map((page) => ({
    item: `page:${page.artifactId}` as const,
    name: page.name,
    glyph: page.icon,
  })),
  ...(project?.screens ?? []).flatMap(({ id, tab }) =>
    tab === undefined ? [] : [{ item: `screen:${id}` as const, name: tab.name, glyph: tab.icon }],
  ),
];

const pageOf = (tab: RailTab | null, pages: ReadonlyArray<ProjectTab>) =>
  pages.find((page) => `page:${page.artifactId}` === tab);

const railTabName: Record<OwnTab, string> = {
  threads: "Threads",
  issues: "Issues",
  context: "Context",
};

const railTabIcon = { threads: "threads", issues: "report", context: "book" } as const;

/**
 * Opens and closes the side panel. It stays in one place, at the right end of the bar.
 * `count` is what the threads have for the person: things to do, and answers to read.
 */
const panelToggle = (h: H, open: boolean, count: number) =>
  h.button
    .class("icon-button panel-toggle", !open && "panel-toggle-open")
    .attr("type", "button")
    .attr("aria-label", open ? "Close the side panel" : "Open the side panel")
    .attr("title", open ? "Close the side panel" : "Open the side panel")
    .on("click", ThreadPageMessage.ToggledPanel())
    .children(
      icon(h, "panelRight", 17),
      open || count === 0
        ? null
        : h.span.class("panel-toggle-dot").attr("aria-label", `${count} need you or are unread`),
    );

/**
 * The bar of the side panel, over the panel and apart from the chat's own bar.
 * With the panel closed, only the button that opens it. It stays when a thread takes the panel's place.
 */
const panelHead = (
  h: H,
  {
    full,
    pages,
    picked,
    tab,
    count,
  }: {
    readonly tab: RailTab | null;
    readonly pages: ReadonlyArray<AddedTab>;
    readonly picked: boolean;
    readonly full: boolean;
    readonly count: number;
  },
) => {
  const name = full ? "Show the chat again" : "Full screen";

  return [
    tab === null
      ? null
      : h.div.class("panel-head", picked && "rail-picked").children(
          railTabs(h, tab, pages, count),
          h.span.class("spacer"),
          h.button
            .class("icon-button panel-full-toggle")
            .attr("type", "button")
            .on("click", ThreadPageMessage.ToggledPanelFull())
            .attr("aria-label", name)
            .attr("title", name)
            .children(icon(h, full ? "shrink" : "expand", 16)),
          panelToggle(h, true, count),
        ),
    // Shown by the styles while the panel is not on show.
    panelToggle(h, false, count),
  ];
};

/** Moves the row of tabs only as far as the tab on show needs. */
const showRailTab = (row: HTMLElement) => {
  const tab = row.querySelector<HTMLElement>(".rail-tab-on");

  if (tab === null) return;

  const start = tab.offsetLeft - row.offsetLeft;

  row.scrollLeft = Math.min(
    start,
    Math.max(row.scrollLeft, start + tab.offsetWidth - row.clientWidth),
  );
};

/** With many added tabs the row is longer than the panel: the tab on show stays in view. */
const RailTabInView = Mount.make("RailTabInView", {}, (row: HTMLElement) =>
  Effect.callback<never>(() => {
    const size = new ResizeObserver(() => showRailTab(row));
    const picked = new MutationObserver(() => showRailTab(row));

    size.observe(row);
    picked.observe(row, { attributeFilter: ["aria-selected"], childList: true, subtree: true });

    return Effect.sync(() => {
      size.disconnect();
      picked.disconnect();
    });
  }),
);

/** Threads, Issues and Context, then the added tabs: what the side panel can show. */
const railTabs = (h: H, tab: RailTab, pages: ReadonlyArray<AddedTab>, count: number) =>
  h.div
    .class(
      "rail-tabs",
      pages.length > 0 && "rail-tabs-more",
      pages.length > 1 && "rail-tabs-many",
      pages.length > 3 && "rail-tabs-most",
    )
    .onMount(RailTabInView())
    .attr("role", "tablist")
    .attr("aria-label", "Side panel")
    .children(
      [
        ...OwnTab.literals.map((item) => ({
          item,
          name: railTabName[item],
          glyph: railTabIcon[item],
        })),
        ...pages,
      ].map(({ item, name, glyph }) =>
        h.button
          .key(item)
          .class("rail-tab", tab === item && "rail-tab-on")
          .attr("aria-label", name)
          .attr("title", name)
          .attr("role", "tab")
          .attr("aria-selected", tab === item ? "true" : "false")
          .on("click", ThreadPageMessage.PickedRailTab({ tab: item }))
          .children(
            icon(h, glyph, 15),
            h.span.class("rail-tab-name").children(name),
            item === "threads" && count > 0
              ? h.span
                  .class("rail-tab-count")
                  .attr("aria-label", `${count} need you or are unread`)
                  .children(String(count))
              : null,
          ),
      ),
    );

/* ---------- Composer ---------- */

const approvalCard = (
  h: H,
  projectId: string,
  threadId: string,
  entry: Extract<Entry, { _tag: "Approval" }>,
  done: ApprovalDone | null,
) =>
  ApprovalCard(h, {
    key: `appr-${entry.approvalId}`,
    props: {
      threadId,
      approvalId: entry.approvalId,
      tool: entry.tool,
      input: entry.input,
      reason: entry.reason ?? null,
      card: entry.card ?? null,
      threadHrefs: threadsOf(entry.card ?? {}).map(({ id }) =>
        AppRoute.Thread.href({ params: { projectId, threadId: id } }),
      ),
      projectHref: entry.card?.project === undefined ? null : projectHref(entry.card.project),
      done: done === null ? null : endOf(done),
      over: done?.over ?? null,
      said: done?.said ?? null,
    },
  });

/** The question of a thread in the project chat, with the answers when all of it is here. */
const threadAsk = (
  h: H,
  projectId: string,
  asking: ReturnType<typeof askingThreads>[number],
): TranscriptContent => {
  const { ask, id, title } = asking;
  const href = AppRoute.Thread.href({ params: { projectId, threadId: id } });

  if (ask.whole && ask.kind === "question")
    return McpInputCard(h, {
      key: `away-${ask.id}`,
      props: {
        threadId: id,
        inputId: ask.id,
        server: "Farstep",
        tool: "ask_owner",
        requests: [
          {
            key: "answer",
            mode: "form",
            message: ask.text,
            url: null,
            schema: null,
            choices: ask.choices ?? ask.options.map((label) => ({ label, says: "" })),
          },
        ],
        done: null,
        said: null,
        from: { title, href },
      },
    });

  // An older server writes no card, and then only the thread shows what runs.
  if (ask.whole && ask.kind === "approval" && ask.card?.covered === true)
    return ApprovalCard(h, {
      key: `away-${ask.id}`,
      props: {
        threadId: id,
        approvalId: ask.id,
        tool: "",
        input: "",
        reason: ask.reason,
        card: { ...ask.card, threads: [{ id, title }] },
        threadHrefs: [href],
        projectHref: ask.card.project === undefined ? null : projectHref(ask.card.project),
        done: null,
        over: null,
        said: null,
        away: true,
      },
    });

  return askElsewhere(h, asking, href);
};

/** What threads ask, at the end of the project chat. */
const threadAsks = (
  h: H,
  projectId: string,
  threads: ReadonlyArray<ThreadSummary>,
  beside: string | null,
) => {
  const all = askingThreads(threads, beside);
  const more = all.length - THREAD_ASKS;

  return [
    ...(more > 0
      ? [
          h.a
            .key("more-asks")
            .class("more-asks")
            .attr("href", AppRoute.Inbox.href())
            .children(
              more === 1
                ? "1 more thread asks you something. See it in the inbox"
                : `${more} more threads ask you something. See them in the inbox`,
            ),
        ]
      : []),
    ...all.slice(-THREAD_ASKS).map((asking) =>
      h.div
        .key(`away-${asking.ask.id}`)
        .class("msg")
        .children(threadAsk(h, projectId, asking)),
    ),
  ];
};

const modelPicker = (
  h: H,
  summary: ThreadSummary,
  project: Project | null,
  credentials: ReadonlyArray<Credential>,
  modelSettings: ModelSettings,
  /** The levels of each model, and the one that is asked for; undefined until both are known. */
  thinking:
    | { readonly known: ReadonlyArray<ModelEfforts>; readonly wanted: Effort | null }
    | undefined,
) => {
  const effective = summary.model ?? (project === null ? null : modelOf(project, summary.kind));

  const { options, current } = modelOptions(modelSettings, credentials, effective);

  const levels =
    thinking === undefined ? undefined : levelsFor(thinking.known, credentials, effective);

  const level =
    thinking === undefined || effective === null ? null : levelOf(levels, thinking.wanted);

  // Known from the first message on: the server picks the sign-in for the project's model.
  const runsOn = credentials.find((item) => item.id === summary.model?.credentialId);

  return ModelMenu(h, {
    key: `model-${summary.id}`,
    props: {
      options,
      current,
      note:
        runsOn === undefined
          ? "Change the list in Settings > Models."
          : `Runs on ${providerName[runsOn.provider]}. Change the list in Settings > Models.`,
      ariaLabel: "Model for this thread",
      effort: level === null ? null : { current: level, levels: levels?.efforts ?? COMMON_EFFORTS },
    },
    onEmit: {
      Picked: ({ value }) => ThreadPageMessage.PickedModel({ value }),
      PickedEffort: ({ effort: picked }) => ThreadPageMessage.PickedEffort({ effort: picked }),
    },
  });
};

/* ---------- Composer menus ---------- */

const failed = (reason: string) => () => ThreadPageMessage.FailedSend({ reason });

const done = () => ThreadPageMessage.FinishedAction();

const fetchPrompt = (
  threadId: string,
  server: string,
  name: string,
  args: Readonly<Record<string, string>>,
) =>
  GetMcpPrompt.make({
    threadId: ThreadId.make(threadId),
    server,
    name,
    arguments: { ...args },
  }).pipe(
    Command.match({
      onSuccess: (value) => ThreadPageMessage.GotPrompt({ text: value.text }),
      onFailure: () =>
        ThreadPageMessage.FailedPrompt({ reason: `Could not get the ${name} prompt.` }),
    }),
  );

const PromptForm = Schema.Struct({
  server: Schema.String,
  name: Schema.String,
  arguments: Schema.Array(PromptArgument),
  values: Schema.Record(Schema.String, Schema.String),
  suggest: Schema.NullOr(
    Schema.Struct({ name: Schema.String, values: Schema.Array(Schema.String) }),
  ),
  busy: Schema.Boolean,
});

type PromptForm = typeof PromptForm.Type;

/** An MCP prompt's arguments, with the server's completions under the field being typed. */
const promptForm = (h: H, form: PromptForm) =>
  h.div.class("prompt-form").children(
    h.div.class("prompt-form-head").children(
      h.span.class("slash-label").children(`/${promptCommand(form.server, form.name)}`),
      h.span.class("spacer"),
      h.button
        .class("icon-button")
        .attr("type", "button")
        .attr("aria-label", "Cancel")
        .on("click", ThreadPageMessage.CancelledPrompt())
        .children(icon(h, "close", 14, 2)),
    ),
    ...form.arguments.map((arg) =>
      h.label
        .key(arg.name)
        .class("prompt-arg")
        .children(
          h.span.class("field-label").children(`${arg.name}${arg.required ? "" : " (optional)"}`),
          h.input
            .attr("type", "text")
            .attr("placeholder", arg.description ?? "")
            .value(form.values[arg.name] ?? "")
            .on("input", ({ value }) =>
              ThreadPageMessage.ChangedPromptArg({ name: arg.name, value }),
            )
            .on(
              "keydown",
              ({ key }) => (key === "Enter" ? ThreadPageMessage.SubmittedPrompt() : undefined),
              { preventDefault: true },
            ),
          form.suggest !== null && form.suggest.name === arg.name && form.suggest.values.length > 0
            ? h.div.class("prompt-suggestions").children(
                form.suggest.values.slice(0, 8).map((value) =>
                  h.button
                    .key(value)
                    .class("chip")
                    .attr("type", "button")
                    .on("click", ThreadPageMessage.ChangedPromptArg({ name: arg.name, value }))
                    .children(value),
                ),
              )
            : null,
        ),
    ),
    h.div.class("button-row end").children(
      h.button
        .class("button button-primary")
        .attr("type", "button")
        .disabled(form.busy)
        .on("click", ThreadPageMessage.SubmittedPrompt())
        .children(form.busy ? "Getting prompt" : "Put in composer"),
    ),
  );

/* ---------- Page ---------- */

/** Above the first row on the page, while there are older ones. Each step has its own. */
const olderMark = (h: H, first: number, { from, older }: ThreadView) =>
  first === 0 && !older
    ? []
    : [
        h.div
          .key(`older-${first}-${from ?? ""}`)
          .class("transcript-older")
          .attr("aria-hidden", "true")
          .onMount(
            NearOldest().pipe(
              Mount.map((all) => ThreadPageMessage.NearedOldest({ all, last: first === 0 })),
            ),
          )
          .children(first === 0 ? "Loading older messages" : null),
      ];

/** The entries that rows are made of: those that are here, and questions above them that wait. */
const rowEntries = (view: ThreadView) => {
  const { from } = view;

  return from === null
    ? view.entries
    : knownEntries(view).filter(
        (entry) =>
          Number(entry.id) >= Number(from) ||
          Entry.guards.Approval(entry) ||
          Entry.guards.McpInput(entry),
      );
};

/** The place in `ids` of the first one that was not read, or the end. */
const placeIn = (ids: ReadonlyArray<string>, readTo: string | null) => {
  const at = readTo === null ? -1 : ids.findIndex((id) => Number(id) > Number(readTo));

  return at === -1 ? ids.length : at;
};

/** A worker's transcript, or a standalone chat's: replies, folded steps, reports and notes. */
const transcript = (
  h: H,
  projectId: string,
  currentThreadId: string,
  view: ThreadView,
  threads: ReadonlyArray<ThreadSummary>,
  credentials: ReadonlyArray<Credential>,
  open: { readonly artifactId: string; readonly version: number } | null,
  ui: TurnUi,
): ReadonlyArray<TranscriptContent> => {
  const now = Date.now();
  const results = new Map<string, ToolResult>();

  for (const entry of view.entries)
    if (Entry.guards.ToolResult(entry)) results.set(entry.callId, entry);

  // Its call answered at once, but the work goes on.
  for (const { callId } of view.summary?.background ?? [])
    if (callId !== undefined) results.delete(callId);

  const blocks = blocksOf(rowEntries(view));

  const facts: StepFacts = {
    results,
    inside: apart(view.entries.filter(Entry.guards.ToolCall)).inside,
    level: ui.detail,
  };

  const working = view.summary?.state === "Working";

  // The newest reply keeps its tools in view, once the agent is done.
  const lastReply = working ? undefined : blocks.findLast((block) => block.kind === "agent");

  const again = isOwn(answered(knownEntries(view))?.author, ui.me);

  const titleOf = (threadId: string) => threads.find((thread) => thread.id === threadId)?.title;

  // The line under the transcript says that the agent thinks: a block with no step yet adds nothing.
  const rest = blocks.filter((block) => !waitsHere(block));

  const shown = rest.filter(
    (block, index) =>
      !working ||
      ui.detail !== "normal" ||
      index < rest.length - 1 ||
      block.kind !== "steps" ||
      block.calls.length > 0,
  );

  const first = firstRow(shown.length, ui.older, placeIn(shown.map(blockKey), ui.readTo));

  // Until all of the thread is here, a question that has an answer looks open.
  const asking = view.settled ? blocks.filter(waitsHere) : [];

  const rows = [...shown.slice(first), ...asking].map((block, at) => {
    const index = first + at;
    const next = shown[index + 1];

    // Text between two steps of one turn: its tools float, so they take no room in the turn.
    const middle =
      block.kind === "agent" &&
      block !== lastReply &&
      (next === undefined
        ? working
        : next.kind !== "user" && next.kind !== "said" && !isAnswered(next));

    // Before reviewers were read only, a person could write to one: that is a message like any other.
    const brief =
      block.kind === "user" &&
      view.summary?.kind === "reviewer" &&
      block.entry.relayed !== undefined;

    const origin = block.kind === "user" && !brief ? originOf(block.entry) : null;

    const body: TranscriptContent = (() => {
      switch (block.kind) {
        case "user":
          if (ui.editing?.entryId === block.entry.id)
            return h.div
              .class("msg-user-body")
              .children(
                messageAttachments(h, projectId, block.entry.attachments),
                editBox(h, ui.editing.text, ui.editing.files),
              );

          if (brief) return briefCard(h, block.entry.id, block.entry.text);

          if (origin !== null) return originCard(h, block.entry.id, projectId, origin, titleOf);

          return h.div
            .class("msg-user-body")
            .children(
              authorLine(h, block.entry.author, ui.me),
              answeredLine(h, block.entry.replyTo),
              messageAttachments(h, projectId, block.entry.attachments),
              said(h, block.entry.id, block.entry, openCommented),
              forwardedLine(h, block.entry.id, block.entry.forwarded),
              block.entry.unanswered === true && index === shown.length - 1
                ? unansweredLine(h)
                : null,
            );
        case "agent":
          if (view.live?.entryId === block.entry.id)
            return liveProse(h, block.entry.id, block.entry.text);

          return block.entry.attachments === undefined
            ? prose(h, block.entry.id, block.entry.text)
            : h.div
                .class("msg-shared")
                .children(
                  block.entry.text === "" ? null : prose(h, block.entry.id, block.entry.text),
                  messageAttachments(h, projectId, block.entry.attachments),
                );
        case "steps":
          return h.lazy(storedSteps, block.id, facts.level, ...partsOf(block, facts));
        case "started":
          return h.div.class("worker-cards").children(
            block.routes.map((route) => {
              const started = threads.find((thread) => thread.id === route.threadId);

              return workerCard(h, projectId, route, started, ui.statusOf(started), credentials);
            }),
          );
        case "followed":
          return h.div.class("routed").children(
            icon(h, "arrowRight", 14, 2),
            h.span.children("Sent to"),
            h.a
              .class("routed-link")
              .attr(
                "href",
                AppRoute.Thread.href({ params: { projectId, threadId: block.entry.threadId } }),
              )
              .children(titleOf(block.entry.threadId) ?? block.entry.title),
            h.span.children("as a follow-up"),
          );
        case "report":
          return reportCard(
            h,
            projectId,
            block.entry,
            titleOf(block.entry.threadId) ?? "a worker",
            now,
          );
        case "notice":
          return noticeLine(
            h,
            block.entry,
            block.times,
            block === shown.at(-1) && !working && view.summary?.state !== "Resolved",
            ui.others,
          );
        case "said":
          return bubble(h, block.id, block.text);
        case "approval":
          return approvalCard(h, projectId, currentThreadId, block.entry, block.done);
        case "input":
          return McpInputCard(h, {
            key: `in-${block.entry.inputId}`,
            props: {
              threadId: currentThreadId,
              inputId: block.entry.inputId,
              server: block.entry.server,
              tool: block.entry.tool,
              requests: block.entry.requests,
              done: block.done?.action ?? null,
              said: block.done?.said ?? null,
            },
          });
        case "app":
          return McpAppFrame(h, {
            key: `app-${block.entry.appId}`,
            props: {
              threadId: currentThreadId,
              appId: block.entry.appId,
              server: block.entry.server,
              tool: block.entry.tool,
            },
          });
        case "artifact":
          return artifactCard(h, block.entry, open, ui.project, false);
        case "card":
          return LiveCard(h, {
            key: `card-${block.entry.id}`,
            props: { card: block.card, at: block.entry.at, input: block.input },
          });
        case "message": {
          const incoming = block.entry.direction === "in";

          return h.div.class("thread-message", incoming ? "incoming" : "outgoing").children(
            h.div.class("thread-message-head").children(
              icon(h, incoming ? "back" : "arrowRight", 14, 2),
              h.span.children(incoming ? "From" : "To"),
              block.entry.project === undefined
                ? h.a
                    .class("routed-link")
                    .attr(
                      "href",
                      AppRoute.Thread.href({
                        params: { projectId, threadId: block.entry.threadId },
                      }),
                    )
                    .children(titleOf(block.entry.threadId) ?? block.entry.title)
                : projectLink(h, block.entry.project, projectHref(block.entry.project)),
            ),
            prose(h, block.entry.id, block.entry.text),
          );
        }
      }
    })();

    return h.div
      .key(blockKey(block))
      .attr("data-entry", index < shown.length ? blockKey(block) : undefined)
      .class(
        "block",
        `block-${block.kind}`,
        block.kind === "said" && "block-user",
        (brief || origin !== null) && "block-brief",
        middle && "block-middle",
        ui.menu === `react:${blockKey(block)}` && "block-menu-open",
      )
      .children(
        body,
        block.kind === "user" || block.kind === "agent"
          ? reactionChips(h, block.entry.id, block.entry.reactions, ui.me)
          : null,
        view.live?.entryId === blockKey(block) || ui.editing?.entryId === blockKey(block)
          ? null
          : turnTools(h, block, ui, block === lastReply, again),
      );
  });

  return [...olderMark(h, first, view), ...rows];
};

/* ---------- Project chat: messages and the threads that hang under them ---------- */

/** The mark after a thread row, by its group in the Threads tab: moving dots while it works. */
const threadMark = (h: H, status: ThreadStatus | null) => {
  switch (status?.group) {
    case "working":
      return h.span
        .class("thread-dots")
        .attr("role", "img")
        .attr("aria-label", status.text)
        .children(h.span, h.span, h.span, h.span);
    case "resolved":
      return h.span
        .class("thread-done")
        .attr("title", status.text)
        .children(icon(h, "ready", 14, 1.8));
    case "waiting":
      return h.span.class("thread-waiting").attr("role", "img").attr("aria-label", status.text);
    default:
      return null;
  }
};

const threadRow = (
  h: H,
  projectId: string,
  link: ThreadLink,
  thread: ThreadSummary | undefined,
  status: ThreadStatus | null,
) =>
  h.a
    .key(link.id)
    .class("thread-row", status?.group === "working" && "thread-row-live")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId: link.threadId } }))
    .children(
      h.span.class("thread-curve").attr("aria-hidden", "true"),
      icon(h, "thread", 15, 1.7),
      h.span.class("thread-row-title").children(thread?.title ?? link.title),
      threadMark(h, status),
    );

/** The small header over a thread's reply in the project chat: a curve, the mark and its title. */
const threadHeader = (h: H, projectId: string, threadId: string, title: string) =>
  h.a
    .class("from-thread-head")
    .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
    .children(
      h.span.class("thread-curve thread-curve-up").attr("aria-hidden", "true"),
      icon(h, "thread", 14, 1.7),
      h.span.children(title),
    );

const projectHref = (project: ProjectRef) =>
  AppRoute.Project.href({ params: { projectId: project.id } });

/** What this project's agent sent to another one. A press on the head hides the words. */
const sentToProject = (h: H, id: string, project: ProjectRef, text: string) =>
  h.details
    .class("to-project")
    .attr("open", "")
    .children(
      h.summary
        .class("project-line")
        .children(
          h.span.children("Sent to"),
          projectLink(h, project, projectHref(project)),
          icon(h, "chevronDown", 13, 2),
        ),
      h.div.class("to-project-text").children(writtenWords(h, id, text)),
    );

/** Copy text; the mark on what was copied goes after a moment. */
const copied = (id: string, text: string) =>
  CopyForAMoment.make({ text }).pipe(Command.map(() => ThreadPageMessage.CopiedPassed({ id })));

const DownloadText = Command.make(
  "farstep/DownloadThreadExport",
  { args: { name: Schema.String, text: Schema.String, type: Schema.String } },
  ({ name, text, type }) =>
    HtmlFiles.download(new File([text], name, { type })).pipe(Effect.ignore),
);

const FocusComposer = Command.make(
  "farstep/FocusComposer",
  { args: { threadId: Schema.String } },
  ({ threadId }) =>
    Effect.sync(() => {
      // Two threads can show side by side.
      const input = globalThis.document.querySelector<HTMLTextAreaElement>(
        `.thread[data-thread="${CSS.escape(threadId)}"] .composer-input`,
      );

      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }),
);

const rowOf = (threadId: string, id: string) =>
  globalThis.document.querySelector(
    `.thread[data-thread="${CSS.escape(threadId)}"] [data-entry="${CSS.escape(id)}"]`,
  );

/** Scroll to a message of the chat and mark it for a moment. False when it is not on the page. */
const ShowMessage = Command.make(
  "farstep/ShowMessage",
  {
    args: {
      threadId: Schema.String,
      id: Schema.String,
      /** Older rows were just asked for: give them time to come on the page. */
      drawing: Schema.Boolean,
    },
  },
  ({ drawing, id, threadId }) =>
    Effect.gen(function* () {
      for (let tries = drawing ? 200 : 0; tries > 0 && rowOf(threadId, id) === null; tries -= 1)
        yield* Effect.sleep("50 millis");

      const row = rowOf(threadId, id);

      row?.scrollIntoView({ block: "center" });
      row?.animate([{ background: "var(--sunken)" }, { background: "transparent" }], 1600);

      return row !== null;
    }),
);

/** Start the workspace while the person types. */
const warmWorkspace = (threadId: ThreadId) =>
  WarmThread.make({ threadId }).pipe(
    // A start that fails here is tried again by the message itself.
    Command.match({
      onSuccess: () => ThreadPageMessage.Warmed(),
      onFailure: () => ThreadPageMessage.Warmed(),
    }),
  );

/** `value` is an option of the model menu; "" is the project's own model. */
const setThreadModel = (threadId: ThreadId, value: string, next: () => Msg) => {
  const [credentialId = "", model = ""] = value.split("|");

  return SetThreadModel.make({
    threadId,
    model: value === "" ? null : { credentialId: CredentialId.make(credentialId), model },
  }).pipe(
    Command.match({
      onSuccess: next,
      onFailure: () => ThreadPageMessage.FailedSend({ reason: "Could not change the model" }),
    }),
  );
};

/** Run the turn again that waits for a sign-in, or that ended with an error. */
const resumeThread = (threadId: ThreadId, reason: string) =>
  ResumeThread.make({ threadId }).pipe(
    Command.match({
      onSuccess: () => ThreadPageMessage.FinishedAction(),
      onFailure: () => ThreadPageMessage.FailedSend({ reason }),
    }),
  );

/** Messages the agent has not taken yet, after the last block of the transcript. */
const waitingMessages = (
  h: H,
  projectId: string,
  waiting: ReadonlyArray<WaitingMessage>,
  me: string | null,
) =>
  waiting.map((message) => {
    const act = (text: string, onClick: Msg) =>
      h.button.class("waiting-action").attr("type", "button").on("click", onClick).children(text);

    return h.div
      .key(`waiting-${message.requestId}`)
      .class("block", "block-user", "block-waiting")
      .children(
        h.div
          .class("msg-user-body")
          .children(
            authorLine(h, message.author, me),
            answeredLine(h, message.replyTo),
            stagedFiles(h, projectId, stagedAgain(message.attachments)),
            said(h, message.requestId, message, openCommented),
          ),
        h.div
          .class("waiting-actions")
          .children(
            h.span.children("Waiting"),
            act("Send now", ThreadPageMessage.ClickedSendNow({ requestId: message.requestId })),
            isOwn(message.author, me)
              ? act("Edit", ThreadPageMessage.ClickedTakeBack({ message, edit: true }))
              : null,
            act("Remove", ThreadPageMessage.ClickedTakeBack({ message, edit: false })),
          ),
      );
  });

/** Messages on their way to the server, the same markup as a sent one. */
const sendingMessages = (h: H, projectId: string, sending: ReadonlyArray<Sending>) =>
  sending.map(({ answering, files, requestId, text }) =>
    h.div
      .key(`sending-${requestId}`)
      .class("block", "block-user")
      .children(
        h.div
          .class("msg-user-body")
          .children(
            answeredLine(h, answering === null ? null : { ...answering, from: "agent" }),
            stagedFiles(h, projectId, files),
            text.trim() === "" ? null : bubble(h, requestId, text),
          ),
      ),
  );

/** Writes times in one way. To make a formatter is slow, so it stays until the time zone changes. */
const timeFormat = (options: Intl.DateTimeFormatOptions) => {
  let zone: number | null = null;
  let format = new Intl.DateTimeFormat(undefined, options);

  return (date: Date) => {
    const here = new Date().getTimezoneOffset();

    if (zone !== here) {
      zone = here;
      format = new Intl.DateTimeFormat(undefined, options);
    }

    return format.format(date);
  };
};

const hourOf = timeFormat({ hour: "numeric", minute: "2-digit" });

const dayOf = timeFormat({ month: "short", day: "numeric" });

const dayAndHourOf = timeFormat({ dateStyle: "medium", timeStyle: "short" });

/** The time of a message today, or its date before that. */
const clockTime = (at: number) => {
  const date = new Date(at);

  return date.toDateString() === new Date().toDateString() ? hourOf(date) : dayOf(date);
};

const timeTitle = (at: number) => dayAndHourOf(new Date(at));

type ChatUi = {
  /** As in the page's model. */
  readonly older: number;
  /** The newest entry that was read when the chat opened; null: all. */
  readonly readTo: string | null;
  readonly menu: string | null;
  readonly copied: string | null;
  /** The id of the person signed in. */
  readonly me: string | null;
  /** For the tabs its pages have. */
  readonly project: Project | null;
  readonly statusOf: StatusOf;
  readonly working: boolean;
  /** The models that a failed turn can go on with. */
  readonly others: ReadonlyArray<ModelOption>;
};

/** Time, react, reply, copy and more: shown over a message on hover or focus. */
const messageActions = (
  h: H,
  ui: ChatUi,
  item: {
    readonly id: string;
    readonly at: number;
    readonly text: string;
    readonly attachments: ReadonlyArray<Attachment>;
    readonly replyTo?: ReplyTo | null;
    readonly reactions: ReadonlyArray<Reaction>;
  },
  /** The owner's own message can be edited and sent again. */
  own: boolean,
  thread: { readonly href: string } | null,
  now: number,
  /** The agent still writes it: the server has no message to answer yet. */
  live = false,
) => {
  const when = ago(item.at, now);

  const reactOpen = ui.menu === `react:${item.id}`;
  const moreOpen = ui.menu === `more:${item.id}`;

  return h.div.class("msg-actions", (reactOpen || moreOpen) && "msg-actions-open").children(
    h.span
      .class("msg-time")
      .attr("title", timeTitle(item.at))
      .children(when === "now" ? "now" : `${when} ago`),
    h.button
      .class("msg-action")
      .attr("type", "button")
      .attr("aria-label", "React")
      .attr("aria-expanded", reactOpen ? "true" : "false")
      .on("click", ThreadPageMessage.ToggledMenu({ id: `react:${item.id}` }))
      .children(icon(h, "smile", 16)),
    live
      ? null
      : h.button
          .class("msg-action")
          .attr("type", "button")
          .attr("aria-label", "Reply")
          .on(
            "click",
            ThreadPageMessage.ClickedReply({
              id: item.id,
              text: snippetOf(item.text) || item.attachments.map((file) => file.name).join(", "),
            }),
          )
          .children(icon(h, "reply", 16)),
    h.button
      .class("msg-action")
      .attr("type", "button")
      .attr("aria-label", ui.copied === item.id ? "Copied" : "Copy")
      .on("click", ThreadPageMessage.ClickedCopy({ id: item.id, text: item.text }))
      .children(icon(h, ui.copied === item.id ? "check" : "copy", 16)),
    own
      ? h.button
          .class("msg-action")
          .attr("type", "button")
          .attr("aria-label", "Edit and send again")
          .attr("title", "Edit and send again")
          .on(
            "click",
            ThreadPageMessage.ClickedReuse({
              text: item.text,
              answering: answeringAgain(item.replyTo),
            }),
          )
          .children(icon(h, "pen", 16))
      : null,
    h.button
      .class("msg-action")
      .attr("type", "button")
      .attr("aria-label", "More")
      .attr("aria-expanded", moreOpen ? "true" : "false")
      .on("click", ThreadPageMessage.ToggledMenu({ id: `more:${item.id}` }))
      .children(icon(h, "more", 16)),
    reactionMenu(h, ui, item.id, item.reactions),
    moreOpen
      ? h.div
          .class("msg-menu")
          .onMount(LayerFocus())
          .attr("role", "menu")
          .children(
            h.button
              .class("msg-menu-item")
              .attr("type", "button")
              .attr("role", "menuitem")
              .on("click", ThreadPageMessage.ClickedCopyLink({ id: item.id }))
              .children(icon(h, "link", 15), "Copy link"),
            thread === null
              ? null
              : h.a
                  .class("msg-menu-item")
                  .attr("role", "menuitem")
                  .attr("href", thread.href)
                  .children(icon(h, "thread", 15), "Open thread"),
          )
      : null,
  );
};

const reportMeta = (h: H, report: WorkerReport, threadHref: string) => {
  const parts: Array<Content> = [];
  const pictures = morePicturesLabel(report);

  if (report.outcome !== "done")
    parts.push(h.span.key("outcome").class("danger").children(outcomeLabel(report)));

  if (report.prUrl !== null)
    parts.push(
      h.a
        .key("pr")
        .attr("href", report.prUrl)
        .attr("target", "_blank")
        .attr("rel", "noreferrer")
        .children(`PR #${prNumber(report.prUrl)}`),
    );

  if (report.testsPassed !== null || report.testsFailed !== null)
    parts.push(h.span.key("tests").children(`Tests ${testsLabel(report).toLowerCase()}`));

  if (pictures !== null)
    parts.push(h.a.key("pictures").attr("href", threadHref).children(pictures));

  return parts.length === 0 ? null : h.div.class("from-thread-meta").children(parts);
};

const chatTranscript = (
  h: H,
  projectId: string,
  currentThreadId: string,
  view: ThreadView,
  threads: ReadonlyArray<ThreadSummary>,
  ui: ChatUi,
  open: { readonly artifactId: string; readonly version: number } | null,
): ReadonlyArray<TranscriptContent> => {
  const now = Date.now();

  const byId = new Map<string, ThreadSummary>(threads.map((thread) => [thread.id, thread]));

  const threadRowOf = (link: ThreadLink) => {
    const thread = byId.get(link.threadId);

    return threadRow(h, projectId, link, thread, ui.statusOf(thread));
  };

  const threadHref = (threadId: string) =>
    AppRoute.Thread.href({ params: { projectId, threadId } });

  /** The ID of the answer that is being written. */
  const live = view.live?.entryId ?? null;

  const all = chatItemsOf(rowEntries(view));
  const items = all.filter((item) => !waitsHere(item));

  const ids = items.map(({ id }) => id);
  const first = firstRow(items.length, ui.older, placeIn(ids, ui.readTo));

  const asking = view.settled ? all.filter(waitsHere) : [];

  const chatRow = (item: ChatItem, index: number) => {
    switch (item.kind) {
      case "user":
        return h.div
          .key(item.id)
          .attr("id", `m-${item.id}`)
          .class("msg msg-user")
          .children(
            messageActions(h, ui, item, isOwn(item.author, ui.me), null, now),
            authorLine(h, item.author, ui.me),
            answeredLine(h, item.replyTo),
            messageAttachments(h, projectId, item.attachments),
            said(h, item.id, item, openCommented),
            item.unanswered && index === items.length - 1 ? unansweredLine(h) : null,
            reactionChips(h, item.id, item.reactions, ui.me),
          );
      case "agent":
        return h.div
          .key(item.id)
          .attr("id", `m-${item.id}`)
          .class("msg msg-agent")
          .children(
            messageActions(h, ui, item, false, null, now, live === item.id),
            live === item.id ? liveProse(h, item.id, item.text) : prose(h, item.id, item.text),
            messageAttachments(h, projectId, item.attachments),
            reactionChips(h, item.id, item.reactions, ui.me),
            item.threads.length === 0
              ? null
              : h.div.class("thread-rows").children(item.threads.map(threadRowOf)),
          );
      case "from-thread":
        return h.div
          .key(item.id)
          .attr("id", `m-${item.id}`)
          .class("msg msg-agent msg-from-thread")
          .children(
            messageActions(
              h,
              ui,
              item,
              false,
              item.project === null ? { href: threadHref(item.threadId) } : null,
              now,
            ),
            item.project === null
              ? threadHeader(
                  h,
                  projectId,
                  item.threadId,
                  byId.get(item.threadId)?.title ?? (item.title || "A thread"),
                )
              : h.div
                  .class("project-line")
                  .children(
                    h.span.children("From"),
                    projectLink(h, item.project, projectHref(item.project)),
                  ),
            prose(h, item.id, item.text),
            messageAttachments(h, projectId, item.attachments),
            item.report === null ? null : reportMeta(h, item.report, threadHref(item.threadId)),
            reactionChips(h, item.id, item.reactions, ui.me),
          );
      case "to-project":
        return h.div
          .key(item.id)
          .class("msg")
          .children(sentToProject(h, item.id, item.project, item.text));
      case "threads":
        return h.div
          .key(item.id)
          .class("thread-rows thread-rows-alone")
          .children(item.threads.map(threadRowOf));
      case "artifact":
        return h.div
          .key(item.id)
          .class("msg")
          .children(artifactCard(h, item.entry, open, ui.project, true));
      case "card":
        return h.div
          .key(item.id)
          .class("msg")
          .children(
            LiveCard(h, {
              key: `card-${item.id}`,
              props: { card: item.card, at: item.at, input: item.input },
            }),
          );
      case "notice":
        return h.div
          .key(item.id)
          .class(item.edit === undefined ? "msg-notice" : "msg")
          .children(
            noticeLine(h, item, item.times, index === items.length - 1 && !ui.working, ui.others),
          );
      case "said":
        return h.div
          .key(item.id)
          .class("msg msg-user")
          .children(bubble(h, item.id, item.text));
      case "approval":
        return h.div
          .key(item.id)
          .class("msg")
          .children(approvalCard(h, projectId, currentThreadId, item.entry, item.done));
      case "input":
        return h.div
          .key(item.id)
          .class("msg")
          .children(
            McpInputCard(h, {
              key: `in-${item.entry.inputId}`,
              props: {
                threadId: currentThreadId,
                inputId: item.entry.inputId,
                server: item.entry.server,
                tool: item.entry.tool,
                requests: item.entry.requests,
                done: item.done?.action ?? null,
                said: item.done?.said ?? null,
              },
            }),
          );
      case "app":
        return h.div
          .key(item.id)
          .class("msg")
          .children(
            McpAppFrame(h, {
              key: `app-${item.entry.appId}`,
              props: {
                threadId: currentThreadId,
                appId: item.entry.appId,
                server: item.entry.server,
                tool: item.entry.tool,
              },
            }),
          );
    }
  };

  const rows = [...items.slice(first), ...asking].map((item, at) => {
    const index = first + at;

    return chatRow(item, index).attr("data-entry", index < items.length ? item.id : undefined);
  });

  return [...olderMark(h, first, view), ...rows];
};

/**
 * The last line of a chat that is not all here yet, or gets no news. The stylesheet shows it after a
 * second, so that a quick load does not flash.
 */
const loadingLine = (h: H, { entries, settled, fault }: ThreadView) => {
  if (settled && fault === undefined) return null;

  const text =
    fault === "lost"
      ? "No connection. Trying again"
      : entries.length === 0
        ? "Loading thread"
        : "Loading new messages";

  return h.div
    .key("loading-line")
    .class("loading-line", entries.length === 0 && "loading-line-alone")
    .attr("role", "status")
    .children(text);
};

const viewOf = (feed: AsyncResult.AsyncResult<ThreadView, unknown>) =>
  Option.getOrUndefined(AsyncResult.value(feed));

/** The chat has rows for other threads, or a panel with them. */
const showsThreads = (feed: AsyncResult.AsyncResult<ThreadView, unknown>) => {
  const view = viewOf(feed);

  return view?.summary?.kind === "orchestrator" || view?.entries.some(Entry.guards.Routed) === true;
};

/** Now, if the person has this window in front of them, and each time that they come back to it. */
const inFront = Stream.succeed(null).pipe(
  Stream.concat(Stream.fromEventListener(globalThis, "focus")),
  Stream.filter(() => document.visibilityState === "visible" && document.hasFocus()),
);

const listOf = <A>(result: AsyncResult.AsyncResult<ReadonlyArray<A>, unknown>): ReadonlyArray<A> =>
  AsyncResult.getOrElse(result, () => []);

/** What the bar, the tabs and the panel of a page are about: `originalOf`, else the thread itself. */
const subjectOf = (
  threadId: string,
  queries: {
    readonly feed: AsyncResult.AsyncResult<ThreadView, unknown>;
    readonly reviews: AsyncResult.AsyncResult<ReadonlyArray<Review>, unknown>;
    readonly threads: AsyncResult.AsyncResult<ReadonlyArray<ThreadSummary>, unknown>;
  },
) =>
  originalOf(threadId, listOf(queries.reviews), listOf(queries.threads)) ??
  viewOf(queries.feed)?.summary ??
  null;

const subjectId = ({
  props,
  queries,
}: {
  readonly props: { readonly threadId: ThreadId };
  readonly queries: Parameters<typeof subjectOf>[1];
}) => subjectOf(props.threadId, queries)?.id ?? props.threadId;

/** The message that a link names, while it is above what the server sent. */
const linkedAbove = (
  props: { readonly split?: string | null | undefined },
  view: ThreadView | undefined,
) => {
  const linked = linkedIn(hashOf(props));

  return linked !== null &&
    view?.settled === true &&
    view.older &&
    view.from !== null &&
    Number(linked) < Number(view.from)
    ? linked
    : null;
};

/** Send a message. When that fails, its text and files go back in the composer. */
const land = (threadId: ThreadId, now: boolean) => {
  const ended = {
    onSuccess: () => ThreadPageMessage.FinishedAction(),
    onFailure: () => ThreadPageMessage.FailedSend({ reason: "Could not start the merge" }),
  };

  return now
    ? LandThread.make({ threadId }).pipe(Command.match(ended))
    : QueueMerge.make({ threadId, on: true, afterReviews: true }).pipe(Command.match(ended));
};

const sendMessage = (
  chat: { readonly projectId: string; readonly threadId: ThreadId },
  { answering, files, requestId, text }: Sending,
) =>
  SendWithFiles.make({
    projectId: chat.projectId,
    threadId: chat.threadId,
    text,
    files,
    answering,
    requestId,
  }).pipe(
    Command.map((result) =>
      result.ok
        ? ThreadPageMessage.SucceededSend({ requestId })
        : ThreadPageMessage.FailedSendFiles({
            reason: result.error ?? "Send failed",
            text,
            files,
            answering,
            requestId,
          }),
    ),
  );

const newMessage = (
  text: string,
  files: ReadonlyArray<StagedFile> = [],
  answering: Answering | null = null,
): Sending => ({ text, files, answering, requestId: crypto.randomUUID() });

/** The messages that the server has not sent back yet: neither in the transcript nor waiting. */
const notBack = (sending: ReadonlyArray<Sending>, view: ThreadView | undefined) =>
  sending.filter(
    ({ requestId }) =>
      view === undefined ||
      !(
        view.entries.some((entry) => Entry.guards.User(entry) && entry.requestId === requestId) ||
        (view.summary?.waiting ?? []).some((message) => message.requestId === requestId)
      ),
  );

const loadOlder = (threadId: string, to: string | null) =>
  LoadOlder.make({ threadId, to }).pipe(Command.asNoop);

const showMessage = (threadId: string, id: string, drawing = false) =>
  ShowMessage.make({ threadId, id, drawing }).pipe(
    Command.map((there) =>
      there || drawing
        ? ThreadPageMessage.FinishedAction()
        : ThreadPageMessage.MissedAnswered({ id }),
    ),
  );

/** A message that takes the place of an owner message and of all that came after it. */
const messageInstead = (
  entryId: string,
  text: string,
  attachments: ReadonlyArray<Attachment> | undefined,
) => ({ ...newMessage(text, stagedAgain(attachments ?? [])), instead: entryId });

const sendInstead = (
  { projectId, threadId }: { readonly projectId: string; readonly threadId: ThreadId },
  message: ReturnType<typeof messageInstead>,
  /** Bring a worker's files back too. */
  filesBack: boolean,
) =>
  SendInstead.make({
    projectId,
    threadId,
    entryId: message.instead,
    filesBack,
    text: message.text,
    files: message.files,
    requestId: message.requestId,
  }).pipe(
    Command.map((result) =>
      result.ok
        ? ThreadPageMessage.SucceededSend({ requestId: message.requestId })
        : ThreadPageMessage.FailedSendFiles({ reason: result.error ?? "Try again.", ...message }),
    ),
  );

const showThread = (projectId: string, threadId: string) =>
  Navigation.Thread.push({ params: { projectId, threadId } }).pipe(
    Command.map(() => ThreadPageMessage.FinishedAction()),
  );

const takeBack = (threadId: ThreadId, message: WaitingMessage, edit: boolean) =>
  RemoveWaiting.make({ threadId, requestId: message.requestId }).pipe(
    Command.match({
      onSuccess: ({ removed }) => ThreadPageMessage.TookBack({ message, edit, removed }),
      onFailure: failed("Could not take the message back. Try again."),
    }),
  );

/** What the address says after the thread. With a thread beside this one, it is about that thread. */
/** The later one of two places in a chat. */
const furthest = (one: string | null, other: string | null) =>
  one === null || (other !== null && Number(other) > Number(one)) ? other : one;

/** The message that a link names. */
const linkedIn = (hash: string) => /^#m-(.+)$/.exec(hash)?.[1] ?? null;

const hashOf = ({ split = null }: { readonly split?: string | null | undefined }) =>
  split === null ? globalThis.location.hash : "";

const ThreadPageEvents = UiSchema.TaggedEnum({
  /** The side panel takes its place back from the thread beside the page. */
  Panel: {},
  /** This thread is no more: it cannot stay beside the page. */
  Deleted: { threadId: Schema.String },
});

export const ThreadPageNoDeps = Html.component({
  name: "ThreadPage",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: ThreadId,
    /** A new chat's first message, shown until the transcript has it. */
    pending: Schema.optional(Schema.NullOr(PendingMessage)),
    /** Shown beside another thread: the page's keys stay with that one, and its title is of this one. */
    beside: Schema.optional(Schema.Boolean),
    /** The thread that stands beside this one, in the place of the side panel. */
    split: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  model: Schema.Struct({
    draft: Schema.String,
    /** When the server was last asked to start the workspace ahead of a message. */
    warmedAt: Schema.Number,
    notice: Schema.NullOr(Schema.String),
    /** Files added to the composer, sent with the next message. */
    files: Schema.Array(StagedFile),
    /** The message that the next one answers. */
    answering: Schema.NullOr(Answering),
    sending: Schema.Array(Sending),
    /** A file drag is over the chat. */
    dragging: Schema.Boolean,
    /** Files are dragged somewhere over the window. */
    filesNear: Schema.Boolean,
    /** The open sign-in sheet's attempt number, or null when closed. */
    signIn: Schema.NullOr(Schema.Number),
    /** The open side panel; null when the person closed it with its tab. */
    railTab: Schema.NullOr(RailTab),
    /** What is typed in the Threads panel's search box, and its filter. */
    /** True once the person picked a tab: narrow screens then show the panel over the chat. */
    railPicked: Schema.Boolean,
    /** The person opened or closed the thread's own panel; null: it shows where it has a place. */
    details: Schema.NullOr(Schema.Boolean),
    /** The side panel has the whole page, in place of the chat. */
    panelFull: Schema.Boolean,
    /** The open message menu, as `react:<entry id>` or `more:<entry id>`. */
    menu: Schema.NullOr(Schema.String),
    copied: Schema.NullOr(Schema.String),
    /** The artifact open in the panel beside the chat, or null. */
    /** How many comments the person pressed, so that the same one works again. */
    passages: Schema.Number,
    artifact: Schema.NullOr(
      Schema.Struct({
        artifactId: Schema.String,
        version: Schema.Number,
        /** In place of the chat, and of another chat beside it. */
        full: Schema.Boolean,
        /** The passage of a document that it opened for. */
        sought: Schema.optional(Sought),
      }),
    ),
    /** The review pane (the branch's diff) is open beside the chat. */
    review: Schema.Boolean,
    reviewOf: Schema.NullOr(Schema.String),
    /** The pane shows this change, which newer work replaced; null: the newest one. */
    reviewChange: Schema.NullOr(Schema.String),
    /** A reviewer's run on show: its task's entry or its `startedAt`; null: the newest. */
    run: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
    /** The workspace browser is open beside the chat (an open artifact goes first). */
    browser: Schema.Boolean,
    /** The side chat is open beside the chat. */
    side: Schema.Boolean,
    /** The thread's pull requests have the place of the chat, while nothing above is open. */
    pulls: Schema.Boolean,
    /** The attempts at the task, in the same place. */
    attempts: Schema.Boolean,
    /** The session inspector has the place of the chat, in the same way. */
    inspector: Schema.Boolean,
    /** The share dialog is open. */
    share: Schema.Boolean,
    /** The diff of the thread's change request is open. */
    change: Schema.Boolean,
    /** The owner message that is edited in its place, with the text typed so far. */
    editing: Schema.NullOr(Editing),
    /** The highlighted row of the / or @ menu; Escape closes it until the draft changes. */
    slashIndex: Schema.Number,
    slashClosed: Schema.Boolean,
    /** An MCP prompt whose arguments are being filled in above the composer. */
    prompt: Schema.NullOr(PromptForm),
    /** The title being typed while renaming, or null. */
    renaming: Schema.NullOr(Schema.String),
    /** The thread menu asks to confirm a delete. */
    confirmDelete: Schema.Boolean,
    askAttempts: Schema.Boolean,
    /** A side question over the chat, with its answer; it is not part of the thread. */
    detail: Detail,
    /** How many more steps of older rows are on the page (client/Older.ts). */
    older: Schema.Number,
    /** What this page knew of the place where the person stopped, when the chat opened. */
    readTo: Schema.NullOr(Schema.String),
  }),
  message: ThreadPageMessage,
  events: ThreadPageEvents,
  queries: {
    feed: { query: ThreadFeed, args: ({ props }) => ({ threadId: props.threadId }) },
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    threads: {
      query: ListThreads,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
    credentials: { query: ListCredentials, args: () => ({}) },
    teamCredentials: {
      query: ListTeamCredentials,
      args: ({ queries }) =>
        AsyncResult.getOrElse(queries.project, () => null)?.sharing === undefined ? undefined : {},
    },
    modelSettings: { query: GetModelSettings, args: () => ({}) },
    efforts: { query: ListModelEfforts, args: () => ({}) },
    // For the tabs. For the thread of a reviewer, they also say whose change it reads.
    reviews: {
      query: ListReviews,
      args: ({ props, queries }) => {
        const author = authorOf.get(props.threadId);
        const kind = viewOf(queries.feed)?.summary?.kind;

        return author !== undefined || kind === "reviewer" || kind === "worker"
          ? {
              projectId: ProjectId.make(props.projectId),
              threadId: author ?? props.threadId,
            }
          : undefined;
      },
    },
    checks: {
      query: ListPullRequestChecks,
      args: ({ props, queries }) => ({
        threadId:
          originalOf(props.threadId, listOf(queries.reviews), listOf(queries.threads))?.id ??
          props.threadId,
      }),
    },
    // Those of changes stored in Farstep, which have no host to show them.
    storedChecks: {
      query: ListChecks,
      args: ({ props, queries }) => {
        const summary =
          originalOf(props.threadId, listOf(queries.reviews), listOf(queries.threads)) ??
          viewOf(queries.feed)?.summary ??
          null;

        const commits = summary === null ? [] : storedCommits(summary);

        return commits.length === 0
          ? undefined
          : { projectId: ProjectId.make(props.projectId), commits };
      },
    },
    // For the number on the Threads tab, how a merge goes (over the message box), and how a pull
    // request was merged.
    merges: {
      query: GetMerges,
      args: ({ model, props, queries }) =>
        model.pulls ||
        AsyncResult.getOrElse(queries.threads, (): ReadonlyArray<ThreadSummary> => []).some(
          ({ id, kind }) =>
            id === (authorOf.get(props.threadId) ?? props.threadId) &&
            (kind === "orchestrator" || kind === "worker"),
        )
          ? { projectId: ProjectId.make(props.projectId) }
          : undefined,
    },
    // For the number on the Threads tab and the threads in the chat: a change that is still checked
    // needs nobody.
    panelChecks: {
      query: ListChecks,
      args: ({ props, queries }) => {
        const commits = showsThreads(queries.feed)
          ? listOf(queries.threads).flatMap(storedCommits)
          : [];

        return commits.length === 0
          ? undefined
          : { projectId: ProjectId.make(props.projectId), commits };
      },
    },
    panelReviews: {
      query: ListReviews,
      args: ({ props, queries }) =>
        showsThreads(queries.feed) &&
        listOf(queries.threads).some(
          (thread) => thread.state === "ReadyForReview" && hasOpenChange(thread),
        )
          ? { projectId: ProjectId.make(props.projectId), threadId: null }
          : undefined,
    },
    // For the Workflows tab, which only a project with a workflow has.
    workflows: {
      query: ListWorkflows,
      args: ({ props, queries }) =>
        viewOf(queries.feed)?.summary?.kind === "orchestrator"
          ? { projectId: ProjectId.make(props.projectId) }
          : undefined,
    },
    // For the greeting of a project chat, and to tell the person's own messages from others'.
    me: { query: GetMe, args: () => ({}) },
    changeDiff: {
      query: GetChangeDiff,
      args: ({ props, model }) =>
        model.change ? { threadId: ThreadId.make(props.threadId) } : undefined,
    },
    shareLink: {
      query: GetThreadShare,
      args: ({ props, model }) => (model.share ? { threadId: props.threadId } : undefined),
    },
    repoFiles: {
      query: ListRepoFiles,
      args: ({ props, model }) =>
        tokenOf(model.draft)?.kind === "at"
          ? { threadId: ThreadId.make(props.threadId) }
          : undefined,
    },
    storage: {
      query: ListFiles,
      args: ({ props, model }) =>
        tokenOf(model.draft)?.kind === "at"
          ? { projectId: ProjectId.make(props.projectId) }
          : undefined,
    },
    suggestion: {
      query: SuggestNext,
      args: ({ props, model, queries }) => {
        const view = viewOf(queries.feed);
        const last = view?.entries.at(-1);

        return suggests() &&
          model.draft === "" &&
          view?.summary?.state === "Idle" &&
          takesMessages(view.summary.kind) &&
          last !== undefined &&
          Entry.guards.Assistant(last)
          ? { threadId: ThreadId.make(props.threadId), after: last.id }
          : undefined;
      },
    },
    controls: {
      query: GetControls,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
    catalog: {
      query: ListMcpCatalog,
      args: ({ props }) => ({ threadId: ThreadId.make(props.threadId) }),
    },
    customizations: {
      query: ListCustomizations,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
}).make({
  init: ({ props }) => ({
    draft: readDraft(props.threadId),
    warmedAt: 0,
    notice: null,
    files: [],
    answering: readAnswering(props.threadId),
    sending: [],
    dragging: false,
    filesNear: false,
    signIn: null,
    railTab: "threads" as const,
    railPicked: false,
    details: null,
    panelFull: false,
    menu: null,
    copied: null,
    passages: 0,
    artifact: null,
    review: changesIn(hashOf(props)) !== null,
    reviewOf: changesIn(hashOf(props))?.repository ?? null,
    reviewChange: changesIn(hashOf(props))?.change ?? null,
    // A link to one message opens the run that has it.
    run: runIn(hashOf(props)) ?? linkedIn(hashOf(props)),
    browser: false,
    side: false,
    pulls: false,
    attempts: hashOf(props) === ATTEMPTS_HASH,
    inspector: false,
    share: false,
    change: false,
    editing: null,
    slashIndex: 0,
    slashClosed: false,
    prompt: null,
    renaming: null,
    confirmDelete: false,
    askAttempts: false,
    detail: detail(),
    // A link to one message needs it on the page.
    older: linkedIn(hashOf(props)) === null ? 0 : Infinity,
    readTo: readToOf(props.threadId),
  }),
  update: {
    ChangedDraft: ($, { text }) => $.evolve({ draft: text, slashIndex: 0, slashClosed: false }),
    // The message box can hold the focus for longer than the workspace stays up.
    TypedDraft: ($, { text, at }) => {
      const typed = $.evolve({ draft: text, slashIndex: 0, slashClosed: false });

      return at - $.model.warmedAt < WARM_EVERY_MS
        ? typed
        : typed.evolve({ warmedAt: at }).run(warmWorkspace($.props.threadId));
    },
    Warmed: ($) => $,
    // The workspace boots while the person types. Once a minute is enough: it stays up for longer.
    FocusedComposer: ($, { at }) =>
      at - $.model.warmedAt < WARM_EVERY_MS
        ? $
        : $.evolve({ warmedAt: at }).run(warmWorkspace($.props.threadId)),
    // Voice input: the words join the draft, and the person reads them before sending.
    Dictated: ($, { text, error }) =>
      $.evolve({ draft: (draft) => withHeard(draft, text), notice: error }).run(
        FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      ),
    MovedSlash: ($, { delta }) => $.evolve({ slashIndex: (index) => Math.max(0, index + delta) }),
    ClosedSlash: ($) => $.evolve({ slashClosed: true }),
    PickedSlash: ($, { item }) =>
      SlashItem.match(item, {
        Insert: ({ text }) =>
          $.evolve({ draft: replaceToken($.model.draft, text), slashIndex: 0 }).run(
            FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
          ),
        Builtin: ({ name }) => {
          const cleared = $.evolve({ draft: "", slashIndex: 0 });

          switch (name) {
            case "context":
              return $.evolve({ draft: "", railTab: "context" as const, railPicked: true });
            case "stop":
              return cleared.run(
                StopThread.make({ threadId: $.props.threadId }).pipe(
                  Command.match({ onSuccess: done, onFailure: failed("Could not stop") }),
                ),
              );
            case "resolve":
              return cleared.run(
                ResolveThread.make({ threadId: $.props.threadId, resolved: true }).pipe(
                  Command.match({
                    onSuccess: done,
                    onFailure: failed("Could not update the thread"),
                  }),
                ),
              );
            case "land":
              return cleared.run(
                LandThread.make({ threadId: $.props.threadId }).pipe(
                  Command.match({
                    onSuccess: done,
                    onFailure: failed("Could not start the merge"),
                  }),
                ),
              );
          }
        },
        Prompt: (prompt) => {
          const form = {
            server: prompt.server,
            name: prompt.name,
            arguments: prompt.arguments,
            values: {},
            suggest: null,
            busy: prompt.arguments.length === 0,
          };

          const opened = $.evolve({ draft: "", slashIndex: 0, prompt: form, notice: null });

          return prompt.arguments.length === 0
            ? opened.run(fetchPrompt($.props.threadId, prompt.server, prompt.name, {}))
            : opened;
        },
      }),
    ChangedPromptArg: ($, { name, value }) => {
      const form = $.model.prompt;

      if (form === null) return $.model;

      const values = { ...form.values, [name]: value };

      return $.evolve({ prompt: { ...form, values } }).run(
        CompleteMcpArgument.make({
          threadId: $.props.threadId,
          server: form.server,
          ref: { kind: "prompt", name: form.name },
          argument: name,
          value,
          context: values,
        }).pipe(
          Command.match({
            onSuccess: (suggestions) =>
              ThreadPageMessage.GotSuggestions({ name, values: suggestions }),
            onFailure: () => ThreadPageMessage.GotSuggestions({ name, values: [] }),
          }),
        ),
      );
    },
    GotSuggestions: ($, { name, values }) =>
      $.model.prompt === null
        ? $.model
        : $.evolve({ prompt: { ...$.model.prompt, suggest: { name, values } } }),
    SubmittedPrompt: ($) => {
      const form = $.model.prompt;

      if (form === null || form.busy) return $.model;

      const missing = form.arguments.find(
        (arg) => arg.required && (form.values[arg.name] ?? "").trim() === "",
      );

      if (missing !== undefined) return $.evolve({ notice: `Fill in ${missing.name}.` });

      return $.evolve({ prompt: { ...form, busy: true, suggest: null }, notice: null }).run(
        fetchPrompt($.props.threadId, form.server, form.name, form.values),
      );
    },
    GotPrompt: ($, { text }) =>
      $.evolve({ prompt: null, draft: text }).run(
        FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      ),
    FailedPrompt: ($, { reason }) =>
      $.evolve({
        prompt: $.model.prompt === null ? null : { ...$.model.prompt, busy: false },
        notice: reason,
      }),
    CancelledPrompt: ($) => $.evolve({ prompt: null, notice: null }),
    PickedRailTab: ($, { tab }) =>
      $.evolve({
        railTab: tab,
        railPicked: true,
        artifact: null,
        review: false,
        browser: false,
        side: false,
      }).emit(ThreadPageEvents.Panel()),
    ChangedPageTab: ($, { artifactId, tab }) =>
      $.run(
        SetArtifactTab.make({
          projectId: ProjectId.make($.props.projectId),
          artifactId: ArtifactId.make(artifactId),
          tab,
        }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: (error) =>
              ThreadPageMessage.Failed({
                reason: Predicate.isTagged(error, "Invalid")
                  ? error.message
                  : "Could not change the tab.",
              }),
          }),
        ),
      ),
    SawNewPage: ($) =>
      $.run(ReadPagesAgain.make({}).pipe(Command.map(() => ThreadPageMessage.FinishedAction()))),
    ToggledPanel: ($) => {
      // The thread in the panel's place closes with it.
      if (($.props.split ?? null) !== null)
        return $.evolve({ railTab: null, railPicked: false, panelFull: false }).emit(
          ThreadPageEvents.Panel(),
        );

      // On a narrow page the panel lies over the chat, so it waits until it is asked for.
      const shown =
        $.model.railTab !== null &&
        ($.model.railPicked || !globalThis.matchMedia("(width < 1100px)").matches);

      return $.evolve({
        railTab: shown ? null : ($.model.railTab ?? ("threads" as const)),
        railPicked: !shown,
        panelFull: false,
      });
    },
    // What stands in the panel's place gives way to it.
    SetDetails: ($, { open }) =>
      $.evolve({
        details: open,
        artifact: null,
        review: false,
        browser: false,
        side: false,
        menu: null,
      }),
    ToggledPanelFull: ($) => $.evolve({ panelFull: (full) => !full }),
    ClickedPin: ($, { pinned }) =>
      $.evolve({ menu: null }).run(
        UpdateProject.make({ projectId: ProjectId.make($.props.projectId), pinned }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not save the pin." }),
          }),
        ),
      ),
    ToggledMenu: ($, { id }) =>
      $.evolve({
        menu: $.model.menu === id ? null : id,
        confirmDelete: false,
        askAttempts: false,
      }),
    ClosedMenu: ($) => $.evolve({ menu: null, confirmDelete: false, askAttempts: false }),
    SawAnswer: ($, { until }) =>
      $.run(
        ReadThread.make({ threadId: $.props.threadId, read: until }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.FinishedAction(),
          }),
        ),
      ),
    ClickedStar: ($, { starred }) =>
      $.evolve({ menu: null }).run(
        StarThread.make({ threadId: subjectId($), starred }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not save the pin." }),
          }),
        ),
      ),
    ClickedRename: ($) =>
      $.evolve({ menu: null, renaming: subjectOf($.props.threadId, $.queries)?.title ?? "" }),
    ChangedTitle: ($, { text }) => $.evolve({ renaming: text }),
    CancelledRename: ($) => $.evolve({ renaming: null }),
    SubmittedTitle: ($) => {
      const title = ($.model.renaming ?? "").trim();

      return title === ""
        ? $.evolve({ renaming: null })
        : $.evolve({ renaming: null }).run(
            RenameThread.make({ threadId: subjectId($), title }).pipe(
              Command.match({
                onSuccess: () => ThreadPageMessage.FinishedAction(),
                onFailure: () =>
                  ThreadPageMessage.Failed({ reason: "Could not rename the thread." }),
              }),
            ),
          );
    },
    AskedDelete: ($) => $.evolve({ confirmDelete: true }),
    AskedAttempts: ($) => $.evolve({ askAttempts: true }),
    PickedAttempts: ($, { total }) =>
      $.evolve({ menu: null, askAttempts: false, notice: null }).run(
        ForkThread.make({ threadId: subjectId($), upTo: null, attempts: total }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.OpenedAttempts(),
            onFailure: (error: Error) => ThreadPageMessage.Failed({ reason: mergeFailure(error) }),
          }),
        ),
      ),
    ClickedDelete: ($) =>
      $.evolve({ menu: null, confirmDelete: false }).run(
        DeleteThread.make({ threadId: subjectId($) }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.Deleted(),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not delete the thread." }),
          }),
        ),
      ),
    Deleted: ($) =>
      $.run(
        ForgetMessages.make({ threadId: subjectId($) }).pipe(Command.asNoop),
        Navigation.Project.push({ params: { projectId: $.props.projectId } }).pipe(
          Command.map(() => ThreadPageMessage.FinishedAction()),
        ),
      ),
    PickedReaction: ($, { entryId, emoji, on }) =>
      $.evolve({ menu: null, notice: null }).run(
        React.make({ threadId: $.props.threadId, entryId, emoji, on }).pipe(
          Command.match({
            onSuccess: done,
            onFailure: failed("Could not save the reaction. Try again."),
          }),
        ),
      ),
    ClickedReply: ($, { id, text }) =>
      $.evolve({ answering: { id, text }, menu: null }).run(
        FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      ),
    RemovedReply: ($) =>
      $.evolve({ answering: null }).run(
        FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      ),
    ClickedAnswered: ($, { id }) => $.run(showMessage($.props.threadId, id)),
    // Once with all rows on the page. A message that is gone then leaves the chat as it is.
    MissedAnswered: ($, { id }) =>
      $.evolve({ older: Infinity }).run(
        loadOlder($.props.threadId, id),
        showMessage($.props.threadId, id, true),
      ),
    ClickedCopy: ($, { id, text }) => $.evolve({ copied: id, menu: null }).run(copied(id, text)),
    CopiedPassed: ($, { id }) => ($.model.copied === id ? $.evolve({ copied: null }) : $.model),
    ClickedCopyLink: ($, { id }) =>
      $.evolve({ copied: id, menu: null }).run(
        copied(id, `${globalThis.location.origin}${globalThis.location.pathname}#m-${id}`),
      ),
    SubmittedDraft: ($) => {
      const { answering, files, draft: text } = $.model;

      if (text.trim() === "" && files.length === 0) return $.model;

      const message = newMessage(text, files, answering);

      return $.evolve({
        draft: "",
        notice: null,
        files: [],
        answering: null,
        sending: (all) => [...all, message],
      }).run(
        sendMessage($.props, message),
        ScrollToFoot.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      );
    },
    RecalledLast: ($) => {
      const view = viewOf($.queries.feed);
      const me = AsyncResult.getOrElse($.queries.me, () => null)?.member.id ?? null;
      const waiting = view?.summary?.waiting?.findLast((message) => isOwn(message.author, me));

      if (waiting !== undefined) return $.run(takeBack($.props.threadId, waiting, true));

      const last = (view === undefined ? [] : knownEntries(view))
        .filter((entry) => Entry.guards.User(entry))
        .findLast((entry) => originOf(entry) === null && isOwn(entry.author, me));

      return last === undefined
        ? $.model
        : $.evolve({
            draft: last.text,
            answering: (current) => current ?? answeringAgain(last.replyTo),
          }).run(FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop));
    },
    // Mostly it is back by now. One that is not stays on the page until the feed has it.
    SucceededSend: ($) => $.evolve({ sending: (all) => notBack(all, viewOf($.queries.feed)) }),
    FailedSend: ($, { reason }) => $.evolve({ notice: reason }),
    FailedSendFiles: ($, { reason, text, files, answering, requestId }) =>
      $.evolve({
        notice: `Not sent. ${reason}`,
        sending: (all) => all.filter((message) => message.requestId !== requestId),
        answering: (current) => current ?? answering,
        // A retry that fails again finds its text here already.
        draft: (draft) =>
          draft === text || draft.startsWith(`${text.trimEnd()}\n\n`)
            ? draft
            : joinDrafts(text, draft),
        files: (current) => [
          ...files,
          ...current.filter((file) => !files.some(({ id }) => id === file.id)),
        ],
      }),
    ClickedSendNow: ($, { requestId }) =>
      $.run(
        SendNow.make({ threadId: $.props.threadId, requestId }).pipe(
          Command.match({
            onSuccess: done,
            onFailure: failed("Could not send it now. Try again."),
          }),
        ),
      ),
    ClickedTakeBack: ($, { message, edit }) =>
      $.evolve({ notice: null }).run(takeBack($.props.threadId, message, edit)),
    TookBack: ($, { message, edit, removed }) => {
      if (!removed) return $.evolve({ notice: "The agent already has this message." });

      const sending = $.model.sending.filter((item) => item.requestId !== message.requestId);

      if (!edit) return $.evolve({ sending });

      return $.evolve({
        sending,
        draft: (draft) => joinDrafts(message.text, draft),
        answering: (current) => current ?? answeringAgain(message.replyTo),
        files: (current) => [...stagedAgain(message.attachments), ...current],
      }).run(FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop));
    },
    AddedFiles: ($, { files }) =>
      files.length === 0
        ? $.evolve({ dragging: false })
        : // The files show in the message box, which the tab Pull request does not have.
          $.evolve({ dragging: false, pulls: false, attempts: false, inspector: false }).run(
            StageFiles.make({ files, already: $.model.files.length }).pipe(
              Command.map((result) => ThreadPageMessage.StagedFiles(result)),
            ),
          ),
    StagedFiles: ($, { files, error }) =>
      $.evolve({ files: (current) => [...current, ...files], notice: error }),
    RemovedFile: ($, { file }) =>
      $.evolve({ files: (current) => current.filter((item) => item.id !== file.id) }).run(
        UnstageFile.make({ file }).pipe(Command.asNoop),
      ),
    DraggedOver: ($, { over }) => $.evolve({ dragging: over }),
    DraggedFiles: ($, { here }) => $.evolve({ filesNear: here }),
    PickedStarter: ($, { text }) =>
      $.evolve({ draft: text, slashIndex: 0, slashClosed: false }).run(
        FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop),
      ),
    // What was typed in the box stays, and what covers the chat makes way.
    GotWords: ($, { text }) =>
      $.evolve({
        draft: (draft) => joinDrafts(draft, text),
        slashIndex: 0,
        slashClosed: false,
        panelFull: false,
        pulls: false,
        attempts: false,
        inspector: false,
        artifact: (artifact) => (artifact === null ? null : { ...artifact, full: false }),
      }).run(FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop)),
    OpenedThread: ($, { threadId }) => $.run(showThread($.props.projectId, threadId)),
    DeletedOther: ($, { threadId }) => $.emit(ThreadPageEvents.Deleted({ threadId })),
    OpenedContext: ($) => $.evolve({ railTab: "context" as const, railPicked: true }),
    StartedToken: ($, { text }) =>
      $.evolve({
        draft: (draft) => {
          if (draft.trim() === "") return text;

          // A command with `!` stands at the start of a message.
          return text === "!" ? `!${draft.trimStart()}` : `${draft.trimEnd()} ${text}`;
        },
        slashIndex: 0,
        slashClosed: false,
      }).run(FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop)),
    // Two more steps when the server is asked: the rows that are here must stay when others come.
    NearedOldest: ($, { all, last }) => {
      const next = $.evolve({ older: all ? Infinity : $.model.older + (last ? 2 : 1) });

      return all || last ? next.run(loadOlder($.props.threadId, all ? OLDEST : null)) : next;
    },
    WantedLinked: ($, { id }) => $.run(loadOlder($.props.threadId, id)),
    ReadTo: ($, { id }) =>
      $.run(
        // An older server knows only `read`, and starts a workspace without it.
        WarmThread.make({ threadId: $.props.threadId, read: 0, readTo: id }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.FinishedAction(),
          }),
        ),
      ),
    CycledDetail: ($) => {
      const next = nextDetail($.model.detail);

      return $.evolve({ detail: next, notice: `Detail: ${detailLabel[next]}` }).run(
        SaveDetail.make({ detail: next }).pipe(Command.asNoop),
      );
    },
    ClickedButton: ($, { message: text }) => {
      const message = newMessage(text);

      return $.evolve({ notice: null, sending: (all) => [...all, message] }).run(
        sendMessage($.props, message),
      );
    },
    ClickedCompact: ($) =>
      $.evolve({ notice: null }).run(
        SendWithFiles.make({
          projectId: $.props.projectId,
          threadId: $.props.threadId,
          text: "/compact",
          files: [],
        }).pipe(
          Command.map((result) =>
            result.ok
              ? ThreadPageMessage.FinishedAction()
              : ThreadPageMessage.Failed({ reason: "Could not compact. Try again." }),
          ),
        ),
      ),
    ClickedStop: ($) =>
      $.run(
        StopThread.make({ threadId: $.props.threadId }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.FailedSend({ reason: "Could not stop" }),
          }),
        ),
      ),
    ClickedResolve: ($, { resolved }) =>
      $.evolve({ menu: null }).run(
        ResolveThread.make({ threadId: subjectId($), resolved }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () =>
              ThreadPageMessage.FailedSend({ reason: "Could not update the thread" }),
          }),
        ),
      ),
    // The chat and the change's card say how the merge goes, so the pane gives the room back.
    MergedFromReview: ($, { now }) => $.evolve({ review: false }).run(land($.props.threadId, now)),
    DisconnectedFolder: ($, { folderId, threadId }) =>
      $.evolve({ menu: null }).run(
        DisconnectFolder.make({ threadId, folderId }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () =>
              ThreadPageMessage.FailedSend({ reason: "Could not disconnect the folder" }),
          }),
        ),
      ),
    ToggledAutoFix: ($, { threadId, on }) =>
      $.run(
        SetAutoFix.make({ threadId, on }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.FailedSend({ reason: "Could not change auto-fix" }),
          }),
        ),
      ),
    PickedEffort: ($, { effort }) =>
      $.run(
        SetControls.make({
          scope: "chat",
          projectId: ProjectId.make($.props.projectId),
          threadId: $.props.threadId,
          patch: { effort },
        }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: failed("Could not change the effort"),
          }),
        ),
      ),
    PickedModel: ($, { value }) =>
      $.run(setThreadModel($.props.threadId, value, () => ThreadPageMessage.FinishedAction())),
    // The turn runs on the model that the thread has, so it waits for the new one.
    PickedOtherModel: ($, { value }) =>
      $.evolve({ notice: null }).run(
        setThreadModel($.props.threadId, value, () => ThreadPageMessage.ClickedTryAgain()),
      ),
    FinishedAction: ($) => $.model,
    Failed: ($, { reason }) => $.evolve({ notice: reason }),
    ClickedShare: ($) =>
      $.evolve({ share: true, copied: null, menu: null, older: $.model.older + 2 }).run(
        loadOlder($.props.threadId, OLDEST),
      ),
    ClosedShare: ($) => $.evolve({ share: false }),
    ClickedViewChange: ($) => $.evolve({ change: true }),
    ClosedChange: ($) => $.evolve({ change: false }),
    ClickedMakeLink: ($) =>
      $.run(
        ShareThread.make({ threadId: $.props.threadId }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not make the link." }),
          }),
        ),
      ),
    ClickedUnshare: ($) =>
      $.run(
        UnshareThread.make({ threadId: $.props.threadId }).pipe(
          Command.match({
            onSuccess: () => ThreadPageMessage.FinishedAction(),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not turn off the link." }),
          }),
        ),
      ),
    ClickedExport: ($, file) => $.run(DownloadText.make(file).pipe(Command.asNoop)),
    ClickedCopyShare: ($, { url }) => $.evolve({ copied: "share" }).run(copied("share", url)),
    ClickedFork: ($, { upTo }) =>
      $.evolve({ notice: null, menu: null }).run(
        ForkThread.make({ threadId: upTo === null ? subjectId($) : $.props.threadId, upTo }).pipe(
          Command.match({
            onSuccess: (fork) =>
              ThreadPageMessage.Forked({
                projectId: fork.projectId,
                threadId: fork.threadId,
                chat: fork.projectId !== $.props.projectId,
              }),
            onFailure: () => ThreadPageMessage.Failed({ reason: "Could not fork the thread." }),
          }),
        ),
      ),
    ClickedGoOnInCopy: ($) => {
      const { again, upTo } = copyOf(viewOf($.queries.feed)?.entries ?? []);

      return $.evolve({ notice: null }).run(
        GoOnInCopy.make({
          threadId: $.props.threadId,
          upTo,
          text: again?.text ?? null,
          files: stagedAgain(again?.attachments ?? []),
        }).pipe(
          Command.match({
            onSuccess: (fork) =>
              ThreadPageMessage.Forked({ ...fork, chat: fork.projectId !== $.props.projectId }),
            onFailure: () =>
              ThreadPageMessage.Failed({ reason: "Could not make a copy. Try again." }),
          }),
        ),
      );
    },
    Forked: ($, { projectId, threadId, chat }) =>
      $.run(
        (chat
          ? Navigation.Chat.push({ params: { projectId } })
          : Navigation.Thread.push({ params: { projectId, threadId } })
        ).pipe(Command.map(() => ThreadPageMessage.FinishedAction())),
      ),
    StartedEdit: ($, { entryId, text }) =>
      $.evolve({
        editing: {
          entryId,
          text,
          files: viewOf($.queries.feed)?.summary?.kind === "worker" ? true : null,
        },
      }),
    ChangedEditFiles: ($, { files }) =>
      $.model.editing === null ? $.model : $.evolve({ editing: { ...$.model.editing, files } }),
    ChangedEdit: ($, { text }) =>
      $.model.editing === null ? $.model : $.evolve({ editing: { ...$.model.editing, text } }),
    CancelledEdit: ($) => $.evolve({ editing: null }),
    SubmittedEdit: ($) => {
      const { editing } = $.model;

      if (editing === null || editing.text.trim() === "") return $.model;

      const target = viewOf($.queries.feed)
        ?.entries.filter((entry) => Entry.guards.User(entry))
        .find((entry) => entry.id === editing.entryId);

      const message = messageInstead(editing.entryId, editing.text, target?.attachments);

      // What is on its way goes with the old message.
      return $.evolve({ editing: null, notice: null, sending: [message] }).run(
        sendInstead($.props, message, editing.files === true),
      );
    },
    ClickedReuse: ($, { text, answering }) =>
      $.evolve({
        draft: (draft) => joinDrafts(text, draft),
        answering: (current) => current ?? answering,
        menu: null,
      }).run(FocusComposer.make({ threadId: $.props.threadId }).pipe(Command.asNoop)),
    ClickedRetry: ($) => {
      const view = viewOf($.queries.feed);
      const last = view === undefined ? undefined : answered(knownEntries(view));

      if (last === undefined) return $.model;

      const message = messageInstead(last.id, last.text, last.attachments);

      return $.evolve({ notice: null, sending: [message] }).run(
        sendInstead($.props, message, false),
      );
    },
    ClickedTryAgain: ($) =>
      $.evolve({ notice: null }).run(resumeThread($.props.threadId, "Could not try again")),
    ClickedSignIn: ($) => $.evolve({ signIn: (attempt) => (attempt ?? 0) + 1 }),
    ClosedSignIn: ($) => $.evolve({ signIn: null }),
    OpenedArtifact: ($, { artifactId, version }) =>
      $.evolve({ artifact: { artifactId, version, full: false }, review: false }),
    OpenedPassage: ($, { artifactId, version, quote, nth }) => {
      const open = $.model.artifact;
      const at = $.model.passages + 1;

      return $.evolve({
        passages: at,
        artifact: {
          artifactId,
          // The panel stays when it has the document already: the person can be writing in it.
          version: open?.artifactId === artifactId ? open.version : version,
          full: false,
          sought: { quote, nth, at },
        },
        review: false,
      });
    },
    ClosedArtifact: ($) => $.evolve({ artifact: null }),
    ToggledArtifactFull: ($) =>
      $.evolve({ artifact: (open) => (open === null ? null : { ...open, full: !open.full }) }),
    OpenedReview: ($, { repository, change = null }) =>
      $.evolve({
        review: true,
        reviewOf: repository,
        reviewChange: change,
        artifact: null,
        browser: false,
        side: false,
      }),
    PickedReviewer: ($, { threadId }) =>
      threadId === $.props.threadId ? $.model : $.run(showThread($.props.projectId, threadId)),
    PickedRun: ($, { run }) =>
      $.evolve({
        run,
        older: 0,
        pulls: false,
        attempts: false,
        inspector: false,
        review: false,
        artifact: null,
        browser: false,
        side: false,
      }),
    ClosedReview: ($) => $.evolve({ review: false }),
    ClosedPanes: ($) =>
      $.evolve({
        review: false,
        artifact: null,
        browser: false,
        side: false,
        pulls: false,
        attempts: false,
        inspector: false,
      }),
    OpenedPulls: ($) =>
      $.evolve({
        review: false,
        artifact: null,
        browser: false,
        side: false,
        pulls: true,
        attempts: false,
        inspector: false,
        menu: null,
      }),
    OpenedAttempts: ($) =>
      $.evolve({
        review: false,
        artifact: null,
        browser: false,
        side: false,
        pulls: false,
        attempts: true,
        inspector: false,
        menu: null,
      }),
    ToggledInspector: ($) =>
      $.evolve({
        review: false,
        artifact: null,
        browser: false,
        side: false,
        pulls: false,
        attempts: false,
        // Behind another pane it comes to the front.
        inspector: !(
          $.model.inspector &&
          $.model.artifact === null &&
          !$.model.review &&
          !$.model.browser &&
          !$.model.side
        ),
        menu: null,
      }),
    ToggledBrowser: ($) =>
      $.evolve({
        browser: !$.model.browser,
        side: false,
        artifact: null,
        review: false,
        menu: null,
      }),
    ClosedBrowser: ($) => $.evolve({ browser: false }),
    ToggledSide: ($) =>
      $.evolve({
        side: !$.model.side,
        browser: false,
        artifact: null,
        review: false,
        menu: null,
      }),
    ClosedSide: ($) => $.evolve({ side: false }),
    SignedIn: ($) =>
      $.evolve({ signIn: null }).run(resumeThread($.props.threadId, "Could not resume the thread")),
  },
  head: ({ queries, props }) => {
    // The address is that of the thread beside this chat.
    if ((props.split ?? null) !== null) return [];

    const view = viewOf(queries.feed);
    const summary = view?.summary ?? null;

    if (view === undefined || summary === null) return [];

    const project = Option.getOrNull(AsyncResult.value(queries.project));

    // A project's own chat, and a conversation, go by the project's name.
    const title = summary.kind === "orchestrator" ? project?.name : summary.title;

    if (title === undefined) return [];

    return [Head.title(view.settled && summary.state === "WaitingOnYou" ? `● ${title}` : title)];
  },
  subscriptions: ({ model, props, queries }) => [
    // While the answer stays unread, each return to the window counts, so a failed call is made again.
    Subscription.make("read-answer", viewOf(queries.feed)?.summary?.unread ?? null, (until) =>
      until === null
        ? Stream.empty
        : inFront.pipe(Stream.map(() => ThreadPageMessage.SawAnswer({ until }))),
    ),
    Subscription.make("linked", linkedAbove(props, viewOf(queries.feed)), (id) =>
      id === null ? Stream.empty : Stream.succeed(ThreadPageMessage.WantedLinked({ id })),
    ),
    // The message box is drawn again when the summary comes, and would lose the focus: a device
    // with no mouse does not give it back. So the words wait until then.
    Subscription.make(
      "words",
      (viewOf(queries.feed)?.summary ?? null) === null ? null : props.threadId,
      (to) =>
        to === null
          ? Stream.empty
          : wordsFor(to).pipe(Stream.map((text) => ThreadPageMessage.GotWords({ text }))),
    ),
    Subscription.make("keep-draft", model.draft, (draft) =>
      Stream.fromEffectDrain(keepDraft(props.threadId, draft)),
    ),
    Subscription.make("keep-answering", model.answering?.id ?? "", () =>
      Stream.fromEffectDrain(keepAnswering(props.threadId, model.answering)),
    ),
    HtmlSubscription.shortcuts(
      [
        // With a thread beside a project's chat, the side chat is about that thread.
        ...(SIDE_CHAT && (props.split ?? null) === null
          ? [{ key: ";", mod: true, whileTyping: true, message: ThreadPageMessage.ToggledSide() }]
          : []),
        ...(props.beside === true
          ? []
          : [
              { key: "'", mod: true, whileTyping: true, message: ThreadPageMessage.CycledDetail() },
            ]),
      ],
      { preventDefault: true },
    ),
  ],
  view: (h, model) => {
    const project = AsyncResult.getOrElse(h.queries.project, () => null);

    const merges = AsyncResult.getOrElse(h.queries.merges, () => EMPTY_MERGES);

    const threads = withMerged(
      AsyncResult.getOrElse(h.queries.threads, (): ReadonlyArray<ThreadSummary> => []),
      merges.records,
    );

    const me = AsyncResult.getOrElse(h.queries.me, () => null)?.member ?? null;

    // A shared project runs on the organization's keys only.
    const credentials = AsyncResult.getOrElse(
      project?.sharing === undefined ? h.queries.credentials : h.queries.teamCredentials,
      (): ReadonlyArray<Credential> => [],
    );

    /** What a thread runs on is not known yet, so it must not look as if nothing was chosen. */
    const choosing =
      AsyncResult.isInitial(h.queries.project) ||
      AsyncResult.isInitial(
        project?.sharing === undefined ? h.queries.credentials : h.queries.teamCredentials,
      );

    const modelSettings = AsyncResult.getOrElse(
      h.queries.modelSettings,
      () => EMPTY_MODEL_SETTINGS,
    );

    const reviews = listOf(h.queries.reviews);
    const original = originalOf(h.props.threadId, reviews, threads);

    const reviewingOf = (thread: ThreadSummary) =>
      AsyncResult.isInitial(h.queries.reviews) ? null : isInReview(thread, reviews, Date.now());

    /** The thread that the page is about. The Merge button beside it has the same facts. */
    const ownStatus = (thread: ThreadSummary, known: boolean) =>
      !known ||
      (hasOpenChange(thread) &&
        (AsyncResult.isInitial(h.queries.reviews) ||
          AsyncResult.isInitial(h.queries.merges) ||
          (storedCommits(thread).length > 0 && AsyncResult.isInitial(h.queries.storedChecks))))
        ? null
        : threadStatus(thread, listOf(h.queries.storedChecks), reviews, merges.queue, Date.now());

    const statusOf: StatusOf = (thread) =>
      thread === undefined ||
      (hasOpenChange(thread) &&
        ((thread.state === "ReadyForReview" && AsyncResult.isInitial(h.queries.panelReviews)) ||
          AsyncResult.isInitial(h.queries.merges) ||
          (storedCommits(thread).length > 0 && AsyncResult.isInitial(h.queries.panelChecks))))
        ? null
        : threadStatus(
            thread,
            listOf(h.queries.panelChecks),
            listOf(h.queries.panelReviews),
            merges.queue,
            Date.now(),
          );

    const read = reviews.find(({ reviewerId }) => reviewerId === h.props.threadId);

    const reviewer = read === undefined || original === null ? null : reviewerName(read, reviews);

    for (const review of reviews) authorOf.set(review.reviewerId, review.threadId);

    const place: CardPlace = { reviewer: original === null ? null : h.props.threadId };
    const beside = h.props.beside === true;

    const covered = model.artifact !== null || model.review || model.browser || model.side;
    const pulls = model.pulls && !covered;
    const inspector = model.inspector && !covered;

    /** The thread whose attempts are on show in place of the chat. */
    const compared = (thread: ThreadSummary) =>
      model.attempts && !covered && !pulls && !inspector && thread.attempt !== undefined;

    const tabs = (thread: ThreadSummary) =>
      threadTabs(h, {
        thread,
        project,
        shown: h.props.threadId,
        reviews,
        pane:
          model.artifact !== null
            ? "page"
            : model.review
              ? "changes"
              : model.browser
                ? "browser"
                : model.side
                  ? "side"
                  : pulls
                    ? "pulls"
                    : inspector
                      ? "inspector"
                      : compared(thread)
                        ? "attempts"
                        : null,
      });

    const gone =
      project?.orchestratorId !== h.props.threadId
        ? threadGone(h.props.projectId)
        : project.kind === "conversation"
          ? CHAT_GONE
          : PROJECT_GONE;

    const back = gone.way;

    return AsyncResult.match(h.queries.feed, {
      onInitial: () =>
        // From one tab to the next, only the chat has to load.
        original !== null
          ? h.section
              .class("thread", project !== null && `project-tint hue-${hueOf(project)}`)
              .children(
                header(
                  h,
                  original,
                  reviewer,
                  h.props.projectId,
                  project,
                  project?.name ?? "",
                  false,
                  detailsToggles(h),
                  {
                    menuOpen: false,
                    folderOpen: false,
                    renaming: null,
                    confirmDelete: false,
                    attempts: false,
                    details: false,
                  },
                  beside,
                  false,
                  false,
                  false,
                  beside ? tabs(original) : null,
                  ownStatus(original, !isLoading(h.queries.threads)),
                ),
                beside ? null : tabs(original),
                h.div
                  .class("thread-body")
                  .children(
                    h.div
                      .class("thread-main")
                      .children(h.div.class("page-loading").children("Loading thread")),
                    workerRail(
                      h,
                      original,
                      project,
                      credentials,
                      Date.now(),
                      choosing,
                      !isLoading(h.queries.threads),
                    ),
                  ),
              )
          : h.props.pending === undefined || h.props.pending === null
            ? h.div.class("page-loading").children("Loading thread")
            : pendingThread(h, h.props.pending, null),
      onFailure: (failure) =>
        failedScreen(
          h,
          { ...failureOf(failure, "This thread did not load"), again: "reload" },
          back,
        ),
      onSuccess: ({ value }) => {
        // The server may not know a chat that this page makes right now.
        if (value.fault === "missing" && (h.props.pending ?? null) === null)
          return failedScreen(h, gone, back);

        const pending =
          value.entries.length === 0 && h.props.pending !== undefined ? h.props.pending : null;

        const sending = notBack(model.sending, value).filter(
          ({ instead }) => !value.entries.some((entry) => entry.id === instead),
        );

        // As in the Threads tab: a change that merged is not offered for a merge again.
        const summary =
          value.summary && (withMerged([value.summary], merges.records)[0] ?? value.summary);

        const starting = h.props.pending ?? null;

        // A new chat's page is a conversation, titled from its message, before its project loads.
        const conversation = project === null ? starting !== null : project.kind === "conversation";

        const orchestrator = summary?.kind === "orchestrator" && !conversation;

        const readOnly = summary !== null && !takesMessages(summary.kind);

        // The kept summary can say that the thread waits, works or can merge when it does not now.
        const reviewing = summary === null || !value.settled ? null : reviewingOf(summary);
        const working = value.settled && summary?.state === "Working";
        const stateKnown = original === null ? value.settled : !isLoading(h.queries.threads);

        const status = summary === null ? null : ownStatus(original ?? summary, stateKnown);

        /** Without its checks, reviews and merges a change looks ready when it is not. */
        const subjectKnown = status !== null;

        const projectName = project?.name ?? (starting === null ? "" : chatTitle(starting.text));

        const now = Date.now();

        const runs = readOnly
          ? chatRuns(
              value.entries
                .filter(Entry.guards.User)
                .filter(({ relayed }) => relayed !== undefined),
              read,
              original === null ? [] : [...changesOf(original), ...earlierOf(original)],
              now,
            )
          : [];

        const picked = pickRun(runs, value.entries, model.run);
        /** The chat shows a run that ended, also while a newer one works. */
        const past = !picked.newest && runs.length > 0;

        const seen: ThreadView =
          past && summary !== null
            ? {
                ...value,
                summary: { ...summary, state: "Idle" },
                entries: picked.entries,
                live: null,
                making: undefined,
                fault: undefined,
              }
            : { ...value, entries: picked.entries };

        const effective =
          summary?.model ??
          (project === null ? null : modelOf(project, summary?.kind ?? "orchestrator"));

        const credential =
          effective === null
            ? undefined
            : credentials.find((item) => item.id === effective.credentialId);

        const picker = modelOptions(modelSettings, credentials, effective);

        // A reviewer's model is picked in the project's settings.
        const others = readOnly
          ? []
          : picker.options.filter((option) => option.value !== picker.current);

        const rows = model.slashClosed
          ? []
          : rowsOf(
              model.draft,
              AsyncResult.getOrElse(h.queries.catalog, () => []),
              AsyncResult.match(h.queries.customizations, {
                onInitial: () => [],
                onFailure: () => [],
                onSuccess: ({ value: found }) => found.items,
              }),
              summary?.kind === "worker" && !conversation,
              {
                files: AsyncResult.getOrElse(h.queries.repoFiles, (): ReadonlyArray<string> => []),
                storage: AsyncResult.match(h.queries.storage, {
                  onInitial: () => [],
                  onFailure: () => [],
                  onSuccess: ({ value: found }) =>
                    found.files.flatMap(({ path }) =>
                      path.startsWith(`${ATTACHMENTS_FOLDER}/`) ? [] : [path],
                    ),
                }),
                threads: threads.filter(
                  (thread) => thread.kind === "worker" && thread.id !== h.props.threadId,
                ),
                farstep: project?.sharing !== undefined,
              },
              // The project chat gives a goal to a thread. Another chat uses Claude Code's own command.
              summary?.kind === "orchestrator" && project?.kind !== "conversation"
                ? "Goal: "
                : credential?.provider === "claude-subscription"
                  ? "/goal "
                  : null,
              !orchestrator,
            );

        const storedChecks = AsyncResult.getOrElse(
          h.queries.storedChecks,
          (): ReadonlyArray<CheckSummary> => [],
        );

        const checksKnown =
          !AsyncResult.isInitial(h.queries.checks) &&
          // They are asked for only when a change is stored in Farstep.
          (!AsyncResult.isInitial(h.queries.storedChecks) ||
            summary === null ||
            storedCommits(original ?? summary).length === 0);

        const checks: ReadonlyArray<ShownCheck> = [
          ...AsyncResult.getOrElse(h.queries.checks, () => []),
          ...storedChecks.flatMap((item) =>
            item.checks.map((check) => ({ ...check, repository: item.repository })),
          ),
        ];

        const allKnown = knownEntries(value);
        const newest = value.entries.findLast(({ id }) => id !== value.live?.entryId);
        const readTo = furthest(model.readTo, value.readTo);
        const linked = linkedIn(hashOf(h.props));
        const tasks = tasksOf(allKnown);
        const background = summary?.background ?? [];
        // The task list says which task it is. A long command, or a wait, is what the line is for.
        const step = summary?.now === undefined || summary.now.kind === "task" ? null : summary.now;

        // A message such as `!ls`: a command for the workspace.
        const inShell = summary?.kind === "worker" && /^\s*!(?!\[)/.test(model.draft);

        const suggestion =
          value.settled && summary?.state === "Idle" && model.draft === ""
            ? AsyncResult.getOrElse(h.queries.suggestion, () => null)
            : null;

        // Without the list, each model has the levels that almost all have.
        const efforts = AsyncResult.match(h.queries.efforts, {
          onInitial: () => null,
          onFailure: (): ReadonlyArray<ModelEfforts> => [],
          onSuccess: ({ value: known }) => known,
        });

        const controls = AsyncResult.match(h.queries.controls, {
          onInitial: () => null,
          onFailure: () => null,
          onSuccess: ({ value: layers }) =>
            resolveControls(layers.general, layers.project, layers.chat),
        });

        const empty = model.draft.trim() === "" && model.files.length === 0;

        const active = Math.min(model.slashIndex, Math.max(0, rows.length - 1));

        const pages = addedTabs(project, workflowsOf(h.queries.workflows));
        const railTab = tabOnShow(model.railTab, pages);
        const page = pageOf(railTab, project?.tabs ?? []);

        /** What stands in place of the chat. */
        const middle =
          summary !== null && compared(original ?? summary)
            ? attemptsPage
            : inspector
              ? () =>
                  Inspector(h, {
                    key: `inspector-${h.props.threadId}`,
                    props: { threadId: h.props.threadId },
                  })
              : pulls
                ? pullsPage
                : null;

        const screen = project?.screens?.find(({ id }) => `screen:${id}` === railTab);

        const split = h.props.split ?? null;

        const panelShown =
          orchestrator && model.artifact === null && !model.side && model.railTab !== null;

        // Another panel in its place hides the thread's own, whatever the person chose before.
        const details =
          model.artifact !== null || model.review || model.browser || model.side
            ? false
            : model.details;

        const section = readOnly
          ? h.section
          : h.section.onMount(
              FilesNear().pipe(Mount.map((here) => ThreadPageMessage.DraggedFiles({ here }))),
            );

        // Under a sheet the message box takes no files.
        const takesFiles = !readOnly && !model.share && !model.change && model.signIn === null;

        // A file dropped anywhere on the thread, also on its bar, goes to the message box, and the
        // thread says so (`dropHint`).
        const thread = takesFiles
          ? section
              .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
              .on("dragenter", ThreadPageMessage.DraggedOver({ over: true }))
              .on("dragleave", ThreadPageMessage.DraggedOver({ over: false }))
              .on("drop", ({ files }) => ThreadPageMessage.AddedFiles({ files }))
          : section;

        return thread
          .class(
            "thread",
            // A thread beside the chat has the panel's place, and its full screen.
            (panelShown || split !== null) && model.panelFull && "panel-full",
            model.artifact?.full === true && "page-full",
            details !== null && (details ? "details-open" : "details-closed"),
            project !== null && !conversation && `project-tint hue-${hueOf(project)}`,
          )
          .attr("data-thread", h.props.threadId)
          .children(
            takesFiles ? dropHint(h, model) : null,
            summary === null
              ? null
              : header(
                  h,
                  original ?? summary,
                  // The pull requests are of the thread, also when its reviewer's page shows them.
                  pulls || compared(original ?? summary) ? null : reviewer,
                  h.props.projectId,
                  project,
                  projectName,
                  conversation,
                  // An open artifact stands in the panel's place, with its own bar. Over a thread
                  // beside the chat the panel's bar is always there.
                  orchestrator && (model.artifact === null || split !== null)
                    ? panelHead(h, {
                        tab: split === null ? railTab : (railTab ?? "threads"),
                        pages,
                        picked: model.railPicked,
                        full: model.panelFull,
                        count: forPerson(threads, {
                          merges,
                          checks: listOf(h.queries.panelChecks),
                          reviews: listOf(h.queries.panelReviews),
                          now: Date.now(),
                        }),
                      })
                    : orchestrator
                      ? null
                      : detailsToggles(h),
                  {
                    menuOpen: model.menu === THREAD_MENU,
                    folderOpen: model.menu === FOLDER_MENU,
                    renaming: model.renaming,
                    confirmDelete: model.confirmDelete,
                    attempts: model.askAttempts,
                    details: details === true,
                  },
                  beside,
                  model.browser,
                  inspector,
                  model.side,
                  beside && ((!conversation && !orchestrator) || inspector)
                    ? tabs(original ?? summary)
                    : null,
                  status,
                ),
            // Without other parts, a chat has tabs only while the inspector is open.
            summary === null || ((conversation || orchestrator) && !inspector) || beside
              ? null
              : tabs(original ?? summary),
            h.div
              .class(
                "thread-body",
                (model.artifact !== null || model.review || model.browser || model.side) &&
                  "thread-body-artifact",
                model.review && "thread-body-review",
              )
              .children(
                middle !== null && summary !== null
                  ? middle(
                      h,
                      original ?? summary,
                      {
                        checks: checksKnown ? checks : null,
                        records: merges.records,
                        reviews,
                        standing: subjectKnown
                          ? standing(original ?? summary, storedChecks, reviews, merges.queue, now)
                          : { text: "Loading", tone: null },
                        reviewing: subjectKnown ? reviewingOf(original ?? summary) : null,
                        press: subjectKnown
                          ? mergePress(
                              original ?? summary,
                              merges,
                              mergeWords(changesOf(original ?? summary)).label,
                              reviewingOf(original ?? summary),
                            )
                          : undefined,
                      },
                      place,
                      now,
                    )
                  : h.div.class("thread-main").children(
                      readOnly
                        ? runBar(h, {
                            runs,
                            run: picked.run,
                            past,
                            reviews,
                            shown: h.props.threadId,
                          })
                        : null,
                      h.div
                        .key(`chat-${past ? (picked.run?.id ?? "") : ""}`)
                        .class("thread-scroll")
                        .attr("data-settled", value.settled ? "" : undefined)
                        .attr("data-read", readOnly ? undefined : (readTo ?? undefined))
                        .attr("data-last", readOnly ? undefined : newest?.id)
                        .attr("data-show", linked ?? undefined)
                        .onMount(
                          ReadingPlace({ threadId: h.props.threadId }).pipe(
                            Mount.map((id) => ThreadPageMessage.ReadTo({ id })),
                          ),
                        )
                        .children(
                          h.div
                            .class("transcript", orchestrator && "transcript-chat")
                            .onMount(GlideOnGrowth())
                            .children(
                              pending === null ? null : pendingBlock(h, pending),
                              pending === null || summary?.state === "Working"
                                ? null
                                : activityLine(h, "Thinking"),
                              value.settled &&
                                value.entries.length === 0 &&
                                pending === null &&
                                sending.length === 0
                                ? orchestrator && project !== null
                                  ? projectStart(h, project, me?.name ?? "")
                                  : h.div
                                      .class("thread-empty")
                                      .children(
                                        h.h2
                                          .class("thread-empty-title")
                                          .children("No messages yet"),
                                        h.p.children(
                                          orchestrator || conversation
                                            ? "Write the first one."
                                            : readOnly
                                              ? "The review has not started yet."
                                              : "Write to this worker directly.",
                                        ),
                                      )
                                : null,
                              ...(orchestrator
                                ? chatTranscript(
                                    h,
                                    h.props.projectId,
                                    h.props.threadId,
                                    value,
                                    threads,
                                    {
                                      ...model,
                                      readTo,
                                      me: me?.id ?? null,
                                      project,
                                      statusOf,
                                      working: summary?.state === "Working",
                                      others,
                                    },
                                    model.artifact,
                                  )
                                : transcript(
                                    h,
                                    h.props.projectId,
                                    h.props.threadId,
                                    seen,
                                    threads,
                                    credentials,
                                    model.artifact,
                                    {
                                      ...model,
                                      readTo,
                                      me: me?.id ?? null,
                                      project,
                                      statusOf,
                                      readOnly,
                                      others,
                                    },
                                  )),
                              working && !past
                                ? step === null
                                  ? activityLine(h, activityOf(value), turnStart(allKnown))
                                  : activityLine(h, step.title, step.startedAt, step.usualMs)
                                : null,
                              ...(orchestrator && !conversation && value.settled && !past
                                ? threadAsks(h, h.props.projectId, threads, h.props.split ?? null)
                                : []),
                              past || pending !== null ? null : loadingLine(h, value),
                              ...waitingMessages(
                                h,
                                h.props.projectId,
                                summary?.waiting ?? [],
                                me?.id ?? null,
                              ),
                              // Under the last message, where the person looks for the answer.
                              // An error at the end of the chat says it already.
                              summary === null ||
                                past ||
                                choosing ||
                                !value.settled ||
                                endsWithFault(value.entries)
                                ? null
                                : waitingBanner(
                                    h,
                                    summary,
                                    value.entries,
                                    credential !== undefined,
                                    project?.sharing === undefined
                                      ? null
                                      : { admin: me?.role === "admin" },
                                  ),
                              ...sendingMessages(h, h.props.projectId, sending),
                            ),
                        ),
                      h.form
                        .class("composer-dock")
                        .on("submit", ThreadPageMessage.SubmittedDraft(), {
                          preventDefault: true,
                        })
                        .children(
                          // A chat has cards of the full width here, and the arrow stands over them.
                          orchestrator ? jumpToLatest(h) : null,
                          orchestrator && project !== null
                            ? AutoNoticeCard(h, {
                                key: `auto-notice-${project.id}`,
                                props: { projectId: project.id },
                              })
                            : null,
                          orchestrator && project !== null
                            ? PrinciplesOffer(h, {
                                key: `principles-${project.id}`,
                                props: { projectId: project.id },
                                onEmit: {
                                  Opened: ({ threadId }) =>
                                    ThreadPageMessage.OpenedThread({ threadId }),
                                },
                              })
                            : null,
                          h.div
                            .class("dock-status")
                            .children(
                              working && tasks.length > 0 ? taskList(h, tasks) : null,
                              summary === null ||
                                !value.settled ||
                                (changesOf(summary).length === 0 && background.length === 0)
                                ? null
                                : h.div
                                    .class("pr-chips")
                                    .children(
                                      background.length === 0
                                        ? null
                                        : backgroundChip(h, background, (callId) =>
                                            value.entries.flatMap((entry) =>
                                              Entry.guards.ToolCall(entry) &&
                                              entry.parent === callId
                                                ? [stepNameOf(entry)]
                                                : [],
                                            ),
                                          ),
                                      changeChip(h, summary, storedChecks, reviews, merges.queue),
                                      hasOpenChange(summary)
                                        ? mergeButton(h, summary, reviewing, "chip")
                                        : null,
                                    ),
                              orchestrator ? null : jumpToLatest(h),
                            ),
                          orchestrator && (project?.buttons?.length ?? 0) > 0
                            ? h.div
                                .class("composer-buttons")
                                .children(
                                  (project?.buttons ?? []).map(({ label, message }) =>
                                    h.button
                                      .key(label)
                                      .class("composer-button")
                                      .attr("type", "button")
                                      .attr("title", message)
                                      .on("click", ThreadPageMessage.ClickedButton({ message }))
                                      .children(label),
                                  ),
                                )
                            : null,
                          readOnly
                            ? h.div.class("composer-floor").children(
                                ReviewerBar(h, {
                                  key: `reviewer-${h.props.threadId}`,
                                  props: {
                                    projectId: h.props.projectId,
                                    threadId: h.props.threadId,
                                    working: summary?.state === "Working",
                                  },
                                }),
                                model.notice === null
                                  ? null
                                  : h.div
                                      .class("composer-foot")
                                      .children(
                                        h.span
                                          .class("composer-notice")
                                          .attr("role", "alert")
                                          .children(model.notice),
                                      ),
                              )
                            : h.div.class("composer-floor").children(
                                h.div.class("composer").children(
                                  model.prompt === null ? null : promptForm(h, model.prompt),
                                  rows.length === 0
                                    ? null
                                    : slashMenu(h, rows, active, (item) =>
                                        ThreadPageMessage.PickedSlash({ item }),
                                      ),
                                  model.answering === null
                                    ? null
                                    : answeringCard(h, model.answering),
                                  stagedFiles(h, h.props.projectId, model.files, (file) =>
                                    ThreadPageMessage.RemovedFile({ file }),
                                  ),
                                  h.div.class("composer-row").children(
                                    PlusMenu(h, {
                                      key: `plus-${h.props.threadId}`,
                                      props: {
                                        projectId: h.props.projectId,
                                        threadId: h.props.threadId,
                                        shell:
                                          summary?.kind === "worker" &&
                                          summary.folder === undefined,
                                      },
                                      onEmit: {
                                        Files: ({ files }) =>
                                          ThreadPageMessage.AddedFiles({ files }),
                                        Started: ({ text }) =>
                                          ThreadPageMessage.StartedToken({ text }),
                                      },
                                    }),
                                    h.textarea
                                      .class("composer-input")
                                      .onMount(ComposerFocus())
                                      .attr("rows", "1")
                                      .attr(
                                        "placeholder",
                                        suggestion ??
                                          (orchestrator
                                            ? project?.sharing?.replies === "mention"
                                              ? `Message ${projectName}, or @Farstep for an answer`
                                              : `Message ${projectName}`
                                            : conversation
                                              ? "Reply"
                                              : "Reply to this thread"),
                                      )
                                      .attr(
                                        "aria-label",
                                        orchestrator
                                          ? `Message ${projectName}`
                                          : "Reply to this thread",
                                      )
                                      .value(model.draft)
                                      .on("input", ({ value: text }) =>
                                        ThreadPageMessage.TypedDraft({ text, at: Date.now() }),
                                      )
                                      .on("focus", () =>
                                        ThreadPageMessage.FocusedComposer({ at: Date.now() }),
                                      )
                                      .on(
                                        "paste",
                                        (pasted) => {
                                          const files = filesOfPaste(
                                            pasted,
                                            model.draft,
                                            model.files,
                                          );

                                          return files.length > 0
                                            ? ThreadPageMessage.AddedFiles({ files })
                                            : undefined;
                                        },
                                        { preventDefault: true },
                                      )
                                      .on(
                                        "keydown",
                                        ({ key, shift, composing }) => {
                                          const row = rows[active];

                                          if (row !== undefined && !composing) {
                                            if (key === "ArrowDown")
                                              return ThreadPageMessage.MovedSlash({ delta: 1 });

                                            if (key === "ArrowUp")
                                              return ThreadPageMessage.MovedSlash({ delta: -1 });

                                            if (key === "Escape")
                                              return ThreadPageMessage.ClosedSlash();

                                            if ((key === "Enter" && !shift) || key === "Tab")
                                              return ThreadPageMessage.PickedSlash({
                                                item: row.item,
                                              });
                                          }

                                          if (key === "Escape" && !composing) {
                                            if (model.menu !== null)
                                              return ThreadPageMessage.ClosedMenu();

                                            if (working) return ThreadPageMessage.ClickedStop();
                                          }

                                          if (
                                            key === "Tab" &&
                                            !shift &&
                                            empty &&
                                            suggestion !== null
                                          )
                                            return ThreadPageMessage.ChangedDraft({
                                              text: suggestion,
                                            });

                                          if (key === "ArrowUp" && empty && !composing)
                                            return ThreadPageMessage.RecalledLast();

                                          return key === "Enter" && !shift && !composing
                                            ? ThreadPageMessage.SubmittedDraft()
                                            : undefined;
                                        },
                                        { preventDefault: true },
                                      ),
                                    suggestion !== null && empty
                                      ? h.button
                                          .key("suggested")
                                          .class("composer-tab")
                                          .attr("type", "button")
                                          .attr("tabindex", "-1")
                                          .attr("aria-label", `Use the suggestion: ${suggestion}`)
                                          .on(
                                            "click",
                                            ThreadPageMessage.StartedToken({ text: suggestion }),
                                          )
                                          .children("Tab")
                                      : null,
                                    hasVoiceInput(hearsWith(credentials))
                                      ? VoiceInput(h, {
                                          key: "voice-input",
                                          props: { cloud: hearsWith(credentials) },
                                          onEmit: {
                                            Heard: ({ text }) =>
                                              ThreadPageMessage.Dictated({ text, error: null }),
                                            Failed: ({ reason }) =>
                                              ThreadPageMessage.Dictated({
                                                text: "",
                                                error: reason,
                                              }),
                                          },
                                        })
                                      : null,
                                    working && empty
                                      ? h.button
                                          .key("stop")
                                          .class("send-button stop-button")
                                          .attr("type", "button")
                                          .attr("aria-label", "Stop")
                                          .attr("title", "Stop (Esc)")
                                          .on("click", ThreadPageMessage.ClickedStop())
                                          .children(h.span.class("stop-square"))
                                      : h.button
                                          .key("send")
                                          .class("send-button")
                                          .attr("type", "submit")
                                          .attr("aria-label", "Send")
                                          .disabled(empty)
                                          .children(icon(h, "arrowUp", 16, 2.4)),
                                  ),
                                ),
                                h.div.class("composer-foot").children(
                                  model.notice === null &&
                                    !inShell &&
                                    !orchestrator &&
                                    isAlmostFull(summary?.context)
                                    ? h.div
                                        .class("composer-almost-full")
                                        .children(
                                          h.span.children("Context is almost full."),
                                          h.button
                                            .class("link-button")
                                            .attr("type", "button")
                                            .on("click", ThreadPageMessage.ClickedCompact())
                                            .children("Compact now"),
                                        )
                                    : null,
                                  model.notice === null
                                    ? null
                                    : h.span
                                        .class("composer-notice")
                                        .attr("role", "alert")
                                        .children(model.notice),
                                  model.notice === null && inShell
                                    ? h.span
                                        .class("composer-hint")
                                        .children(
                                          "Runs in the workspace. The agent sees the output.",
                                        )
                                    : null,
                                  h.span.class("spacer"),
                                  summary === null ||
                                    choosing ||
                                    AsyncResult.isInitial(h.queries.modelSettings)
                                    ? null
                                    : modelPicker(
                                        h,
                                        summary,
                                        project,
                                        credentials,
                                        modelSettings,
                                        // In a project chat the model chooses its effort.
                                        orchestrator || controls === null || efforts === null
                                          ? undefined
                                          : { known: efforts, wanted: controls.effort },
                                      ),
                                  summary === null
                                    ? null
                                    : UsageRing(h, {
                                        key: `usage-${h.props.threadId}`,
                                        props: {
                                          context: summary.context ?? null,
                                          spend: summary.spend ?? null,
                                          credentialId: effective?.credentialId ?? null,
                                          model: effective?.model ?? null,
                                          runsHref: runsHref(summary),
                                          compacts: !orchestrator,
                                        },
                                        onEmit: {
                                          Compact: () => ThreadPageMessage.ClickedCompact(),
                                          Inspect: () => ThreadPageMessage.ToggledInspector(),
                                        },
                                      }),
                                ),
                              ),
                        ),
                    ),
                model.artifact !== null
                  ? ArtifactPanel(h, {
                      key: `panel-${model.artifact.artifactId}-${model.artifact.version}`,
                      props: {
                        projectId: h.props.projectId,
                        artifactId: model.artifact.artifactId,
                        version: versionToOpen(value.entries, model.artifact),
                        standalone: false,
                        full: model.artifact.full,
                        dataRevision: dataChanges(value.entries),
                        sought: model.artifact.sought,
                      },
                      onEmit: {
                        Closed: () => ThreadPageMessage.ClosedArtifact(),
                        ToggledFull: () => ThreadPageMessage.ToggledArtifactFull(),
                      },
                    })
                  : model.review
                    ? ReviewPanel(h, {
                        key: `review-${h.props.threadId}-${reviewedOf(summary, model.reviewOf) ?? ""}-${model.reviewChange ?? ""}`,
                        props: {
                          projectId: h.props.projectId,
                          threadId: h.props.threadId,
                          repository: reviewedOf(summary, model.reviewOf),
                          change: model.reviewChange,
                          changes: changesToRead(summary),
                          picked: pickedChange(summary, model.reviewOf, model.reviewChange),
                          pushed: summary !== null && changesOf(summary).length > 0,
                          ...explainable(summary, model.reviewOf),
                          merge:
                            model.reviewChange === null &&
                            summary !== null &&
                            summary.state === "ReadyForReview" &&
                            reviewing !== null &&
                            hasOpenChange(summary)
                              ? {
                                  ...mergeWords(changesOf(summary)),
                                  reviewing,
                                }
                              : null,
                        },
                        // The sent review shows in the chat, so the pane gives the room back.
                        onEmit: {
                          Closed: () => ThreadPageMessage.ClosedReview(),
                          Sent: () => ThreadPageMessage.ClosedPanes(),
                          Merged: ({ now: atOnce }) =>
                            ThreadPageMessage.MergedFromReview({ now: atOnce }),
                          Picked: (change) => ThreadPageMessage.OpenedReview(change),
                          OpenedPage: (opened) => ThreadPageMessage.OpenedArtifact(opened),
                        },
                      })
                    : model.browser
                      ? BrowserPanel(h, {
                          key: `browser-${h.props.threadId}`,
                          props: { threadId: original?.id ?? h.props.threadId },
                          onEmit: { Closed: () => ThreadPageMessage.ClosedBrowser() },
                        })
                      : model.side
                        ? SideChat(h, {
                            key: `side-${h.props.threadId}`,
                            props: { threadId: h.props.threadId, sends: !readOnly },
                            onEmit: { Closed: () => ThreadPageMessage.ClosedSide() },
                          })
                        : summary === null || conversation
                          ? null
                          : orchestrator
                            ? railTab === null
                              ? null
                              : page !== undefined
                                ? pageRail(h, h.props.projectId, page, model.railPicked)
                                : screen !== undefined
                                  ? screenRail(h, h.props.projectId, screen, model.railPicked)
                                  : railTab === "context"
                                    ? contextRail(h, h.props.projectId, model.railPicked, now)
                                    : railTab === "issues"
                                      ? issuesRail(h, h.props.projectId, model.railPicked, now)
                                      : railTab === "workflows"
                                        ? workflowsRail(h, h.props.projectId, model.railPicked, now)
                                        : threadsRail(h, h.props.projectId, model.railPicked, now)
                            : workerRail(
                                h,
                                original ?? summary,
                                project,
                                credentials,
                                now,
                                choosing,
                                stateKnown,
                                original === null ? starterOf(allKnown, threads) : undefined,
                              ),
              ),
            panelShown && !model.panelFull ? resizer(h, "panel", "Resize the side panel") : null,
            model.menu === null
              ? null
              : h.button
                  .class("menu-scrim")
                  .attr("type", "button")
                  .attr("aria-label", "Close menu")
                  .attr("tabindex", "-1")
                  .on("click", ThreadPageMessage.ClosedMenu()),
            model.share
              ? shareSheet(
                  h,
                  {
                    title: "Share or export",
                    share: AsyncResult.getOrElse(h.queries.shareLink, () => null),
                    loading: AsyncResult.isInitial(h.queries.shareLink),
                    copied: model.copied === "share",
                  },
                  {
                    close: ThreadPageMessage.ClosedShare(),
                    make: ThreadPageMessage.ClickedMakeLink(),
                    unshare: ThreadPageMessage.ClickedUnshare(),
                    copy: (url) => ThreadPageMessage.ClickedCopyShare({ url }),
                  },
                  exportRow(h, summary?.title ?? projectName, value),
                )
              : null,
            model.change && summary?.change !== undefined
              ? changeSheet(
                  h,
                  summary.change,
                  AsyncResult.getOrElse(h.queries.changeDiff, () => null),
                )
              : null,
            model.signIn === null || credential === undefined
              ? null
              : h.div.class("sheet-layer").children(
                  h.button
                    .class("sheet-scrim")
                    .attr("aria-label", "Close")
                    .on("click", ThreadPageMessage.ClosedSignIn()),
                  h.div
                    .class("auth-sheet")
                    .onMount(LayerFocus())
                    .attr("role", "dialog")
                    .attr("aria-modal", "true")
                    .attr("aria-labelledby", "auth-sheet-title")
                    .children(
                      h.span.class("sheet-grip").attr("aria-hidden", "true"),
                      providerLogo(h, credential.provider),
                      h.h2
                        .class("auth-sheet-title")
                        .attr("id", "auth-sheet-title")
                        .children(`Sign in to ${providerName[credential.provider]} again`),
                      h.p
                        .class("auth-sheet-text")
                        .children(
                          "The thread is paused and its work is pushed. It picks up where it stopped once you sign in.",
                        ),
                      AuthFlow(h, {
                        key: `sheet-${model.signIn}`,
                        props: {
                          provider: credential.provider,
                          label: credential.label,
                          renew: credential.id,
                          method: "browser",
                          team: false,
                          attempt: model.signIn,
                        },
                        onEmit: {
                          Closed: () => ThreadPageMessage.ClosedSignIn(),
                          Finished: () => ThreadPageMessage.SignedIn(),
                          Retry: () => ThreadPageMessage.ClickedSignIn(),
                        },
                      }),
                      h.a
                        .class("button auth-sheet-other")
                        .attr("href", AppRoute.Models.href())
                        .children("Use another credential"),
                    ),
                ),
          );
      },
    });
  },
});

export const ThreadPage = ThreadPageNoDeps.pipe(
  Component.provide([
    ThreadFeed.layer,
    SendWithFiles.layer,
    StopThread.layer,
    WarmThread.layer,
    SendNow.layer,
    RemoveWaiting.layer,
    React.layer,
    ResolveThread.layer,
    RenameThread.layer,
    ReadThread.layer,
    StarThread.layer,
    DeleteThread.layer,
    LandThread.layer,
    DisconnectFolder.layer,
    SetAutoFix.layer,
    ResumeThread.layer,
    SetThreadModel.layer,
    ShareThread.layer,
    UnshareThread.layer,
    UpdateProject.layer,
    SetArtifactTab.layer,
    ReadPagesAgain.layer,
    GetThreadShare.layer,
    ForkThread.layer,
    SendInstead.layer,
    GoOnInCopy.layer,
    GetProject.layer,
    ListThreads.layer,
    ListWorkflows.layer,
    ListReviews.layer,
    ListCredentials.layer,
    ListTeamCredentials.layer,
    GetModelSettings.layer,
    ListModelEfforts.layer,
    GetMe.layer,
    ListChecks.layer,
    ListPullRequestChecks.layer,
    GetMerges.layer,
    QueueMerge.layer,
    GetChangeDiff.layer,
    ListMcpCatalog.layer,
    GetControls.layer,
    SetControls.layer,
    ListRepoFiles.layer,
    SuggestNext.layer,
    ListFiles.layer,
    ListCustomizations.layer,
    GetMcpPrompt.layer,
    CompleteMcpArgument.layer,
  ]),
);
