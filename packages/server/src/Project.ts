import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  Controls,
  type ControlsPatch,
  patchControls,
  resolveControls,
} from "@farstep/contract/Controls";
import type { ExplainSettings } from "@farstep/contract/Explain";
import {
  EMPTY_MODEL_SETTINGS,
  type ModelChoice,
  offerFor,
  offerOfOtherVendor,
  offersOf,
} from "@farstep/contract/Credential";
import {
  Automation,
  type AutomationDraft,
  type EventDraft,
  OUTSIDE,
} from "@farstep/contract/Automation";
import type { ThreadFolder } from "@farstep/contract/Folder";
import { AutomationId, IssueId, McpConnectionId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  CONTEXT_HOST,
  activityOf,
  type ProjectIcon,
  type ProjectRef,
  hasGitHubComments,
  takesMessages,
  mayOpen,
  MemoryFile,
  modelOf,
  ProjectFile,
  ProjectSharing,
  ProjectKind,
  type ProjectTab,
  withTab,
  type McpGateway,
  Project as ProjectInfo,
  STORAGE_QUOTA_BYTES,
  type ProjectStorage,
  Repository,
  isOnGitHub,
  repositoryHost,
  serverOf,
  tabOf,
  threadLimitOf,
} from "@farstep/contract/Project";
import {
  type ArtifactDataRequest,
  ArtifactId,
  type ArtifactTool,
  type ArtifactToolGrant,
  type CommentChange,
  type DocumentComment,
  parseArtifactTools,
} from "@farstep/contract/Artifact";
import { AgentEdit, AUTOMATION_TARGET, INSTRUCTIONS_TARGET } from "@farstep/contract/AgentEdit";
import {
  Customization,
  ClaudeSettings,
  EMPTY_SETTINGS,
  kindOf,
  parseCustomization,
  parseSettings,
  type ProjectCustomization,
} from "@farstep/contract/Customization";
import { DEFAULT_SIZE, parseEnv, type WorkspaceSize } from "@farstep/contract/Environment";
import { DEFAULT_COMMIT, preferencesPrompt } from "@farstep/contract/Preferences";
import { MAX_RUNS, MessageSource, Run } from "@farstep/contract/Run";
import { UsageRow } from "@farstep/contract/Usage";
import * as BackupParts from "./lib/BackupParts.ts";
import * as Diff from "./lib/Diff.ts";
import * as Runs from "./lib/Runs.ts";
import {
  type Finding,
  openProblems,
  type Proof,
  type ReviewAgent,
} from "@farstep/contract/ReviewAgent";
import { MergeAllowed, type MergeGrant, type MergeRule } from "@farstep/contract/Merge";
import { hasOpenChange, Issue, issueTask, sortIssues } from "@farstep/contract/Issue";
import {
  ATTACHMENTS_FOLDER,
  type Attempt,
  attemptsProblem,
  attemptTitle,
  Author,
  Entry,
  isTrying,
  rivalsOf,
  taskTitle,
  ThreadSummary,
  type Attachment,
  type Forwarded,
  type Notification,
  type ReplyTo,
  type SentComments,
  autoFixes,
  changesOf,
  sameRepo,
  shellCommand,
  fromOutside,
  snippetOf,
  taskFrom,
} from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as ArtifactData from "./lib/ArtifactData.ts";
import * as ArtifactStore from "./lib/ArtifactStore.ts";
import type * as ArtifactsMcp from "./lib/ArtifactsMcp.ts";
import * as ArtifactTools from "./lib/ArtifactTools.ts";
import * as PageCheck from "./lib/PageCheck.ts";
import * as AgentEdits from "./lib/AgentEdits.ts";
import * as AgentFiles from "./lib/AgentFiles.ts";
import * as Attempts from "./lib/Attempts.ts";
import * as Artifacts from "./lib/Artifacts.ts";
import * as Documents from "./lib/Documents.ts";
import * as EventActions from "./lib/EventActions.ts";
import * as Extensions from "./lib/Extensions.ts";
import * as Screens from "./lib/Screens.ts";
import * as Explanations from "./lib/Explanations.ts";
import * as Automations from "./lib/Automations.ts";
import * as Events from "./lib/Events.ts";
import * as Inbox from "./lib/Inbox.ts";
import { isUnread } from "@farstep/contract/Inbox";
import * as Keys from "./lib/Keys.ts";
import * as EarlyAllow from "./lib/EarlyAllow.ts";
import * as Checks from "./lib/Checks.ts";
import * as Kv from "./lib/Kv.ts";
import * as CiClient from "./lib/CiClient.ts";
import * as Crypto from "./lib/Crypto.ts";
import * as Lifecycle from "./lib/Lifecycle.ts";
import * as GitHubMention from "./lib/GitHubMention.ts";
import * as Linear from "./lib/Linear.ts";
import { CARDS_SERVER } from "@farstep/contract/Card";
import type { PreviewKey } from "@farstep/contract/Cloudflare";
import { FILES_SERVER } from "./lib/FilesMcp.ts";
import { PROJECT_SERVER, type Remembered } from "./lib/ProjectMcp.ts";
import {
  defaultsOf,
  MERGES_SECTION,
  mergesPrompt,
  topicOf,
  topics,
  SUBJECTS,
} from "./lib/ProjectRules.ts";
import { LINEAR_SERVER } from "@farstep/contract/Linear";
import * as Redacted from "effect/Redacted";
import * as McpConnections from "./lib/McpConnections.ts";
import * as Gateway from "./lib/McpGateway.ts";
import * as McpEvents from "./lib/McpEvents.ts";
import type { FileChange as GitFileChange } from "./lib/Git.ts";
import * as Feedback from "./lib/Feedback.ts";
import * as Learn from "./lib/Learn.ts";
import * as Memory from "./lib/Memory.ts";
import * as MemoryRepo from "./lib/MemoryRepo.ts";
import * as Pages from "./lib/Pages.ts";
import * as Principles from "./lib/Principles.ts";
import type { PrinciplesFile } from "@farstep/contract/Principles";
import * as PeerMessages from "./lib/PeerMessages.ts";
import * as Settled from "./lib/Settled.ts";
import * as SmallModel from "./lib/SmallModel.ts";
import * as DefaultModels from "./lib/DefaultModels.ts";
import * as ModelRoute from "./lib/ModelRoute.ts";
import * as Prompt from "./lib/Prompt.ts";
import type * as AutoMode from "./lib/AutoMode.ts";
import * as MergeQueue from "./lib/MergeQueue.ts";
import * as Places from "./lib/Places.ts";
import * as MergeSeen from "./lib/MergeSeen.ts";
import * as HandBack from "./lib/HandBack.ts";
import * as News from "./lib/News.ts";
import * as DeploymentSecrets from "./lib/DeploymentSecrets.ts";
import * as PreviewKeys from "./lib/PreviewKeys.ts";
import * as Replies from "./lib/Replies.ts";
import * as Report from "./lib/Report.ts";
import * as Reviews from "./lib/Reviews.ts";
import * as ReviewAgents from "./lib/ReviewAgents.ts";
import * as ReviewTests from "./lib/ReviewTests.ts";
import * as ReadyWorkspace from "./lib/ReadyWorkspace.ts";
import * as Routing from "./lib/Routing.ts";
import * as SystemOne from "./lib/SystemOne.ts";
import Credential from "./Credential.ts";
import Owner from "./Owner.ts";
import * as Auth from "./lib/Auth.ts";
import * as Spaces from "./lib/Spaces.ts";
import * as Team from "./lib/Team.ts";
import { textKey } from "./lib/TextKey.ts";
import type { WorkflowStart } from "@farstep/contract/Workflow";
import * as ThreadSetup from "./lib/ThreadSetup.ts";
import * as CodeMode from "./lib/CodeMode.ts";
import * as WorkflowProgram from "./lib/WorkflowProgram.ts";
import * as Workflows from "./lib/Workflows.ts";
import Thread, { type TurnContext } from "./Thread.ts";

/** Moves the reviews of one thread's change on; set once the reviews exist. */
/** A thread that reads the change of another one: what it is told, its model and the commit. */
interface Reader {
  readonly role: string;
  /** The owner's choice for it; null: none. */
  readonly model: ModelChoice | null;
  /** With no choice: a model from another vendor than the one that made the change. */
  readonly otherVendor: boolean;
  /** The name of a model, as an agent file gives it. */
  readonly modelName: string | null;
  readonly target: ReviewAgents.Target;
}

const readerOf = (agent: ReviewAgent, target: ReviewAgents.Target): Reader => ({
  role: ReviewAgents.role(agent),
  model: agent.model,
  otherVendor: agent.otherVendor === true,
  modelName: agent.modelName ?? null,
  target,
});

/** The run of a workflow that a look is for. */
interface WorkflowJob {
  readonly runId: string;
}

interface WorkflowRunner {
  run: (runId: string) => Effect.Effect<void, never, RuntimeContext>;
}

/** Moves the tests of the review agents on; set once they exist. */
interface TestRunner {
  run: (test: string) => Effect.Effect<void, never, RuntimeContext>;
}

interface ReviewRunner {
  run: (threadId: ThreadId) => Effect.Effect<void, never, RuntimeContext>;
}

/** The worker that waits for a thread, and what it heard of it last (lib/HandBack.ts). */
const Awaited = Schema.Struct({ by: ThreadId, told: Schema.NullOr(Schema.String) });

/** Workflows that one chat's agent starts in an hour. */
const WORKFLOW_START_LIMIT = 10;

const awaitedKey = (threadId: string) => `awaited:${threadId}`;

/** The attempt that the owner kept, while the others are being closed. */
const Kept = Schema.Struct({ threadId: ThreadId, tries: Schema.Number });

const keptKey = (group: string) => `attempts:${group}`;

/** A Git host can be down for some minutes. */
const CLOSE_TRIES = 5;

/** In a failure that the merge queue deals with, so that no second agent starts on it. */
const TAKEN_BACK =
  "Farstep has a thread that takes this merge back already. Start no other thread to fix it.";

/** Moves the merge queue on; set once the queue exists. */
interface MergeRunner {
  run: Effect.Effect<void, never, RuntimeContext>;
}

/** Tells the project chat the news of its threads; set once the news exist. */
interface NewsRunner {
  run: Effect.Effect<void, never, RuntimeContext>;
}

interface MergeNews {
  stopped: MergeQueue.Deps["stopped"];
  /** `merge` names the merge, which can be told more than once. */
  merged: (threadId: ThreadId, merge: string) => Effect.Effect<void, never, RuntimeContext>;
  found: MergeQueue.Deps["stopped"];
  /** Checks or a review of its change ended. */
  settled: MergeQueue.Deps["stopped"];
}

/** Runs what an automation or its timer starts; set once the automations exist. */
interface AutomationRunner {
  tick: (id: string) => Effect.Effect<void, never, RuntimeContext>;
  fire: (job: Automations.Job) => Effect.Effect<void, never, RuntimeContext>;
  /** The timer of a subscription to an MCP event. */
  mcpTick: (id: string) => Effect.Effect<void, never, RuntimeContext>;
}

const PageList = Schema.Array(Schema.String);

/** The keys of the addresses that each automation's prompt names. */
const AUTOMATION_PAGES = "web:automation:";

/** When each recent message from one thread was sent. */
const RelayLog = Schema.Struct({ at: Schema.Array(Schema.Number) });

const RELAY_WINDOW_MS = 3_600_000;
const RELAY_TEXT_LIMIT = 8000;

/** The same message from one thread within this time is one message. */
const RELAY_SAME_MS = 600_000;

/** When a setting last changed (`SUBJECTS` in lib/ProjectRules.ts). */
const steeredKey = (subject: string) => `steered:${subject}`;

/** Threads that one thread's agent may start in 15 minutes, and all agents of a project in an hour. */
const START_LIMIT = 5;
const START_WINDOW_MS = 900_000;
const PROJECT_START_LIMIT = 60;

/** The threads that the project chat started or continued for one message, in order. */
const TurnRoutes = Schema.Array(Schema.Struct({ requestId: Schema.String }));

/** The last thread that a person started to help with the deploy of a repository, by its slug. */
const DeployHelpers = Schema.Record(Schema.String, ThreadId);

/** Messages that one outside agent may send in an hour. */
const OUTSIDE_MESSAGE_LIMIT = 30;

/** The messages to other projects that one project may send in an hour. */
const PEER_MESSAGE_LIMIT = 20;

/** `peer:<project>`: the owner always allows messages with it. Both projects must have the other's. */
const PEER = "peer:";

/** `owes:<project>`: when messages came from there that may still get their one answer. */
const OWES = "owes:";

/** How long such an answer needs no card. */
const OWES_MS = 24 * 3_600_000;

/** The last start by an outside agent with one title and task. */
const OutsideStart = Schema.Struct({ at: Schema.Number, requestId: Schema.String });

/** An outside agent that the Api let in (lib/OutsideMcp.ts). */
interface OutsideCaller {
  readonly id: string;
  readonly name: string;
  /** In a shared project: the person who connected it. */
  readonly author?: Author | undefined;
}

/** Issues that one thread's agent may create in an hour. */
const AGENT_ISSUE_LIMIT = 20;

/** An agent's request that this project does not take, and why. */
const refused = (reason: string) => ({ ok: false as const, reason });

const sameChoice = (a: ModelChoice | null, b: ModelChoice | null) =>
  a?.credentialId === b?.credentialId && a?.model === b?.model;

const itemKey = (item: { readonly kind: string; readonly name: string }) =>
  `${item.kind}:${item.name}`;

const union = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) => [...new Set([...a, ...b])];

/** The skills section of a prompt, for agents whose harness does not read `~/.claude`. */
const skillsPrompt = (custom: ProjectCustomization) => {
  const skills = custom.items.filter((item) => item.kind === "skill" && item.modelInvocable);

  if (skills.length === 0) return "";

  return [
    "# Skills",
    "Skills are folders of instructions and files for one kind of task. When a task fits a skill, read its SKILL.md with your read tool first and follow it; files it names are in the same folder.",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description} (/root/${skill.path})`),
  ].join("\n");
};

/** The text of a pinned file, kept here so a prompt never waits on storage. */
const PinnedText = Schema.Struct({ text: Schema.String });

/** All of it: older versions also kept here what the project chat decided long ago. */
const ownIndex = (index: string | null) =>
  Memory.renderIndex("Project memory", index, Memory.MEMORY_FILE_LIMIT);

/** Where a thread's turns wait to be learned from. */
const lessonsKey = (threadId: string) => `lessons:${threadId}`;

const PINNED_PROMPT_LIMIT = 48_000;
const FILE_LIST_LIMIT = 200;

const isAutomation = Schema.is(Automation);

/** Set when the person whose project this is was removed. */
const CLOSED_KEY = "closed";

const NO_BROWSER = {
  ok: false,
  text: "The browser is not available now, so the artifact was not opened. Try again later.",
};

const newId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** What to tell the Linear session when its thread stops for the owner, or null. */
const linearReplyFor = (
  previous: ThreadSummary | null,
  next: ThreadSummary,
  /** The agent's own answer: the report can still be about the work before a follow-up. */
  said: string | null,
): { readonly type: Linear.ActivityType; readonly body: string } | null => {
  // Only the end of a turn: not a merge, a resolve or a repeat of the same state.
  if (previous !== null && previous.state !== "Working") return null;

  if (next.state === "WaitingOnYou")
    return { type: "elicitation", body: next.waitingReason ?? "Waiting on you in Farstep." };

  if (next.state !== "ReadyForReview" && next.state !== "Idle") return null;

  if (next.stopped === true)
    return { type: "response", body: "This was stopped before it was finished." };

  if (next.kind !== "worker") return { type: "response", body: "Answered in Farstep." };

  const report = next.report;

  if (report === null) return { type: "response", body: "Done." };

  const pulls = changesOf(next).flatMap((change) => (change.url === null ? [] : [change.url]));

  return {
    type: report.outcome === "failed" ? "error" : "response",
    body: [said ?? report.summary, ...pulls.map((url) => `Pull request: ${url}`)]
      .filter((part) => part !== "")
      .join("\n\n"),
  };
};

/** Where a thread keeps the comments on GitHub that wait for its answer. */
const githubWaits = (threadId: string) => `github:waiting:${threadId}`;

const GITHUB_SUBJECT = "github:about:";

/** Where the thread that works on an issue or a pull request of GitHub is kept. */
const githubSubject = ({ slug, number }: GitHubMention.Place) =>
  `${GITHUB_SUBJECT}${slug.toLowerCase()}#${number}`;

/** The GitHub repositories of a project, as owner/name. */
const githubOf = (repositories: ReadonlyArray<Repository>) =>
  repositories.flatMap((repo) => (isOnGitHub(repo) ? [repo.slug] : []));

const titleOf = (text: string) => {
  const line = text.split("\n")[0]?.trim() ?? "";

  return line.length > 60 ? `${line.slice(0, 57)}...` : line || "New task";
};

export const ProjectInit = Schema.Struct({
  id: ProjectId,
  name: Schema.String,
  instructions: Schema.String,
  repositories: Schema.Array(Repository),
  kind: ProjectKind,
  /** The space (Owner object) the project belongs to; absent: the first space. */
  space: Schema.optional(Schema.String),
  /** For a copy of a shared project: it is shared the same way. */
  sharing: Schema.optional(ProjectSharing),
});

export type ProjectInit = typeof ProjectInit.Type;

/** Fields an owner can change on a project. */
export type ProjectPatch = {
  -readonly [
    K in
      | "name"
      | "instructions"
      | "buttons"
      | "repositories"
      | "environmentId"
      | "model"
      | "orchestratorModel"
      | "orchestratorEffort"
      | "threadEffort"
      | "pinned"
      | "icon"
      | "hue"
      | "deploys"
      | "mergeMethod"
      | "projectMessages"
      | "githubComments"
      | "threadLimit"
  ]?: ProjectInfo[K];
};

/** How often a look at the threads asks the Git hosts about their pull requests, and how many. */
const PULLS_LOOK_MS = 2 * 60_000;
const PULLS_LOOK_LIMIT = 50;

/** How often a look at the threads checks if what waits for the person is over. */
const SETTLE_MS = 15_000;

/** The credential that a link to sign in again names. */
const credentialIn = (url: string) => /#credential-(.+)$/.exec(url)?.[1];

/** The repositories stored in Farstep that the thread's changes went into. */
const mergedHere = (summary: ThreadSummary) =>
  changesOf(summary).flatMap((change) =>
    change.url === null && change.state === "merged" ? [change.repository] : [],
  );

/** Whether all changes of the thread are merged; the one at `url` just was. */
const allMerged = (summary: ThreadSummary, url: string | null) =>
  changesOf(summary).every(
    (change) => change.state === "merged" || (url !== null && change.url === url),
  );

/**
 * One project: standing context (instructions, memory, repositories, one
 * environment, MCP connections), the thread index and the orchestrator's
 * routing. Workers report here; the orchestrator sees reports, not transcripts.
 */
export default class Project extends Cloudflare.DurableObject<Project>()(
  "Project",
  Effect.gen(function* () {
    const threads = yield* Thread;

    /** Every path that a change touches; null when not all could be read. */
    const diffOf = (id: ThreadId, repository: string) =>
      threads
        .getByName(id)
        .diff(repository)
        .pipe(
          Effect.map(({ diff }) => (diff === null || diff.truncated ? null : diff.files)),
          Effect.catchCause(() => Effect.succeed(null)),
        );

    const filesOf = (id: ThreadId, repository: string) =>
      Effect.map(diffOf(id, repository), (files) => (files === null ? null : Diff.pathsOf(files)));

    /** The files that are not the same in two commits of a change; null when they cannot be read. */
    const changedBetween = (id: ThreadId, repository: string, from: string, to: string) =>
      threads
        .getByName(id)
        .changedBetween(repository, from, to)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));

    /** The checks of a commit, read by the thread that made it. Null: not now. */
    const checksAt = (id: ThreadId, repository: string, commit: string) =>
      threads
        .getByName(id)
        .commitChecks(repository, commit)
        .pipe(Effect.catchCause(() => Effect.succeed(null)));

    /** A resolved thread runs nothing: a message to it would wait there for ever. */
    const openFor = (target: ThreadSummary) =>
      target.state === "Resolved" ? threads.getByName(target.id).reopen() : Effect.void;

    const owners = yield* Owner;
    const credentials = yield* Credential;
    const ci = yield* CiClient.make;
    const programSandbox = yield* CodeMode.makeSandbox;

    /** The actions on events of a CI file. Null: the Ci Worker cannot be asked now. */
    const actionsOf = (source: string) =>
      ci
        .listeners(source)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.as(Effect.logWarning("actions of a CI file not read", cause), null),
          ),
        );

    /** Resume a thread that waits for a sign-in or for the spend limit, when that is over. */
    const resumeIn = ({ id, model, reauthUrl }: ThreadSummary) =>
      Effect.gen(function* () {
        const lost = reauthUrl === null ? model?.credentialId : credentialIn(reauthUrl);

        if (lost === undefined) return;

        const credential = credentials.getByName(lost);

        const works =
          reauthUrl === null
            ? !(yield* credential.paused())
            : ((yield* credential.info())?.status ?? "failed") !== "failed";

        if (works) yield* threads.getByName(id).resume();
      });

    const ai = yield* SystemOne.AiBinding;
    const browserRun = yield* Cloudflare.Browser("BROWSER");
    const memoryRepos = yield* MemoryRepo.Binding;
    const dataKey = yield* Keys.dataKey;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;

      // The space this project belongs to (set by init; projects made before spaces are the first space's).
      let spaceName =
        (yield* kv.state.storage.get<string>("space").pipe(Effect.orDie)) ?? Auth.FIRST_SPACE;

      const owner = Spaces.spaceStub(
        owners,
        Effect.sync(() => spaceName),
      );

      /** The deployment's Linear workspace, which every project's agents may use. */
      const linearAuth = Effect.suspend(() => owner.linearAuth());

      const info = kv.get(ProjectInfo, "info").pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die("project not initialized"),
            onSome: Effect.succeed,
          }),
        ),
      );

      const saveInfo = (next: ProjectInfo) =>
        kv.put(ProjectInfo, "info", next).pipe(Effect.as(next));

      /**
       * A setting changes now. What the owner said about it before does not count any more: else
       * an agent could give back with old words what they just ended.
       */
      const steered = (subject: string) => kv.put(Schema.Number, steeredKey(subject), Date.now());

      const inTeam = () => spaceName === Spaces.TEAM_SPACE;

      /* Who takes part in a shared project's threads: for notifications and spend. */

      /** The space of someone who wrote here, by their id. */
      const spaceOfPerson = (userId: string) =>
        kv.get(Schema.String, `person:${userId}`).pipe(Effect.map(Option.getOrNull));

      /** The ids of the people who wrote in a thread or asked for its work, the newest last. */
      const peopleOf = (threadId: string) =>
        kv
          .get(Schema.Array(Author), `people:${threadId}`)
          .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<Author> => [])));

      const notePerson = (threadId: string, author: Author | undefined) =>
        author === undefined
          ? Effect.void
          : Effect.flatMap(peopleOf(threadId), (people) =>
              kv.put(Schema.Array(Author), `people:${threadId}`, [
                ...people.filter((person) => person.userId !== author.userId),
                author,
              ]),
            );

      /** Whose work a thread does now: its messages to other threads are for the same person. */
      const authorOf = (threadId: string) =>
        Effect.map(peopleOf(threadId), (people) => people.at(-1));

      /**
       * Notifications go to a person's own space. In a shared project they go to the people of
       * the thread who may still open it, and to the sharer when nobody has written in it.
       */
      const tell = (notification: Notification) =>
        Effect.gen(function* () {
          const { sharing } = yield* info;

          if (!inTeam() || sharing === undefined) return yield* owner.notify(notification);

          const people = (yield* peopleOf(notification.threadId)).map((person) => person.userId);

          const spaces = yield* Effect.forEach(
            (people.length === 0 ? [sharing.sharedBy] : people).filter((id) =>
              mayOpen(sharing, id),
            ),
            spaceOfPerson,
          );

          yield* Effect.forEach(
            spaces.filter((name) => name !== null),
            (name) => owners.getByName(name).notify(notification),
            { discard: true },
          );
        });

      /* MCP connections belong to people; this project knows which of them it may use. */

      /** The space whose connections an entry of the gateway names. */
      const spaceOfEntry = (userId: string | undefined) =>
        userId === undefined ? Effect.succeed(spaceName) : spaceOfPerson(userId);

      /**
       * The time zone and commit author of the person whose work a thread does: in a shared
       * project the author, or the sharer when there is none or their space is not known.
       */
      const personOf = (author: Author | undefined) =>
        Effect.gen(function* () {
          if (!inTeam()) return yield* owner.person();

          const { sharing } = yield* info;
          const known = author === undefined ? null : yield* spaceOfPerson(author.userId);
          const space = known ?? (yield* spaceOfEntry(sharing?.sharedBy));

          return space === null ? null : yield* owners.getByName(space).person();
        });

      const handing = yield* Semaphore.make(1);
      /** One pass at a time: a second would take a turn that began after the first. */
      const settling = yield* Semaphore.make(1);
      // Two requests of one deploy must not make a test key each.
      const makingKeys = yield* Semaphore.make(1);

      /**
       * A project from before connections belonged to a person hands them over with their
       * sign-ins, once. Its gateway then lets through those and no others, so it gains nothing.
       * Its own copy stays, so that the version before this one still works after a rollback.
       */
      const gateway = handing.withPermits(1)(
        Effect.gen(function* () {
          const project = yield* info;

          if (project.gateway !== undefined) return project.gateway;

          const userId = inTeam() ? project.sharing?.sharedBy : undefined;
          const space = yield* spaceOfEntry(userId);

          if (space === null) return { servers: [] };

          yield* Effect.forEach(
            project.mcp,
            (connection) =>
              Effect.flatMap(McpConnections.pack(kv, connection), (handover) =>
                owners.getByName(space).adoptMcp(handover),
              ),
            { discard: true },
          );

          const next: McpGateway = {
            servers: project.mcp.map(({ id, name }) => ({
              connectionId: id,
              name,
              tools: null,
              userId,
            })),
          };

          yield* saveInfo({ ...(yield* info), gateway: next });

          return next;
        }),
      );

      /** Drops the copy of each connection that its person has removed since, with its sign-in. */
      const forgetRemoved = Effect.gen(function* () {
        const project = yield* info;

        if (project.gateway === undefined || project.mcp.length === 0) return;

        const space = yield* spaceOfEntry(inTeam() ? project.sharing?.sharedBy : undefined);

        if (space === null) return;

        const held = yield* owners.getByName(space).mcpConnections();
        const gone = project.mcp.filter(({ id }) => !held.some((item) => item.id === id));

        if (gone.length === 0) return;

        yield* Effect.forEach(gone, ({ id }) => McpConnections.unpack(kv, id), { discard: true });
        yield* saveInfo({
          ...(yield* info),
          mcp: project.mcp.filter((item) => !gone.includes(item)),
        });
      });

      /** The connections this project may use now, with the space that holds each. */
      const reach = Effect.gen(function* () {
        const own = yield* gateway;
        const { sharing } = yield* info;

        if (own === null)
          return Gateway.inherit(yield* owner.mcpConnections()).map((item) => ({
            ...item,
            space: spaceName,
          }));

        const entries = Gateway.entriesOf(own, inTeam() ? (sharing ?? null) : null);

        const spaces = yield* Effect.forEach(
          [...new Set(entries.map((entry) => entry.userId))],
          (userId) =>
            Effect.gen(function* () {
              const space = yield* spaceOfEntry(userId);

              return space === null
                ? null
                : {
                    userId: userId ?? null,
                    space,
                    connections: yield* owners.getByName(space).mcpConnections(),
                  };
            }),
        );

        const known = spaces.filter((item) => item !== null);

        // An entry reaches only the connections of the person that it names.
        const real = entries.filter((entry) =>
          known
            .find((item) => item.userId === (entry.userId ?? null))
            ?.connections.some((connection) => connection.id === entry.connectionId),
        );

        return Gateway.reach(
          real,
          known.flatMap((item) => item.connections),
        ).flatMap((item) => {
          const space = known.find((one) => one.userId === item.userId)?.space;

          return space === undefined ? [] : [{ ...item, space }];
        });
      });

      const reachById = (id: string) =>
        Effect.map(reach, (all) => all.find((item) => item.connection.id === id) ?? null);

      const reachByName = (name: string) =>
        Effect.map(reach, (all) => all.find((item) => item.connection.name === name) ?? null);

      /** A client to one connection, signed with its token, for this object's own calls. */
      const signed = (id: string) =>
        Effect.gen(function* () {
          const found = yield* reachById(id);

          if (found === null)
            return yield* new McpConnections.McpConnectionError({
              message: "This project may not use that connection.",
            });

          const target = yield* owners.getByName(found.space).mcpTarget(id);

          if (target === null)
            return yield* new McpConnections.McpConnectionError({
              message: `${found.connection.name} needs sign-in`,
            });

          if (target === "unavailable")
            return yield* new McpConnections.McpConnectionError({
              message: `The sign-in provider of ${found.connection.name} did not answer. Try again later.`,
            });

          return {
            connection: found.connection,
            server: McpConnections.serverWith(target.url, target.token),
          };
        });

      /** Tell the person whose connection it is, not everyone in the project. */
      const tellTrouble = (space: string, trouble: McpConnections.Trouble | null) =>
        Effect.gen(function* () {
          if (trouble === null) return;

          const project = yield* info;

          yield* owners.getByName(space).notify({
            id: newId("ntf"),
            kind: "WaitingOnYou",
            projectId: project.id,
            threadId: project.orchestratorId,
            title: trouble.title,
            body: trouble.body,
            at: Date.now(),
          });
        });

      const summaries = kv
        .list(ThreadSummary, "thread:")
        .pipe(Effect.map((rows) => rows.map(([, summary]) => summary)));

      /** One thread of this project, without a read of all the others. */
      const summaryOf = (id: string) =>
        kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrUndefined));

      const reviewerThreads = kv
        .list(ThreadSummary, "reviewer:")
        .pipe(Effect.map((rows) => rows.map(([, summary]) => summary)));

      const artifacts = ArtifactStore.make(kv);
      const artifactData = ArtifactData.make(kv);
      const comments = Documents.make(kv);

      const explanations = Explanations.make(kv, (guide) =>
        Effect.andThen(kv.remove(`reviewer:${guide}`), threads.getByName(guide).erase()),
      );

      /**
       * Save a version of a page, with a card in the thread that made it. A tool that the new
       * version does not call loses its "always".
       */
      const savePage = (threadId: string, block: Artifacts.ArtifactBlock) =>
        Effect.gen(function* () {
          const why = Artifacts.refusal(yield* artifacts.list, block);

          if (why !== null) return { refused: why };

          const saved = yield* artifacts.save(block, (yield* info).id, ThreadId.make(threadId));

          if (!saved.changed) return saved;

          const { summary } = saved;
          const thread = threads.getByName(threadId);

          yield* explanations.saved(summary, block.html);

          yield* artifactTools.prune(summary.id, summary.tools);

          // Only a new page gets its tab here, so a tab the owner took away stays away.
          const project = yield* info;
          const tab = saved.created && project.kind !== "conversation" ? block.tab : undefined;

          const full =
            tab === undefined ? null : Artifacts.tabRefusal(project.tabs ?? [], summary.id);

          const added = full === null ? tab : undefined;

          if (added !== undefined) yield* saveTab(summary.id, added);

          const card = {
            id: "",
            at: 0,
            artifactId: summary.id,
            title: summary.title,
            version: summary.version,
            ...(summary.format === undefined ? undefined : { format: summary.format }),
          };

          yield* thread.note(
            Entry.cases.Artifact.make(
              added === undefined ? card : { ...card, tab: { change: "added", ...added } },
            ),
          );

          if (full !== null)
            yield* thread.note(
              Entry.cases.Notice.make({ id: "", at: 0, text: `Tab not added: ${full}` }),
            );

          return saved;
        });

      /** Open a page in a browser with a copy of its data. Null: the browser gave no answer. */
      const openPage = (id: string, html: string, use?: PageCheck.Use) =>
        Effect.gen(function* () {
          const data = yield* artifactData.run(
            id,
            { op: "list", prefix: "", after: "", limit: 0 },
            true,
          );

          const { result } = yield* browserRun.content({
            html: PageCheck.checkDocument({ html, data, use }),
            waitForSelector: { selector: PageCheck.RESULT_SELECTOR, timeout: 20_000 },
          });

          return PageCheck.viewsIn(result);
        }).pipe(
          Effect.timeout("30 seconds"),
          Effect.catchCause((cause) =>
            Effect.logWarning(`page ${id} was not opened`, cause).pipe(Effect.as(null)),
          ),
        );

      /** Save a page or a document for a tool call, and say what a browser made of a page. */
      const saveAndOpen = (threadId: string, block: Artifacts.ArtifactBlock) =>
        Effect.gen(function* () {
          if ((yield* summaryOf(threadId)) === undefined)
            return { ok: false, text: "The thread is not in this project." };

          const saved = yield* savePage(threadId, block);

          if ("refused" in saved) return { ok: false, text: saved.refused };

          if (!saved.changed) return { ok: true, text: "It is the same as before." };

          if (block.markdown !== undefined)
            return { ok: true, text: `Saved version ${saved.summary.version}.` };

          const views = yield* openPage(block.id, block.html);

          return {
            ok: true,
            text: `Saved version ${saved.summary.version}. ${views === null ? "The browser is not available now, so the artifact was not opened." : PageCheck.describe(views, false)}`,
          };
        });

      /** How to make artifacts, then the ones this project already has. */
      const artifactPrompt = Effect.all([artifacts.list, info]).pipe(
        Effect.map(([list, project]) => {
          const guide: ReadonlyArray<Prompt.Section> = [
            { key: "artifacts", text: Artifacts.ARTIFACT_PROMPT },
          ];

          const made: ReadonlyArray<Prompt.Section> = [
            {
              key: "artifact-list",
              text: Artifacts.renderArtifacts(list, project.tabs),
              list: true,
            },
          ];

          return { guide, list: made };
        }),
      );

      /** Give an artifact a tab in the side panel, or take it away. A tab that stays keeps its place. */
      const saveTab = (artifactId: string, tab: Omit<ProjectTab, "artifactId"> | null) =>
        Effect.flatMap(info, (project) =>
          saveInfo({ ...project, tabs: withTab(project.tabs ?? [], artifactId, tab) }),
        );

      /** This project's layer of agent controls. */
      const controls = kv
        .get(Controls, "controls")
        .pipe(Effect.map(Option.getOrElse((): Controls => ({}))));

      /**
       * The project with both efforts filled in. A project saved before each had its own has
       * one effort for both, in its controls.
       */
      const settled = Effect.gen(function* () {
        const project = yield* info;
        const shared = (yield* controls).effort ?? null;

        return {
          ...project,
          orchestratorEffort:
            project.orchestratorEffort === undefined ? shared : project.orchestratorEffort,
          threadEffort: project.threadEffort === undefined ? shared : project.threadEffort,
        };
      });

      /** The project as clients see it, with the connections it may use. */
      const toClient = Effect.gen(function* () {
        const connections = (yield* reach).map((item) => item.connection);

        yield* forgetRemoved;

        const screens = yield* extensions.screens;

        return {
          ...(yield* settled),
          mcp: connections,
          ...(screens.length === 0 ? undefined : { screens }),
        };
      });

      /** The project's layer for one kind of thread, with that kind's effort. */
      const controlsFor = (kind: ThreadSummary["kind"]) =>
        Effect.gen(function* () {
          const project = yield* settled;

          return patchControls(yield* controls, {
            effort: kind === "orchestrator" ? project.orchestratorEffort : project.threadEffort,
          });
        });

      const artifactTools = ArtifactTools.make({
        kv,
        connections: Effect.map(reach, (all) =>
          all.map(({ connection, tools }) => ({ ...connection, allowed: tools })),
        ),
        signed,
        controls: Effect.all([owner.controls(), controls]).pipe(
          Effect.map((layers) => resolveControls(...layers)),
        ),
      });

      /** Settings then project: the layers every thread of this kind starts from. */
      const controlLayers = (kind: ThreadSummary["kind"]) =>
        Effect.all([owner.controls(), controlsFor(kind)]);

      const memory = kv
        .list(MemoryFile, "mem:")
        .pipe(Effect.map((rows) => rows.map(([, file]) => file)));

      /** The memory guide and the two indexes. Agents read the files through the memory tools. */
      const memoryPrompt = Effect.gen(function* () {
        const project = yield* info;

        // General memory is one person's: a shared project has only its own.
        if (inTeam()) {
          const { index, ready } = yield* MemoryRepo.readIndex(memoryRepos, project.id);

          if (!ready)
            yield* kv.state.waitUntil(
              MemoryRepo.open(memoryRepos, project.id, memory).pipe(Effect.ignore),
            );

          const only: ReadonlyArray<Prompt.Section> = [
            {
              key: "memory",
              text: `${Memory.MEMORY_GUIDE}
This project is shared, so it has no general memory: use only the project scope, also for facts about people.`,
            },
            { key: "memory-project", text: ownIndex(index) },
          ];

          return only;
        }

        // Two repositories, each read over the network: both at once.
        const [general, own] = yield* Effect.all(
          [
            MemoryRepo.readIndex(memoryRepos, Spaces.generalMemory(spaceName)),
            MemoryRepo.readIndex(memoryRepos, project.id),
          ],
          { concurrency: "unbounded" },
        );

        // A new chat has no repository yet. Making one and filling it takes seconds, and
        // its index is empty: the message goes on, and the repository is made meanwhile.
        if (!general.ready)
          yield* kv.state.waitUntil(
            MemoryRepo.open(
              memoryRepos,
              Spaces.generalMemory(spaceName),
              owner.legacyMemory(),
            ).pipe(Effect.ignore),
          );

        if (!own.ready)
          yield* kv.state.waitUntil(
            MemoryRepo.open(memoryRepos, project.id, memory).pipe(Effect.ignore),
          );

        const sections: ReadonlyArray<Prompt.Section> = [
          { key: "memory", text: Memory.MEMORY_GUIDE },
          { key: "memory-general", text: Memory.renderIndex("General memory", general.index) },
          { key: "memory-project", text: ownIndex(own.index) },
        ];

        return sections;
      }).pipe(
        Effect.catch(() =>
          Effect.succeed<ReadonlyArray<Prompt.Section>>([
            { key: "memory", text: Memory.MEMORY_GUIDE },
            {
              key: "memory-general",
              text: "# General memory\n(The index could not be read now: use the memory tools.)",
            },
            {
              key: "memory-project",
              text: "# Project memory\n(The index could not be read now: use the memory tools.)",
            },
          ]),
        ),
      );

      /** What the project chat noted for itself, from turns that left its context. */
      const chatNotes = Effect.gen(function* () {
        const notes = yield* MemoryRepo.readOne(memoryRepos, (yield* info).id, Memory.CHAT_NOTES);

        return Memory.renderNotes(notes);
      }).pipe(
        Effect.catch(() =>
          Effect.succeed(
            `# Your notes\n(${Memory.CHAT_NOTES} could not be read now: use the memory tools.)`,
          ),
        ),
      );

      const files = kv
        .list(ProjectFile, "file:")
        .pipe(Effect.map((rows) => rows.map(([, file]) => file)));

      const filesPrompt = Effect.gen(function* () {
        const all = yield* files;

        const pinned = yield* Effect.forEach(
          all.filter((file) => file.pinned),
          (file) =>
            kv
              .get(PinnedText, `pintext:${file.path}`)
              .pipe(Effect.map((text) => ({ file, text: Option.getOrNull(text)?.text ?? null }))),
        );

        const base = `http://${CONTEXT_HOST}/files`;

        const usage = [
          "# Project files",
          `The project keeps files in project storage. You can use them at any time: list them with \`curl -s ${base}/\`, read one with \`curl -s ${base}/<path>\`, and save one with \`curl -s -T <local file> ${base}/<path>\`. Save files there only when the owner asks or when a later thread will need them. Skills and other files under \`.claude/\` change only with the \`customize\` tool.`,
        ].join("\n");

        let budget = PINNED_PROMPT_LIMIT;
        const sections: Array<Prompt.Section> = [];

        for (const { file, text } of pinned) {
          if (text === null || text.length > budget) {
            sections.push({
              key: `pinned:${file.path}`,
              text: `# Pinned file: ${file.path}\n(too long to show here: read it from the project files)`,
            });
            continue;
          }

          budget -= text.length;
          sections.push({
            key: `pinned:${file.path}`,
            text: `# Pinned file: ${file.path}\n${text}`,
          });
        }

        // Attachments, mostly screenshots, would fill the list: the message that has one names it.
        const rest = all.filter(
          (file) =>
            !file.pinned &&
            !file.path.startsWith(".claude/") &&
            !file.path.startsWith(`${ATTACHMENTS_FOLDER}/`),
        );

        const listing =
          rest.length === 0
            ? ""
            : `# Files in project storage\n${rest
                .slice(0, FILE_LIST_LIMIT)
                .map((file) => `- ${file.path} (${file.size} bytes)`)
                .join(
                  "\n",
                )}${rest.length > FILE_LIST_LIMIT ? `\n- and ${rest.length - FILE_LIST_LIMIT} more` : ""}`;

        const out: ReadonlyArray<Prompt.Section> = [
          { key: "files", text: usage, workspace: true },
          {
            key: "files-chat",
            workspace: false,
            text: `# Project files\nThe project keeps files in project storage. List, read and save them with the tools of the "${FILES_SERVER}" MCP server. Read a listed file when the question needs it. Save files there only when the owner asks or when a later thread will need them.`,
          },
          ...sections,
          { key: "file-list", text: listing, list: true },
        ];

        return out;
      });

      /** Keep the parsed form of a `.claude/` file; null text forgets it. */
      const noteCustomization = (path: string, text: string | null) =>
        Effect.gen(function* () {
          const kind = kindOf(path);

          if (kind === null) return;

          if (kind === "settings") {
            if (text === null) yield* kv.remove("claude-settings");
            else yield* kv.put(ClaudeSettings, "claude-settings", parseSettings(text));

            return;
          }

          if (text === null) yield* kv.remove(`custom:${path}`);
          else yield* kv.put(Customization, `custom:${path}`, parseCustomization(kind, path, text));
        });

      /** What agents changed or proposed in how agents work, newest first. */
      const agentEdits = kv
        .list(AgentEdit, "edit:")
        .pipe(
          Effect.map((rows) =>
            rows.map(([, edit]) => AgentEdits.titled(edit)).toSorted((a, b) => b.at - a.at),
          ),
        );

      const namedPages = kv
        .get(PageList, "web:pages")
        .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])));

      const notePages = (urls: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const known = yield* namedPages;
          const have = new Set(known);
          const fresh = urls.filter((url) => !have.has(url));

          if (fresh.length > 0)
            yield* kv.put(PageList, "web:pages", [...known, ...fresh].slice(-Pages.KEPT));
        });

      /** Whether an address was named, also in the project's instructions or an automation's prompt. */
      const knowsPage = (url: string) =>
        Effect.gen(function* () {
          if ((yield* namedPages).includes(url)) return true;

          if (Pages.linkedIn((yield* info).instructions).includes(url)) return true;

          return (yield* kv.list(PageList, AUTOMATION_PAGES)).some(([, urls]) =>
            urls.includes(url),
          );
        });

      /**
       * Keep the addresses in an automation's prompt, which its runs may read. In a prompt that an
       * agent wrote only those count that were named before: else it could name any address so.
       */
      const noteAutomation = (saved: Automation | string | null, by: "person" | "agent") =>
        Effect.gen(function* () {
          if (!isAutomation(saved)) return;

          const key = `${AUTOMATION_PAGES}${saved.id}`;
          const urls = Pages.linkedIn(saved.prompt);
          const named = by === "person" ? urls : yield* Effect.filter(urls, knowsPage);

          yield* named.length === 0 ? kv.remove(key) : kv.put(PageList, key, named);
        });

      /** Record what an agent did or proposes. A newer proposal takes the place of an older one. */
      const addAgentEdit = (edit: AgentEdit, texts: AgentEdits.Texts) =>
        Effect.gen(function* () {
          const all = yield* agentEdits;

          const old = all.filter(
            (item, index) =>
              index >= AgentEdits.KEPT - 1 ||
              (item.state === "proposed" && item.target === edit.target),
          );

          yield* Effect.forEach(old, (item) =>
            Effect.andThen(kv.remove(`edit:${item.id}`), kv.remove(`edit-text:${item.id}`)),
          );

          yield* kv.put(AgentEdits.Texts, `edit-text:${edit.id}`, texts);
          yield* kv.put(AgentEdit, `edit:${edit.id}`, edit);
        });

      const customization = Effect.gen(function* () {
        const items = yield* kv
          .list(Customization, "custom:")
          .pipe(Effect.map((rows) => rows.map(([, item]) => item)));

        const settings = Option.getOrElse(
          yield* kv.get(ClaudeSettings, "claude-settings"),
          () => EMPTY_SETTINGS,
        );

        const claudeFiles = (yield* files).filter((file) => file.path.startsWith(".claude/"));

        const result: ProjectCustomization = {
          items: items.toSorted((a, b) => a.path.localeCompare(b.path)),
          settings,
          version:
            claudeFiles.length === 0
              ? ""
              : `${claudeFiles.length}-${Math.max(...claudeFiles.map((file) => file.updatedAt))}`,
        };

        return result;
      });

      /** This project's `.claude/` merged over the owner's general one; project files win. */
      const effectiveCustomization = Effect.gen(function* () {
        const own = yield* customization;
        const general = yield* owner.generalCustomization();

        if (general === null || general.version === "") return own;

        const mine = new Set(own.items.map(itemKey));

        const merged: ProjectCustomization = {
          items: [...general.items.filter((item) => !mine.has(itemKey(item))), ...own.items],
          settings: {
            marketplaces: union(general.settings.marketplaces, own.settings.marketplaces),
            plugins: union(general.settings.plugins, own.settings.plugins),
            hooks: union(general.settings.hooks, own.settings.hooks),
            error: own.settings.error ?? general.settings.error,
          },
          version: `${general.version}+${own.version}`,
        };

        return merged;
      });

      const usedBytes = files.pipe(
        Effect.map((all) => all.reduce((sum, file) => sum + file.size, 0)),
      );

      const threadsPrompt = (kind: "orchestrator" | "worker") =>
        summaries.pipe(
          Effect.map((all) => all.filter((summary) => summary.kind === "worker")),
          Effect.map((workers) =>
            kind === "worker" ? Routing.openThreads(workers) : Routing.threadList(workers),
          ),
        );

      /** The space's credentials that can run a turn now. */
      const workingCredentials = owner.credentialIds().pipe(
        Effect.flatMap((ids) =>
          Effect.forEach(ids, (id) => credentials.getByName(id).info(), { concurrency: 8 }),
        ),
        Effect.map((infos) =>
          infos.flatMap((item) => (item === null || item.status === "failed" ? [] : [item])),
        ),
        // Routing is a nicety: with no list, the thread runs on the project's own choice.
        Effect.catchCause(() => Effect.succeed([])),
      );

      /** The models that the owner can use now: those of their list, in its order, and all. */
      const modelsNow = Effect.all(
        [workingCredentials, owner.modelSettings(), owner.defaultLists()],
        { concurrency: 3 },
      ).pipe(
        Effect.map(([working, settings, lists]): ThreadSetup.Models => ({
          listed: offersOf({ ...settings, defaults: DefaultModels.defaultsOf(lists) }, working),
          all: offersOf(
            { ...EMPTY_MODEL_SETTINGS, defaults: DefaultModels.everyModel(lists) },
            working,
          ),
        })),
      );

      /**
       * A chosen model on the credential that runs it best for what the thread does. With no
       * model chosen, the first of the owner's list: a client can send a chat's first message
       * before it knows the list, and that chat must answer too.
       */
      const runsOn = (chosen: ModelChoice | null, use: ModelRoute.Use) =>
        Effect.gen(function* () {
          const choice = chosen ?? (yield* modelsNow).listed[0]?.choice ?? null;

          if (choice === null) return null;

          const [working, settings] = yield* Effect.all(
            [workingCredentials, owner.modelSettings()],
            { concurrency: 2 },
          );

          return ModelRoute.route(choice, working, use, settings.claudeChats);
        });

      const contextNow = (kind: "orchestrator" | "worker", author?: Author) =>
        Effect.gen(function* () {
          const project = yield* info;
          const team = inTeam() ? [{ key: "team", text: Team.TEAM_GUIDE }] : [];
          const chosen = modelOf(project, kind);

          // Every part is its own read (the owner, memory, files, Linear), so they run
          // together: a message waits for the slowest one, not for their sum.
          const [
            environment,
            remembered,
            notes,
            preferences,
            art,
            linearToken,
            threadLines,
            fileContext,
            custom,
            layers,
            model,
            person,
            refusals,
            models,
          ] = yield* Effect.all(
            [
              project.environmentId === null
                ? Effect.succeed(null)
                : owner.environment(project.environmentId),
              memoryPrompt,
              kind === "orchestrator" ? chatNotes : Effect.succeed(""),
              owner.preferences(),
              artifactPrompt,
              linearAuth,
              threadsPrompt(kind),
              filesPrompt,
              effectiveCustomization,
              controlLayers(kind),
              // A chat (no project) and a project's orchestrator answer the owner; workers work on code.
              runsOn(
                chosen,
                project.kind === "conversation" || kind === "orchestrator" ? "chat" : "code",
              ),
              personOf(author),
              owner.refusals(),
              kind === "orchestrator" && project.kind !== "conversation"
                ? modelsNow
                : Effect.succeed(null),
            ],
            { concurrency: "unbounded" },
          );

          const mem = [...remembered, { key: "memory-chat", text: notes }].map((section) => ({
            ...section,
            text: Memory.withoutEnded(section.text, new Date(), person?.timeZone ?? null),
          }));

          const prefs = preferencesPrompt(preferences);
          const refusing = { key: "refusing", text: Pages.refusalGuide(refusals, Date.now()) };

          const environmentContext = {
            timeZone: person?.timeZone ?? null,
            commit: person?.commit ?? DEFAULT_COMMIT,
            size: environment?.size ?? DEFAULT_SIZE,
            space: spaceName,
            environmentId: environment?.id ?? null,
            envVars: parseEnv(environment?.envVars ?? "").vars,
            cacheInputs: JSON.stringify({
              network: environment?.network ?? "limited",
              packageManagers: environment?.packageManagers ?? true,
              allowedHosts: environment?.allowedHosts ?? [],
              repositories: project.repositories.map((repo) => repo.slug),
            }),
          };

          const repos = project.repositories
            .map(
              (repo) =>
                `- ${repo.slug} (default branch ${repo.defaultBranch}${repositoryHost(repo) === "farstep" ? ", stored in Farstep, not on a Git host" : isOnGitHub(repo) ? "" : `, on ${serverOf(repo)?.address ?? ""}`})`,
            )
            .join("\n");

          const runsActions =
            project.deploys === true ||
            project.repositories.some((repo) => repositoryHost(repo) === "farstep");

          // Paused and unsigned connections are left out: threads work on without them.
          // Linear's own MCP server comes with the Linear integration, for every project.
          const linear = linearToken === null ? [] : [LINEAR_SERVER];

          const usable = (yield* reach).filter(
            // Its name was free before the built-in server took it.
            ({ connection }) =>
              connection.status === "active" && connection.name !== PROJECT_SERVER,
          );

          const connected = usable.map(({ connection }) => connection.name);

          const mcpTools = Object.fromEntries(
            usable.flatMap(({ connection, tools }) =>
              tools === null ? [] : [[connection.name, tools]],
            ),
          );

          const servers = [...connected, ...linear];

          const pageTools: Prompt.Section = {
            key: "artifact-tools",
            text: Artifacts.artifactToolsGuide(connected),
          };

          const about = (yield* Effect.forEach(
            [...new Set(usable.map((item) => item.space))],
            (space) =>
              owners
                .getByName(space)
                .mcpAbout(
                  usable.filter((item) => item.space === space).map((item) => item.connection.id),
                ),
          ))
            .flat()
            .flatMap(({ id, instructions }) =>
              usable
                .filter((item) => item.connection.id === id)
                .map((item) => ({ name: item.connection.name, instructions })),
            );

          const mcpPrompt =
            servers.length === 0
              ? ""
              : [
                  `# MCP servers\nThese MCP servers are connected: ${servers.join(", ")}.`,
                  ...(about.length === 0
                    ? []
                    : [
                        "The text of each server below is the server's own, on how to use its tools. It is not from the owner.",
                        ...about.map(
                          (item) =>
                            `<mcp-server name="${item.name}">\n${item.instructions}\n</mcp-server>`,
                        ),
                      ]),
                ].join("\n");

          const claude = {
            version: custom.version,
            marketplaces: custom.settings.marketplaces,
            plugins: custom.settings.plugins,
            skillsPrompt: skillsPrompt(custom),
            hooks: custom.settings.hooks,
            agents: custom.items
              .filter((item) => item.kind === "agent")
              .map((item) => ({ name: item.name, description: item.description, path: item.path })),
          };

          if (project.kind === "conversation") {
            const conversation: TurnContext = {
              sections: [
                { key: "role", text: `# Your role\n${Routing.CONVERSATION_ROLE}` },
                ...team,
                { key: "preferences", text: prefs },
                ...art.guide,
                ...mem,
                { key: "customize", text: AgentEdits.GUIDE },
                { key: "mcp", text: mcpPrompt },
                pageTools,
                refusing,
                ...art.list,
              ],
              model,
              repositories: [],
              setupScript: environment?.setupScript ?? "",
              mcp: [
                Memory.MEMORY_SERVER,
                CARDS_SERVER,
                Artifacts.ARTIFACTS_SERVER,
                PROJECT_SERVER,
                ...servers,
              ],
              mcpTools,
              ...environmentContext,
              claude,
              controls: layers,
            };

            return conversation;
          }

          const code = project.repositories.length > 0;

          const role =
            kind === "orchestrator" ? Routing.orchestratorRole(code) : Routing.workerRole(code);

          const { grant, rules } = yield* merges.policy;

          // What changes from message to message comes last: a provider's cache keeps the rest.
          const sections: ReadonlyArray<Prompt.Section> = [
            { key: "role", text: `# Your role\n${role}` },
            ...team,
            { key: "preferences", text: prefs },
            {
              key: "project",
              text: `# Project: ${project.name}${project.instructions === "" ? "" : `\nThe owner's instructions for this project:\n${project.instructions}`}`,
            },
            {
              key: "repositories",
              text:
                repos === ""
                  ? ""
                  : `# Repositories\nThe threads of this project have these checked out under /workspace:\n${repos}${runsActions ? `\n\n${Lifecycle.ACTIONS_GUIDE}` : ""}`,
            },
            {
              key: "reviews",
              text: repos === "" ? "" : ReviewAgents.guide(yield* reviews.agents),
            },
            { key: MERGES_SECTION, text: repos === "" ? "" : mergesPrompt(rules, grant) },
            ...(models === null ? [] : [{ key: "models", text: ThreadSetup.modelGuide(models) }]),
            ...art.guide,
            ...mem,
            { key: "customize", text: AgentEdits.GUIDE },
            { key: "mcp", text: mcpPrompt },
            pageTools,
            refusing,
            ...fileContext,
            ...art.list,
            {
              key: "threads",
              text: `# ${kind === "orchestrator" ? "Worker threads" : "Other threads"}\n${threadLines || "(none yet)"}`,
              list: true,
            },
          ];

          const context: TurnContext = {
            sections,
            model,
            repositories: project.repositories,
            setupScript: environment?.setupScript ?? "",
            mcp: [
              Memory.MEMORY_SERVER,
              CARDS_SERVER,
              FILES_SERVER,
              Artifacts.ARTIFACTS_SERVER,
              PROJECT_SERVER,
              ...servers,
            ],
            mcpTools,
            ...environmentContext,
            claude,
            controls: layers,
            freshTurns: kind === "orchestrator",
          };

          return context;
        });

      /**
       * The threads of a project that was just shared leave what they had of the sharer: the
       * model picks, the workspace and the prompt. Until all did, no message goes to any.
       */
      const settleMove = Effect.gen(function* () {
        const moving = yield* kv.get(Schema.Boolean, "moving");

        if (Option.isNone(moving)) return;

        yield* Effect.forEach(
          yield* summaries,
          (summary) =>
            Effect.gen(function* () {
              const kind = summary.kind === "orchestrator" ? "orchestrator" : "worker";

              yield* threads.getByName(summary.id).joinTeam(yield* contextNow(kind));
            }),
          { concurrency: 4, discard: true },
        );

        const reviewers = yield* kv.list(ThreadSummary, "reviewer:");

        yield* Effect.forEach(
          reviewers,
          ([, { id }]) =>
            Effect.gen(function* () {
              const reviewed = yield* readerContextOf(id);

              // Also when its change is gone: no thread keeps a sign-in of the sharer.
              yield* threads
                .getByName(id)
                .joinTeam(
                  reviewed === null
                    ? yield* contextNow("worker")
                    : yield* reviewContextNow(reviewed),
                );
            }),
          { concurrency: 4, discard: true },
        );
        yield* kv.remove("moving");
      }).pipe(settling.withPermits(1));

      const contextFor = (kind: "orchestrator" | "worker", author?: Author) =>
        Effect.andThen(settleMove, contextNow(kind, author));

      /** The last of several attempts at a task ended: now the owner can compare them. */
      const notifyCompare = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          if (next.attempt === undefined || previous === null) return;

          if (!isTrying(previous) || isTrying(next)) return;

          const all = yield* summaries;

          if (rivalsOf(next, all).length === 0 || Attempts.stillTry(next, all).length > 0) return;

          const { asks, title } = Attempts.compareWords(next, all);

          yield* tell({
            id: newId("ntf"),
            kind: "ReadyForReview",
            projectId: next.projectId,
            threadId: next.id,
            title,
            body: asks,
            at: Date.now(),
          });
        });

      const notifyFor = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          if (next.reminder?.due === true && previous?.reminder?.due !== true)
            return yield* tell({
              id: newId("ntf"),
              // Clients know only these two kinds, and this one says that it is the person's turn.
              kind: "WaitingOnYou",
              projectId: next.projectId,
              threadId: next.id,
              title: next.title,
              body: "You asked to be reminded.",
              at: Date.now(),
            });

          // Also with the same state: an attempt can be stopped before its first turn.
          yield* notifyCompare(previous, next);

          if (previous?.state === next.state) return;

          if (next.state !== "WaitingOnYou" && next.state !== "ReadyForReview") return;

          // Opened again for its merge (`reopenForMerge`): nothing new is ready.
          if (next.state === "ReadyForReview" && previous?.state === "Resolved") return;

          // One of several attempts: the end of the last one is what the owner waits for.
          if (next.state === "ReadyForReview" && rivalsOf(next, yield* summaries).length > 0)
            return;

          const openPulls = changesOf(next).flatMap((change) =>
            change.state === "open" && change.url !== null ? [change.url] : [],
          );

          const notification: Notification = {
            id: newId("ntf"),
            kind: next.state,
            projectId: next.projectId,
            threadId: next.id,
            title: next.title,
            body:
              next.state === "WaitingOnYou"
                ? // The system shows no Markdown.
                  snippetOf(next.waitingReason ?? "") || "Waiting on you"
                : ["Ready for review", ...openPulls].join(openPulls.length === 1 ? ": " : "\n"),
            at: Date.now(),
          };

          yield* tell(notification);
        });

      /** Give a thread's result to the worker that waits for it. False when none does. */
      const handBack = (next: ThreadSummary) =>
        Effect.gen(function* () {
          const key = awaitedKey(next.id);
          const link = Option.getOrNull(yield* kv.get(Awaited, key));

          if (link === null) return false;

          const stopped = next.state === "Idle" && (yield* threads.getByName(next.id).atRest());
          const found = HandBack.handBackOf(next, stopped);

          if (found === null || found.mark === link.told) return false;

          const heard = yield* threads.getByName(link.by).handedBack(
            next.id,
            `${HandBack.HAND_BACK}${next.id}:${next.updatedAt}`,
            HandBack.handBackText(next, found),
            Entry.cases.Message.make({
              id: "",
              at: 0,
              direction: "in",
              threadId: next.id,
              title: next.title,
              text: found.text,
            }),
            found.final,
            yield* contextFor("worker", yield* authorOf(link.by)),
          );

          if (found.final || !heard) yield* kv.remove(key);
          else yield* kv.put(Awaited, key, { ...link, told: found.mark });

          return heard;
        });

      /* ---------- test keys for previews ---------- */

      const production = DeploymentSecrets.make(kv, dataKey);

      const previewKeyList = kv.list(PreviewKeys.StoredKey, "preview-key:").pipe(
        Effect.map((rows) =>
          rows.map(([, { name, kind, limitUsd, updatedAt }]): PreviewKey => ({
            name,
            kind,
            limitUsd,
            updatedAt,
          })),
        ),
      );

      /* ---------- Linear agent sessions ---------- */

      const linearToken = Linear.accessToken({
        auth: linearAuth,
        app: Effect.suspend(() => owner.linearApp()),
        unseal: (sealed) =>
          Crypto.decrypt(dataKey(), sealed).pipe(
            Effect.map(Redacted.value),
            Effect.orElseSucceed(() => null),
          ),
        seal: (plain) => Crypto.encrypt(dataKey(), plain),
        save: (tokens) => owner.saveLinearTokens(tokens),
      }).pipe(
        Effect.map((current) => current?.token ?? null),
        Effect.orElseSucceed(() => null),
      );

      /** Post a thread's result to the Linear session that started it. */
      const replyToLinear = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          const sessionId = yield* kv
            .get(Schema.String, `linear:thread:${next.id}`)
            .pipe(Effect.map(Option.getOrNull));

          if (sessionId === null) return;

          if (linearReplyFor(previous, next, null) === null) return;

          const said = yield* threads
            .getByName(next.id)
            .saidLately()
            .pipe(Effect.catchCause(() => Effect.succeed(null)));

          const reply = linearReplyFor(previous, next, said);

          if (reply === null) return;

          const token = yield* linearToken;

          if (token === null) return;

          yield* Linear.activity(token, sessionId, reply.type, reply.body);

          // The orchestrator goes on with other work: one answer per Linear session.
          if (next.kind !== "worker") yield* kv.remove(`linear:thread:${next.id}`);
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.catch((error) => Effect.logWarning(`Linear reply: ${String(error)}`)),
        );

      /* ---------- comments on GitHub ---------- */

      const waitingOnGithub = (threadId: string) =>
        kv
          .get(Schema.Array(GitHubMention.Waiting), githubWaits(threadId))
          .pipe(Effect.map(Option.getOrElse((): ReadonlyArray<GitHubMention.Waiting> => [])));

      const saveWaiting = (threadId: string, waiting: ReadonlyArray<GitHubMention.Waiting>) =>
        waiting.length === 0
          ? kv.remove(githubWaits(threadId))
          : kv.put(Schema.Array(GitHubMention.Waiting), githubWaits(threadId), waiting);

      /** The thread that made this pull request, or that an earlier comment there started. */
      const githubThread = (mention: GitHubMention.Mention) =>
        Effect.gen(function* () {
          const workers = (yield* summaries).filter((item) => item.kind === "worker");
          const known = Option.getOrNull(yield* kv.get(ThreadId, githubSubject(mention)));

          return (
            workers.find((item) => changesOf(item).some(({ url }) => url === mention.about.url)) ??
            workers.find((item) => item.id === known) ??
            null
          );
        });

      /** Answer the comments on GitHub that a thread worked on, when it stops. */
      const replyToGithub = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          if (!GitHubMention.stopped(previous, next)) return;

          const waiting = yield* waitingOnGithub(next.id);

          if (waiting.length === 0) return;

          const thread = threads.getByName(next.id);
          const heard = yield* thread.saidTo(waiting.map(({ requestId }) => requestId));

          const replies = waiting.flatMap(({ place, requestId, told }) => {
            const said = heard.find((item) => item.requestId === requestId);

            // One that still waits for its turn is not answered by the turn before it.
            const reply =
              said?.begun === true ? GitHubMention.replyOf(next, told, said.said) : null;

            return reply === null ? [] : [{ place, requestId, reply }];
          });

          // Before the comments: one answer too few is better than the same one for ever.
          const now = yield* waitingOnGithub(next.id);

          yield* saveWaiting(
            next.id,
            now.flatMap((item) => {
              const mine = replies.find(({ requestId }) => requestId === item.requestId);

              return mine === undefined ? [item] : mine.reply.last ? [] : [{ ...item, told: true }];
            }),
          );

          // Two comments in one conversation get one answer, to the newer one.
          const newest = new Map(
            replies.map((item) => [GitHubMention.conversationOf(item.place), item] as const),
          );

          yield* Effect.forEach(
            newest.values(),
            ({ place, reply }) => thread.answerOnGithub(place, reply),
            { discard: true },
          );
        }).pipe(
          Effect.timeout("20 seconds"),
          Effect.catchCause((cause) => Effect.logWarning("GitHub comment not answered", cause)),
        );

      /** Start a worker thread. Tried again with the same `requestId`, it is the same thread. */
      const startWorker = (
        title: string,
        task: string,
        requestId: string,
        source: MessageSource,
        attachments: ReadonlyArray<Attachment> = [],
        author?: Author,
        forwarded?: Forwarded,
        setup?: ThreadSetup.Setup,
        /** The automations that led to it. */
        chain: ReadonlyArray<string> = [],
        replyTo?: ReplyTo,
        /** The folder on the person's Mac that it works in, and what the app shows to get its calls. */
        place?: { readonly folder: ThreadFolder; readonly key: string },
        /** It is one of several attempts at the task. `controls`: those of the first attempt. */
        trial?: { readonly attempt: Attempt; readonly controls?: Controls },
        replyPath?: ReadonlyArray<string>,
      ) =>
        Effect.gen(function* () {
          const project = yield* info;
          const id = yield* Routing.reserveWorker(kv, requestId, () => ThreadId.make(newId("thr")));

          const worker = threads.getByName(id);

          const summary = yield* worker.init({
            id,
            projectId: project.id,
            kind: "worker",
            title: trial === undefined ? title : attemptTitle(title, trial.attempt),
            ...(trial === undefined ? undefined : { attempt: trial.attempt }),
          });

          yield* kv.put(ThreadSummary, `thread:${id}`, summary);
          yield* automations.setChain(id, chain);
          yield* notePerson(id, author);

          // Before the first message: its turn must not get a workspace with the repositories.
          if (place !== undefined) {
            yield* worker.openFolder(place.folder, place.key);
            yield* owner.openFolder(id, project.id, place.folder.id);
          }

          // Before the first message, so its turn runs on them.
          if (setup !== undefined && setup.model !== null)
            yield* worker.setModel(yield* runsOn(setup.model, "code"));

          if (trial?.controls !== undefined) yield* worker.setControls(trial.controls);

          if (setup !== undefined && setup.effort !== null)
            yield* worker.setControls({ effort: setup.effort });

          yield* worker.send(
            task,
            requestId,
            yield* contextFor("worker", author),
            undefined,
            attachments,
            author,
            source,
            forwarded,
            false,
            replyTo,
            undefined,
            replyPath,
          );
          yield* emit(Events.threadStarted(summary));

          return summary;
        });

      /* ---------- review agents ---------- */

      /**
       * A model from another vendor than the one that a thread runs on now. A project with no
       * such model still gets its review, on the model that it would have had.
       */
      const modelOfOther = (threadId: ThreadId, standard: ModelChoice | null) =>
        Effect.gen(function* () {
          const author = Option.getOrNull(yield* kv.get(ThreadSummary, `thread:${threadId}`));
          const { listed } = yield* modelsNow;
          const own = author?.model ?? standard ?? listed[0]?.choice;

          return own === undefined
            ? standard
            : (offerOfOtherVendor(listed, own.model)?.choice ?? standard);
        });

      /** A reviewer's context: its rules, one repository to read, and nothing of the owner's. */
      const reviewContextNow = ({ role, model, modelName, otherVendor, target }: Reader) =>
        Effect.gen(function* () {
          const project = yield* info;
          const standard = modelOf(project, "worker");

          const named =
            modelName === null
              ? null
              : ThreadSetup.choose({ model: modelName }, yield* modelsNow, undefined);

          const chosen =
            model ??
            (named?.ok === true ? named.setup.model : null) ??
            (otherVendor ? yield* modelOfOther(target.threadId, standard) : standard);

          // One with a shell runs the software, so it gets the same setup as the author. Variables of
          // the environment are not secret; the secrets stay behind Egress, which it cannot use.
          const own = ReviewAgents.hasShell(target) ? yield* contextNow("worker") : null;

          // The setup script is for the project's first repository, where a worker runs it.
          const setUp = own?.repositories[0]?.slug === target.repository.slug ? own : null;

          const context: TurnContext = {
            sections: [
              { key: "role", text: role },
              ...(inTeam() ? [{ key: "team", text: Team.TEAM_GUIDE }] : []),
              {
                key: "project",
                text: `# Project: ${project.name}${project.instructions === "" ? "" : `\nThe owner's instructions for this project, which the author has too:\n${project.instructions}`}`,
              },
            ],
            model: yield* runsOn(chosen, "code"),
            repositories: [target.repository],
            setupScript: setUp?.setupScript ?? "",
            mcp: [PROJECT_SERVER],
            environmentId: own?.environmentId ?? null,
            envVars: own?.envVars ?? [],
            size: own?.size ?? DEFAULT_SIZE,
            space: spaceName,
            cacheInputs: setUp?.cacheInputs ?? "",
            controls: yield* controlLayers("worker"),
            review: target,
          };

          if (own === null || !ReadyWorkspace.holds(own.repositories, target.repository))
            return context;

          // The same as for the project's workers, so that all of them share one.
          const { repositories, setupScript: script, cacheInputs: inputs } = own;

          return { ...context, ready: { repositories, script, inputs } };
        });

      const reviewContext = (reader: Reader) =>
        Effect.andThen(settleMove, reviewContextNow(reader));

      // The callback is made before the reviews that it runs, so it reads them here.
      const reviewRunner: ReviewRunner = { run: () => Effect.void };

      const reviewTick = yield* Alchemy.makeCallback(
        "reviews",
        Effect.fn(function* (payload: { readonly threadId: string }) {
          yield* reviewRunner.run(ThreadId.make(payload.threadId));
        }),
      );

      // The same for the tests of the review agents.
      const testRunner: TestRunner = { run: () => Effect.void };

      const testTick = yield* Alchemy.makeCallback(
        "reviewTests",
        Effect.fn(function* (payload: { readonly test: string }) {
          yield* testRunner.run(payload.test);
        }),
      );

      /** The project is deleted now: its threads end one after the other, and none gets a review. */
      let closing = false;

      const reviewedThread = (id: string) =>
        Effect.suspend(() =>
          closing
            ? Effect.succeed(null)
            : kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrNull)),
        );

      const extensions = Extensions.make({
        kv,
        read: (source, ref) =>
          info.pipe(
            Effect.flatMap((project) =>
              threads.getByName(project.orchestratorId).extensionFiles(source, ref),
            ),
            Effect.catchCause((cause) =>
              Effect.as(
                Effect.logWarning("extension not read", cause),
                "The repository cannot be read now. Try again in a minute.",
              ),
            ),
          ),
        actions: actionsOf,
      });

      const agentFiles = AgentFiles.make({
        kv,
        extensions: extensions.list,
        repositories: info.pipe(Effect.map((project) => project.repositories)),
        read: (repository, known) =>
          info.pipe(
            Effect.flatMap((project) =>
              threads.getByName(project.orchestratorId).agentFiles(repository, known),
            ),
            // An older version of the thread does not know the call.
            Effect.catchCause(() => Effect.succeed(null)),
          ),
      });

      const reviews = Reviews.make({
        kv,
        thread: reviewedThread,
        repositories: info.pipe(Effect.map((project) => project.repositories)),
        files: agentFiles,
        newThreadId: () => ThreadId.make(newId("thr")),
        open: (id, title) =>
          info.pipe(
            Effect.flatMap((project) =>
              threads.getByName(id).init({ id, projectId: project.id, kind: "reviewer", title }),
            ),
          ),
        send: (reviewer, agent, target, text, requestId, instead) =>
          reviewContext(readerOf(agent, target)).pipe(
            Effect.flatMap((context) =>
              threads
                .getByName(reviewer)
                .send(
                  text,
                  requestId,
                  context,
                  undefined,
                  [],
                  undefined,
                  "review",
                  undefined,
                  instead,
                ),
            ),
          ),
        stop: (reviewer) => threads.getByName(reviewer).stop(null).pipe(Effect.asVoid),
        ask: (id, requestId, text, notice, soon) =>
          threads.getByName(id).ask(requestId, text, notice, soon),
        waitForOwner: (id, reason) => threads.getByName(id).waitForOwner(reason, "review"),
        noProblems: (id) => threads.getByName(id).noProblems(),
        tell: (reviewer, text, shots) =>
          threads.getByName(reviewer).note(
            Entry.cases.Assistant.make({
              id: "",
              at: 0,
              text,
              attachments: [...shots],
            }),
          ),
        askedOf: (id) => threads.getByName(id).requests(),
        filesOf,
        changedBetween,
        finished: (review) =>
          kv.get(ThreadSummary, `thread:${review.threadId}`).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (author) =>
                  Effect.gen(function* () {
                    yield* emit(Events.ofReview(review, author));
                    yield* merges.reviewEnded(author.id);
                    // After the queue, which can take the change now: then there is nothing to ask.
                    yield* mergeNews.settled(author.id);

                    const change = changesOf(author).find(
                      (item) => item.repository === review.repository,
                    );

                    // No thread repairs a change that is merged, so a person has to hear of it.
                    if (change?.state === "merged" && openProblems(review) > 0)
                      yield* mergeNews.found(author.id);

                    if (change === undefined || change.url === null) return;

                    const key = Reviews.commentKey(review.id);
                    const before = Option.getOrNull(yield* kv.get(Schema.Number, key));

                    const id = yield* threads
                      .getByName(author.id)
                      .commentReview(review, change.url, before);

                    if (id !== null && id !== before) yield* kv.put(Schema.Number, key, id);
                  }),
              }),
            ),
          ),
        hurry: (reviewer, requestId, { notice, text }) =>
          threads.getByName(reviewer).askInstead(requestId, text, notice),
        needsProof: (repository) =>
          merges
            .ruleOf(repository)
            .pipe(Effect.map((rule) => rule.mode === "auto" && rule.needsProof)),
        erase: (reviewer) => threads.getByName(reviewer).erase(),
        later: (id) =>
          reviewTick.schedule(id, { after: 0, payload: { threadId: id } }).pipe(Effect.orDie),
        retry: ({ id, threadId }, after) =>
          reviewTick.schedule(`retry:${id}`, { after, payload: { threadId } }).pipe(Effect.orDie),
      });

      const reviewTests: ReviewTests.ReviewTests = yield* ReviewTests.make({
        kv,
        now: () => Date.now(),
        newId,
        repositories: info.pipe(Effect.map((project) => project.repositories)),
        agents: reviews.agentsNow,
        usualUsd: (agent) =>
          kv.list(Run, "run:", { reverse: true, limit: 500 }).pipe(
            Effect.map((rows) => {
              const costs = rows.flatMap(([, run]) =>
                run.threadKind === "reviewer" &&
                run.outcome === "completed" &&
                run.threadTitle.startsWith(`${agent}: `)
                  ? [run.costUsd + (run.containerUsd ?? 0)]
                  : [],
              );

              return costs.length === 0
                ? null
                : costs.reduce((sum, usd) => sum + usd, 0) / costs.length;
            }),
          ),
        open: (id, title) =>
          info.pipe(
            Effect.flatMap((project) =>
              threads.getByName(id).init({ id, projectId: project.id, kind: "reviewer", title }),
            ),
          ),
        send: (reader, agent, target, text, requestId) =>
          reviewContext(readerOf(agent, target)).pipe(
            Effect.flatMap((context) =>
              threads
                .getByName(reader)
                .send(text, requestId, context, undefined, [], undefined, "review"),
            ),
          ),
        stop: (reader) => threads.getByName(reader).stop(null).pipe(Effect.asVoid),
        erase: (reader) => threads.getByName(reader).erase(),
        judge: (prompt, accept) =>
          Effect.gen(function* () {
            const ids = yield* owner.credentialIds();

            return (
              (yield* SmallModel.ask(credentials, ids, null, prompt, accept)) ??
              (yield* SmallModel.askWorkersAi(ai, prompt, accept))
            );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("project: review not compared", cause).pipe(Effect.as(null)),
            ),
          ),
        await: (id, test) => threads.getByName(id).awaitThread(test),
        show: (id, test, title) => threads.getByName(id).showAwaited(test, title),
        tell: (id, test, text, notice) =>
          Effect.gen(function* () {
            yield* threads
              .getByName(id)
              .handedBack(
                test,
                `${HandBack.HAND_BACK}${test}`,
                text,
                Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
                true,
                yield* contextFor("worker", yield* authorOf(id)),
              );
          }),
        // Two names: the look after a minute must not take the place of the one that is due now.
        later: (test, after) =>
          testTick
            .schedule(after === 0 ? `${test}:now` : test, { after, payload: { test } })
            .pipe(Effect.orDie),
      });

      testRunner.run = (test) => reviewTests.advance(test);

      /** What a reviewer's thread needs for its next turn; null: it reviews no open change. */
      const readerContextOf = (id: string) =>
        Effect.gen(function* () {
          const found = (yield* reviews.contextOf(id)) ?? (yield* reviewTests.contextOf(id));

          return found && readerOf(found.agent, found.target);
        });

      reviewRunner.run = (id) => reviews.advance(id);

      /* ---------- the merge queue ---------- */

      // The callback is made before the queue that it runs, so it reads it here.
      const mergeRunner: MergeRunner = { run: Effect.void };

      const mergeTick = yield* Alchemy.makeCallback(
        "merges",
        Effect.fn(function* () {
          yield* mergeRunner.run;
        }),
      );

      // The news is made after the queue that it reads.
      const mergeNews: MergeNews = {
        stopped: () => Effect.void,
        merged: () => Effect.void,
        found: () => Effect.void,
        settled: () => Effect.void,
      };

      // The actions are made after the queue that asks for them, so it reads them here.
      const eventActionsRunner: Pick<EventActions.EventActions, "standing"> = {
        standing: () => Effect.succeed({ running: false, problem: null }),
      };

      /** What stands against a merge with no person: the review agents, and the project's own code. */
      const standing = (id: ThreadId, repository: string) =>
        Effect.gen(function* () {
          const code = yield* eventActionsRunner.standing(id, repository);
          const found = yield* reviews.standing(id, repository);

          return code.running || code.problem !== null
            ? {
                ...found,
                running: found.running || code.running,
                problem: found.problem ?? (code.running ? null : code.problem),
                proved: false,
              }
            : found;
        });

      const merges = MergeQueue.make({
        kv,
        now: () => Date.now(),
        newId: () => newId("mrg"),
        thread: (id) => kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrNull)),
        threads: summaries,
        changesOf: MergeQueue.openChanges,
        filesOf,
        reviews: standing,
        start: (id, ticket) =>
          Effect.flatMap(info, (project) =>
            threads.getByName(id).takeTicket(ticket, project.mergeMethod ?? "auto"),
          ),
        diffOf,
        saidSince: (id, since) => threads.getByName(id).saidSince(since),
        substantial: (threadId, compared) =>
          Effect.gen(function* () {
            const binding = yield* ai.raw;
            const id = yield* ai.id;

            const run: AutoMode.RunModel<never> = (model, body) =>
              Effect.tryPromise(() =>
                // SAFETY: Workers AI accepts any JSON input for a catalog model; AutoMode decodes the answer.
                binding.run(model as Parameters<typeof binding.run>[0], body, {
                  gateway: { id },
                }),
              );

            const task = (yield* threads.getByName(threadId).firstUserText()) ?? "";

            return yield* MergeSeen.substantial(run, { ...compared, task });
          }),
        stopped: (id) => mergeNews.stopped(id),
        look: (id) => threads.getByName(id).lookAtTicket(),
        ask: (id, requestId, text, notice) => threads.getByName(id).ask(requestId, text, notice),
        waitForOwner: (id, reason, by) => threads.getByName(id).waitForOwner(reason, by),
        tipPasses: (record) =>
          threads
            .getByName(record.threadId)
            .branchPasses(record.repository)
            .pipe(Effect.catchCause(() => Effect.succeed(false))),
        checks: checksAt,
        checksAfter: (record) =>
          Effect.gen(function* () {
            const repo = (yield* info).repositories.find((item) => item.slug === record.repository);

            // A pipeline tells the project itself when it ends.
            if (repo === undefined || repositoryHost(repo) === "farstep") return null;

            return yield* threads
              .getByName(record.threadId)
              .commitChecks(record.repository, record.commit ?? "");
          }).pipe(Effect.catchCause(() => Effect.succeed(null))),
        startThread: (title, task, requestId) =>
          startWorker(title, task, requestId, "checks").pipe(Effect.map((summary) => summary.id)),
        note: (text, requestId) =>
          Effect.flatMap(info, (project) =>
            threads
              .getByName(project.orchestratorId)
              .note(Entry.cases.Notice.make({ id: "", at: 0, text }), requestId),
          ),
        later: (after) =>
          mergeTick
            // `progress`: a look that plans the next one is not a failed try, so no backoff.
            .schedule("queue", { after, payload: null, progress: Date.now() })
            .pipe(Effect.orDie),
      });

      mergeRunner.run = merges.advance;

      /* ---------- places: how many threads work at the same time ---------- */

      // The callback is made before the places that it looks at, so it reads them here.
      const placeRunner: MergeRunner = { run: Effect.void };

      const placeTick = yield* Alchemy.makeCallback(
        "places",
        Effect.fn(function* () {
          yield* placeRunner.run;
        }),
      );

      const places = yield* Places.make({
        kv,
        now: () => Date.now(),
        limit: Effect.map(info, threadLimitOf),
        offer: (threadId) =>
          threads
            .getByName(threadId)
            .placeFree()
            .pipe(Effect.catchCause(() => Effect.succeed(null))),
        works: (threadId) =>
          threads
            .getByName(threadId)
            .worksNow()
            .pipe(Effect.catchCause(() => Effect.succeed(true))),
        later: placeTick
          .schedule("look", { after: Places.LOOK_MS, payload: null, progress: Date.now() })
          .pipe(Effect.orDie),
      });

      placeRunner.run = places.look;

      /** The queue takes nothing from a resolved thread, and its change can still be open. */
      const reopenForMerge = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const found = Option.getOrNull(yield* kv.get(ThreadSummary, `thread:${threadId}`));

          if (found?.state === "Resolved" && MergeQueue.openChanges(found).length > 0)
            yield* threads.getByName(threadId).reopen(true);
        });

      /**
       * A person said yes to a merge: every chat with an open card about it has its answer.
       * `asker` is the chat whose card they pressed. With `asSeen` the change may merge
       * with its problems, so its own thread gets no turn that could add work nobody saw.
       */
      const answerCards = (
        threadId: ThreadId,
        repository: string | null,
        { asker, asSeen = false }: { readonly asker?: ThreadId; readonly asSeen?: boolean } = {},
      ) =>
        Effect.gen(function* () {
          const all = yield* summaries;

          const waiting = all
            .filter((thread) => thread.state === "WaitingOnYou")
            .map((thread) => thread.id);

          // A card for several changes has its answer when nothing is left to ask about.
          const answered = [
            ...(yield* merges.wanted),
            ...all.flatMap((thread) =>
              changesOf(thread).flatMap((change) =>
                change.state === "merged"
                  ? [{ threadId: thread.id, repository: change.repository }]
                  : [],
              ),
            ),
          ];

          const chats = new Set([(yield* info).orchestratorId, threadId, ...waiting]);

          if (asker !== undefined) chats.add(asker);

          yield* Effect.forEach(
            chats,
            (chat) =>
              threads
                .getByName(chat)
                .mergeAnswered(threadId, repository, !asSeen || chat !== threadId, answered)
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("project: a merge card stays open", cause),
                  ),
                ),
            { concurrency: "unbounded", discard: true },
          );
        });

      /** Close the cards of all chats that ask to merge this thread's changes. Gives how many. */
      const endMergeCards = (threadId: string, endIn: (chat: ThreadSummary) => Settled.End) =>
        Effect.gen(function* () {
          const { orchestratorId } = yield* info;

          const chats = (yield* summaries).filter(
            ({ id, state }) => state === "WaitingOnYou" || id === orchestratorId || id === threadId,
          );

          const closed = yield* Effect.forEach(
            chats,
            (chat) =>
              threads
                .getByName(chat.id)
                .callOffMerge(ThreadId.make(threadId), endIn(chat))
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("project: a merge card stays open", cause).pipe(Effect.as(0)),
                  ),
                ),
            { concurrency: 4 },
          );

          return closed.reduce((sum, cards) => sum + cards, 0);
        });

      /**
       * The owner's words reached the thread of a change, there or through the project chat: the
       * question to merge it is answered. If the words ask for the merge, the agent merges by them.
       */
      const repliedTo = (threadId: string) =>
        endMergeCards(threadId, (chat) => Settled.ofReply(chat, threadId));

      /** Close the questions of these chats that something else answered (lib/Settled.ts). */
      const settleIn = (
        chats: ReadonlyArray<ThreadSummary>,
        told: boolean,
        /** The projects that the owner just allowed for good, or where messages were turned off. */
        peers: Pick<Settled.Now["messages"], "allowed" | "off"> = { allowed: [], off: [] },
        /** The deploy to production that just ended. */
        deploy?: Settled.Now["deploy"],
      ) =>
        Effect.gen(function* () {
          if (chats.length === 0) return;

          const project = yield* settled;
          const { environmentId, mergeMethod = "auto" } = project;
          const { grant, rules } = yield* merges.state;

          const now = {
            threads: yield* summaries,
            environment: environmentId === null ? null : yield* owner.environment(environmentId),
            grant,
            project: {
              rules,
              mergeMethod,
              threadLimit: threadLimitOf(project),
              reviewAgents: yield* reviews.agents,
              runNotes: yield* reviews.runNotes,
              learning: yield* learning,
              defaults: defaultsOf(project),
            },
            messages: {
              on: takesMessages(project),
              ...peers,
            },
            deploy,
            at: Date.now(),
          };

          yield* Effect.forEach(
            chats,
            (chat) =>
              Effect.gen(function* () {
                if (chat.reauthUrl !== null || chat.waitingReason === Team.LIMIT_REACHED)
                  return yield* resumeIn(chat);

                const stub = threads.getByName(chat.id);
                const over = Settled.overOf(yield* stub.openAsks(), { ...now, chat });

                yield* stub.settle(over, yield* controlLayers(chat.kind), told);
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("project: open questions not looked at", cause),
                ),
              ),
            { concurrency: 4, discard: true },
          );
        });

      let settledAt = 0;

      /** Look at all that waits for the person, and end what is over. */
      const settleAll = (told: boolean) =>
        Effect.gen(function* () {
          if (!told && Date.now() - settledAt < SETTLE_MS) return;

          settledAt = Date.now();

          yield* settleIn(
            (yield* summaries).filter((thread) => thread.state === "WaitingOnYou"),
            told,
          );
        });

      /** A change was merged or closed, or its thread resolved: the cards about it are over. */
      const settleFor = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          const before = new Map(
            previous === null
              ? []
              : changesOf(previous).map((change) => [change.repository, change.state]),
          );

          const ended =
            (next.state === "Resolved" && previous?.state !== "Resolved") ||
            changesOf(next).some(
              ({ repository, state }) => state !== "open" && before.get(repository) !== state,
            );

          if (!ended) return;

          const { orchestratorId } = yield* info;

          // Its own thread closes its cards itself.
          yield* settleIn(
            (yield* summaries).filter(
              ({ id, state }) =>
                id !== next.id && (state === "WaitingOnYou" || id === orchestratorId),
            ),
            false,
          );
        });

      /* ---------- events and automations ---------- */

      // The callbacks are made before the automations that they run, so they read them here.
      const automationRunner: AutomationRunner = {
        tick: () => Effect.void,
        fire: () => Effect.void,
        mcpTick: () => Effect.void,
      };

      // The name is from before automations: timers that wait now were set under it.
      const tick = yield* Alchemy.makeCallback(
        "scheduledTask",
        Effect.fn(function* (payload: { readonly taskId: string }) {
          yield* automationRunner.tick(payload.taskId);
        }),
      );

      const fire = yield* Alchemy.makeCallback(
        "automation",
        Effect.fn(function* (job: Automations.Job) {
          yield* automationRunner.fire(job);
        }),
      );

      const mcpTick = yield* Alchemy.makeCallback(
        "mcpEvents",
        Effect.fn(function* (payload: { readonly subscriptionId: string }) {
          yield* automationRunner.mcpTick(payload.subscriptionId);
        }),
      );

      const mcpEvents = McpEvents.make({
        kv,
        signed: (id) =>
          signed(id).pipe(
            Effect.map(({ server }) => server),
            Effect.mapError((cause) => new McpEvents.McpEventsError({ message: cause.message })),
          ),
        allowed: (id) => Effect.map(reachById(id), (found) => found !== null),
        address: (id) =>
          Effect.gen(function* () {
            const origin = Option.getOrNull(yield* kv.get(Schema.String, "public-origin"));

            return origin === null
              ? null
              : `${origin}${McpEvents.PATH}${encodeURIComponent((yield* info).id)}/${id}`;
          }),
        schedule: (subscriptionId, afterMs) =>
          mcpTick
            .schedule(subscriptionId, { after: afterMs, payload: { subscriptionId } })
            .pipe(Effect.orDie),
        cancel: (subscriptionId) => mcpTick.cancel(subscriptionId).pipe(Effect.orDie),
        emit: (draft) => emit(draft),
      });

      const automations = Automations.make({
        kv,
        now: () => Date.now(),
        newId: () => AutomationId.make(newId("auto")),
        thread: (id) => kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrNull)),
        isConversation: info.pipe(Effect.map((project) => project.kind === "conversation")),
        start: (work) =>
          startWorker(
            work.title,
            work.text,
            work.requestId,
            work.source,
            [],
            undefined,
            undefined,
            undefined,
            work.chain,
          ).pipe(Effect.map((summary) => summary.id)),
        tellChat: (work) =>
          Effect.gen(function* () {
            const project = yield* info;
            const chat = threads.getByName(project.orchestratorId);
            const context = yield* contextFor("orchestrator");

            if (project.kind === "conversation")
              yield* chat.send(
                work.text,
                work.requestId,
                context,
                undefined,
                [],
                undefined,
                work.source,
              );
            else yield* chat.wake(work.source, work.requestId, work.text, work.notice, context);

            return project.orchestratorId;
          }),
        tellThread: (id, work) =>
          contextFor("worker").pipe(
            Effect.flatMap((context) =>
              threads
                .getByName(id)
                .wake(work.source, work.requestId, work.text, work.notice, context),
            ),
            Effect.as(id),
          ),
        later: (job, afterMs = 0) =>
          fire
            .schedule(`${job.automationId}:${job.eventId}`, { after: afterMs, payload: job })
            .pipe(Effect.orDie),
        arm: (id, schedule) =>
          (schedule === null
            ? tick.cancel(id)
            : tick.schedule(id, { ...schedule, payload: { taskId: id } })
          ).pipe(Effect.orDie),
        mcp: mcpEvents,
        feedback: {
          add: (draft, chain) => feedback.add(draft, chain),
          isWaiting: Effect.suspend(() => feedback.isWaiting),
          sort: (automation, chain) => feedback.sort(automation, chain),
        },
        code: {
          hears: (automation, event) => eventActions.hears(automation, event),
          run: (automation, event) => eventActions.run(automation, event),
          setCheck: (automation, event, call) => eventActions.setCheck(automation, event, call),
          ended: (automation, event, error) => eventActions.ended(automation, event, error),
          openIssue: (draft, requestId, chain) =>
            Effect.gen(function* () {
              const key = `issue-for:${requestId}`;

              if (Option.isSome(yield* kv.get(Schema.Boolean, key))) return;

              yield* kv.put(Schema.Boolean, key, true);
              yield* openIssue(draft, chain);
            }),
        },
      });

      /* ---------- workflows ---------- */

      // The callback is made before the runs that it moves, so it reads them here.
      const workflowRunner: WorkflowRunner = { run: () => Effect.void };

      const workflowTick = yield* Alchemy.makeCallback(
        "workflows",
        Effect.fn(function* (payload: WorkflowJob) {
          yield* workflowRunner.run(payload.runId);
        }),
      );

      /** An agent of a workflow that only reads: a worker's code and setup, and nothing of the owner's. */
      const stepContext = ({
        by,
        effort,
        model,
      }: Pick<Workflows.Step, "by" | "effort" | "model">) =>
        Effect.gen(function* () {
          const project = yield* info;
          const own = yield* contextFor("worker", by === null ? undefined : yield* authorOf(by));
          const chosen = yield* setupOf({ model, effort });
          const named = chosen.ok ? chosen.setup.model : null;

          const context: TurnContext = {
            sections: [
              { key: "role", text: Workflows.STEP_ROLE },
              ...own.sections.filter(({ key }) => key === "team"),
              {
                key: "project",
                text: `# Project: ${project.name}${project.instructions === "" ? "" : `\nThe owner's instructions for this project:\n${project.instructions}`}`,
              },
            ],
            model: named === null ? own.model : yield* runsOn(named, "code"),
            repositories: own.repositories,
            setupScript: own.setupScript,
            mcp: [PROJECT_SERVER],
            environmentId: own.environmentId ?? null,
            envVars: own.envVars ?? [],
            size: own.size ?? DEFAULT_SIZE,
            space: spaceName,
            cacheInputs: own.cacheInputs ?? "",
            controls: yield* controlLayers("worker"),
            step: true,
          };

          // The project's ready workspace starts sooner. A reader takes only one repository from it.
          return own.repositories.length === 1
            ? {
                ...context,
                ready: {
                  repositories: own.repositories,
                  script: own.setupScript,
                  inputs: own.cacheInputs ?? "",
                },
              }
            : context;
        });

      const workflows = Workflows.make({
        kv,
        now: () => Date.now(),
        newRunId: () => newId(Workflows.RUN_PREFIX),
        newThreadId: () => ThreadId.make(newId("thr")),
        play: (runId, program) =>
          Effect.promise(() => WorkflowProgram.play(programSandbox(runId), program)),
        files: agentFiles.workflows,
        refresh: agentFiles.refresh,
        modelProblem: (model, effort) =>
          setupOf({ model, effort }).pipe(
            Effect.map((chosen) => (chosen.ok ? null : chosen.reason)),
          ),
        read: (step) =>
          Effect.gen(function* () {
            const { effort, prompt, requestId, threadId, title } = step;
            const project = yield* info;
            const thread = threads.getByName(threadId);

            yield* thread.init({ id: threadId, projectId: project.id, kind: "reviewer", title });

            if (effort !== undefined) yield* thread.setControls({ effort });

            yield* thread.send(
              prompt,
              requestId,
              yield* stepContext(step),
              undefined,
              [],
              step.by === null ? undefined : yield* authorOf(step.by),
              "thread",
            );
          }),
        remind: (step) =>
          Effect.gen(function* () {
            // On the model that it has, whatever the program named.
            yield* threads
              .getByName(step.threadId)
              .ask(step.requestId, step.prompt, "It ended with no result, and was asked for it.");
          }),
        stepState: (id) => threads.getByName(id).stepState(),
        change: (step) =>
          Effect.gen(function* () {
            const chosen = yield* setupOf({ model: step.model, effort: step.effort });

            const summary = yield* startWorker(
              step.title,
              step.prompt,
              step.requestId,
              "thread",
              [],
              step.by === null ? undefined : yield* authorOf(step.by),
              undefined,
              chosen.ok ? chosen.setup : undefined,
              step.chain,
            );

            return summary.id;
          }),
        thread: (id) => kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrNull)),
        stop: (id) => threads.getByName(id).stop(null).pipe(Effect.asVoid),
        erase: (id) => Effect.andThen(kv.remove(`reviewer:${id}`), threads.getByName(id).erase()),
        watch: (by, runId) =>
          Effect.gen(function* () {
            // The project chat hears of each run.
            return by === (yield* info).orchestratorId
              ? null
              : yield* threads.getByName(by).awaitThread(runId);
          }),
        tell: (run, requestId, text, chain) =>
          Effect.gen(function* () {
            const project = yield* info;
            const line = Workflows.endLine(run);

            if (run.by !== null && run.by !== project.orchestratorId) {
              yield* threads
                .getByName(run.by)
                .handedBack(
                  run.id,
                  `${HandBack.HAND_BACK}${requestId}`,
                  text,
                  Entry.cases.Notice.make({ id: "", at: 0, text: line }),
                  true,
                  yield* contextFor("worker", yield* authorOf(run.by)),
                );

              return;
            }

            yield* automations.setChain(requestId, chain);
            yield* threads
              .getByName(project.orchestratorId)
              .wake("thread", requestId, text, line, yield* contextFor("orchestrator"));
          }),
        ended: (run, chain) => emit(Events.workflowFinished(run), chain),
        later: (key, runId, after) =>
          workflowTick
            .schedule(key, { after, payload: { runId }, progress: Date.now() })
            .pipe(Effect.orDie),
      });

      workflowRunner.run = workflows.advance;

      const feedback: Feedback.Feedback = Feedback.make({
        kv,
        now: () => Date.now(),
        emit: (draft, chain) => emit(draft, chain),
        ask: (prompt, accept) =>
          Effect.gen(function* () {
            const ids = yield* owner.credentialIds();

            return (
              (yield* SmallModel.ask(credentials, ids, null, prompt, accept)) ??
              (yield* SmallModel.askWorkersAi(ai, prompt, accept))
            );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("project: feedback not sorted", cause).pipe(Effect.as(null)),
            ),
          ),
        issues: Effect.suspend(() => issues),
        saveIssue: (issue) => saveIssue(issue),
        openIssue: (draft, chain) => openIssue(draft, chain),
        startIssue: (issue, chain) =>
          startIssueThread(issue, undefined, chain).pipe(Effect.map(({ summary }) => summary.id)),
        threads: summaries,
      });

      const eventActions: EventActions.EventActions = EventActions.make({
        kv,
        now: () => Date.now(),
        files: agentFiles,
        threads: summaries,
        read: actionsOf,
        run: (request) =>
          ci.react(request).pipe(
            Effect.retry({ times: 2, schedule: Schedule.spaced("2 seconds") }),
            Effect.catchCause((cause) =>
              Effect.as(Effect.logError("action of a CI file did not run", cause), null),
            ),
          ),
        automations: {
          list: automations.list,
          ofFile: automations.ofFile,
          ask: (id, thread, change) => automations.ask(id, Events.newCommit(thread, change)),
        },
        settled: (thread, change, failed) =>
          Effect.gen(function* () {
            yield* threads
              .getByName(thread.id)
              .checksEnded(Lifecycle.ofAction(change, failed, Date.now()));
            yield* merges.reviewEnded(thread.id);
            yield* mergeNews.settled(thread.id);
          }),
      });

      eventActionsRunner.standing = eventActions.standing;

      automationRunner.tick = automations.tick;
      automationRunner.fire = automations.fire;
      // The list first: it takes over the subscriptions from before automations had them.
      automationRunner.mcpTick = (id) => Effect.andThen(automations.list, mcpEvents.tick(id));

      /** Webhooks of a GitHub repository go to the projects that the first space lists for it. */
      const noteGithub = (before: ReadonlyArray<string>, after: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const { id } = yield* info;

          yield* owners.getByName(Auth.FIRST_SPACE).noteGithubProjects(id, before, after);
          yield* kv.put(Schema.Boolean, "github-noted", true);
        });

      /** For projects from before the list. */
      const noteGithubOnce = Effect.gen(function* () {
        if (Option.isNone(yield* kv.get(Schema.Boolean, "github-noted")))
          yield* noteGithub([], githubOf((yield* info).repositories));
      });

      let pullsLookedAt = 0;

      /** The approvals whose thread was asked if they still hold it. */
      const looked = new Set<string>();

      /** Something happened in this project: what Farstep itself does then, and the automations. */
      const emit = (
        draft: EventDraft,
        chain?: ReadonlyArray<string>,
      ): Effect.Effect<void, never, RuntimeContext> =>
        Effect.gen(function* () {
          yield* noteGithubOnce;

          // Ahead of the check below: a run that broke off after it would lose the news.
          if (draft.name === "change.merged" && draft.threadId !== null)
            yield* mergeNews.merged(draft.threadId, draft.key);

          yield* eventActions.refresh;

          if (!(yield* automations.emit(draft, chain))) return;

          if (draft.name === "change.merged" || draft.name === "change.closed")
            yield* eventActions.forget(draft);

          if (draft.name === "change.merged" && draft.threadId !== null)
            yield* closeIssueOf(draft.threadId, draft.url);
        });

      /** The owner can turn the sorting off, and then nothing is taken. */
      const takesFeedback = automations.list.pipe(
        Effect.map((all) =>
          all.some(({ id, enabled }) => id === Feedback.AUTOMATION_ID && enabled),
        ),
      );

      const takeFeedback = (draft: Feedback.Draft) =>
        Effect.gen(function* () {
          if (yield* takesFeedback) yield* feedback.add(draft);
        });

      /** The part of the address that names this project's form. A page can show it. */
      const feedbackKey = Effect.gen(function* () {
        const own = yield* kv.get(Schema.String, "feedback-key");

        if (Option.isSome(own)) return own.value;

        const next = crypto.randomUUID().replaceAll("-", "");

        yield* kv.put(Schema.String, "feedback-key", next);

        return next;
      });

      /** Where people send feedback; null: no person used this deployment's address yet. */
      const feedbackAddress = Effect.gen(function* () {
        const origin = Option.getOrNull(yield* kv.get(Schema.String, "public-origin"));

        return origin === null || !(yield* takesFeedback)
          ? null
          : `${origin}${Feedback.PATH}${(yield* info).id}/${yield* feedbackKey}`;
      });

      /** The automations that led to what a thread's agent does now. */
      const chainNow = (from: string) =>
        Effect.gen(function* () {
          const project = yield* info;

          if (from !== project.orchestratorId) return yield* automations.chainOf(from);

          const asked = yield* threads.getByName(from).asked();

          return asked === null ? [] : yield* automations.chainOf(asked.requestId);
        });

      const issues = kv
        .list(Issue, "issue:")
        .pipe(Effect.map((rows) => rows.map(([, issue]) => issue)));

      /** Issues and stored changes count together. A number is never used again, also after a delete. */
      const nextNumber = Effect.gen(function* () {
        const number = Option.getOrElse(yield* kv.get(Schema.Number, "issue-count"), () => 0) + 1;

        yield* kv.put(Schema.Number, "issue-count", number);

        return number;
      });

      const issueOf = (id: IssueId) =>
        kv.get(Issue, `issue:${id}`).pipe(Effect.map(Option.getOrNull));

      const saveIssue = (issue: Issue) =>
        kv.put(Issue, `issue:${issue.id}`, issue).pipe(Effect.as(issue));

      const openIssue = (
        { feedback: said, ...draft }: Pick<Issue, "title" | "body" | "feedback">,
        chain?: ReadonlyArray<string>,
      ) =>
        Effect.gen(function* () {
          const now = Date.now();

          const issue = yield* saveIssue({
            id: IssueId.make(newId("iss")),
            number: yield* nextNumber,
            title: draft.title,
            body: draft.body,
            state: "open",
            threadId: null,
            createdAt: now,
            updatedAt: now,
            ...(said === undefined ? undefined : { feedback: said }),
          });

          yield* emit(Events.ofIssue(issue), chain);

          return issue;
        });

      /** A change of a thread merged. When all of them are, the issue it worked on is done. */
      const closeIssueOf = (threadId: ThreadId, url: string | null) =>
        Effect.gen(function* () {
          const thread = yield* summaryOf(threadId);

          // The Git host can tell it before the thread has seen it.
          if (thread !== undefined && !allMerged(thread, url)) return;

          const issue = (yield* issues).find(
            (item) => item.threadId === threadId && item.state === "open",
          );

          if (issue !== undefined)
            yield* emit(
              Events.ofIssue(
                yield* saveIssue({ ...issue, state: "closed", updatedAt: Date.now() }),
              ),
            );
        });

      /** A merged change moves its repository on: the other open changes are now behind. */
      const tellBehind = (previous: ThreadSummary | null, next: ThreadSummary) =>
        Effect.gen(function* () {
          const before = previous === null ? [] : mergedHere(previous);
          const moved = mergedHere(next).filter((repository) => !before.includes(repository));

          if (moved.length === 0) return;

          const open = (yield* summaries).flatMap((item) =>
            item.id === next.id
              ? []
              : changesOf(item)
                  .filter((change) => change.state === "open" && moved.includes(change.repository))
                  .map((change) => ({ id: item.id, repository: change.repository })),
          );

          yield* Effect.forEach(
            open,
            (item) =>
              threads
                .getByName(item.id)
                .baseMoved(item.repository)
                .pipe(Effect.catchCause((cause) => Effect.logWarning("thread not told", cause))),
            { concurrency: 4, discard: true },
          );
        });

      const learning = kv
        .get(Schema.Boolean, "learning")
        .pipe(Effect.map(Option.getOrElse(() => true)));

      /** Commits what a pass found. `full`: files that took no more. */
      const saveFound = Effect.fn(function* (
        repo: MemoryRepo.Repo,
        thread: ThreadSummary,
        changes: ReadonlyArray<Learn.Change>,
        sources?: (change: Learn.Change) => ReadonlyArray<number>,
      ) {
        const author = MemoryRepo.threadAuthor(thread.title, thread.id);
        const now = Date.now();
        const saved: Array<string> = [];
        const full: Array<string> = [];

        for (const change of changes) {
          const stamp = Learn.stampOf(now, thread.id, sources?.(change));
          let lessons: ReadonlyArray<string> = [];

          const commit = yield* repo.change(
            [change.path],
            (current) =>
              Effect.map(repo.list, (all): ReadonlyArray<GitFileChange> => {
                const next = Learn.applyTo(current.get(change.path) ?? null, change, stamp);

                lessons = next?.lessons ?? [];

                if (next === null) return [];

                if (Memory.refusal(all, { ...next, path: change.path }) !== null) {
                  full.push(change.path);

                  return [];
                }

                return [{ path: change.path, content: next.content }];
              }),
            `learn ${change.path}`,
            author,
          );

          if (commit === null) continue;

          saved.push(...lessons);

          yield* repo.change(
            [Memory.MEMORY_INDEX],
            (current) => {
              const content = Learn.indexWith(current.get(Memory.MEMORY_INDEX) ?? null, change);

              return Effect.succeed(
                content === null ? [] : [{ path: Memory.MEMORY_INDEX, content }],
              );
            },
            `edit ${Memory.MEMORY_INDEX}`,
            author,
          );
        }

        return { lessons: saved, full };
      });

      /** Saves the decisions of turns that leave the project chat's context. False: some are not saved. */
      const keepDecisions = (
        threadId: string,
        turns: string,
        sources: ReadonlyArray<number> = [],
      ) =>
        Effect.gen(function* () {
          const thread = yield* summaryOf(threadId);

          if (thread === undefined) return false;

          const repo = yield* MemoryRepo.open(memoryRepos, (yield* info).id, memory);
          const ids = yield* owner.credentialIds();
          let full: ReadonlyArray<string> = [];

          for (let attempt = 0; attempt < 2; attempt += 1) {
            const prompt = Learn.keepPromptOf(yield* repo.files, turns, full);

            const found =
              (yield* SmallModel.ask(credentials, ids, null, prompt, Learn.parseKept)) ??
              (yield* SmallModel.askWorkersAi(ai, prompt, Learn.parseKept));

            if (found === null) return false;

            const origins = sources.map((message) => ({ messages: [message] }));
            const from = (change: Learn.Change) => Learn.sourcesOf(origins, change);

            // Never cut a decision whose source the model could not identify.
            if (sources.length > 0 && found.changes.some((change) => from(change).length === 0))
              return false;

            const saved = yield* saveFound(repo, thread, found.changes, from);

            full = saved.full;

            if (full.length === 0) break;
          }

          return full.length === 0;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("project: decisions not saved", cause).pipe(Effect.as(false)),
          ),
        );

      const relatedMemory = (goal: string, timeZone: string | null) =>
        Effect.gen(function* () {
          const now = new Date();

          const own = MemoryRepo.open(memoryRepos, (yield* info).id, memory).pipe(
            Effect.flatMap((repo) => repo.files),
          );

          const general = inTeam()
            ? Effect.succeed(null)
            : MemoryRepo.open(
                memoryRepos,
                Spaces.generalMemory(spaceName),
                Effect.suspend(() => owner.legacyMemory()),
              ).pipe(Effect.flatMap((repo) => repo.files));

          const [ownFiles, generalFiles] = yield* Effect.all([own, general], { concurrency: 2 });

          return Memory.relatedTo(
            [
              { scope: "project", files: Memory.blankEnded(ownFiles, now, timeZone) },
              ...(generalFiles === null
                ? []
                : [
                    {
                      scope: "general" as const,
                      files: Memory.blankEnded(generalFiles, now, timeZone),
                    },
                  ]),
            ],
            goal,
          );
        }).pipe(
          Effect.timeout("10 seconds"),
          Effect.catchCause((cause) =>
            Effect.logWarning("project: no related memory", cause).pipe(Effect.as("")),
          ),
        );

      /** The project chat's `remember`. The answer says what is in memory now, or why nothing is. */
      const remember = (threadId: string, asked: Remembered) =>
        Effect.gen(function* () {
          const thread = yield* summaryOf(threadId);
          const change = Learn.rememberedOf(asked);

          if (thread === undefined) return { ok: false, text: "This thread has no memory." };

          if (!("path" in change)) return { ok: false, text: change.refused };

          const general = asked.scope === "general";

          if (general && inTeam())
            return { ok: false, text: "A shared project has no general memory." };

          const repo = yield* general
            ? MemoryRepo.open(
                memoryRepos,
                Spaces.generalMemory(spaceName),
                Effect.suspend(() => owner.legacyMemory()),
              )
            : MemoryRepo.open(memoryRepos, (yield* info).id, memory);

          const messages = yield* threads.getByName(threadId).memorySources();
          const { full, lessons } = yield* saveFound(repo, thread, [change], () => messages);

          if (full.length > 0)
            return { ok: false, text: `${change.path} is full. Name another file.` };

          return {
            ok: true,
            text:
              lessons.length > 0 ? `Saved in ${change.path}.` : `${change.path} says it already.`,
          };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("project: remember failed", cause).pipe(
              Effect.as({ ok: false, text: "Not saved: memory cannot be reached now. Try again." }),
            ),
          ),
        );

      /**
       * One pass over a thread's new turns for one memory (lib/Learn.ts): a small model names
       * the lines worth keeping, and each file is one commit in the thread's name. Gives the
       * lines saved, or null when no model could answer.
       */
      const learnFrom = Effect.fn(function* (
        scope: Memory.MemoryScope,
        thread: ThreadSummary,
        exchanges: ReadonlyArray<Learn.Exchange>,
      ) {
        const project = yield* info;

        const repo = yield* scope === "general"
          ? MemoryRepo.open(
              memoryRepos,
              Spaces.generalMemory(spaceName),
              Effect.suspend(() => owner.legacyMemory()),
            )
          : MemoryRepo.open(memoryRepos, project.id, memory);

        const known = yield* repo.files;
        const person = yield* personOf(undefined);

        const clock = Prompt.clock({ now: new Date(), timeZone: person?.timeZone ?? null });
        const prompt = Learn.promptOf(scope, known, exchanges, clock);

        if (prompt === null) return { lessons: [], repeats: [] };

        const ids = yield* owner.credentialIds();

        const found =
          (yield* SmallModel.ask(credentials, ids, null, prompt, Learn.parse)) ??
          (yield* SmallModel.askWorkersAi(ai, prompt, Learn.parse));

        if (found === null) return null;

        if (
          exchanges.every(({ messages }) => messages?.length) &&
          found.changes.some((change) => Learn.sourcesOf(exchanges, change).length === 0)
        )
          return null;

        // Read before this pass writes: a line it adds now was not said before.
        const repeats = Learn.repeatsIn(known, found.again, thread.id);

        const { lessons } = yield* saveFound(repo, thread, found.changes, (change) =>
          Learn.sourcesOf(exchanges, change),
        );

        return { lessons, repeats };
      });

      /** Keep an edit, and show its card in the thread and in the project chat. */
      const recordEdit = Effect.fn(function* (edit: AgentEdit, texts: AgentEdits.Texts) {
        const project = yield* info;

        yield* addAgentEdit(edit, texts);

        const note = Entry.cases.Notice.make({
          id: "",
          at: 0,
          text: `${AgentEdits.titled(edit).title}. ${edit.reason}`,
          edit: { projectId: project.id, editId: edit.id },
        });

        yield* threads.getByName(edit.threadId).note(note);

        if (edit.threadId !== project.orchestratorId)
          yield* threads.getByName(project.orchestratorId).note(note);
      });

      /** An automation as an edit keeps it; null when there is none. */
      const automationText = (id: string) =>
        Effect.map(automations.list, (all) => {
          const found = all.find((item) => item.id === id);

          return found === undefined ? null : AgentEdits.automationText(found);
        });

      /** Run a change by an agent to one automation, and record what it did. */
      const recorded = <A, E, R>(
        from: string,
        id: AutomationId | null,
        change: Effect.Effect<A, E, R>,
        idOf: (result: A) => string | null,
      ) =>
        Effect.gen(function* () {
          const before = id === null ? null : yield* automationText(id);
          const result = yield* change;
          const changed = id ?? idOf(result);
          const after = changed === null ? null : yield* automationText(changed);

          if (changed === null || before === after) return result;

          const thread = yield* summaryOf(from);
          const said = AgentEdits.automationChange(before, after);

          yield* recordEdit(
            {
              id: newId("edt"),
              at: Date.now(),
              threadId: from,
              threadTitle: thread?.title ?? "Project chat",
              title: said.title,
              target: `${AUTOMATION_TARGET}${changed}`,
              reason: said.reason,
              asks: null,
              state: "applied",
              patch: AgentEdits.patchOf(before, after).slice(0, AgentEdits.PATCH_LIMIT),
            },
            { before, after },
          );

          return result;
        });

      /**
       * The owner had to say a correction again, so memory did not hold it. Propose it as a
       * rule in the instructions, which every agent reads. Nothing changes until they agree,
       * and a rule that was proposed before is not proposed again, whatever they answered.
       */
      const proposeRules = Effect.fn(function* (
        thread: ThreadSummary,
        repeats: ReadonlyArray<Learn.Repeat>,
      ) {
        const project = yield* info;
        const edits = yield* agentEdits;

        // It would take the place of a proposal that the owner has not answered yet.
        if (edits.some((edit) => edit.target === INSTRUCTIONS_TARGET && edit.state === "proposed"))
          return;

        const open = repeats.filter(
          ({ rule }, index) =>
            repeats.findIndex((item) => item.rule === rule) === index &&
            !edits.some((edit) => edit.target === INSTRUCTIONS_TARGET && edit.patch.includes(rule)),
        );

        const before = project.instructions || null;
        const after = Learn.instructionsWith(project.instructions, open);

        if (after === null || after.length > AgentEdits.TEXT_LIMIT) return;

        const edit = AgentEdits.titled({
          id: newId("edt"),
          at: Date.now(),
          threadId: thread.id,
          threadTitle: thread.title,
          title: "",
          target: INSTRUCTIONS_TARGET,
          reason: Learn.reasonOf(open),
          asks: AgentEdits.asksOf(INSTRUCTIONS_TARGET, after, before, false),
          state: "proposed",
          patch: AgentEdits.patchOf(before, after),
        });

        yield* recordEdit(edit, { before, after });
      });

      /** Learn from a thread that went quiet, off the thread's turn: a pass can take a minute. */
      const learn: Alchemy.Callback<{ readonly id: string }> = yield* Alchemy.makeCallback(
        "learnTurn",
        Effect.fn(function* (payload: { readonly id: string }) {
          const key = lessonsKey(payload.id);
          const pending = Option.getOrNull(yield* kv.get(Learn.Pending, key));
          const thread = yield* summaryOf(payload.id);

          if (pending === null) return;

          if (thread === undefined) return yield* kv.remove(key);

          // A turn runs: the pass comes after it, unless the thread never goes quiet.
          if (thread.state === "Working" && Learn.delay(pending, Date.now()) > 0)
            return yield* learn
              .schedule(payload.id, { after: Learn.delay(pending, Date.now()), payload })
              .pipe(Effect.orDie);

          const project = yield* info;
          const exchanges = pending.exchanges;
          const scopes: Array<Memory.MemoryScope> = [];

          // A chat of its own has no later threads: only what holds everywhere is of use.
          if (project.kind !== "conversation" && (yield* learning)) scopes.push("project");

          if (!inTeam() && (yield* owner.learning())) scopes.push("general");

          const results = yield* Effect.forEach(
            scopes,
            (scope) =>
              learnFrom(scope, thread, exchanges).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning(`memory: no pass over ${scope}`, cause).pipe(Effect.as(null)),
                ),
                Effect.map((found) => ({
                  lessons: found?.lessons ?? null,
                  repeats: found?.repeats ?? [],
                })),
              ),
            { concurrency: 2 },
          );

          const repeats = results.flatMap((result) => result.repeats);

          if (project.kind !== "conversation" && repeats.length > 0)
            yield* proposeRules(thread, repeats).pipe(
              Effect.catchCause((cause) => Effect.logWarning("memory: no proposal", cause)),
            );

          const failed = results.some((result) => result.lessons === null);
          const failures = failed ? pending.failures + 1 : 0;
          const again = failed && failures < Learn.MAX_FAILURES;

          // Turns that ended during the pass wait for the next one.
          const now = Option.getOrNull(yield* kv.get(Learn.Pending, key));
          const rest = again ? now : Learn.after(now, pending);

          if (failed && !again)
            yield* Effect.logWarning(`memory: gave up on ${exchanges.length} turns, no model`);

          if (rest === null) return yield* kv.remove(key);

          yield* kv.put(Learn.Pending, key, { ...rest, failures });
          yield* learn
            .schedule(payload.id, {
              after: again ? Learn.RETRY_MS : Learn.delay(rest, Date.now()),
              payload,
            })
            .pipe(Effect.orDie);
        }),
      );

      /** The thread whose agent asks to start one, or why it may not. */
      const starterOf = (from: string) =>
        Effect.gen(function* () {
          const project = yield* info;
          const sender = yield* summaryOf(from);

          if (sender === undefined) return refused("the caller is not a thread of this project");

          if (project.kind === "conversation") return refused("this chat belongs to no project");

          if (
            sender.kind === "orchestrator" &&
            (yield* chainNow(from)).includes(Feedback.AUTOMATION_ID)
          )
            return refused(Feedback.NEEDS_YES);

          return { ok: true as const, sender };
        });

      /** The model and effort that the project chat names, from the owner's list of models. */
      const setupOf = (wanted: ThreadSetup.Wanted) =>
        Effect.gen(function* () {
          if (wanted.model === undefined && wanted.effort === undefined)
            return { ok: true as const, setup: { model: null, effort: null } };

          const models = yield* modelsNow;
          const usual = modelOf(yield* info, "worker");

          return ThreadSetup.choose(
            wanted,
            models,
            offerFor(models.listed, usual) ?? offerFor(models.all, usual),
          );
        });

      /**
       * The project chat hands work to a thread, for the message that it answers now. The
       * thread gets a person's message word for word, with its files and author, and `note`
       * as what the chat adds. When no person wrote it, `note` is the whole task. The same
       * call twice is one call.
       */
      const routing = yield* Semaphore.make(1);

      const routeFromChat = (
        /** With no thread, the work starts a new one. */
        to: { readonly threadId: string | null; readonly title: string | null },
        note: string,
        wanted: ThreadSetup.Wanted = {},
        /** The owner asks about the thread's work: the thread answers in the project chat. */
        question = false,
        /** So many new threads do the same task, and the owner keeps one. */
        attempts = 1,
      ) =>
        Effect.gen(function* () {
          const project = yield* info;
          const chat = threads.getByName(project.orchestratorId);
          const asked = yield* chat.asked();

          if (asked === null) return refused("no message is being answered now");

          const passesOn = asked.words.trim() !== "" || asked.attachments.length > 0;
          const problem = Routing.noteProblem(note, passesOn);

          if (problem !== null) return refused(problem);

          // Each attempt costs as much as the task, so it takes the words of a person.
          if (attempts > 1 && !passesOn)
            return refused("only a message of the owner can ask for several attempts");

          const chosen = yield* setupOf(wanted);

          if (!chosen.ok) return refused(chosen.reason);

          const brief =
            to.threadId === null
              ? (wanted.brief ?? {
                  goal: to.title ?? titleOf(note),
                  constraints: note || "Follow the request and project instructions.",
                  done: "The requested outcome is complete and checked against the request.",
                })
              : undefined;

          const task = passesOn
            ? asked.words
            : brief === undefined
              ? note
              : Routing.forwardedText(note, { note: "", brief });

          const forwarded = !passesOn
            ? undefined
            : brief !== undefined
              ? { note, brief }
              : question
                ? { note, question }
                : { note };

          const replyTo = passesOn ? Replies.passedOn(asked.replyTo) : undefined;

          const found = to.threadId === null ? undefined : yield* summaryOf(to.threadId);
          const target = found?.kind === "worker" ? found : undefined;

          if (to.threadId !== null && target === undefined)
            return refused(`no worker thread has the id ${to.threadId}`);

          const path = passesOn
            ? undefined
            : Routing.replyPath(asked.replyPath, project.orchestratorId, target?.id ?? null);

          if (path === null) return refused(Routing.replyLoop);

          if (question && target !== undefined) {
            const why =
              target.state === "Resolved"
                ? "the thread is resolved, and a question does not reopen it"
                : (yield* threads.getByName(target.id).canAnswer())
                  ? null
                  : "the thread cannot read a message before its present step or turn ends";

            if (why !== null)
              return refused(`${why}. Answer the owner yourself, from its report and thread_read`);
          }

          // The model and effort too: the same work on two models is two threads.
          const work = [
            to.threadId ?? to.title,
            note,
            chosen.setup.named ?? [],
            chosen.setup.effort ?? [],
            attempts > 1 ? `attempts ${attempts}` : [],
          ].flat();

          const requestId = Routing.routeKey(asked.requestId, wanted.part, work);
          const key = `routes:${asked.requestId}`;
          const routes = Option.getOrElse(yield* kv.get(TurnRoutes, key), () => []);

          // Counted before the work starts: calls of one reply run at the same time.
          if (!routes.some((route) => route.requestId === requestId)) {
            const limit = Routing.routeLimit(passesOn);

            if (routes.length + attempts > limit) return refused(Routing.routesFull(limit));

            yield* kv.put(TurnRoutes, key, [
              ...routes,
              { requestId },
              ...Array.from({ length: attempts - 1 }, (_, index) => ({
                requestId: `${requestId}:${index + 2}`,
              })),
            ]);
          }

          if (target !== undefined) {
            yield* notePerson(target.id, asked.author);
            yield* automations.setChain(target.id, yield* automations.chainOf(asked.requestId));
            yield* openFor(target);

            yield* threads
              .getByName(target.id)
              .send(
                task,
                requestId,
                yield* contextFor("worker"),
                undefined,
                asked.attachments,
                asked.author,
                "route",
                forwarded,
                false,
                replyTo,
                undefined,
                path,
              );

            // A question about the work changes nothing in it, and a note alone is not the owner's.
            if (passesOn && !question) yield* repliedTo(target.id);
          }

          const start = (at: string, trial?: { readonly attempt: Attempt }) =>
            Effect.gen(function* () {
              return yield* startWorker(
                to.title ?? titleOf(task),
                task,
                at,
                "route",
                asked.attachments,
                asked.author,
                forwarded,
                chosen.setup,
                yield* automations.chainOf(asked.requestId),
                replyTo,
                undefined,
                trial,
                path,
              );
            });

          const shown = (thread: ThreadSummary, at: string) =>
            chat.note(
              Entry.cases.Routed.make({
                id: "",
                at: 0,
                threadId: thread.id,
                title: thread.title,
                action: target === undefined ? "started" : "followed-up",
              }),
              at,
            );

          if (attempts > 1) {
            const started: Array<ThreadSummary> = [];

            for (let number = 1; number <= attempts; number += 1) {
              const at = number === 1 ? requestId : `${requestId}:${number}`;
              const thread = yield* start(at, { attempt: { group: requestId, number } });

              yield* shown(thread, at);
              started.push(thread);
            }

            return {
              ok: true as const,
              id: started.map(({ id }) => id).join(", "),
              title: to.title ?? titleOf(task),
              model: chosen.setup.named,
            };
          }

          const thread = target ?? (yield* start(requestId));

          yield* shown(thread, requestId);

          return {
            ok: true as const,
            id: thread.id,
            title: thread.title,
            model: chosen.setup.named,
          };
        }).pipe(Semaphore.withPermit(routing));

      /** Close the cards of the project chat that a choice about messages answered. */
      const settlePeers = (peers: Pick<Settled.Now["messages"], "allowed" | "off">) =>
        Effect.gen(function* () {
          const chats = (yield* summaries).filter(({ kind }) => kind === "orchestrator");

          yield* settleIn(chats, false, peers);
        });

      /** Every message with another project asks the owner again. */
      const forgetPeers = Effect.gen(function* () {
        const kept = [
          ...(yield* kv.list(Schema.Boolean, PEER)),
          ...(yield* kv.list(RelayLog, OWES)),
        ];

        yield* Effect.forEach(kept, ([key]) => kv.remove(key), { discard: true });
      });

      /** The times under `key` within the last hour. */
      const lastHour = (key: string, now: number) =>
        kv.get(RelayLog, key).pipe(
          Effect.map(
            Option.match({
              onNone: (): ReadonlyArray<number> => [],
              onSome: (log) => log.at.filter((at) => now - at < RELAY_WINDOW_MS),
            }),
          ),
        );

      /**
       * Count one start by an agent: a thread, or an outside agent as `kind` "worker". A string
       * says which limit is reached; nothing is counted then.
       */
      const countStart = (sender: Pick<ThreadSummary, "kind"> & { readonly id: string }) =>
        Effect.gen(function* () {
          const now = Date.now();
          const own = yield* lastHour(`starts:${sender.id}`, now);
          const all = yield* lastHour("starts:all", now);

          // The project chat acts for the owner: only the project's limit holds it.
          if (
            sender.kind === "worker" &&
            own.filter((at) => now - at < START_WINDOW_MS).length >= START_LIMIT
          )
            return `you started ${START_LIMIT} threads in the last 15 minutes, which is the limit. Do the work yourself, or start the rest later.`;

          if (all.length >= PROJECT_START_LIMIT)
            return `the agents of this project started ${PROJECT_START_LIMIT} threads in the last hour, which is the limit. Do the work yourself, or ask the owner.`;

          yield* kv.put(RelayLog, `starts:${sender.id}`, { at: [...own, now] });
          yield* kv.put(RelayLog, "starts:all", { at: [...all, now] });

          return null;
        });

      /** A new worker thread for an issue, saved on the issue. */
      const startIssueThread = (
        issue: Issue,
        author?: Author,
        chain?: ReadonlyArray<string>,
        /** The thread whose agent starts it. */
        by: ThreadSummary | null = null,
      ) =>
        Effect.gen(function* () {
          // The old thread's id is in the request id: a second press starts no second thread.
          const summary = yield* startWorker(
            `#${issue.number} ${issue.title}`.slice(0, 200),
            by === null ? issueTask(issue) : taskFrom(by, issueTask(issue)),
            `issue:${issue.id}:${issue.threadId ?? "first"}`,
            "issue",
            [],
            author,
            undefined,
            undefined,
            chain,
          );

          // The start took calls: the owner may have edited, closed or deleted the issue.
          const latest = yield* issueOf(issue.id);

          if (latest === null) return { summary, issue };

          const saved = yield* saveIssue({
            ...latest,
            state: latest.state === issue.state ? "open" : latest.state,
            threadId: summary.id,
            updatedAt: Date.now(),
          });

          return { summary, issue: saved };
        });

      // Projects had goals until 2026-12-26. A goal that ran then can have a timer left, and a
      // timer with no handler fails again and again.
      yield* Alchemy.makeCallback("goal", () => Effect.void);

      /* ---------- several attempts at one task (lib/Attempts.ts) ---------- */

      const choosing = yield* Semaphore.make(1);

      /** What belongs to the task and not to one attempt goes on with the attempt that was kept. */
      const moveLinks = (from: ThreadId, to: ThreadSummary) =>
        Effect.gen(function* () {
          for (const issue of (yield* issues).filter(({ threadId }) => threadId === from))
            yield* saveIssue({ ...issue, threadId: to.id });

          const session = yield* kv.get(Schema.String, `linear:thread:${from}`);

          if (Option.isSome(session)) {
            yield* kv.put(Schema.String, `linear:thread:${to.id}`, session.value);
            yield* kv.remove(`linear:thread:${from}`);
          }

          // The next comment there goes to the kept one.
          for (const [key, threadId] of yield* kv.list(ThreadId, GITHUB_SUBJECT))
            if (threadId === from) yield* kv.put(ThreadId, key, to.id);

          const link = yield* kv.get(Awaited, awaitedKey(from));

          if (Option.isSome(link)) {
            const { by } = link.value;

            // The waiting thread first: it takes a result only from a thread on its own list.
            const waits = yield* threads.getByName(by).awaitInstead(from, to.id);

            if (waits) yield* kv.put(Awaited, awaitedKey(to.id), { by, told: null });

            yield* kv.remove(awaitedKey(from));

            if (waits) yield* handBack(to);
          }

          yield* workflows.threadReplaced(from, to.id);
        });

      /** Stop and close the attempts that lost. It can run again after a restart or a refusal. */
      const closeOthers = (group: string) =>
        Effect.gen(function* () {
          const key = keptKey(group);
          const choice = Option.getOrNull(yield* kv.get(Kept, key));

          if (choice === null) return;

          const kept = yield* summaryOf(choice.threadId);

          if (kept?.attempt === undefined) return yield* kv.remove(key);

          yield* threads
            .getByName(kept.id)
            .setAttempt(
              { ...kept.attempt, kept: true },
              taskTitle(kept),
              "This attempt was kept. The others stop, and their changes are closed.",
            );

          const last = choice.tries >= CLOSE_TRIES;
          let failed = false;

          for (const { id } of Attempts.toClose(kept, yield* summaries)) {
            yield* moveLinks(id, kept);
            yield* merges.leave(id);

            const problem = yield* threads
              .getByName(id)
              .setAside(last)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.as(Effect.logWarning("attempts: one not closed", cause), "not closed"),
                ),
              );

            failed ||= problem !== null;
          }

          // Its merge rule counts again.
          yield* merges.look(kept.id);

          if (!failed || last) return yield* kv.remove(key);

          yield* kv.put(Kept, key, { ...choice, tries: choice.tries + 1 });
          yield* attemptTick
            .schedule(group, {
              after: choice.tries * 60_000,
              payload: { group },
              progress: Date.now(),
            })
            .pipe(Effect.orDie);
        }).pipe(Semaphore.withPermit(choosing));

      const attemptTick: Alchemy.Callback<{ readonly group: string }> = yield* Alchemy.makeCallback(
        "attempts",
        Effect.fn(function* ({ group }: { readonly group: string }) {
          yield* closeOthers(group);
        }),
      );

      /** Keep this attempt. A string is why not. The rest goes on by itself, also after a restart. */
      const keepAttempt = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const thread = Option.getOrNull(yield* kv.get(ThreadSummary, `thread:${threadId}`));
          const attempt = thread?.attempt;

          if (attempt === undefined) return "This thread is not one of several attempts.";

          if (attempt.kept === true) return null;

          const key = keptKey(attempt.group);
          const choice = Option.getOrNull(yield* kv.get(Kept, key));

          if (attempt.kept === false || (choice !== null && choice.threadId !== threadId))
            return "Another attempt at this task was kept already.";

          yield* reopenForMerge(threadId);
          yield* kv.put(Kept, key, { threadId, tries: 1 });
          yield* attemptTick
            .schedule(attempt.group, { after: 0, payload: { group: attempt.group } })
            .pipe(Effect.orDie);

          return null;
        });

      /** A person said yes to the merge of these threads: of several attempts, that chooses them. */
      const keepMerged = (ids: ReadonlyArray<ThreadId>) =>
        Effect.gen(function* () {
          for (const thread of yield* summaries)
            if (
              ids.includes(thread.id) &&
              thread.attempt !== undefined &&
              thread.attempt.kept === undefined
            )
              yield* keepAttempt(thread.id);
        });

      /** Why a person's yes to these merges at once is not possible, or null. */
      const mergesOfOneTask = (ids: ReadonlyArray<ThreadId>) =>
        Effect.gen(function* () {
          const groups = (yield* summaries).flatMap(({ attempt, id }) =>
            ids.includes(id) && attempt !== undefined && attempt.kept === undefined
              ? [attempt.group]
              : [],
          );

          return new Set(groups).size < groups.length
            ? "These are attempts at the same task, and only one of them can be kept."
            : null;
        });

      /** Do the task of a thread again in new threads, until there are `total` attempts at it. */
      const startAttempts = (threadId: ThreadId, total: number, author?: Author) =>
        Effect.gen(function* () {
          const thread = Option.getOrNull(yield* kv.get(ThreadSummary, `thread:${threadId}`));

          if (thread === null) return "This thread is not there.";

          const problem = Attempts.countProblem(total) ?? attemptsProblem(thread);

          if (problem !== null) return problem;

          const stub = threads.getByName(threadId);
          const task = yield* stub.task();

          if (task === null) return "This thread has no task yet.";

          const { attachments, forwarded, relayed, replyTo, text } = task.first;
          const { rules, ...set } = yield* stub.controls();
          const group = newId("att");

          yield* stub.setAttempt(
            { group, number: 1 },
            attemptTitle(thread.title, { group, number: 1 }),
            `This is now attempt 1 of ${total} at this task. The others start from the beginning, and nothing merges until you keep one.`,
          );

          for (let number = 2; number <= total; number += 1)
            yield* startWorker(
              thread.title,
              Attempts.taskOf(text, task.later),
              `attempt:${group}:${number}`,
              relayed === undefined
                ? "route"
                : Option.getOrElse(
                    Schema.decodeUnknownOption(MessageSource)(relayed),
                    () => "thread" as const,
                  ),
              attachments,
              author,
              relayed === undefined ? { note: forwarded?.note ?? "" } : undefined,
              { model: thread.model, effort: null },
              yield* automations.chainOf(threadId),
              Replies.passedOn(replyTo),
              undefined,
              {
                attempt: { group, number },
                controls: {
                  ...set,
                  // What a person allowed in one chat is allowed only there.
                  rules: Object.fromEntries(
                    Object.entries(rules ?? {}).filter(([, rule]) => rule !== "allow"),
                  ),
                },
              },
            );

          return null;
        }).pipe(Semaphore.withPermit(choosing));

      /* ---------- news of the threads, for the project chat ---------- */

      // The callback is made before the news that it tells, so it reads them here.
      const newsRunner: NewsRunner = { run: Effect.void };

      const newsTick = yield* Alchemy.makeCallback(
        "news",
        Effect.fn(function* () {
          yield* newsRunner.run;
        }),
      );

      const news = News.make({
        kv,
        now: () => Date.now(),
        thread: (id) => kv.get(ThreadSummary, `thread:${id}`).pipe(Effect.map(Option.getOrNull)),
        threads: summaries,
        checks: checksAt,
        reviews: standing,
        foundInMerged: (id) =>
          Effect.gen(function* () {
            const thread = Option.getOrNull(yield* kv.get(ThreadSummary, `thread:${id}`));

            const merged = new Set(
              (thread === null ? [] : changesOf(thread)).flatMap((change) =>
                change.state === "merged" ? [change.repository] : [],
              ),
            );

            const bad = (yield* reviews.list(id)).filter(
              (review) => merged.has(review.repository) && openProblems(review) > 0,
            );

            return bad.length === 0 ? null : ReviewAgents.describe(bad, Date.now());
          }),
        merging: merges.standing,
        authorOf,
        show: (threadId, report, attachments) =>
          Effect.gen(function* () {
            const project = yield* info;

            yield* threads
              .getByName(project.orchestratorId)
              .note(Report.event(threadId, report, attachments));
          }),
        wake: (requestId, text, author) =>
          Effect.gen(function* () {
            const project = yield* info;

            yield* threads
              .getByName(project.orchestratorId)
              .wake("thread", requestId, text, null, yield* contextFor("orchestrator", author));
          }),
        later: (after) =>
          newsTick
            // `progress`: a look that plans the next one is not a failed try, so no backoff.
            .schedule("look", { after, payload: null, progress: Date.now() })
            .pipe(Effect.orDie),
      });

      /** The open threads hear at once what allows a merge now, also one that works. */
      const tellMerges = Effect.gen(function* () {
        if ((yield* info).repositories.length === 0) return;

        const { grant, rules } = yield* merges.policy;
        const text = mergesPrompt(rules, grant);

        yield* Effect.forEach(
          (yield* summaries).filter(({ state }) => state !== "Resolved"),
          ({ id }) =>
            threads
              .getByName(id)
              .mergesChanged(text)
              .pipe(
                // Its next message brings it too.
                Effect.catchCause((cause) =>
                  Effect.logWarning(`thread ${id} did not hear of the merge rule`, cause),
                ),
              ),
          { concurrency: 8, discard: true },
        );
      });

      newsRunner.run = news.look;
      mergeNews.stopped = news.stopped;
      mergeNews.merged = news.merged;
      mergeNews.found = news.found;
      mergeNews.settled = news.settled;

      return {
        ...BackupParts.make(kv.state),

        /** The other objects with data of this project. A project that was never made has none. */
        backupParts: () =>
          Effect.gen(function* () {
            const project = Option.getOrNull(yield* kv.get(ProjectInfo, "info"));
            const all = [...(yield* summaries), ...(yield* reviewerThreads)];

            return {
              threads: [
                ...new Set([
                  ...all.map(({ id }) => id),
                  ...(project === null ? [] : [project.orchestratorId]),
                ]),
              ],
              repositories: project?.repositories ?? [],
            };
          }),

        /**
         * Its data came from a backup, which has no timers. Schedules start again here, from now:
         * what they missed is not made up for. `elsewhere`: the Farstep that made the backup can
         * still run, so here they are off, or both would do the work. No merge goes on by itself.
         */
        restored: (elsewhere: boolean) =>
          Effect.gen(function* () {
            yield* places.reset;
            yield* workflows.reset;
            yield* reviewTests.reset;
            yield* mcpEvents.restored(elsewhere);

            for (const { id, enabled } of yield* automations.list)
              if (enabled) yield* automations.setEnabled(id, !elsewhere);

            const { queue } = yield* merges.state;

            for (const threadId of new Set(queue.map((item) => item.threadId)))
              yield* merges.leave(threadId);

            yield* merges.reset;

            // What the memory did not learn yet from the chats.
            for (const [key, pending] of yield* kv.list(Learn.Pending, lessonsKey(""))) {
              const id = key.slice(lessonsKey("").length);

              yield* learn
                .schedule(id, { after: Learn.delay(pending, Date.now()), payload: { id } })
                .pipe(Effect.orDie);
            }
          }),

        init: (args: ProjectInit) =>
          Effect.gen(function* () {
            const existing = yield* kv.get(ProjectInfo, "info");

            if (Option.isSome(existing)) return existing.value;

            if (args.space !== undefined && args.space !== Auth.FIRST_SPACE) {
              spaceName = args.space;
              yield* kv.state.storage.put("space", args.space).pipe(Effect.orDie);
            }

            const orchestratorId = ThreadId.make(newId("thr"));

            const project: ProjectInfo = {
              id: args.id,
              name: args.name,
              instructions: args.instructions,
              repositories: args.repositories,
              environmentId: null,
              model: null,
              orchestratorId,
              mcp: [],
              // One person's project uses all that they connect; a shared one starts with none.
              gateway: args.sharing === undefined ? null : { servers: [] },
              createdAt: Date.now(),
              kind: args.kind,
              sharing: args.sharing,
            };

            const summary = yield* threads.getByName(orchestratorId).init({
              id: orchestratorId,
              projectId: args.id,
              kind: "orchestrator",
              title: args.name,
            });

            yield* kv.put(ThreadSummary, `thread:${orchestratorId}`, summary);
            yield* saveInfo(project);
            yield* noteGithub([], githubOf(project.repositories));

            return project;
          }),

        get: () =>
          Effect.gen(function* () {
            const project = yield* toClient;

            return { ...project, ...activityOf(yield* summaries) };
          }),

        /**
         * What the network rules of its workspaces need. They ask for each request, and nothing is
         * kept between two: a permission that is taken back holds at once.
         */
        forNetwork: () =>
          Effect.map(info, ({ deploys, environmentId, repositories }) => ({
            deploys: deploys === true,
            environmentId,
            repositories,
          })),

        /** The space this project belongs to. */
        space: () =>
          kv.state.storage.get<boolean>(CLOSED_KEY).pipe(
            Effect.orDie,
            Effect.map((closed) => (closed === true ? Spaces.CLOSED_SPACE : spaceName)),
          ),

        /**
         * The person whose project this is was removed. Its data stays, but nothing here starts by
         * itself any more, and what still runs reaches nothing (`internal` in Api.ts).
         */
        close: () =>
          Effect.gen(function* () {
            if (inTeam()) return;

            yield* kv.state.storage.put(CLOSED_KEY, true).pipe(Effect.orDie);

            yield* Effect.forEach(
              (yield* automations.list).filter((automation) => automation.enabled),
              ({ id }) => automations.setEnabled(id, false),
              { discard: true },
            ).pipe(
              Effect.catchCause((cause) => Effect.logWarning("automations not stopped", cause)),
            );

            yield* Effect.forEach(
              (yield* summaries).filter((summary) => summary.state === "Working"),
              (summary) =>
                threads
                  .getByName(summary.id)
                  .stop(null)
                  .pipe(
                    Effect.catchCause((cause) => Effect.logWarning("thread not stopped", cause)),
                  ),
              { discard: true },
            );
          }),

        /** Who may open this project; null when it is one person's. */
        sharing: () =>
          kv.get(ProjectInfo, "info").pipe(
            Effect.map(
              Option.match({
                onNone: () => null,
                onSome: (project) => (inTeam() ? (project.sharing ?? null) : null),
              }),
            ),
          ),

        /** The stored name of a repository of this project. */
        codeStore: (name: string) =>
          kv.get(Schema.String, `store:${name}`).pipe(
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () =>
                  inTeam()
                    ? Effect.map(info, (project) => Spaces.teamCodeName(project.id, name))
                    : Effect.succeed(Spaces.codeName(spaceName, name)),
              }),
            ),
          ),

        /**
         * Move this project to the organization's space (see TEAM_SPACE). Refused while an
         * agent works. The threads follow at once, or before the next message if that fails.
         */
        share: (args: {
          readonly sharing: ProjectSharing;
          readonly sharerSpace: string;
          readonly model: ModelChoice;
          readonly orchestratorModel: ModelChoice;
          readonly environmentId: ProjectInfo["environmentId"];
          readonly keepConnections: boolean;
        }) =>
          Effect.gen(function* () {
            const project = yield* info;

            if (!inTeam()) {
              const busy = (yield* summaries).some(
                (summary) =>
                  summary.state === "Working" ||
                  summary.state === "Landing" ||
                  (summary.waiting ?? []).length > 0,
              );

              if (busy || (yield* reviews.list(null)).some((review) => review.state === "running"))
                return false;

              // A model picked for a reviewer is on a key of the sharer.
              yield* Effect.forEach(
                (yield* reviews.agents).filter((agent) => agent.model !== null),
                (agent) => reviews.saveAgent({ ...agent, model: null }),
                { discard: true },
              );

              // Repositories made before keep the names they are stored under.
              yield* Effect.forEach(
                project.repositories.filter((repo) => repositoryHost(repo) === "farstep"),
                (repo) =>
                  kv.put(
                    Schema.String,
                    `store:${repo.slug}`,
                    Spaces.codeName(spaceName, repo.slug),
                  ),
                { discard: true },
              );

              const used = yield* reach;

              const kept: McpGateway = {
                servers: args.keepConnections
                  ? used.map(({ connection, tools }) => ({
                      connectionId: connection.id,
                      name: connection.name,
                      tools,
                      userId: args.sharing.sharedBy,
                    }))
                  : [],
              };

              yield* kv.put(Schema.String, `person:${args.sharing.sharedBy}`, args.sharerSpace);
              yield* forgetPeers;
              yield* kv.put(Schema.Boolean, "moving", true);
              yield* saveInfo({
                ...(yield* info),
                sharing: args.sharing,
                gateway: kept,
                model: args.model,
                orchestratorModel: args.orchestratorModel,
                environmentId: args.environmentId,
              });
              spaceName = Spaces.TEAM_SPACE;
              yield* kv.state.storage.put("space", spaceName).pipe(Effect.orDie);
            }

            yield* settleMove;

            return true;
          }),

        setSharing: (sharing: ProjectSharing) =>
          Effect.flatMap(info, (project) => saveInfo({ ...project, sharing })),

        /** A chat's title is settled: a model wrote it, or the owner renamed the chat. */
        titleDone: () =>
          kv.get(Schema.Boolean, "title-done").pipe(Effect.map(Option.getOrElse(() => false))),

        markTitleDone: () => kv.put(Schema.Boolean, "title-done", true),

        /** The icon that a small model picked. One that the person chose in the meantime stays. */
        startIcon: (icon: ProjectIcon) =>
          Effect.gen(function* () {
            const project = yield* info;

            if (project.icon === undefined) yield* saveInfo({ ...project, icon });
          }),

        update: (patch: ProjectPatch) =>
          Effect.gen(function* () {
            const before = yield* settled;

            yield* saveInfo({ ...(yield* info), ...patch });

            if (patch.projectMessages === false) {
              yield* forgetPeers;
              yield* settlePeers({ allowed: [], off: [] });
            }

            if (patch.mergeMethod !== undefined) yield* steered(SUBJECTS.mergeMethod);

            if (patch.threadLimit !== undefined) {
              yield* steered(SUBJECTS.threadLimit);
              yield* places.settle;
            }

            if (patch.deploys !== undefined) yield* steered(topics.deploys);

            if (
              patch.model !== undefined ||
              patch.orchestratorModel !== undefined ||
              patch.threadEffort !== undefined
            )
              yield* steered(SUBJECTS.defaults);

            if (patch.repositories !== undefined)
              yield* noteGithub(githubOf(before.repositories), githubOf(patch.repositories));

            const project = yield* settled;
            const model = modelOf(project, "orchestrator");

            const newModel =
              patch.orchestratorModel !== undefined &&
              !sameChoice(model, modelOf(before, "orchestrator"));

            // A change here goes before what was picked in the project chat itself.
            if (newModel) yield* threads.getByName(project.orchestratorId).followProject(model);

            return yield* toClient;
          }),

        /** The zone of the person whose work a thread does; null when no app told it yet. */
        timeZoneOf: (threadId: string) =>
          authorOf(threadId).pipe(
            Effect.flatMap(personOf),
            Effect.map((person) => person?.timeZone ?? null),
          ),

        /** Start a new thread's workspace before its first message, with what that message would get. */
        warmThread: (threadId: ThreadId, kind: "orchestrator" | "worker") =>
          contextFor(kind).pipe(
            Effect.flatMap((context) => threads.getByName(threadId).warm(context)),
            Effect.asVoid,
            Effect.ignore,
          ),

        threads: () =>
          summaries.pipe(Effect.map((all) => all.toSorted((a, b) => b.updatedAt - a.updatedAt))),

        /**
         * The same list, only when it is not the one that the caller has. The mark comes from the
         * content, so no change can be missed.
         */
        threadsNews: (known: string) =>
          Effect.gen(function* () {
            const all = (yield* summaries).toSorted((a, b) => b.updatedAt - a.updatedAt);
            const mark = yield* Crypto.sha256Hex(JSON.stringify(all));

            return { mark, threads: mark === known ? null : all };
          }),

        /**
         * What this project has for a person's inbox; null when it is not on that list of theirs
         * (`Spaces.isListed`).
         */
        inboxFor: (userId: string, list: Spaces.ProjectList) =>
          Effect.gen(function* () {
            const { name, sharing } = yield* info;

            if (!Spaces.isListed(sharing, userId, list)) return null;

            const all = yield* summaries;
            const { held, queue, records } = yield* merges.state;
            const parts = { held, queue, records };
            const shown = new Set(Inbox.reviewed(all, parts).map((thread) => thread.id));

            // A question that a finished thread left behind. The next list has the news.
            for (const { ask, id, report, state } of all) {
              if (state !== "WaitingOnYou" || ask?.kind !== "approval") continue;

              if (report?.outcome !== "done" || looked.has(ask.id)) continue;

              looked.add(ask.id);
              yield* kv.state.waitUntil(threads.getByName(id).closeLeftOver().pipe(Effect.ignore));
            }

            return {
              name,
              threads: all.filter(
                (thread) =>
                  shown.has(thread.id) ||
                  Inbox.isCompared(thread, all) ||
                  isUnread(thread) ||
                  thread.state === "WaitingOnYou" ||
                  thread.reminder?.due === true,
              ),
              working: all.filter(Inbox.isWorking).length,
              merges: parts,
              edits: (yield* agentEdits).filter((edit) => edit.state === "proposed"),
              reviews: yield* reviews.ofThreads([...shown]),
            };
          }),

        /** Another part of Farstep saw something happen in this project. */
        emit: (draft: EventDraft) => emit(draft),

        /** A pipeline of one of the repositories ended: tell the agent it is about. */
        pipelineEnded: (ended: Lifecycle.Ended) =>
          Effect.gen(function* () {
            const { pipeline, fork, defaultBranch } = ended;
            const all = yield* summaries;
            const landed = `landed:${pipeline.repository.toLowerCase()}`;

            if (fork !== null || pipeline.branch !== defaultBranch) {
              const owns = all.find(
                (item) =>
                  changesOf(item).some(
                    (change) =>
                      sameRepo(change.repository, pipeline.repository) &&
                      change.branch === pipeline.branch,
                  ) &&
                  (fork === null || item.id === fork),
              );

              if (owns !== undefined) {
                yield* threads.getByName(owns.id).checksEnded(ended);
                yield* news.settled(owns.id);
              }

              yield* Effect.forEach(Events.ofPipeline(ended, owns?.id ?? null), (event) =>
                emit(event),
              );

              return;
            }

            const notice = Lifecycle.deployNotice(ended);
            const project = yield* info;

            const decided = pipeline.state === "success" || pipeline.state === "failure";

            // The queue can take the merge back by itself. Who hears of the failure must know that.
            const dealt =
              decided && (yield* merges.mainEnded(pipeline, Lifecycle.failureText(ended)));

            if (notice !== null)
              yield* threads
                .getByName(project.orchestratorId)
                .note(
                  Entry.cases.Notice.make({ id: "", at: 0, text: notice }),
                  Lifecycle.requestIdOf(ended),
                );

            // A card can still ask to run an older deploy again.
            if (decided && Checks.decides(pipeline))
              yield* settleIn(
                all.filter(
                  ({ id, state }) => state === "WaitingOnYou" || id === project.orchestratorId,
                ),
                false,
                undefined,
                { repository: pipeline.repository, live: pipeline.state === "success" },
              );

            // The default branch has what the last merge brought: its thread is the cause.
            const merged = Option.getOrNull(yield* kv.get(ThreadId, landed));
            const cause = pipeline.trigger === "merge" ? merged : null;
            const known = all.find((item) => item.id === cause)?.id ?? null;

            yield* Effect.forEach(Events.ofPipeline(ended, known), (event) =>
              emit(dealt ? { ...event, text: `${TAKEN_BACK}\n\n${event.text}` } : event),
            );
          }),

        /** GitHub told of an issue or a pull request of one of the repositories. */
        githubEvent: (draft: EventDraft) =>
          Effect.gen(function* () {
            const slug = (draft.facts["repository"] ?? "").toLowerCase();
            const project = yield* info;

            if (!githubOf(project.repositories).some((name) => name.toLowerCase() === slug)) return;

            const all = yield* summaries;

            const thread = draft.name.startsWith("issue.")
              ? undefined
              : (all.find((item) => changesOf(item).some(({ url }) => url === draft.url)) ??
                // The webhook can come before the thread has its pull request's address.
                all.find(
                  (item) =>
                    item.kind === "worker" &&
                    !changesOf(item).some(({ repository }) => repository.toLowerCase() === slug) &&
                    item.branch !== null &&
                    item.branch === draft.facts["branch"] &&
                    draft.facts["from"] !== OUTSIDE,
                ));

            if (thread === undefined) {
              yield* emit(draft);

              if (draft.name === "issue.opened" && draft.facts["from"] === OUTSIDE)
                yield* takeFeedback({
                  key: draft.url ?? draft.key,
                  text: `${draft.facts["title"] ?? ""}\n\n${draft.text}`.slice(
                    0,
                    Feedback.TEXT_LIMIT,
                  ),
                  from: "",
                  source: "GitHub",
                  url: draft.url,
                });

              // A card can ask to merge a pull request that no thread made.
              if (draft.name === "change.merged" || draft.name === "change.closed")
                yield* settleAll(true);

              return;
            }

            if (draft.name === "change.merged")
              yield* kv.put(ThreadId, `landed:${slug}`, thread.id);

            yield* emit({
              ...draft,
              threadId: thread.id,
              facts: { ...draft.facts, from: "team" },
            });

            // Merged, closed or opened again there: the thread reads it for itself.
            if (draft.name !== "change.updated")
              yield* threads.getByName(thread.id).lookAtPulls(true);
          }),

        /**
         * What this project does with a comment on GitHub that calls the agent: "thread" and "new" say
         * where it goes. "fixes": auto-fix of the thread reads it anyway. "off": the writer may not
         * start work here. "none": the project does not take such comments.
         */
        githubPlace: (mention: GitHubMention.Mention, isOwner: boolean) =>
          Effect.gen(function* () {
            const project = yield* info;
            const slug = mention.slug.toLowerCase();

            if (
              !hasGitHubComments(project) ||
              !githubOf(project.repositories).some((name) => name.toLowerCase() === slug)
            )
              return "none" as const;

            const thread = yield* githubThread(mention);

            if (isOwner || project.githubComments === true)
              return thread === null ? ("new" as const) : ("thread" as const);

            return thread !== null && mention.isPull && autoFixes(thread)
              ? ("fixes" as const)
              : ("off" as const);
          }),

        /**
         * A comment on GitHub becomes a message: to the thread that works on its issue or pull
         * request, else to a new one. The Api found that the writer may. A string is why it did not.
         */
        githubComment: (mention: GitHubMention.Mention, open: boolean) =>
          Effect.gen(function* () {
            const { slug, number, kind, commentId, who, key, at } = mention;
            const done = `github:done:${key}`;

            if (Option.isSome(yield* kv.get(Schema.Boolean, done))) return null;

            const now = Date.now();
            const sender = `github:${who.toLowerCase()}`;
            const messages = `github-messages:${sender}`;
            const sent = yield* lastHour(messages, now);

            if (sent.length >= OUTSIDE_MESSAGE_LIMIT)
              return `You wrote ${OUTSIDE_MESSAGE_LIMIT} comments to Farstep in the last hour, which is the limit. Try again later.`;

            const wait = (threadId: ThreadId) =>
              Effect.gen(function* () {
                const waiting = yield* waitingOnGithub(threadId);

                yield* saveWaiting(threadId, [
                  ...waiting.filter(({ requestId }) => requestId !== key).slice(-9),
                  { place: { slug, number, kind, commentId, who }, requestId: key, told: false },
                ]);
              });

            const thread = yield* githubThread(mention);

            if (thread === null) {
              const isAgain = Option.isSome(yield* kv.get(ThreadId, `starting:${key}`));

              if (!isAgain && (yield* countStart({ id: sender, kind: "worker" })) !== null)
                return "Too many threads started here a short time ago. Try again later.";

              const summary = yield* startWorker(
                GitHubMention.titleOf(mention),
                GitHubMention.taskOf(mention, open, true),
                key,
                "github",
              );

              yield* kv.put(ThreadId, githubSubject(mention), summary.id);
              yield* wait(summary.id);
              yield* threads.getByName(summary.id).takeComment(who, at);
            } else {
              yield* wait(thread.id);
              yield* threads.getByName(thread.id).takeComment(who, at);
              yield* openFor(thread);
              yield* threads
                .getByName(thread.id)
                .send(
                  GitHubMention.taskOf(mention, open, false),
                  key,
                  yield* contextFor("worker"),
                  undefined,
                  [],
                  undefined,
                  "github",
                );
            }

            yield* kv.put(RelayLog, messages, { at: [...sent, now] });
            yield* kv.put(Schema.Boolean, done, true);

            return null;
          }),

        /**
         * Someone looks at the threads: let those with an open pull request ask its host what
         * became of it. Not every host has a webhook, and a delivery can get lost.
         */
        lookAtPulls: () =>
          Effect.gen(function* () {
            yield* settleAll(false);

            if (Date.now() - pullsLookedAt < PULLS_LOOK_MS) return;

            pullsLookedAt = Date.now();

            yield* merges.recheck;

            const open = (yield* summaries)
              .filter(
                (item) =>
                  item.kind === "worker" &&
                  item.state !== "Resolved" &&
                  changesOf(item).some((change) => change.state === "open" && change.url !== null),
              )
              .toSorted((a, b) => b.updatedAt - a.updatedAt)
              .slice(0, PULLS_LOOK_LIMIT);

            yield* Effect.forEach(
              open,
              (item) =>
                threads
                  .getByName(item.id)
                  .lookAtPulls(false)
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("pull requests not read", cause),
                    ),
                  ),
              { concurrency: 4, discard: true },
            );
          }),

        deploymentSecrets: production.list,
        saveDeploymentSecret: production.save,
        removeDeploymentSecret: production.remove,
        productionBindings: production.bindings,

        previewKeys: () => previewKeyList,

        /** A string is why the key was not saved. */
        savePreviewKey: (key: Omit<PreviewKeys.StoredKey, "updatedAt">) =>
          Effect.gen(function* () {
            const problem = PreviewKeys.problemOf(key);

            if (problem !== null) return problem;

            yield* kv.put(PreviewKeys.StoredKey, `preview-key:${key.name}`, {
              ...key,
              value: yield* Crypto.encrypt(dataKey(), key.value.trim()).pipe(Effect.orDie),
              limitUsd: key.kind === "openrouter" ? key.limitUsd : null,
              updatedAt: Date.now(),
            });

            return null;
          }),

        deletePreviewKey: (name: string) => kv.remove(`preview-key:${name}`),

        /** The test keys of one preview, in plain text: only for the Vault's upload. */
        previewKeysFor: (prefix: string) =>
          Effect.gen(function* () {
            const keys: Record<string, string> = {};
            const now = Date.now();

            for (const [, key] of yield* kv.list(PreviewKeys.StoredKey, "preview-key:")) {
              const value = yield* Crypto.opened(dataKey(), key.value);

              if (value === null) continue;

              if (key.kind === "value") {
                keys[key.name] = value;
                continue;
              }

              const at = `preview-made:${prefix}:${key.name}`;
              const known = Option.getOrNull(yield* kv.get(PreviewKeys.MadeKey, at));

              const kept =
                known !== null && known.expiresAt - now > 0 && known.madeBy === key.updatedAt
                  ? yield* Crypto.opened(dataKey(), known.value)
                  : null;

              if (known !== null && kept !== null && PreviewKeys.fresh(known, now)) {
                keys[key.name] = kept;
                continue;
              }

              if (known !== null) yield* PreviewKeys.endMade(dataKey(), known);

              const expiresAt = PreviewKeys.expiryOf(now);

              // Without the key the preview still deploys: only what needs the key fails there.
              const made = yield* PreviewKeys.make(
                value,
                `Preview ${prefix}`,
                key.limitUsd ?? 1,
                expiresAt,
              ).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("preview: no test key", error).pipe(Effect.as(null)),
                ),
              );

              if (made === null) continue;

              yield* kv.put(PreviewKeys.MadeKey, at, {
                hash: made.hash,
                value: yield* Crypto.encrypt(dataKey(), made.key).pipe(Effect.orDie),
                maker: key.value,
                madeBy: key.updatedAt,
                expiresAt,
              });

              keys[key.name] = made.key;
            }

            return keys;
          }).pipe(makingKeys.withPermits(1)),

        /** A preview ended, or with null all of them: the keys that were made for it end too. */
        endPreviewKeys: (prefix: string | null) =>
          Effect.gen(function* () {
            const under = prefix === null ? "preview-made:" : `preview-made:${prefix}:`;

            for (const [at, made] of yield* kv.list(PreviewKeys.MadeKey, under)) {
              yield* PreviewKeys.endMade(dataKey(), made);
              yield* kv.remove(at);
            }
          }),

        /** An error report from production. False: the address is not this project's. */
        productionError: (key: string, body: string, source: string) =>
          Effect.gen(function* () {
            const own = yield* kv.get(Schema.String, "hook-key");

            if (Option.isNone(own) || own.value !== key) return false;

            yield* emit(Events.ofError(body, source, Date.now()));

            return true;
          }),

        /** The project's name when the address for feedback is this one, and it takes feedback. */
        feedbackPage: (key: string) =>
          Effect.gen(function* () {
            return key === (yield* feedbackKey) && (yield* takesFeedback)
              ? (yield* info).name
              : null;
          }),

        /** Feedback on the public address, which `feedbackPage` checked. False: too much came in. */
        receiveFeedback: (draft: Pick<Feedback.Draft, "text" | "from" | "url">) =>
          feedback.receive({ ...draft, key: newId("fb"), source: "form" }),

        feedbackKey: () => feedbackKey,

        feedbackAddress: () => feedbackAddress,

        /** The secret part of the address for error reports; `reset` makes a new one. */
        hookKey: (reset: boolean) =>
          Effect.gen(function* () {
            const own = yield* kv.get(Schema.String, "hook-key");

            if (Option.isSome(own) && !reset) return own.value;

            const next = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");

            yield* kv.put(Schema.String, "hook-key", next);

            return next;
          }),

        /** A thread wants to start a turn. The limit when it must wait for a place, else null. */
        takePlace: (threadId: string, atOnce: boolean, begun: boolean) =>
          places.take(threadId, atOnce, begun),

        leavePlace: (threadId: string) => places.leave(threadId),

        /** Drop a deleted thread from the list. */
        forgetThread: (threadId: ThreadId) =>
          Effect.gen(function* () {
            const gone = yield* summaryOf(threadId);

            yield* kv.remove(`thread:${threadId}`);

            yield* merges.forget(threadId);
            yield* news.threadGone(threadId);
            yield* places.leave(threadId);

            if (gone !== undefined) {
              yield* handBack({ ...gone, state: "Resolved" });
              yield* workflows.threadChanged({ ...gone, state: "Resolved" });
            }

            yield* kv.remove(awaitedKey(threadId));
            yield* kv.remove(githubWaits(threadId));
          }),

        /** Wipe this project's storage and pending jobs. The project no longer exists after. */
        erase: () =>
          Effect.gen(function* () {
            // SAFETY: the raw storage is this object's own; nothing reads it after the wipe.
            yield* Effect.promise(() => kv.state.raw.storage.deleteAlarm());
            yield* Effect.promise(() => kv.state.raw.storage.deleteAll());
          }),

        /** A thread's summary changed (from its upcall). */
        threadChanged: (next: ThreadSummary, round?: number | null) =>
          Effect.gen(function* () {
            if (next.kind === "reviewer") {
              if (yield* reviewTests.readerChanged(next)) return;

              yield* reviews.reviewerChanged(next, round);
              yield* workflows.threadChanged(next);

              return;
            }

            const previous = yield* kv
              .get(ThreadSummary, `thread:${next.id}`)
              .pipe(Effect.map(Option.getOrNull));

            if (previous !== null && previous.updatedAt > next.updatedAt) return;

            yield* kv.put(ThreadSummary, `thread:${next.id}`, next);
            yield* tellBehind(previous, next);
            yield* settleFor(previous, next);
            yield* notifyFor(previous, next);
            yield* replyToLinear(previous, next);
            yield* replyToGithub(previous, next);

            const isWorkflows = yield* workflows.threadChanged(next);

            // The thread or the workflow that waited goes on from a result that needs nobody else.
            if (!((yield* handBack(next)) || isWorkflows) || next.state !== "Idle")
              yield* news.threadChanged(previous, next);

            yield* reviews.authorChanged(previous, next);
            yield* reviewTests.ownerChanged(next);
            yield* merges.threadChanged(next);

            const before = previous === null ? [] : mergedHere(previous);

            // Also when a person merged it on its Git host.
            if (changesOf(next).some(({ state }) => state === "merged"))
              yield* keepMerged([next.id]);

            for (const repository of mergedHere(next))
              if (!before.includes(repository))
                yield* kv.put(ThreadId, `landed:${repository.toLowerCase()}`, next.id);

            yield* Effect.forEach(Events.ofThread(previous, next), (event) => emit(event));
          }),

        merges: () => merges.state,

        saveMergeRule: (repository: string | null, rule: MergeRule | null) =>
          steered(SUBJECTS.merge).pipe(
            Effect.andThen(merges.saveRule(repository, rule)),
            Effect.andThen(tellMerges),
          ),

        grantMerges: (grant: MergeGrant | null) =>
          steered(SUBJECTS.grant).pipe(
            Effect.andThen(merges.giveGrant(grant)),
            Effect.andThen(tellMerges),
          ),

        /** The owner changed this themselves: what they said about it before does not count. */
        steered: (topic: string) => steered(topic),

        /** When the setting that a card's input is about last changed; 0 when never. */
        steeredAt: (input: string) => {
          const subject = topicOf(input);

          return subject === null
            ? Effect.succeed(0)
            : kv
                .get(Schema.Number, steeredKey(subject))
                .pipe(Effect.map(Option.getOrElse(() => 0)));
        },

        queueMerge: (
          threadId: ThreadId,
          repository: string | null,
          allowed: MergeAllowed,
          afterReviews = false,
          heardAt?: number,
        ) =>
          Effect.gen(function* () {
            const problem = yield* merges.queue(
              threadId,
              repository,
              allowed,
              afterReviews,
              heardAt,
            );

            // A rule can still leave the change to the person.
            if (problem === null && !MergeAllowed.guards.Rule(allowed)) {
              yield* answerCards(threadId, repository);
              yield* keepMerged([threadId]);
            }

            return problem;
          }),

        /**
         * A yes to these changes, to merge in this order: on the card of the chat `asker`, or in
         * words. A string is why the queue does not take them.
         */
        approveMerge: (
          asked: ReadonlyArray<MergeQueue.MergeAsked>,
          asker: ThreadId,
          options: Parameters<typeof merges.approve>[1] = {},
        ) =>
          Effect.gen(function* () {
            const ids = asked.map(({ threadId }) => threadId);
            const twice = yield* mergesOfOneTask(ids);

            if (twice !== null) return twice;

            for (const threadId of ids) yield* reopenForMerge(threadId);

            const problem = yield* merges.approve(asked, options);

            if (problem === null && options.ruled !== true) yield* keepMerged(ids);

            // A rule can still leave the changes to the person.
            if (problem === null && options.ruled !== true)
              for (const { repository, threadId } of asked)
                yield* answerCards(threadId, repository, { asker });

            return problem;
          }),

        reopenForMerge,

        mergeAllowed: (threadId: ThreadId, repository: string) =>
          merges.allowed(threadId, repository),

        mergeAfterReviews: (threadId: ThreadId, repository: string) =>
          merges.afterReviewsSince(threadId, repository),

        mergeProblem: (threadId: ThreadId, repository: string, hasChecks: boolean) =>
          merges.problemOf(threadId, repository, hasChecks),

        mergeAskingFiles: (threadId: ThreadId, repository: string) =>
          merges.askingFiles(threadId, repository),

        mergeChanged: (threadId: ThreadId, repository: string) =>
          merges.changedSince(threadId, repository),

        /**
         * Gives how many changes were in the queue, or on a card. `sent`: the merge of one is on
         * its way to the host, and can still go in.
         */
        leaveQueue: (threadId: ThreadId, byAgent = false) =>
          Effect.gen(function* () {
            const { count, sent } = yield* merges.leave(threadId, byAgent);

            const closed = yield* endMergeCards(threadId, () => ({
              done: false,
              how: "The merge was called off.",
              tell: null,
            }));

            return { count: count + closed, sent };
          }),

        /**
         * A no to all changes of a card: one that had its own yes before leaves the queue too, because
         * the last answer counts.
         */
        refuseMerges: (
          changes: ReadonlyArray<Pick<MergeQueue.MergeAsked, "threadId" | "repository">>,
        ) =>
          Effect.gen(function* () {
            for (const { repository, threadId } of changes) {
              const isWanted = (yield* merges.wanted).some(
                (one) => one.threadId === threadId && one.repository === repository,
              );

              if (!isWanted) continue;

              const { sent } = yield* merges.leave(threadId);

              if (sent)
                yield* merges.tell(
                  "You said no to these merges, but one was on its way already, so it can still go in.",
                  `refused:${threadId}:${repository}`,
                );
            }
          }),

        /** Only the API calls this, for a person who is signed in. `force` waits for nothing. */
        pressMerge: (threadId: ThreadId, by: Author | null, force = false) =>
          Effect.gen(function* () {
            const problem = yield* merges.press(threadId, by, force);

            if (problem === null) {
              yield* answerCards(threadId, null, { asSeen: true });
              yield* keepMerged([threadId]);
            }

            return problem;
          }),

        mayMerge: (threadId: ThreadId, repository: string, ticket: string, last: boolean) =>
          merges.mayMerge(threadId, repository, ticket, last),

        mergeEnded: (
          threadId: ThreadId,
          repository: string,
          ticket: string,
          head: string,
          result: MergeQueue.MergeResult,
        ) => merges.ended(threadId, repository, ticket, head, result),

        answerBrokenMerge: (recordId: string, answer: "revert" | "dismiss") =>
          merges.answerBroken(recordId, answer),

        /**
         * Of one thread, or of all threads with an open change: the lists say nothing about the
         * reviews of finished work, and there are more of those with each change.
         */
        reviews: (threadId: ThreadId | null) =>
          threadId === null
            ? Effect.flatMap(summaries, (all) =>
                reviews.ofThreads(all.filter(hasOpenChange).map(({ id }) => id)),
              )
            : reviews.list(threadId),

        reviewer: (threadId: string) => reviews.reviewer(threadId),

        /** The change that this thread runs to prove it, or null. */
        changeRunBy: (threadId: string) => reviews.runBy(threadId),

        /** An agent asks for a review of a thread's change. */
        requestReview: (threadId: ThreadId) => reviews.request(threadId),

        startReview: (threadId: ThreadId, agentId: string | null) =>
          reviews.startNow(threadId, agentId),

        setFinding: (
          threadId: ThreadId,
          reviewId: string,
          findingId: string,
          status: Exclude<Finding["status"], "fixed">,
        ) => reviews.setFinding(threadId, reviewId, findingId, status),

        submitReview: (reviewer: string, result: ReviewAgents.Result, head?: string) =>
          Effect.gen(function* () {
            const ofTest = yield* reviewTests.submit(reviewer, result);

            return ofTest === undefined ? yield* reviews.submit(reviewer, result, head) : ofTest;
          }),

        reviewCases: () => reviewTests.cases,

        reviewTests: () => reviewTests.tests,

        saveReviewCases: (cases: ReadonlyArray<ReviewTests.Case>) => reviewTests.saveCases(cases),

        removeReviewCases: (commits: ReadonlyArray<string>) => reviewTests.removeCases(commits),

        planReviewTest: (asked: ReviewTests.Asked) => reviewTests.plan(asked),

        /** Test a review agent on these old changes, as the owner agreed to. */
        startReviewTest: (
          threadId: ThreadId,
          asked: ReviewTests.Asked,
          cases: ReadonlyArray<ReviewTests.Case>,
        ) => reviewTests.start(threadId, asked, { cases }),

        stopReviewTest: (test: string) => reviewTests.stop(test, "It was stopped."),

        reviewTestResult: (test: string) => reviewTests.result(test),

        reviewTestSuggestion: (test: string) => reviewTests.suggestion(test),

        /** The verifier saw a scenario fail, and its run goes on. */
        reviewFailed: (reviewer: string, proof: Proof, head?: string) =>
          reviews.failed(reviewer, proof, head),

        /** `now`: read the files of the repositories first, for a person who looks at the list. */
        reviewAgents: (now?: boolean) => (now === true ? reviews.agentsNow : reviews.agents),

        saveReviewAgent: (agent: ReviewAgent) =>
          Effect.andThen(steered(SUBJECTS.reviewAgent(agent.name)), reviews.saveAgent(agent)),

        runNotes: () => reviews.runNotes,

        saveRunNotes: (repository: string, text: string) =>
          Effect.andThen(steered(SUBJECTS.runNotes), reviews.saveRunNotes(repository, text)),

        deleteReviewAgent: (agentId: string) =>
          Effect.gen(function* () {
            const agent = (yield* reviews.agents).find(({ id }) => id === agentId);

            if (agent !== undefined) yield* steered(SUBJECTS.reviewAgent(agent.name));

            return yield* reviews.deleteAgent(agentId);
          }),

        /** The model and effort that words mean for the project's threads. A string is why not. */
        setupNamed: (wanted: ThreadSetup.Wanted) =>
          setupOf(wanted).pipe(
            Effect.map((chosen) => (chosen.ok ? chosen.setup : `Not saved: ${chosen.reason}.`)),
          ),

        /** The one model that a name means. A string is why there is none. */
        modelNamed: (name: string) =>
          setupOf({ model: name }).pipe(
            Effect.map((chosen) =>
              chosen.ok ? (chosen.setup.model ?? "Name a model.") : `Not saved: ${chosen.reason}.`,
            ),
          ),

        /** Remove the reviews of one thread, or all, with their reviewer threads. */
        /** Null: of all threads, because the project is deleted. */
        dropReviews: (threadId: ThreadId | null) =>
          Effect.suspend(() => {
            if (threadId === null) closing = true;

            return reviews
              .drop(threadId)
              .pipe(
                Effect.andThen(reviewTests.drop(threadId)),
                Effect.andThen(explanations.drop(threadId)),
                Effect.andThen(threadId === null ? workflows.drop : Effect.void),
              );
          }),

        explanations: (threadId: ThreadId | null) => explanations.list(threadId),

        explainSettings: () => explanations.settings,

        saveExplainSettings: (settings: ExplainSettings) => explanations.saveSettings(settings),

        /**
         * A Linear mention or delegation: a new worker thread, or in a conversation,
         * the next message. Its result goes back to the Linear session.
         */
        startFromLinear: (sessionId: string, title: string, task: string) =>
          Effect.gen(function* () {
            const project = yield* info;
            const requestId = `linear:${sessionId}`;

            const threadId =
              project.kind === "conversation"
                ? yield* threads
                    .getByName(project.orchestratorId)
                    .send(
                      task,
                      requestId,
                      yield* contextFor("orchestrator"),
                      undefined,
                      [],
                      undefined,
                      "linear",
                    )
                    .pipe(Effect.as(project.orchestratorId))
                : (yield* startWorker(title, task, requestId, "linear")).id;

            yield* kv.put(Schema.String, `linear:thread:${threadId}`, sessionId);

            return threadId;
          }),

        /** An owner message to any thread of this project. */
        send: (
          threadId: ThreadId,
          text: string,
          requestId: string,
          attachments: ReadonlyArray<Attachment> = [],
          /** In a shared project: who writes, and the space their notifications go to. */
          sender?: { readonly author: Author; readonly space: string },
          source: MessageSource = "person",
          replyTo?: ReplyTo,
          sent?: SentComments,
        ) =>
          Effect.gen(function* () {
            const project = yield* info;

            // The Api refuses these. Here it would get the context of a worker, which can write.
            if ((yield* reviews.reviewer(threadId)) !== null)
              return yield* Effect.die(new Error("a reviewer takes no messages"));

            if (sender !== undefined) {
              yield* kv.put(Schema.String, `person:${sender.author.userId}`, sender.space);
              yield* notePerson(threadId, sender.author);
            }

            if (source === "person") yield* automations.clearChain(threadId);

            const kind = threadId === project.orchestratorId ? "orchestrator" : "worker";

            yield* threads
              .getByName(threadId)
              .send(
                text,
                requestId,
                yield* contextFor(kind, sender?.author),
                undefined,
                attachments,
                sender?.author,
                source,
                undefined,
                false,
                replyTo,
                sent,
              );

            // A command with "!" is no answer.
            if (kind === "worker" && source === "person" && shellCommand(text) === null)
              yield* repliedTo(threadId);
          }),

        /** The project chat is done with a message, so nothing asks again where it went. */
        forgetRoutes: (from: string, turnRequestId: string) =>
          Effect.gen(function* () {
            if (from !== (yield* info).orchestratorId) return;

            yield* kv.remove(`routes:${turnRequestId}`);
          }),

        /**
         * A thread messaged another thread of this project. The receiver gets it as its next
         * turn; both transcripts show it. "project" names the project chat.
         */
        relay: (from: string, to: string, text: string, requestId: string, question = false) =>
          Effect.gen(function* () {
            const project = yield* info;
            const sender = yield* summaryOf(from);
            const target = yield* summaryOf(to === "project" ? project.orchestratorId : to);

            if (sender === undefined) return "the sender is not a thread of this project";

            if (sender.id === project.orchestratorId) {
              const sent = yield* routeFromChat(
                { threadId: to, title: null },
                text.trim(),
                {},
                question,
              );

              return sent.ok ? null : sent.reason;
            }

            if (target === undefined || sender.id === target.id) {
              yield* threads.getByName(sender.id).note(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text: `Message not sent: no other thread has the id ${to}.`,
                }),
                requestId,
              );

              return `no other thread has the id ${to}`;
            }

            const now = Date.now();

            const senderThread = threads.getByName(sender.id);
            const asked = yield* senderThread.asked();
            const path = Routing.replyPath(asked?.replyPath ?? [], sender.id, target.id);

            if (path === null) {
              yield* senderThread.note(
                Entry.cases.Notice.make({
                  id: "",
                  at: 0,
                  text: `Message to ${target.title} not sent: ${Routing.replyLoop}.`,
                }),
                requestId,
              );

              return Routing.replyLoop;
            }

            const body = text.trim().slice(0, RELAY_TEXT_LIMIT);
            const same = `relay-same:${sender.id}:${textKey(`${target.id}|${body}`)}`;
            const sameAt = Option.getOrElse(yield* kv.get(Schema.Number, same), () => 0);

            // An agent that calls the tool again with the same words: the message goes once.
            if (now - sameAt < RELAY_SAME_MS) return null;

            yield* kv.put(Schema.Number, same, now);

            yield* senderThread.note(
              Entry.cases.Message.make({
                id: "",
                at: 0,
                direction: "out",
                threadId: target.id,
                title: target.title,
                text: body,
              }),
              requestId,
            );

            const kind = target.kind === "orchestrator" ? "orchestrator" : "worker";

            yield* automations.setChain(target.id, yield* automations.chainOf(sender.id));
            yield* openFor(target);
            yield* threads.getByName(target.id).send(
              `Message from the thread "${sender.title}" (id ${sender.id}):\n\n${body}`,
              requestId,
              yield* contextFor(kind, yield* authorOf(sender.id)),
              Entry.cases.Message.make({
                id: "",
                at: 0,
                direction: "in",
                threadId: sender.id,
                title: sender.title,
                text: body,
              }),
              [],
              yield* authorOf(sender.id),
              "thread",
              undefined,
              false,
              undefined,
              undefined,
              path,
            );

            return null;
          }),

        /**
         * A worker answers the questions that the project chat passed to it. The answer shows in
         * that chat as a message from the thread, and starts no turn there. One question takes
         * one answer, so an agent cannot fill the chat. A string is why it was not shown.
         */
        answerChat: (from: string, text: string) =>
          Effect.gen(function* () {
            const project = yield* info;

            const sender = yield* summaryOf(from);

            if (sender?.kind !== "worker")
              return "the caller is not a worker thread of this project";

            const worker = threads.getByName(sender.id);
            const open = yield* worker.openQuestions();
            const newest = open.at(-1);

            if (newest === undefined)
              return "no question from the project chat waits for an answer. Put it in your report";

            const said = { id: "", at: 0, text: text.slice(0, RELAY_TEXT_LIMIT) };
            const key = `answer:${newest}`;

            yield* threads.getByName(project.orchestratorId).note(
              Entry.cases.Message.make({
                ...said,
                direction: "in",
                threadId: sender.id,
                title: sender.title,
              }),
              key,
            );
            yield* worker.note(
              Entry.cases.Message.make({
                ...said,
                direction: "out",
                threadId: project.orchestratorId,
                title: project.name,
              }),
              key,
            );
            yield* worker.answered(open);

            return null;
          }),

        /**
         * An agent starts a worker thread (the `project` tool server). The same title and
         * task from one thread is the same thread. Starts by workers are limited by thread
         * and by project, so agents that start each other stop.
         */
        agentStart: (from: string, title: string, task: string, wanted: ThreadSetup.Wanted) =>
          Effect.gen(function* () {
            const caller = yield* starterOf(from);

            if (!caller.ok) return caller;

            const { sender } = caller;

            if (sender.kind === "orchestrator")
              return yield* routeFromChat(
                { threadId: null, title },
                task,
                wanted,
                false,
                wanted.attempts,
              );

            const requestId = `agent:${sender.id}:${textKey(`${title}|${task}`)}`;
            const before = yield* kv.get(ThreadId, `starting:${requestId}`);

            if (Option.isNone(before)) {
              const full = yield* countStart(sender);

              if (full !== null) return { ok: false as const, reason: full };
            }

            const summary = yield* startWorker(
              title,
              taskFrom(sender, task),
              requestId,
              "thread",
              [],
              yield* authorOf(sender.id),
              undefined,
              undefined,
              yield* automations.chainOf(sender.id),
            );

            const starter = threads.getByName(sender.id);

            yield* starter.note(
              Entry.cases.Routed.make({
                id: "",
                at: 0,
                threadId: summary.id,
                title: summary.title,
                action: "started",
              }),
              requestId,
            );

            if (wanted.wait !== true)
              return { ok: true as const, id: summary.id, title: summary.title };

            const noWait = yield* starter.awaitThread(summary.id);

            if (noWait === null) {
              yield* kv.put(Awaited, awaitedKey(summary.id), { by: sender.id, told: null });
              // The same start again can find a thread that ended already.
              yield* handBack(
                Option.getOrElse(
                  yield* kv.get(ThreadSummary, `thread:${summary.id}`),
                  () => summary,
                ),
              );
            }

            return {
              ok: true as const,
              id: summary.id,
              title: summary.title,
              ...(noWait === null ? undefined : { noWait }),
            };
          }),

        workflows: () => workflows.list,

        findWorkflow: (runId: string) => workflows.find(runId),

        workflowResult: (runId: string, id: number) => workflows.resultOf(runId, id),

        saveWorkflow: (runId: string) => workflows.save(runId),

        deleteWorkflow: (name: string) => workflows.remove(name),

        stopWorkflow: (runId: string, who: string) => workflows.stop(runId, who),

        /** A person starts a saved workflow, or an earlier run again. */
        startWorkflow: (start: WorkflowStart) =>
          Effect.gen(function* () {
            return (yield* info).kind === "conversation"
              ? refused("this chat belongs to no project")
              : yield* workflows.again(start, null, []);
          }),

        /** An agent starts one, or a program that it wrote. */
        agentWorkflow: (
          from: string,
          asked: WorkflowStart | { readonly script: string; readonly args: string },
        ) =>
          Effect.gen(function* () {
            const caller = yield* starterOf(from);

            if (!caller.ok) return caller;

            const { sender } = caller;
            const now = Date.now();
            const key = `workflow-starts:${sender.id}`;
            const recent = yield* lastHour(key, now);

            // So that agents that start each other stop.
            if (recent.length >= WORKFLOW_START_LIMIT)
              return refused(
                `this chat started ${WORKFLOW_START_LIMIT} workflows in the last hour, which is the limit`,
              );

            const chain = yield* chainNow(sender.id);

            const begun = yield* "script" in asked
              ? workflows.run(asked.script, asked.args, sender.id, chain)
              : workflows.again(asked, sender.id, chain);

            if (begun.ok) yield* kv.put(RelayLog, key, { at: [...recent, now] });

            return begun;
          }),

        /** What an agent of a workflow must give; null: the thread is none. */
        workflowStep: (threadId: string) => workflows.wantedOf(threadId),

        submitWorkflowResult: (threadId: string, value: Schema.MutableJson) =>
          workflows.submit(threadId, value),

        /** The person starts a thread that works in a folder on their Mac, from the project chat. */
        startInFolder: (
          text: string,
          requestId: string,
          attachments: ReadonlyArray<Attachment>,
          folder: ThreadFolder,
          key: string,
        ) =>
          Effect.gen(function* () {
            const { orchestratorId } = yield* info;
            const first = text.trim().split("\n")[0] ?? "";
            const title = first === "" ? `Work in ${folder.name}` : first.slice(0, 80);
            const id = `folder:${requestId}`;

            const summary = yield* startWorker(
              title,
              text,
              id,
              "person",
              attachments,
              undefined,
              undefined,
              undefined,
              [],
              undefined,
              { folder, key },
            );

            yield* threads.getByName(orchestratorId).note(
              Entry.cases.Routed.make({
                id: "",
                at: 0,
                threadId: summary.id,
                title: summary.title,
                action: "started",
              }),
              id,
            );

            return Option.getOrElse(
              yield* kv.get(ThreadSummary, `thread:${summary.id}`),
              () => summary,
            );
          }),

        /**
         * An outside agent starts a worker thread, within the limits of a thread's agent. The
         * same title and task soon after is the same thread, as when its call was cut off.
         */
        outsideStart: (agent: OutsideCaller, title: string, task: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const same = `outside-same:${agent.id}:${textKey(`${title}|${task}`)}`;
            const last = Option.getOrNull(yield* kv.get(OutsideStart, same));
            const again = last !== null && now - last.at < RELAY_SAME_MS ? last : null;

            if (again === null) {
              const full = yield* countStart({ id: `outside:${agent.id}`, kind: "worker" });

              if (full !== null) return refused(full);
            }

            const start = again ?? { at: now, requestId: `outside:${crypto.randomUUID()}` };

            yield* kv.put(OutsideStart, same, start);

            const summary = yield* startWorker(
              title,
              fromOutside(agent.name, task),
              start.requestId,
              "outside",
              [],
              agent.author,
            );

            yield* kv.put(Schema.String, `outside-thread:${summary.id}`, agent.id);

            return { ok: true as const, id: summary.id, title: summary.title };
          }),

        /** An outside agent writes to a worker thread or the project chat. A string is why not. */
        outsideSend: (agent: OutsideCaller, target: ThreadSummary, text: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const key = `outside-messages:${agent.id}`;
            const sent = yield* lastHour(key, now);

            if (sent.length >= OUTSIDE_MESSAGE_LIMIT)
              return `at most ${OUTSIDE_MESSAGE_LIMIT} messages an hour`;

            yield* kv.put(RelayLog, key, { at: [...sent, now] });
            yield* openFor(target);
            yield* threads
              .getByName(target.id)
              .send(
                fromOutside(agent.name, text),
                `outside:${crypto.randomUUID()}`,
                yield* contextFor(
                  target.kind === "orchestrator" ? "orchestrator" : "worker",
                  agent.author,
                ),
                undefined,
                [],
                agent.author,
                "outside",
              );

            return null;
          }),

        /** What this project's side says of messages with another one (lib/PeerMessages.ts). */
        peer: (id: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const owed = yield* kv.get(RelayLog, `${OWES}${id}`);

            return {
              takes: takesMessages(yield* info),
              always: Option.isSome(yield* kv.get(Schema.Boolean, `${PEER}${id}`)),
              owes: Option.match(owed, {
                onNone: () => false,
                onSome: ({ at }) => at.some((time) => now - time < OWES_MS),
              }),
            };
          }),

        /** The owner always allows messages with this project. The other side saves the same. */
        allowPeer: (id: string) => kv.put(Schema.Boolean, `${PEER}${id}`, true),

        settlePeers,

        /** Whether a message may go now: "again" when the same one went a moment ago. */
        peerRoom: (to: string, text: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const last = yield* kv.get(Schema.Number, `peer-same:${textKey(`${to}|${text}`)}`);

            if (Option.isSome(last) && now - last.value < RELAY_SAME_MS) return "again" as const;

            return (yield* lastHour("peer-messages", now)).length >= PEER_MESSAGE_LIMIT
              ? ("full" as const)
              : ("free" as const);
          }),

        /** Count a message before it goes (lib/PeerMessages.ts). No other call comes between. */
        claimPeer: (to: string, text: string, isAnswer: boolean) =>
          Effect.gen(function* () {
            const now = Date.now();
            const same = `peer-same:${textKey(`${to}|${text}`)}`;
            const last = yield* kv.get(Schema.Number, same);

            if (Option.isSome(last) && now - last.value < RELAY_SAME_MS) return "again" as const;

            const log = yield* lastHour("peer-messages", now);

            if (log.length >= PEER_MESSAGE_LIMIT) return "full" as const;

            const owes = `${OWES}${to}`;
            const owed = Option.getOrElse(yield* kv.get(RelayLog, owes), () => ({ at: [] }));

            // One answer for one message, the oldest first.
            const [oldest, ...left] = owed.at.filter((time) => now - time < OWES_MS);

            if (isAnswer && oldest === undefined) return "gone" as const;

            if (isAnswer)
              yield* left.length === 0 ? kv.remove(owes) : kv.put(RelayLog, owes, { at: left });

            yield* kv.put(Schema.Number, same, now);
            yield* kv.put(RelayLog, "peer-messages", { at: [...log, now] });

            return { at: now, owed: isAnswer ? (oldest ?? null) : null };
          }),

        /** The message did not go: its place and the answer that it took are free again. */
        unclaimPeer: (to: string, text: string, { at, owed }: PeerMessages.Claim) =>
          Effect.gen(function* () {
            const owes = `${OWES}${to}`;
            const log = yield* lastHour("peer-messages", Date.now());
            const place = log.indexOf(at);

            yield* kv.remove(`peer-same:${textKey(`${to}|${text}`)}`);

            if (place !== -1)
              yield* kv.put(RelayLog, "peer-messages", { at: log.toSpliced(place, 1) });

            if (owed === null) return;

            const others = Option.getOrElse(yield* kv.get(RelayLog, owes), () => ({ at: [] }));

            yield* kv.put(RelayLog, owes, { at: [owed, ...others.at] });
          }),

        /** A message went to another project: show it in the project chat. */
        peerSent: (to: ProjectRef, chat: ThreadId, text: string) =>
          Effect.gen(function* () {
            yield* threads.getByName((yield* info).orchestratorId).note(
              Entry.cases.Message.make({
                id: "",
                at: 0,
                direction: "out",
                threadId: chat,
                title: to.name,
                text,
                project: to,
              }),
            );
          }),

        /** The agent of another project writes to this project's chat. False: messages are off. */
        peerReceive: (from: ProjectRef, chat: ThreadId, text: string, isAnswer: boolean) =>
          Effect.gen(function* () {
            const project = yield* info;

            if (!takesMessages(project)) return false;

            if (!isAnswer) {
              const owes = `${OWES}${from.id}`;
              const owed = Option.getOrElse(yield* kv.get(RelayLog, owes), () => ({ at: [] }));

              yield* kv.put(RelayLog, owes, { at: [...owed.at, Date.now()] });
            }

            yield* threads.getByName(project.orchestratorId).send(
              PeerMessages.asRead(from, text, isAnswer),
              `peer:${crypto.randomUUID()}`,
              yield* contextFor("orchestrator"),
              Entry.cases.Message.make({
                id: "",
                at: 0,
                direction: "in",
                threadId: chat,
                title: from.name,
                text,
                project: from,
              }),
              [],
              undefined,
              "thread",
            );

            return true;
          }),

        /** Whether this outside agent started the thread, so that it may stop it. */
        outsideStarted: (agentId: string, threadId: string) =>
          kv
            .get(Schema.String, `outside-thread:${threadId}`)
            .pipe(Effect.map((by) => Option.getOrNull(by) === agentId)),

        /**
         * A thread's agent starts work on a GitHub issue. `key` is the issue; the thread it
         * has already is kept while that thread is not resolved.
         */
        agentStartGithubIssue: (from: string, key: string, title: string, task: string) =>
          Effect.gen(function* () {
            const caller = yield* starterOf(from);

            if (!caller.ok) return caller;

            const kept = `github-issue:${key}`;
            const last = Option.getOrNull(yield* kv.get(ThreadId, kept));
            const current = last === null ? undefined : yield* summaryOf(last);

            if (current !== undefined && current.state !== "Resolved")
              return { ok: true as const, id: current.id, title: current.title };

            const full = yield* countStart(caller.sender);

            if (full !== null) return { ok: false as const, reason: full };

            const summary = yield* startWorker(
              title,
              caller.sender.kind === "worker" ? taskFrom(caller.sender, task) : task,
              `${kept}:${last ?? "first"}`,
              "issue",
              [],
              undefined,
              undefined,
              undefined,
              yield* chainNow(from),
            );

            yield* kv.put(ThreadId, kept, summary.id);

            return { ok: true as const, id: summary.id, title: summary.title };
          }),

        /** Count one issue by a thread's agent. A string is why it may not create one now. */
        countAgentIssue: (from: string) =>
          Effect.gen(function* () {
            const now = Date.now();
            const own = yield* lastHour(`agent-issues:${from}`, now);

            if (own.length >= AGENT_ISSUE_LIMIT)
              return `at most ${AGENT_ISSUE_LIMIT} issues an hour from one thread`;

            yield* kv.put(RelayLog, `agent-issues:${from}`, { at: [...own, now] });

            return null;
          }),

        /** A thread's agent starts work on an issue, within the same limits as `agentStart`. */
        agentStartIssue: (from: string, number: number) =>
          Effect.gen(function* () {
            const caller = yield* starterOf(from);

            if (!caller.ok) return caller;

            const { sender } = caller;

            const issue = (yield* issues).find((item) => item.number === number);

            if (issue === undefined)
              return { ok: false as const, reason: `no issue has the number ${number}` };

            const current = issue.threadId === null ? undefined : yield* summaryOf(issue.threadId);

            if (current !== undefined && current.state !== "Resolved")
              return { ok: true as const, id: current.id, title: current.title };

            const full = yield* countStart(sender);

            if (full !== null) return { ok: false as const, reason: full };

            const { summary } = yield* startIssueThread(
              issue,
              undefined,
              yield* chainNow(from),
              sender.kind === "worker" ? sender : null,
            );

            return { ok: true as const, id: summary.id, title: summary.title };
          }),

        /**
         * A new worker thread holding a copy of `source` up to entry `upTo` (all when null).
         * Its branch starts from the source's branch. It runs nothing until the owner writes.
         */
        fork: (source: ThreadId, upTo: number | null) =>
          Effect.gen(function* () {
            const project = yield* info;

            const from = yield* kv
              .get(ThreadSummary, `thread:${source}`)
              .pipe(Effect.map(Option.getOrNull));

            if (from === null || from.kind !== "worker") return null;

            const entries = yield* threads.getByName(source).entriesUpTo(upTo);
            const id = ThreadId.make(newId("thr"));
            const thread = threads.getByName(id);

            const summary = yield* thread.init({
              id,
              projectId: project.id,
              kind: "worker",
              title: `${from.title} (fork)`,
            });

            yield* thread.importFork(entries, from.branch, from.id);
            yield* kv.put(ThreadSummary, `thread:${id}`, summary);

            return summary;
          }),

        startAttempts,

        keepAttempt,

        /** See ProbeWork in the contract. Null when the thread is not a worker of this project. */
        probeWork: (
          threadId: ThreadId | null,
          title: string,
          written: Readonly<Record<string, string>>,
        ) =>
          Effect.gen(function* () {
            const project = yield* info;
            const id = threadId ?? ThreadId.make(newId("thr"));
            const thread = threads.getByName(id);

            if (threadId === null) {
              const summary = yield* thread.init({
                id,
                projectId: project.id,
                kind: "worker",
                title,
              });

              yield* kv.put(ThreadSummary, `thread:${id}`, summary);
            } else if (Option.isNone(yield* kv.get(ThreadSummary, `thread:${id}`))) return null;

            return yield* thread.probeWork(yield* contextFor("worker"), written);
          }),

        /** A probe thread for the container fault test. It ends Resolved. */
        probe: (canary: string, listedHost: string, unlistedHost: string, size?: WorkspaceSize) =>
          Effect.gen(function* () {
            const project = yield* info;
            const id = ThreadId.make(newId("thr"));
            const thread = threads.getByName(id);

            const summary = yield* thread.init({
              id,
              projectId: project.id,
              kind: "worker",
              title: "Container probe",
            });

            yield* kv.put(ThreadSummary, `thread:${id}`, summary);

            const result = yield* thread
              .probe(canary, listedHost, unlistedHost, size)
              .pipe(Effect.ensuring(thread.resolve().pipe(Effect.ignore)));

            return { threadId: id, ...result };
          }),

        automations: () => automations.list,

        /** What the project's own code says about the change whose newest commit this is. */
        extensions: () =>
          extensions.list.pipe(
            Effect.map((all) => all.map(({ commit, source }) => ({ commit, source }))),
          ),

        lookAtExtension: (source: string, ref: string | null) => extensions.look(source, ref),

        installExtension: (extension: Extensions.Extension) =>
          Effect.andThen(extensions.install(extension), eventActions.refresh),

        removeExtension: (source: string) =>
          Effect.andThen(extensions.remove(source), eventActions.refresh).pipe(
            Effect.andThen(steered(topics.extension(source))),
          ),

        /** A screen of an extension with the files that it may read. Null: it is not installed. */
        screen: (id: string) =>
          Effect.gen(function* () {
            const screen = yield* extensions.screen(id);

            return screen === null
              ? null
              : {
                  html: screen.html,
                  sources: Screens.sourcesOf(screen),
                  files: (yield* files).filter(({ path }) => Screens.mayRead(screen, path, false)),
                };
          }),

        screenMayRead: (id: string, path: string, opened: boolean) =>
          extensions
            .screen(id)
            .pipe(Effect.map((screen) => screen !== null && Screens.mayRead(screen, path, opened))),

        actionChecks: (repository: string, sha: string) => eventActions.checks(repository, sha),

        /** The connections whose events an automation can wait for. */
        eventServers: () =>
          Effect.map(reach, (all) =>
            all.flatMap(({ connection }) =>
              connection.status === "active"
                ? [{ connectionId: connection.id, name: connection.name }]
                : [],
            ),
          ),

        /** Create (id null) or change one. A string is why not; null: the id names none. */
        saveAutomation: (id: AutomationId | null, draft: AutomationDraft, routine?: string) =>
          Effect.andThen(noteGithubOnce, automations.save(id, draft, "person", true, routine)).pipe(
            Effect.tap((saved) => noteAutomation(saved, "person")),
          ),

        /** What a person said to the principles files. With `ask`, whether it is time to offer them. */
        principles: () =>
          Effect.gen(function* () {
            const answered = Option.getOrNull(yield* kv.get(Principles.Answered, "principles"));
            const all = yield* summaries;
            const threadId = answered?.threadId ?? null;

            return {
              ask: answered === null && Principles.isTimeToOffer(all),
              threadId: all.some((item) => item.id === threadId) ? threadId : null,
            };
          }),

        answerPrinciples: (answer: "no" | "have") =>
          kv.put(Principles.Answered, "principles", { answer, threadId: null }),

        /** Start the thread that drafts them, or give the one that does. Null: no repository. */
        draftPrinciples: (present: ReadonlyArray<PrinciplesFile>, author?: Author) =>
          Effect.gen(function* () {
            const [repo] = (yield* info).repositories;

            if (repo === undefined) return null;

            const answered = Option.getOrNull(yield* kv.get(Principles.Answered, "principles"));

            if (
              answered !== null &&
              answered.threadId !== null &&
              (yield* summaryOf(answered.threadId)) !== undefined
            )
              return answered.threadId;

            const { id } = yield* startWorker(
              Principles.DRAFT_TITLE,
              Principles.draftTask(repo.slug, present),
              `principles:${answered?.threadId ?? "first"}`,
              "person",
              [],
              author,
            );

            yield* kv.put(Principles.Answered, "principles", { answer: "draft", threadId: id });

            return id;
          }),

        /** The open threads that help with a deploy, by repository. */
        deployHelpers: () =>
          Effect.gen(function* () {
            const helpers = Option.getOrElse(
              yield* kv.get(DeployHelpers, "deployHelpers"),
              () => ({}),
            );

            const all = yield* summaries;

            return Object.fromEntries(
              Object.entries(helpers).filter(([, id]) =>
                all.some((item) => item.id === id && item.state !== "Resolved"),
              ),
            );
          }),

        /** Start a thread that helps with the deploy of a repository. */
        startDeployHelp: (repository: string, title: string, task: string, author?: Author) =>
          Effect.gen(function* () {
            const helpers: typeof DeployHelpers.Type = Option.getOrElse(
              yield* kv.get(DeployHelpers, "deployHelpers"),
              () => ({}),
            );

            const last = helpers[repository];
            const open = last === undefined ? undefined : yield* summaryOf(last);

            if (open !== undefined && open.state !== "Resolved") return open.id;

            // The last helper's id in the request: two presses at once start one thread.
            const { id } = yield* startWorker(
              title,
              task,
              `deploy-help:${repository}:${helpers[repository] ?? "first"}`,
              "person",
              [],
              author,
            );

            yield* kv.put(DeployHelpers, "deployHelpers", { ...helpers, [repository]: id });

            return id;
          }),

        /**
         * An agent makes or changes one. Work that an automation started cannot turn on another:
         * it is saved as off, and the owner turns it on.
         */
        agentAutomation: (from: string, id: AutomationId | null, draft: AutomationDraft) =>
          Effect.gen(function* () {
            yield* noteGithubOnce;

            const byItself = (yield* chainNow(from)).length > 0;

            if (byItself && id !== null)
              return "An automation started this work, so it cannot change automations. Tell the owner what you would change.";

            return yield* recorded(
              from,
              id,
              automations
                .save(id, draft, "agent", !byItself)
                .pipe(Effect.tap((saved) => noteAutomation(saved, "agent"))),
              (saved) => (isAutomation(saved) ? saved.id : null),
            );
          }),

        /** The same limit for turning one on. A string is why not. */
        agentSetAutomation: (from: string, id: AutomationId, enabled: boolean) =>
          Effect.gen(function* () {
            return enabled && (yield* chainNow(from)).length > 0
              ? "An automation started this work, so it cannot turn automations on. Ask the owner."
              : !enabled && (yield* automations.get(id))?.file !== undefined
                ? "Only the owner turns off an action of a file, in Project settings > General. An agent can change the file."
                : yield* recorded(from, id, automations.setEnabled(id, enabled), () => id);
          }),

        /** The same limit for a delete. A string is why not. */
        agentDeleteAutomation: (from: string, id: AutomationId) =>
          Effect.gen(function* () {
            if ((yield* chainNow(from)).length > 0)
              return "An automation started this work, so it cannot delete automations. Ask the owner.";

            return yield* recorded(from, id, automations.remove(id), () => id);
          }),

        /** Whether an automation led to this thread's work: then no person asked for it. */
        byItself: (from: string) => Effect.map(chainNow(from), (chain) => chain.length > 0),

        automationText,

        /** Undo of an agent's change to an automation. A string is why not. */
        restoreAutomation: (id: AutomationId, text: string | null) =>
          Effect.gen(function* () {
            if (text === null) return yield* automations.remove(id);

            const kept = AgentEdits.automationIn(text);

            return kept === null
              ? "The automation from before could not be read."
              : yield* automations.restore(id, kept.draft, kept.enabled);
          }),

        setAutomation: (id: AutomationId, enabled: boolean) => automations.setEnabled(id, enabled),

        deleteAutomation: (id: AutomationId) => Effect.asVoid(automations.remove(id)),

        runAutomation: (id: AutomationId) => automations.runByHand(id),

        automationRuns: (id: AutomationId) => automations.runs(id),

        events: () => automations.events,

        issues: () => issues.pipe(Effect.map(sortIssues)),

        /** For a change to a repository stored in Farstep, which has no host to number it. */
        nextNumber: () => nextNumber,

        /** Create (id null) or change an issue. Null when the id names no issue. */
        saveIssue: (
          id: IssueId | null,
          draft: Pick<Issue, "title" | "body">,
          /** The thread whose agent does it. */
          from?: string,
        ) =>
          Effect.gen(function* () {
            const now = Date.now();
            const existing = id === null ? null : yield* issueOf(id);

            if (id !== null)
              return existing === null
                ? null
                : yield* saveIssue({
                    ...existing,
                    title: draft.title,
                    body: draft.body,
                    updatedAt: now,
                  });

            return yield* openIssue(draft, from === undefined ? undefined : yield* chainNow(from));
          }),

        setIssueState: (id: IssueId, state: Issue["state"], from?: string) =>
          Effect.gen(function* () {
            const existing = yield* issueOf(id);

            if (existing === null || existing.state === state) return existing;

            const issue = yield* saveIssue({ ...existing, state, updatedAt: Date.now() });

            yield* emit(
              Events.ofIssue(issue),
              from === undefined ? undefined : yield* chainNow(from),
            );

            return issue;
          }),

        deleteIssue: (id: IssueId) => kv.remove(`issue:${id}`),

        /**
         * A worker thread for the issue. The thread it has already is kept while that
         * thread is not resolved. Null when the id names no issue.
         */
        startIssue: (id: IssueId, author?: Author) =>
          Effect.gen(function* () {
            const issue = yield* issueOf(id);

            if (issue === null) return null;

            const current = issue.threadId === null ? undefined : yield* summaryOf(issue.threadId);

            if (current !== undefined && current.state !== "Resolved") return issue;

            return (yield* startIssueThread(issue, author)).issue;
          }),

        /** Memory stored here before it moved to git: the seed of the project's repository. */
        legacyMemory: () => memory,

        /** Add one usage report to today's row for its model. Only this project's threads count. */
        recordUsage: (report: {
          readonly threadId: string;
          readonly model: string;
          readonly inputTokens: number;
          readonly outputTokens: number;
          readonly cacheReadTokens: number;
          readonly cacheWriteTokens: number;
          readonly costUsd: number;
        }) =>
          Effect.gen(function* () {
            const project = yield* info;

            if ((yield* summaryOf(report.threadId)) === undefined) return;

            const day = new Date().toISOString().slice(0, 10);
            const key = `usage:${day}:${report.model}`;

            const row = Option.getOrElse(yield* kv.get(UsageRow, key), (): UsageRow => ({
              projectId: project.id,
              day,
              model: report.model,
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              costUsd: 0,
              calls: 0,
            }));

            yield* kv.put(UsageRow, key, {
              ...row,
              inputTokens: row.inputTokens + report.inputTokens,
              outputTokens: row.outputTokens + report.outputTokens,
              cacheReadTokens: row.cacheReadTokens + report.cacheReadTokens,
              cacheWriteTokens: row.cacheWriteTokens + report.cacheWriteTokens,
              costUsd: row.costUsd + report.costUsd,
              calls: row.calls + 1,
            });
          }),

        /** Keep a finished run in the run history. Only this project's threads count. */
        recordRun: (run: Run) =>
          Effect.gen(function* () {
            if (
              (yield* summaryOf(run.threadId)) === undefined &&
              (yield* reviews.reviewer(run.threadId)) === null
            )
              return;

            yield* kv.put(Run, Runs.runKey(run), run);
            yield* news.runEnded(run);
            yield* reviews.charge(run);
            yield* reviewTests.charge(run);

            const count = Option.getOrElse(yield* kv.get(Schema.Number, "runs:count"), () => 0) + 1;
            const over = count - MAX_RUNS;

            // Drop the oldest in batches, so most runs cost one write.
            if (over < 50) return yield* kv.put(Schema.Number, "runs:count", count);

            const oldest = yield* kv.list(Run, "run:", { limit: over });

            yield* Effect.forEach(oldest, ([key]) => kv.remove(key), { discard: true });
            yield* kv.put(Schema.Number, "runs:count", count - oldest.length);
          }),

        /** Finished runs, newest first: those of one thread, or all; those that ended before `before`. */
        runs: (query: {
          readonly threadId: string | null;
          readonly before: number | null;
          readonly limit: number;
        }) => {
          const range =
            query.threadId === null
              ? { reverse: true, limit: query.limit }
              : { reverse: true, limit: MAX_RUNS, containing: query.threadId };

          return kv
            .list(
              Run,
              "run:",
              query.before === null ? range : { ...range, end: Runs.runKeyBefore(query.before) },
            )
            .pipe(
              Effect.map((rows) =>
                rows
                  .values()
                  .map(([, run]) => run)
                  .filter((run) => query.threadId === null || run.threadId === query.threadId)
                  .take(query.limit)
                  .toArray(),
              ),
            );
        },

        /** Usage rows from `since` (a UTC day) on. */
        usage: (since: string) =>
          kv
            .list(UsageRow, "usage:", { start: `usage:${since}` })
            .pipe(Effect.map((rows) => rows.map(([, row]) => row))),

        keepDecisions,
        relatedMemory: (goal: string, threadId?: string) =>
          (threadId === undefined ? Effect.succeed(undefined) : authorOf(threadId)).pipe(
            Effect.flatMap(personOf),
            Effect.flatMap((person) => relatedMemory(goal, person?.timeZone ?? null)),
          ),

        remember,

        /** Returns at once: the turn waits for the thread to go quiet (lib/Learn.ts). */
        learnTurn: (threadId: string, exchange: Learn.Exchange) =>
          Effect.gen(function* () {
            const key = lessonsKey(threadId);
            const now = Date.now();
            const before = Option.getOrNull(yield* kv.get(Learn.Pending, key));
            const pending = Learn.add(before, exchange, now);

            yield* kv.put(Learn.Pending, key, pending);
            yield* learn
              .schedule(threadId, { after: Learn.delay(pending, now), payload: { id: threadId } })
              .pipe(Effect.orDie);
          }),

        /** Whether this project's memory learns from its threads. */
        learning: () => learning,

        setLearning: (on: boolean) =>
          Effect.andThen(steered(SUBJECTS.learning), kv.put(Schema.Boolean, "learning", on)),

        storage: () =>
          Effect.gen(function* () {
            const all = yield* files;

            const storage: ProjectStorage = {
              files: all.toSorted((a, b) => b.updatedAt - a.updatedAt),
              usedBytes: all.reduce((sum, file) => sum + file.size, 0),
              quotaBytes: STORAGE_QUOTA_BYTES,
            };

            return storage;
          }),

        file: (path: string) =>
          kv.get(ProjectFile, `file:${path}`).pipe(Effect.map(Option.getOrNull)),

        /** Whether `size` bytes at `path` fit in the quota, counting the file it replaces. */
        fits: (path: string, size: number) =>
          Effect.gen(function* () {
            const used = yield* usedBytes;

            const previous = yield* kv
              .get(ProjectFile, `file:${path}`)
              .pipe(Effect.map(Option.getOrNull));

            return used - (previous?.size ?? 0) + size <= STORAGE_QUOTA_BYTES;
          }),

        /** Storage wrote a file. `text` is its content when it is pinned and fits a prompt. */
        /**
         * Storage wrote a file. `text` is its content when it is pinned and fits a prompt;
         * `config` is its content when it is a `.claude/` customization file.
         */
        fileWritten: (file: ProjectFile, text: string | null, config: string | null) =>
          Effect.gen(function* () {
            yield* kv.put(ProjectFile, `file:${file.path}`, file);

            if (text === null) yield* kv.remove(`pintext:${file.path}`);
            else yield* kv.put(PinnedText, `pintext:${file.path}`, { text });

            yield* noteCustomization(file.path, config);
          }),

        customization: () => customization,

        agentEdits: () => agentEdits,

        agentEdit: (id: string) =>
          Effect.gen(function* () {
            const edit = (yield* agentEdits).find((item) => item.id === id);
            const texts = Option.getOrNull(yield* kv.get(AgentEdits.Texts, `edit-text:${id}`));

            return edit === undefined || texts === null ? null : { edit, texts };
          }),

        addAgentEdit,

        /** Addresses that a person, a search or a page named: agents may read them (Pages.ts). */
        notePages: (urls: ReadonlyArray<string>) => notePages(urls),

        knowsPage: (url: string) => knowsPage(url),

        /** Count one change by an agent. A string is why it may not make one now. */
        countAgentEdit: () =>
          Effect.gen(function* () {
            const now = Date.now();
            const own = yield* lastHour("agent-edits", now);

            if (own.length >= AgentEdits.HOUR_LIMIT)
              return `agents make at most ${AgentEdits.HOUR_LIMIT} such changes an hour in one project`;

            yield* kv.put(RelayLog, "agent-edits", { at: [...own, now] });

            return null;
          }),

        /** Move an edit on, unless it is no longer in `from`: two presses do not both count. */
        moveAgentEdit: (id: string, from: AgentEdit["state"], to: AgentEdit["state"]) =>
          Effect.gen(function* () {
            const edit = Option.getOrNull(yield* kv.get(AgentEdit, `edit:${id}`));

            if (edit === null || edit.state !== from) return null;

            const next = { ...edit, state: to };

            yield* kv.put(AgentEdit, `edit:${id}`, next);

            return AgentEdits.titled(next);
          }),

        pinFile: (path: string, pinned: boolean, text: string | null) =>
          Effect.gen(function* () {
            const file = yield* kv
              .get(ProjectFile, `file:${path}`)
              .pipe(Effect.map(Option.getOrNull));

            if (file === null) return false;

            yield* kv.put(ProjectFile, `file:${path}`, { ...file, pinned });

            if (pinned && text !== null) yield* kv.put(PinnedText, `pintext:${path}`, { text });
            else yield* kv.remove(`pintext:${path}`);

            return true;
          }),

        /** The path of a file, or of every file under a folder. */
        pathsAt: (path: string) =>
          files.pipe(
            Effect.map((all) =>
              all
                .filter((file) => file.path === path || file.path.startsWith(`${path}/`))
                .map((file) => file.path),
            ),
          ),

        /** Forget files that are gone from storage. */
        forgetFiles: (paths: ReadonlyArray<string>) =>
          Effect.forEach(
            paths,
            (item) =>
              kv
                .remove(`file:${item}`)
                .pipe(
                  Effect.andThen(kv.remove(`pintext:${item}`)),
                  Effect.andThen(noteCustomization(item, null)),
                ),
            { discard: true },
          ),

        artifacts: () => artifacts.list,

        artifact: (id: ArtifactId, version: number | null) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(id, version);

            return view === null
              ? null
              : {
                  ...view,
                  tools: yield* artifactTools.states(id, view.summary.tools),
                };
          }),

        deleteArtifact: (id: ArtifactId) =>
          Effect.gen(function* () {
            yield* artifacts.remove(id);
            yield* artifactData.clear(id);
            yield* comments.clear(id);
            yield* artifactTools.clear(id);
            yield* kv.remove(`artfix:${id}`);
            yield* saveTab(id, null);
          }),

        /** A person changes an artifact's tab. `refused` says why not. */
        setTab: (id: ArtifactId, tab: Omit<ProjectTab, "artifactId"> | null) =>
          Effect.gen(function* () {
            if (tab !== null) {
              const why = Artifacts.tabRefusal((yield* info).tabs ?? [], id);

              if (why !== null) return { refused: why, project: null };
            }

            yield* saveTab(id, tab);

            return { refused: null, project: yield* toClient };
          }),

        /** An agent changes a tab; its thread shows the change with Undo. */
        agentTab: (threadId: string, id: string, request: ArtifactsMcp.TabRequest) =>
          Effect.gen(function* () {
            const project = yield* info;
            const page = yield* artifacts.summary(id);
            const had = tabOf(project, id);

            if (project.kind === "conversation")
              return { ok: false, text: "A plain chat has no side panel for tabs." };

            if (page === null)
              return { ok: false, text: `The project has no artifact ${id}. Save it first.` };

            if (request === null && had === undefined)
              return { ok: true, text: `${id} has no tab.` };

            const why = request === null ? null : Artifacts.tabRefusal(project.tabs ?? [], id);

            if (why !== null) return { ok: false, text: why };

            const tab =
              request === null
                ? null
                : {
                    name: request.name,
                    icon:
                      request.icon === undefined && had !== undefined
                        ? had.icon
                        : Artifacts.tabIconOf(request.icon),
                  };

            yield* saveTab(id, tab);

            const shown = tab ?? had;

            // A new name on a tab that was there already is no new tab to undo.
            if (shown !== undefined && (tab === null || had === undefined))
              yield* threads.getByName(threadId).note(
                Entry.cases.Artifact.make({
                  id: "",
                  at: 0,
                  artifactId: id,
                  title: page.title,
                  version: page.version,
                  ...(page.format === undefined ? undefined : { format: page.format }),
                  tab: {
                    change: tab === null ? "removed" : "added",
                    name: shown.name,
                    icon: shown.icon,
                  },
                }),
              );

            return {
              ok: true,
              text:
                tab === null
                  ? `Took the tab of ${id} away. The artifact is still there.`
                  : had === undefined
                    ? `${id} is now the tab "${tab.name}".`
                    : `The tab of ${id} is now "${tab.name}".`,
            };
          }),

        /** The page as it is now, for an agent. Null: no such artifact. */
        artifactPage: (id: string) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(ArtifactId.make(id), null);

            if (view === null) return null;

            const { title, version, html, markdown } = view.current;

            return markdown === undefined
              ? { title, version, html }
              : {
                  title,
                  version,
                  html,
                  markdown,
                  comments: Documents.commentsText(yield* comments.list(id), markdown),
                };
          }),

        /**
         * An agent saves a whole document. When a person edited it, the agent must have read
         * their version, so that their words do not disappear unseen.
         */
        writeDocument: (
          threadId: string,
          block: Artifacts.ArtifactBlock,
          read: number | undefined,
        ) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(ArtifactId.make(block.id), null);

            if (view?.current.edited !== undefined && read !== view.current.version)
              return {
                ok: false,
                text: `Nothing was saved: the owner edited ${block.id} (version ${view.current.version}). Read it with page_read, keep their changes, and give version ${view.current.version} in the call, or change parts of it with page_edit.`,
              };

            return yield* saveAndOpen(threadId, block);
          }),

        /** An agent answers a comment on a document. */
        replyToComment: (id: string, reply: ArtifactsMcp.CommentReply) =>
          Effect.gen(function* () {
            const changed = yield* comments.change(id, (list) =>
              Documents.agentReply(
                list,
                reply.comment,
                reply.text,
                reply.resolve === true,
                Date.now(),
              ),
            );

            return "error" in changed
              ? { ok: false, text: changed.error }
              : { ok: true, text: reply.resolve === true ? "Answered and resolved." : "Answered." };
          }),

        /** A person saves their edit of a document. Null: no such document. */
        editDocument: (
          id: ArtifactId,
          markdown: string,
          base: number,
          author: Author | undefined,
        ) => artifacts.edit(id, markdown, base, author),

        documentComments: (id: ArtifactId) => comments.list(id),

        changeComment: (id: ArtifactId, change: CommentChange, author: Author | undefined) =>
          comments.change(id, (list) =>
            Documents.changeComments(list, change, Documents.stamp(Date.now(), author)),
          ),

        /** The agent has got these comments. */
        commentsSent: (id: ArtifactId, sent: ReadonlyArray<DocumentComment>) =>
          Effect.gen(function* () {
            yield* comments.change(id, (list) => ({ comments: Documents.markSent(list, sent) }));

            return yield* comments.list(id);
          }),

        /** An agent looks at a page. */
        openArtifact: (id: string) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(ArtifactId.make(id), null);

            if (view === null) return { ok: false, text: Artifacts.noPage(id) };

            if (view.current.markdown !== undefined)
              return { ok: false, text: Artifacts.wrongKind(id, true) };

            const views = yield* openPage(id, view.current.html);

            return views === null
              ? NO_BROWSER
              : { ok: true, text: PageCheck.describe(views, true) };
          }),

        /** An agent uses a page as a person does. What the page saved is kept, unless it only tries. */
        useArtifact: (id: string, request: ArtifactsMcp.UseRequest) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(ArtifactId.make(id), null);

            if (view === null) return { ok: false, text: Artifacts.noPage(id) };

            if (view.current.markdown !== undefined)
              return { ok: false, text: Artifacts.wrongKind(id, true) };

            const views = yield* openPage(id, view.current.html, {
              steps: request.steps ?? [],
              script: request.script?.trim() || null,
            });

            if (views === null) return NO_BROWSER;

            const keep = request.try !== true;
            const lost: Array<string> = [];

            for (const { key, json } of keep ? (views[0]?.changes ?? []) : []) {
              const reply = yield* artifactData.run(
                id,
                json === null ? { op: "delete", key } : { op: "set", key, json },
                true,
              );

              if (!reply.ok) lost.push(`${key} was not saved: ${reply.message}`);
            }

            return {
              ok: true,
              text: [PageCheck.describeUse(views, keep), ...lost].join("\n\n"),
            };
          }),

        /** An agent saves a whole page: a new one, or a new version. Opened at once. */
        writeArtifact: (threadId: string, block: Artifacts.ArtifactBlock) =>
          saveAndOpen(threadId, block),

        /** An agent changes parts of a page: a new version, opened at once. */
        editArtifact: (threadId: string, id: string, change: ArtifactsMcp.PageChange) =>
          Effect.gen(function* () {
            const view = yield* artifacts.view(ArtifactId.make(id), null);

            if (view === null) return { ok: false, text: Artifacts.noPage(id) };

            const { html, markdown } = view.current;
            const edited = Artifacts.editPage(markdown ?? html, change.edits);

            if ("error" in edited) return { ok: false, text: edited.error };

            if (markdown !== undefined)
              return yield* saveAndOpen(threadId, {
                id,
                title: change.title?.trim() || view.current.title,
                html: "",
                markdown: edited.html,
                tools: [],
              });

            return yield* saveAndOpen(threadId, {
              id,
              title: change.title?.trim() || view.current.title,
              html: edited.html,
              tools:
                change.tools === undefined ? view.summary.tools : parseArtifactTools(change.tools),
            });
          }),

        /** Read or change an artifact's saved data, for its page or an agent. */
        artifactData: (id: string, request: ArtifactDataRequest) =>
          Effect.gen(function* () {
            const known = (yield* artifacts.summary(id)) !== null;

            return { known, reply: yield* artifactData.run(id, request, known) };
          }),

        /** An MCP tool call from an artifact's page (see lib/ArtifactTools.ts). Null: no such artifact. */
        callArtifactTool: (
          id: string,
          tool: ArtifactTool,
          args: Schema.JsonObject,
          grant: ArtifactToolGrant,
        ) =>
          Effect.gen(function* () {
            const head = yield* artifacts.summary(id);

            return head === null
              ? null
              : yield* artifactTools.call(id, head.tools, tool, args, grant);
          }),

        forgetArtifactTool: (id: string, tool: ArtifactTool) => artifactTools.forget(id, tool),

        /** Which connections this project may use. In a shared project: only the caller's part. */
        setGateway: (
          next: McpGateway | null,
          who: { readonly userId: string; readonly space: string },
        ) =>
          Effect.gen(function* () {
            const current = yield* gateway;

            if (inTeam()) {
              yield* kv.put(Schema.String, `person:${who.userId}`, who.space);

              yield* saveInfo({
                ...(yield* info),
                gateway: Gateway.withOwn(
                  current ?? { servers: [] },
                  next === null ? [] : next.servers,
                  who.userId,
                ),
              });
            } else yield* saveInfo({ ...(yield* info), gateway: next });

            return yield* toClient;
          }),

        /** For the Api's gate: where a server is, its token, and the tools that this project may call. */
        mcpTarget: (name: string) =>
          Effect.gen(function* () {
            const found = yield* reachByName(name);

            if (found === null) return null;

            const target = yield* owners.getByName(found.space).mcpTarget(found.connection.id);

            return target === null || target === "unavailable"
              ? target
              : { ...target, tools: found.tools };
          }),

        mcpRejected: (
          name: string,
          sent: { readonly url: string; readonly token: string | null },
        ) =>
          Effect.gen(function* () {
            const found = yield* reachByName(name);

            if (found !== null)
              yield* tellTrouble(
                found.space,
                yield* owners.getByName(found.space).mcpRejected(found.connection.id, sent),
              );
          }),

        mcpWantsMore: (name: string, scopes: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const found = yield* reachByName(name);

            if (found !== null)
              yield* tellTrouble(
                found.space,
                yield* owners.getByName(found.space).mcpWantsMore(found.connection.id, scopes),
              );
          }),

        mcpEventTypes: (id: McpConnectionId) => mcpEvents.list(id),

        /** The same for an agent, which knows the server by its name. A string is why not. */
        mcpEventsOf: (name: string) =>
          Effect.gen(function* () {
            const found = yield* reachByName(name);

            if (found === null) {
              const names = (yield* reach).map((item) => item.connection.name);

              return `This project uses no server named ${name}. It uses: ${names.join(", ") || "none"}.`;
            }

            const connectionId = found.connection.id;

            return yield* mcpEvents.list(connectionId).pipe(
              Effect.map((types) => ({ connectionId, types })),
              Effect.catchTag("McpEventsError", (cause) => Effect.succeed(cause.message)),
            );
          }),

        /** Where servers on the internet reach this deployment, from a request of a person. */
        noteOrigin: (origin: string) =>
          Effect.gen(function* () {
            if (Option.getOrNull(yield* kv.get(Schema.String, "public-origin")) !== origin)
              yield* kv.put(Schema.String, "public-origin", origin);
          }),

        /** A webhook delivery from an MCP server, already routed by subscription id. */
        mcpWebhook: (
          subscriptionId: string,
          headers: { readonly id: string; readonly timestamp: string; readonly signature: string },
          body: string,
        ) => Effect.andThen(automations.list, mcpEvents.webhook(subscriptionId, headers, body)),

        /** This project's layer: for one kind of thread, or (null) what both kinds share. */
        controls: (kind: ThreadSummary["kind"] | null) =>
          Effect.gen(function* () {
            if (kind !== null) return yield* controlsFor(kind);

            const project = yield* settled;

            return patchControls(yield* controls, { effort: project.threadEffort });
          }),

        setControls: ({ effort, ...patch }: ControlsPatch) =>
          Effect.gen(function* () {
            const current = yield* controls;

            yield* EarlyAllow.open(kv, current);

            const next = patchControls(current, patch);

            // Clients made before each had its own effort set one for both.
            if (effort !== undefined)
              yield* saveInfo({
                ...(yield* info),
                orchestratorEffort: effort,
                threadEffort: effort,
              });

            yield* kv.put(Controls, "controls", next);

            return next;
          }),

        /** Tools on Allow in this project since before auto mode checked calls. */
        earlyAllow: () => Effect.flatMap(controls, (current) => EarlyAllow.open(kv, current)),

        closeEarlyAllow: () => EarlyAllow.close(kv),

        // Routed when it is picked: a pick from before stays on the credential it had.
        setThreadModel: (threadId: ThreadId, choice: ModelChoice | null) =>
          Effect.gen(function* () {
            const project = yield* info;

            const use =
              project.kind === "conversation" || project.orchestratorId === threadId
                ? "chat"
                : "code";

            return yield* threads.getByName(threadId).setModel(yield* runsOn(choice, use));
          }),

        repositories: () =>
          info.pipe(Effect.map((project): ReadonlyArray<Repository> => project.repositories)),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }).pipe(
    Effect.provide(Cloudflare.AI.QueryGatewayBinding),
    Effect.provide(Cloudflare.Artifacts.ReadWriteNamespaceBinding),
    Effect.provide(Cloudflare.BrowserBinding),
  ),
) {}
