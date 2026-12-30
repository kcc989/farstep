import type { AskCard, AskChoice } from "@farstep/contract/Ask";
import {
  type Automation,
  type AutomationDraft,
  automationProblem,
  type AutomationRun,
  DEFAULT_MAX_PER_DAY,
  describeTrigger,
  EVENT_KINDS,
  EventName,
  MCP_EVENT,
  type McpSource,
  mcpSourceOf,
  Target,
  TARGET_LABEL,
  Trigger,
} from "@farstep/contract/Automation";
import {
  type Environment,
  NetworkAccess,
  type NetworkSecret,
  parseEnv,
  SIZE_LABEL,
  WorkspaceSize,
} from "@farstep/contract/Environment";
import { AutomationId, type McpConnectionId } from "@farstep/contract/Ids";
import {
  GRANT_TOOL,
  grantHolds,
  grantProblem,
  type GrantRequest,
  type MergeGrant,
  type Merges,
} from "@farstep/contract/Merge";
import { DEFAULT_POLICY, requestAllowed } from "@farstep/contract/Network";
import {
  type McpEventType,
  MergeMethod,
  modelOf,
  type Project,
  threadLimitOf,
} from "@farstep/contract/Project";
import type { ReviewAgent, RunNotes } from "@farstep/contract/ReviewAgent";
import { hostsOf, secretProblem } from "@farstep/contract/Secrets";
import type { ModelChoice } from "@farstep/contract/Credential";
import { MAX_ATTACHMENTS } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  deploysCard,
  extensionCard,
  extensionRemovalCard,
  type HostsRequest,
  hostsCard,
  settingsCard,
} from "./ApprovalCards.ts";
import type { Verdict } from "./Approvals.ts";
import { fail, ok, tool } from "./ChangeTools.ts";
import { type Extension, EXTENSIONS_GUIDE, isSame, type Look, sourceOf } from "./Extensions.ts";
import { missingOf, type Place } from "./PreviewTools.ts";
import * as ProjectRules from "./ProjectRules.ts";
import { localTime, type Wanted } from "./SettingWords.ts";
import type * as ThreadSetup from "./ThreadSetup.ts";

/**
 * The tools of the `project` server that deal with time, the project's settings and the
 * owner: reminders, automations, the environment, and questions.
 */

/** A secret that an agent asks the owner for. */
export const SecretAsked = Schema.Struct({ name: Schema.String, host: Schema.String });

export type SecretAsked = typeof SecretAsked.Type;

export interface Deps {
  readonly now: () => number;
  /** The zone of the person the thread works for; null when it is not known. */
  readonly timeZone: Effect.Effect<string | null, never, RuntimeContext>;
  /** Wake the calling thread later. A string is why not. */
  readonly remind: (
    minutes: number,
    note: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly automations: Effect.Effect<ReadonlyArray<Automation>, never, RuntimeContext>;
  /** Where people send feedback about the product. Null: nowhere now. */
  readonly feedbackAddress: Effect.Effect<string | null, never, RuntimeContext>;
  /** What is installed. */
  readonly extensions: Effect.Effect<
    ReadonlyArray<Pick<Extension, "source" | "commit">>,
    never,
    RuntimeContext
  >;
  /** A string is why it cannot be installed. */
  readonly lookAtExtension: (
    source: string,
    ref: string | null,
  ) => Effect.Effect<Look | string, never, RuntimeContext>;
  readonly installExtension: (
    extension: Extension,
  ) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly removeExtension: (source: string) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Null: no such automation. A string is why not. */
  readonly saveAutomation: (
    id: AutomationId | null,
    draft: AutomationDraft,
  ) => Effect.Effect<Automation | string | null, never, RuntimeContext>;
  readonly setAutomation: (
    id: AutomationId,
    enabled: boolean,
  ) => Effect.Effect<Automation | string | null, never, RuntimeContext>;
  /** A string is why not. */
  readonly deleteAutomation: (
    id: AutomationId,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  readonly automationRuns: (
    id: AutomationId,
  ) => Effect.Effect<ReadonlyArray<AutomationRun>, never, RuntimeContext>;
  /** The events that a connected server can report. A string is why not. */
  readonly mcpEvents: (server: string) => Effect.Effect<
    | string
    | {
        readonly connectionId: McpConnectionId;
        readonly types: ReadonlyArray<McpEventType>;
      },
    never,
    RuntimeContext
  >;
  readonly project: Effect.Effect<
    Pick<
      Project,
      | "name"
      | "instructions"
      | "repositories"
      | "mergeMethod"
      | "threadLimit"
      | "model"
      | "orchestratorModel"
      | "threadEffort"
    >,
    never,
    RuntimeContext
  >;
  /** Whether the project may deploy, and to which account. */
  readonly place: Effect.Effect<Place, never, RuntimeContext>;
  readonly setDeploys: (on: boolean) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly merges: Effect.Effect<Pick<Merges, "rules" | "grant">, never, RuntimeContext>;
  /** Save what a person just asked for in words, or confirmed on a card. */
  readonly saveRule: (next: ProjectRules.NextRule) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly saveMergeMethod: (next: MergeMethod) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Null: no limit. */
  readonly saveThreadLimit: (next: number | null) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly reviewAgents: Effect.Effect<ReadonlyArray<ReviewAgent>, never, RuntimeContext>;
  /** Null: the project has as many as it may have. */
  readonly saveReviewAgent: (
    next: ReviewAgent,
  ) => Effect.Effect<ReadonlyArray<ReviewAgent> | null, never, RuntimeContext>;
  readonly deleteReviewAgent: (agent: ReviewAgent) => Effect.Effect<unknown, never, RuntimeContext>;
  /** The one model that a name means. A string is why there is none. */
  readonly modelNamed: (name: string) => Effect.Effect<ModelChoice | string, never, RuntimeContext>;
  /** The model and effort that words mean for the threads. A string is why there are none. */
  readonly setupNamed: (
    wanted: ThreadSetup.Wanted,
  ) => Effect.Effect<ThreadSetup.Setup | string, never, RuntimeContext>;
  readonly saveDefaults: (
    next: Pick<Project, "model" | "orchestratorModel" | "threadEffort">,
  ) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly runNotes: Effect.Effect<ReadonlyArray<RunNotes>, never, RuntimeContext>;
  readonly saveRunNotes: (
    repository: string,
    text: string,
  ) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Whether the project's memory learns from its threads. */
  readonly learning: Effect.Effect<boolean, never, RuntimeContext>;
  readonly setLearning: (on: boolean) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Null: the project uses no environment of its own. */
  readonly environment: Effect.Effect<Environment | null, never, RuntimeContext>;
  /** The defaults, for a project that has none. `editEnvironment` gives it to the project. */
  readonly newEnvironment: () => Environment;
  /** Change what is stored now. A string is why not, and nothing is saved then. */
  readonly editEnvironment: (
    change: (newest: Environment) => Environment | string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Add hosts to the project's environment. A project with none gets one. */
  readonly allowHosts: (
    hosts: ReadonlyArray<string>,
  ) => Effect.Effect<unknown, never, RuntimeContext>;
  /** Ask the owner, always: the answer holds for exactly this input, once. */
  readonly approve: (
    tool: string,
    input: string,
    about?: AskCard,
  ) => Effect.Effect<Verdict, never, RuntimeContext>;
  /**
   * The words with which the owner asked for this change of a setting, in this chat or in the
   * project chat, or null: then a card asks. Words from before its last change do not count.
   */
  readonly said: (
    tool: string,
    input: string,
    wanted: Wanted,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Save the grant that a person just gave. */
  readonly grantMerges: (
    until: number,
    allPaths: boolean,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly endGrant: Effect.Effect<void, never, RuntimeContext>;
  /** Put a question to the owner. A string is why not. */
  readonly ask: (
    question: string,
    options: ReadonlyArray<AskChoice>,
    secret?: NetworkSecret,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** The calling thread's open questions and approval cards, in the words of the cards. */
  readonly openAsks: Effect.Effect<
    ReadonlyArray<{ readonly id: string; readonly question: string }>,
    never,
    RuntimeContext
  >;
  /** Take one of them back. */
  readonly withdraw: (id: string) => Effect.Effect<void, never, RuntimeContext>;
  /** The agent's emoji on the message of this turn. A string is why not. */
  readonly react: (
    emoji: string,
    on: boolean,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Show files in the chat, of the workspace or of the project. A string is why not. */
  readonly share: (
    paths: ReadonlyArray<string>,
    note: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

const text = { type: "string" };

const texts = { type: "array", items: text };

export const SETTINGS_TOOL = "settings_update";

export const NETWORK_TOOL = "network_request";

/** More hosts than a person reads on one card are not one need. */
const HOSTS_LIMIT = 5;

const REASON_LIMIT = 300;

export const INSTALL_TOOL = "extension_install";

export const UNINSTALL_TOOL = "extension_remove";

export const REACT_TOOL = "react";

export const WITHDRAW_TOOL = "ask_withdraw";

const AUTOMATION_FIELDS = {
  title: text,
  prompt: {
    type: "string",
    description: "The whole task: a run has not seen this chat. It also gets the event's details.",
  },
  event: {
    type: "string",
    enum: EventName.literals,
    description: `What starts it, only in a project. The facts to filter on: ${EVENT_KINDS.map((kind) => `${kind.name} (${kind.facts.join(", ")})`).join("; ")}. The fact outcome is done, blocked, failed or "no report" for a thread, and clear or findings for a review. trigger is push, merge or manual. from is team or outside: work from outside the team starts nothing unless you filter on from. mcp.event is an event of a connected MCP server: give server, and serverEvent with its arguments. Without serverEvent you get the list of the server's events.`,
  },
  server: { type: "string", description: "Only with mcp.event: the name of the connected server." },
  serverEvent: { type: "string", description: "Only with mcp.event: the name of its event." },
  arguments: {
    type: "object",
    description: "Only with mcp.event: what the event's schema takes, such as a filter.",
  },
  where: {
    type: "object",
    additionalProperties: text,
    description:
      'Only with event: a fact and the text it must be like, such as {"branch": "main", "title": "*crash*"}. * is any text.',
  },
  cron: {
    type: "string",
    description: "In place of event: five fields, minute first. At most once an hour.",
  },
  timeZone: {
    type: "string",
    description:
      "With cron: an IANA name, such as America/New_York. Omit it for the owner's own time zone.",
  },
  target: {
    type: "string",
    enum: Target.literals,
    description:
      "Who gets the prompt: thread (a new thread, the default), chat (the project chat), or same (the thread that the event is about).",
  },
  maxPerDay: { type: "number", description: "Runs that events may start in 24 hours. Default 20." },
  feedback: {
    type: "boolean",
    description:
      "Only with an event: true takes each event as feedback about the product, such as a new message in a support tool. It is sorted into issues, and no agent gets the prompt.",
  },
};

export const SHARE_TOOL = "share_files";

/** Tools for every chat, also one that belongs to no project. */
export const CHAT_TOOLS = [
  tool(
    "wake_me",
    "Wake this thread later with a note to yourself. Use it to look at something again; for CI use ci_wait. End your turn after it: never sleep. The number of times a thread may wake itself before the owner writes again is limited.",
    {
      minutes: { type: "number", description: "From now: 5 to 43200 (30 days)." },
      note: { type: "string", description: "What to do then. Self-contained." },
    },
    ["minutes", "note"],
    false,
  ),
  tool(
    "automation_list",
    "List the automations: work that starts by itself at a time or on an event, with ids, whether each is on, and its last run.",
    {},
    [],
    true,
  ),
  tool(
    "automation_create",
    "Create an automation, when the owner asked for work that repeats or that follows an event, or agreed to your proposal. Give event or cron. Do not create one for what Farstep does already: it sends failed checks of a change to its thread, and the project has review agents. An automation that causes its own event is stopped.",
    AUTOMATION_FIELDS,
    ["title", "prompt"],
    false,
  ),
  tool(
    "automation_update",
    "Turn an automation on or off, delete it, or change it. With change, give only what changes.",
    {
      id: text,
      action: { type: "string", enum: ["on", "off", "delete", "change"] },
      ...AUTOMATION_FIELDS,
    },
    ["id", "action"],
    false,
  ),
  tool(
    "automation_runs",
    "The last runs of an automation: what started each one, its thread, and why one was skipped or failed.",
    { id: text },
    ["id"],
    true,
  ),
  tool(
    "ask_owner",
    "Ask the owner one question on a card, with choices to press. They can also write another answer. Use it for a decision that only the owner can make. End your turn after it, and do not write the question or the choices again in your message: the answer arrives as your next message.",
    {
      question: text,
      options: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label: { type: "string", description: "1 to 6 words, starting with a verb." },
            says: {
              type: "string",
              description:
                "One sentence: what happens if they pick it. Only when the label does not say it.",
            },
            recommended: { type: "boolean", description: "True for the one that you would pick." },
          },
          required: ["label"],
        },
        description: "2 to 6 choices, your recommendation first. Omit for a free answer.",
      },
    },
    ["question"],
    true,
  ),
  tool(
    WITHDRAW_TOOL,
    "Take back an open question or approval card of this chat that needs no answer any more: the owner answered it elsewhere, or the work no longer needs it. It then leaves their inbox too. Never use it to get around an answer that you still need.",
    {
      question: {
        type: "string",
        description: "Words from the question. Omit it when only one is open.",
      },
    },
    [],
    // It only takes back what this chat asked.
    true,
  ),
  tool(
    REACT_TOOL,
    "Put one emoji on the message you are answering, or take yours off with remove. See the Reactions section of your instructions.",
    {
      emoji: { type: "string", description: "One emoji character, such as 👍." },
      remove: { type: "boolean" },
    },
    ["emoji"],
    // It asks no one for approval.
    true,
  ),
  tool(
    SHARE_TOOL,
    "Show files to the owner in this chat: images as pictures, other files as downloads. Use it for screenshots of what you built or found, and for files that the owner asked for. The owner cannot open paths in your workspace, so never only name one.",
    {
      paths: {
        type: "array",
        items: { type: "string" },
        description: `1 to ${MAX_ATTACHMENTS} files: paths in your workspace, such as /tmp/page.png, or paths of project files.`,
      },
      note: { type: "string", description: "One line on what they show. Optional." },
    },
    ["paths"],
    // Only the people of this chat see it, so it asks no one.
    true,
  ),
  tool(
    NETWORK_TOOL,
    'Open the network access for hosts that were refused. The owner\'s clear words, such as "open whatever hosts you need", are enough, and only without them do they get a card. Do not ask in words first. Call it at once when the owner sent a link there or named the site: they want it read. Else call it only when the work cannot be finished without them: first look for another way that is allowed, such as ci_log or deploy_read for a log. Give all the hosts you need in one call.',
    {
      hosts: {
        type: "array",
        items: text,
        description: `1 to ${HOSTS_LIMIT} full host names, such as api.stripe.com.`,
      },
      reason: {
        type: "string",
        description: `For the owner, who may not know these names: whose hosts they are, what you want from them, and what does not work without them. One or two plain sentences, at most ${REASON_LIMIT} characters.`,
      },
    },
    ["hosts", "reason"],
    false,
  ),
];

export const PROJECT_TOOLS = [
  tool(
    "settings_read",
    "Read the project's settings: instructions, repositories, when and how changes merge, the review agents, the installed extensions, how to run the app, whether its memory learns from threads, the default models and reasoning level, whether it deploys to the connected Cloudflare account, the address where people send feedback on the product, and its environment (workspace size, setup script, network, allowed hosts, names of variables and secrets). Values are never shown.",
    {},
    [],
    true,
  ),
  tool(
    GRANT_TOOL,
    'A time in which finished changes merge without a question, such as "you are free to merge for the next 6 hours". Call it at once when the owner says so in this chat: their words are enough, and only when these are not clear do they get a card. Do not ask first. It ends by itself; when the owner wants it to stop earlier, call it with end. For a rule with no end use settings_update with merge.',
    {
      end: { type: "boolean", description: "true: the permission that holds now ends." },
      until: {
        type: "string",
        description:
          "The end, as an ISO time with its offset, such as 2027-01-15T21:00:00-05:00. At most 24 hours from now, and not later than the owner said. Needed without end.",
      },
      allPaths: {
        type: "boolean",
        description:
          'Also changes to the paths that always ask, such as migrations. true when the owner puts no limit on which changes merge ("whatever changes you want", "merge anything", "any PRs", also with "when they are verified", which always holds) or names these files. false when they leave something out, or only say that you may merge for a time.',
      },
    },
    [],
    false,
  ),
  tool(
    SETTINGS_TOOL,
    "Change the project's settings, when the owner asks for it or agreed: when finished changes merge (merge), how they go in (mergeMethod), how many threads work at the same time (threadLimit), a review agent (reviewAgent), how to run the app (runNotes), learning from threads (learnFromThreads), the default model and reasoning level (defaults), deploys to the connected Cloudflare account (deploys), or the environment (the other fields). Most have no form in the settings, so the owner asks you for them. Their clear words in the chat are enough, and only when these are not clear do they get a card. Do not ask in words first. Give only what changes, and each of merge, mergeMethod, threadLimit, reviewAgent, runNotes, learnFromThreads, defaults and deploys in a call of its own. Never put a key or password in a variable: use secret_request. For the project's instructions use customize.",
    {
      setupScript: { type: "string", description: "Replaces the whole setup script." },
      network: { type: "string", enum: ["none", "limited", "full"] },
      packageManagers: { type: "boolean", description: "Allow the package registries." },
      addHosts: { type: "array", items: text, description: "Hosts to allow." },
      removeHosts: { type: "array", items: text },
      webPages: {
        type: "boolean",
        description: "Let the web fetch tool read pages of other hosts that were named to it.",
      },
      setVariables: { type: "object", additionalProperties: text },
      removeVariables: { type: "array", items: text },
      workspaceSize: {
        type: "string",
        enum: WorkspaceSize.literals,
        description: `${WorkspaceSize.literals.map((size) => `${size}: ${SIZE_LABEL[size]}`).join("; ")}. A larger one costs more.`,
      },
      deploys: {
        type: "boolean",
        description:
          "Whether the project deploys to the Cloudflare account of this Farstep: previews of changes, and production after a merge.",
      },
      ...ProjectRules.FIELDS,
      reason: {
        type: "string",
        description: `For the owner, who has not seen your work and may not write code: what gets better for them, and what the change does. One or two plain sentences of at most ${REASON_LIMIT} characters, with no names of tools, packages or files. Such as "New threads start work about 3 minutes sooner, because the tools that this project needs are installed first."`,
      },
    },
    ["reason"],
    false,
  ),
  tool(
    INSTALL_TOOL,
    "Install an extension in the project, or take a newer version of one: a repository on GitHub, or a folder of one, with agents, code on events and screens, which then work for all repositories of the project. Call it when the owner asked for it or agreed to it: their clear words are enough, and only when these are not clear do they get a card with what it brings. Do not ask in words first. Say in your answer what it brings.",
    {
      source: {
        type: "string",
        description: "owner/name on GitHub, or its address. For a folder of it: owner/name/folder.",
      },
      ref: {
        type: "string",
        description:
          "A branch, tag or commit. Without it, the newest commit of the default branch.",
      },
      reason: {
        type: "string",
        description: `For the owner: what gets better with it. One or two plain sentences, at most ${REASON_LIMIT} characters.`,
      },
    },
    ["source", "reason"],
    false,
  ),
  tool(
    UNINSTALL_TOOL,
    "Remove an installed extension with its agents, its code and its screens, when the owner asks for it or agreed. Their clear words in the chat are enough, and only when these are not clear do they get a card.",
    {
      source: { type: "string", description: "owner/name, as settings_read shows it." },
      reason: text,
    },
    ["source", "reason"],
    false,
  ),
  tool(
    "secret_request",
    "Ask the owner for a key. They get a prompt to paste it, and it goes into the environment. You never see its value: Farstep puts it on requests to its host. Never ask for a key in words.",
    {
      name: { type: "string", description: "Such as STRIPE_API_KEY." },
      host: { type: "string", description: "The host that needs it, such as api.stripe.com." },
      otherHosts: {
        ...texts,
        description: "Only when the same key goes to more hosts, such as *.example.com.",
      },
      header: {
        type: "string",
        description: "The header that the API's docs name. Without it: Authorization.",
      },
      template: {
        type: "string",
        description:
          'The value of the header, with {secret} for the key: "Bearer {secret}", which is the default for Authorization, or "{secret}" for the key alone. For HTTP basic: "Basic {basic:<user name>}".',
      },
      paths: {
        ...texts,
        description: "Only when the key must stay under some paths of the host, such as /api/v1/.",
      },
      reason: {
        type: "string",
        description:
          "For the owner: what it is for, and where they get the key. One or two short sentences.",
      },
    },
    ["name", "host", "reason"],
    true,
  ),
];

const Option = Schema.Struct({
  label: Schema.String,
  says: Schema.optional(Schema.String),
  recommended: Schema.optional(Schema.Boolean),
});

export const Args = Schema.Struct({
  minutes: Schema.optional(Schema.Finite),
  note: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  cron: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  action: Schema.optional(Schema.Literals(["on", "off", "delete", "change"])),
  event: Schema.optional(Schema.String),
  where: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  server: Schema.optional(Schema.String),
  serverEvent: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.JsonObject),
  target: Schema.optional(Target),
  maxPerDay: Schema.optional(Schema.Finite),
  feedback: Schema.optional(Schema.Boolean),
  question: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(Schema.Union([Schema.String, Option]))),
  paths: Schema.optional(Schema.Array(Schema.String)),
  setupScript: Schema.optional(Schema.String),
  network: Schema.optional(NetworkAccess),
  packageManagers: Schema.optional(Schema.Boolean),
  addHosts: Schema.optional(Schema.Array(Schema.String)),
  removeHosts: Schema.optional(Schema.Array(Schema.String)),
  webPages: Schema.optional(Schema.Boolean),
  setVariables: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  removeVariables: Schema.optional(Schema.Array(Schema.String)),
  workspaceSize: Schema.optional(WorkspaceSize),
  deploys: Schema.optional(Schema.Boolean),
  merge: Schema.optional(ProjectRules.MergeArgs),
  mergeMethod: Schema.optional(MergeMethod),
  threadLimit: Schema.optional(Schema.Finite),
  reviewAgent: Schema.optional(ProjectRules.ReviewerArgs),
  runNotes: Schema.optional(ProjectRules.NotesArgs),
  learnFromThreads: Schema.optional(Schema.Boolean),
  defaults: Schema.optional(ProjectRules.DefaultsArgs),
  name: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  ref: Schema.optional(Schema.String),
  host: Schema.optional(Schema.String),
  otherHosts: Schema.optional(Schema.Array(Schema.String)),
  header: Schema.optional(Schema.String),
  template: Schema.optional(Schema.String),
  hosts: Schema.optional(Schema.Array(Schema.String)),
  reason: Schema.optional(Schema.String),
  emoji: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
  until: Schema.optional(Schema.String),
  end: Schema.optional(Schema.Boolean),
  allPaths: Schema.optional(Schema.Boolean),
});

type Args = typeof Args.Type;

/** Automations by agents that a project may hold before its agents may not add more. */
const AGENT_AUTOMATIONS = 10;

const HOUR_MS = 3_600_000;

/** One event of a server for an agent that must choose. */
const eventLine = ({ name, description, inputSchema }: McpEventType) =>
  `- ${name}: ${description.slice(0, 300)} Arguments: ${inputSchema.slice(0, 1500)}`;

/** The event of a connected server that the arguments name. A string is why not. */
const mcpTriggerOf = (deps: Deps, args: Args, now: McpSource | null) =>
  Effect.gen(function* () {
    const server = args.server?.trim() ?? now?.server ?? "";

    if (server === "") return "Give server, the name of a connected MCP server.";

    const found = yield* deps.mcpEvents(server);

    if (Schema.is(Schema.String)(found)) return found;

    if (found.types.length === 0) return `${server} reports no events that Farstep can listen to.`;

    const event = args.serverEvent?.trim() ?? (args.server === undefined ? now?.event : undefined);

    if (!found.types.some((type) => type.name === event))
      return `Give serverEvent, one of the events of ${server}:\n${found.types.map(eventLine).join("\n")}`;

    // The arguments of another event are other ones.
    const kept = now !== null && now.event === event && now.server === server ? now : null;

    return Trigger.cases.Event.make({
      event: MCP_EVENT,
      where: [],
      mcp: {
        connectionId: found.connectionId,
        server,
        event: event ?? "",
        argumentsJson:
          args.arguments === undefined
            ? (kept?.argumentsJson ?? "{}")
            : JSON.stringify(args.arguments),
      },
    });
  });

/** What starts the automation, from the arguments, else as it is now. A string is why not. */
const triggerOf = (deps: Deps, args: Args, now: Trigger | null, zone: string) =>
  Effect.gen(function* () {
    if (args.event !== undefined && args.cron !== undefined) return "Give event or cron, not both.";

    const mcp = now === null ? null : mcpSourceOf(now);
    const named = args.server ?? args.serverEvent ?? args.arguments;

    if (
      args.event === MCP_EVENT ||
      (args.event === undefined && mcp !== null && named !== undefined)
    )
      return yield* mcpTriggerOf(deps, args, mcp);

    const where = Object.entries(args.where ?? {}).map(([fact, like]) => ({ fact, like }));

    if (args.event !== undefined) return Trigger.cases.Event.make({ event: args.event, where });

    if (args.cron !== undefined)
      return Trigger.cases.Schedule.make({
        cron: args.cron.trim().replace(/\s+/g, " "),
        timeZone: (args.timeZone ?? "").trim() || zone,
      });

    if (now === null) return "Give an event or a cron schedule.";

    return Trigger.match(now, {
      Schedule: (schedule): Trigger => ({
        ...schedule,
        timeZone: args.timeZone?.trim() ?? schedule.timeZone,
      }),
      Event: (event): Trigger => (args.where === undefined ? event : { ...event, where }),
    });
  });

/** The automation that the arguments ask for. A string is why it is not possible. */
const draftOf = (deps: Deps, args: Args, now: Automation | null, zone: string) =>
  Effect.gen(function* () {
    const on = yield* triggerOf(deps, args, now?.on ?? null, zone);

    if (Schema.is(Schema.String)(on)) return on;

    const draft: AutomationDraft = {
      title: (args.title ?? now?.title ?? "").trim().slice(0, 200),
      prompt: (args.prompt ?? now?.prompt ?? "").trim(),
      on,
      target: args.target ?? now?.target ?? "thread",
      maxPerDay: args.maxPerDay ?? now?.maxPerDay ?? DEFAULT_MAX_PER_DAY,
      ...((args.feedback ?? now?.feedback) === true ? { feedback: true } : undefined),
    };

    return automationProblem(draft, deps.now(), HOUR_MS) ?? draft;
  });

const automationLine = (automation: Automation) =>
  `"${automation.title}": ${describeTrigger(automation.on)}. ${automation.feedback === true ? "Take it as feedback" : TARGET_LABEL[automation.target]}. ${automation.enabled ? "On" : "Off"}${automation.file === undefined ? "" : `, the code in ${automation.file}${automation.repository === undefined ? "" : ` of ${automation.repository}`}`}`;

const createAutomation = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const draft = yield* draftOf(deps, args, null, (yield* deps.timeZone) ?? "UTC");

    if (Schema.is(Schema.String)(draft)) return fail(draft);

    const made = (yield* deps.automations).filter((automation) => automation.by === "agent");

    if (made.length >= AGENT_AUTOMATIONS)
      return fail(
        `Agents made ${AGENT_AUTOMATIONS} automations here, which is their limit. Delete one, or ask the owner.`,
      );

    const saved = yield* deps.saveAutomation(null, draft);

    if (saved === null) return fail("It was not saved.");

    if (Schema.is(Schema.String)(saved)) return fail(saved);

    return ok(
      `Created ${automationLine(saved)} (id ${saved.id}).${
        saved.enabled
          ? ""
          : " It is off, because an automation started your work. Tell the owner to turn it on in Project settings > General."
      }`,
    );
  });

const updateAutomation = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const found = (yield* deps.automations).find((item) => item.id === args.id);

    if (found === undefined) return fail(`No automation has the id ${args.id ?? ""}.`);

    if (args.action === "delete") {
      const problem = yield* deps.deleteAutomation(found.id);

      return problem === null ? ok(`Deleted "${found.title}".`) : fail(problem);
    }

    if (args.action === "on" || args.action === "off") {
      const answer = yield* deps.setAutomation(found.id, args.action === "on");

      return Schema.is(Schema.String)(answer)
        ? fail(answer)
        : ok(`"${found.title}" is ${args.action}.`);
    }

    const draft = yield* draftOf(deps, args, found, (yield* deps.timeZone) ?? "UTC");

    if (Schema.is(Schema.String)(draft)) return fail(draft);

    const saved = yield* deps.saveAutomation(found.id, draft);

    if (saved === null) return fail("It was deleted meanwhile.");

    return Schema.is(Schema.String)(saved) ? fail(saved) : ok(`Saved ${automationLine(saved)}.`);
  });

const listAutomations = (automations: ReadonlyArray<Automation>) =>
  automations.length === 0
    ? "No automations."
    : automations
        .map(
          (item) =>
            `- ${item.id} ${automationLine(item)}. ${item.lastRunAt === null ? "Never ran" : `Last run ${new Date(item.lastRunAt).toISOString()}`}${item.lastError === null ? "" : ` (${item.lastError})`}${item.problem === undefined ? "" : `. ${item.problem}`}`,
        )
        .join("\n");

const listRuns = (runs: ReadonlyArray<AutomationRun>) =>
  runs.length === 0
    ? "It has not run."
    : runs
        .map(
          (run) =>
            `- ${new Date(run.at).toISOString()} ${run.outcome}: ${run.cause}${run.threadId === null ? "" : ` (thread ${run.threadId})`}${run.reason === null ? "" : `. ${run.reason}`}`,
        )
        .join("\n");

/** For agents, who put the form in the product. */
const feedbackGuide = (address: string) =>
  `Feedback: people who use the product send it to ${address}. A browser that opens it gets a page with a form. A form of the product can send JSON there with POST, from any origin: {"text": "…", "from": "name or email, optional", "url": "the page, optional"}. 202 means that it is taken. The address is public. Farstep sorts feedback into issues, together with the issues that people outside the team open on GitHub, and you then ask the owner whether to start. The automation "preset-feedback" does it: its prompt is what the owner wants of the sorting, "off" ends it, and its target "thread" starts small fixes with no question, only when the owner asked for that.`;

const readSettings = (deps: Deps) =>
  Effect.gen(function* () {
    const project = yield* deps.project;
    const environment = yield* deps.environment;
    const place = yield* deps.place;
    const { grant, rules } = yield* deps.merges;

    const about = [
      `Project: ${project.name}`,
      `Instructions:\n${project.instructions || "(none)"}`,
      `Repositories: ${project.repositories.map((repo) => repo.slug).join(", ") || "(none)"}`,
      ...ProjectRules.describe({
        rules,
        mergeMethod: project.mergeMethod ?? "auto",
        threadLimit: threadLimitOf(project),
        reviewAgents: yield* deps.reviewAgents,
        runNotes: yield* deps.runNotes,
        learning: yield* deps.learning,
        defaults: ProjectRules.defaultsOf(project),
      }),
      ...(grantHolds(grant, Date.now()) ? [ProjectRules.grantText(grant)] : []),
      `Deploys: ${missingOf(place) ?? `on, to the Cloudflare account "${place.account}"`}`,
    ];

    const installed = yield* deps.extensions;

    about.push(
      [
        EXTENSIONS_GUIDE,
        ...installed.map(({ commit, source }) => `- ${source} at ${commit}`),
        ...(installed.length === 0 ? ["None is installed."] : []),
      ].join("\n"),
    );

    const feedback = yield* deps.feedbackAddress;

    if (feedback !== null) about.push(feedbackGuide(feedback));

    if (environment === null)
      return ok([...about, "Environment: none is set, so the defaults apply."].join("\n\n"));

    const names = parseEnv(environment.envVars).vars.map((item) => item.name);

    return ok(
      [
        ...about,
        `Environment: ${environment.name}`,
        `Workspace size: ${environment.size} (${SIZE_LABEL[environment.size]})`,
        `Network: ${environment.network}${environment.network === "limited" ? `, package registries ${environment.packageManagers ? "allowed" : "blocked"}, allowed hosts: ${environment.allowedHosts.join(", ") || "(none)"}, web pages of other hosts ${environment.webPages ? "can be read" : "are blocked"}` : ""}`,
        `Variables (names only): ${names.join(", ") || "(none)"}`,
        `Secrets (names and hosts only): ${environment.secrets.map((secret) => `${secret.name} for ${hostsOf(secret).join(" and ")}`).join(", ") || "(none)"}`,
        `Setup script:\n${environment.setupScript || "(none)"}`,
      ].join("\n\n"),
    );
  });

const HOST = /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

/**
 * A value as .env text that `parseEnv` reads back as it was, or null. A quoted value ends at
 * the first quote of its kind, so one with both kinds cannot be written.
 */
const envLine = (name: string, value: string) => {
  if (!value.includes("'") && !value.includes("\r")) return `${name}='${value}'`;

  if (value.includes('"')) return null;

  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll("$", "\\$")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r");

  return `${name}="${escaped}"`;
};

/** The environment with a call's changes, or why the call is not possible. */
export const changed = (environment: Environment, args: Args): Environment | string => {
  const known = parseEnv(environment.envVars).vars;
  const gone = new Set(args.removeVariables ?? []);
  const unknown = [...gone].find((name) => !known.some((item) => item.name === name));

  if (unknown !== undefined)
    return `There is no variable ${unknown}. There are: ${known.map(({ name }) => name).join(", ") || "none"}.`;

  const added = args.addHosts ?? [];
  const wrong = added.find((host) => !HOST.test(host));

  if (wrong !== undefined) return `${wrong} is not a host name.`;

  const variables = Object.entries(args.setVariables ?? {});

  // Without one of them the text is written anew, so its comments go too.
  const kept =
    gone.size === 0
      ? [environment.envVars.trimEnd()]
      : known.flatMap(({ name, value }) => (gone.has(name) ? [] : [envLine(name, value)]));

  const lines = [
    ...kept.filter((line) => line !== ""),
    ...variables.map(([name, value]) => envLine(name, value)),
  ];

  if (lines.includes(null)) return "A variable's value cannot hold both kinds of quotes.";

  const envVars = lines.join("\n");

  const problem = parseEnv(envVars).errors[0];

  if (variables.length > 0 && problem !== undefined) return `The variables: ${problem}`;

  const removed = new Set(args.removeHosts ?? []);

  return {
    ...environment,
    size: args.workspaceSize ?? environment.size,
    setupScript: args.setupScript ?? environment.setupScript,
    network: args.network ?? environment.network,
    packageManagers: args.packageManagers ?? environment.packageManagers,
    allowedHosts: [...new Set([...environment.allowedHosts, ...added])].filter(
      (host) => !removed.has(host),
    ),
    webPages: args.webPages ?? environment.webPages,
    envVars: variables.length === 0 && gone.size === 0 ? environment.envVars : envVars,
  };
};

/** Why the agent asks, on one line; null when it says nothing or too much for a card. */
const reasonOf = (args: Args) => {
  const reason = (args.reason ?? "").replace(/\s+/g, " ").trim();

  return reason === "" || reason.length > REASON_LIMIT ? null : reason;
};

const REASON_WANTED = `Give a reason of at most ${REASON_LIMIT} characters.`;

/* What the owner's words must ask for or allow, when there is no card (also scripts/merge-eval.ts). */

export const deploysWanted = (
  place: { readonly on: boolean; readonly account: string | null },
  on: boolean,
): Wanted => ({
  what: "Whether the project deploys to the connected Cloudflare account: a preview of each change, and production after a merge. It can cost money",
  before: { deploys: place.on },
  after: { deploys: on, account: place.account },
});

export const environmentWanted = (
  environment: Environment,
  change: { readonly [name: string]: Schema.Json | undefined },
): Wanted => ({
  what: "The environment that the project's threads work in. A larger workspace costs more, and network access lets commands send data to these hosts",
  before: {
    workspaceSize: environment.size,
    network: environment.network,
    packageManagers: environment.packageManagers,
    webPages: environment.webPages,
    allowedHosts: environment.allowedHosts,
    setupScript: environment.setupScript,
    variables: parseEnv(environment.envVars).vars.map(({ name }) => name),
  },
  // Only what changes: all else stays as it is before.
  after: Object.fromEntries(
    Object.entries(change).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
  ),
});

export const hostsWanted = (blocked: ReadonlyArray<string>): Wanted => ({
  what: "Network access to these hosts, for all threads of the project: commands can read from them and send data to them",
  before: { allowed: false, hosts: blocked },
  after: { allowed: true, hosts: blocked },
});

export const installWanted = ({
  before,
  extension,
  ...look
}: {
  readonly before: string | null;
  readonly extension: Pick<Extension, "source">;
  readonly agents: ReadonlyArray<{ readonly name: string }>;
  readonly actions: ReadonlyArray<{ readonly name: string }>;
  readonly screens: ReadonlyArray<{ readonly name: string }>;
}): Wanted => ({
  what: "An extension from GitHub, as it is now: its agents, code and screens then work in the project",
  before: { extension: extension.source, installed: before !== null },
  after: {
    extension: extension.source,
    installed: true,
    agents: look.agents.map(({ name }) => name),
    actions: look.actions.map(({ name }) => name),
    screens: look.screens.map(({ name }) => name),
  },
});

const setDeploys = (deps: Deps, on: boolean, reason: string) =>
  Effect.gen(function* () {
    const place = yield* deps.place;

    if (place.on === on) return ok(`Deploys are ${on ? "on" : "off"} already.`);

    if (on && place.account === null) return fail(missingOf(place) ?? "");

    // The account is a part of what the yes is for.
    const verdict = yield* agreed(
      deps,
      SETTINGS_TOOL,
      JSON.stringify({ deploys: on, account: place.account }),
      deploysWanted(place, on),
      deploysCard(on, place.account, reason),
    );

    if (!verdict.ok) return fail(verdict.message);

    yield* deps.setDeploys(on);

    return ok(
      on
        ? "Deploys are on. New pushes to a change deploy its preview, and each merge deploys to production. For a change that is open already, use ci_start."
        : "Deploys are off. The previews of open changes go away.",
    );
  });

const ALLOW: Verdict = { ok: true };

/** The owner's own words are enough. Else a card asks. */
const agreed = (deps: Deps, name: string, input: string, wanted: Wanted, card?: AskCard) =>
  Effect.flatMap(deps.said(name, input, wanted), (words) =>
    words === null ? deps.approve(name, input, card) : Effect.succeed(ALLOW),
  );

/** Save what the owner agreed to. `save` gives what to tell the agent. */
const confirmed = <A>(
  deps: Deps,
  asked: ProjectRules.Asked<A> | string,
  save: (next: A) => Effect.Effect<ReturnType<typeof ok>, never, RuntimeContext>,
) =>
  Effect.gen(function* () {
    if (Schema.is(Schema.String)(asked)) return fail(asked);

    const verdict = yield* agreed(deps, SETTINGS_TOOL, asked.input, asked.wanted, asked.card);

    return verdict.ok ? yield* save(asked.next) : fail(verdict.message);
  });

const setRule = (deps: Deps, args: ProjectRules.MergeArgs, reason: string) =>
  Effect.gen(function* () {
    const { grant, rules } = yield* deps.merges;
    const slugs = (yield* deps.project).repositories.map((repo) => repo.slug);

    return yield* confirmed(deps, ProjectRules.askRule(rules, slugs, args, reason), (next) =>
      Effect.forEach([next, ...(next.alsoAsk ?? [])], deps.saveRule, { discard: true }).pipe(
        Effect.as(
          ok(
            [
              "Saved. It holds from now on.",
              ...ProjectRules.ownRulesLeft(rules, next),
              ...(grant === null ? [] : [ProjectRules.grantText(grant)]),
            ].join("\n"),
          ),
        ),
      ),
    );
  });

const setMethod = (deps: Deps, method: MergeMethod, reason: string) =>
  Effect.gen(function* () {
    const before = (yield* deps.project).mergeMethod ?? "auto";

    return yield* confirmed(deps, ProjectRules.askMethod(before, method, reason), (next) =>
      deps.saveMergeMethod(next).pipe(Effect.as(ok("Saved."))),
    );
  });

/** `wanted` is 0 for no limit: a missing field and null look the same to some models. */
const setThreadLimit = (deps: Deps, wanted: number, reason: string) =>
  Effect.gen(function* () {
    const before = threadLimitOf(yield* deps.project);
    const next = wanted === 0 ? null : wanted;

    return yield* confirmed(deps, ProjectRules.askThreadLimit(before, next, reason), (limit) =>
      deps
        .saveThreadLimit(limit)
        .pipe(Effect.as(ok("Saved. Threads that work now go on, also when they are more."))),
    );
  });

const newReviewerId = () => `agent-${crypto.randomUUID().slice(0, 8)}`;

/** What a reviewer runs on, by the name that the owner used. A string is why not. */
const reviewerModel = (deps: Deps, name: string) =>
  Effect.gen(function* () {
    const wanted = name.trim().toLowerCase();

    if (wanted === ProjectRules.REVIEWER_MODELS.project) return { model: null, otherVendor: false };

    if (wanted === ProjectRules.REVIEWER_MODELS.otherVendor)
      return { model: null, otherVendor: true };

    const model = yield* deps.modelNamed(name);

    return Schema.is(Schema.String)(model) ? model : { model, otherVendor: false };
  });

const setReviewer = (deps: Deps, args: ProjectRules.ReviewerArgs, reason: string) =>
  Effect.gen(function* () {
    const agents = yield* deps.reviewAgents;

    if (args.remove === true)
      return yield* confirmed(deps, ProjectRules.askRemoval(agents, args.name, reason), (gone) =>
        deps.deleteReviewAgent(gone).pipe(Effect.as(ok(`Deleted ${gone.name}.`))),
      );

    const model = args.model === undefined ? undefined : yield* reviewerModel(deps, args.model);

    if (Schema.is(Schema.String)(model)) return fail(model);

    const asked = ProjectRules.askReviewer(agents, args, reason, newReviewerId, model);

    return yield* confirmed(deps, asked, (next) =>
      deps
        .saveReviewAgent(next)
        .pipe(
          Effect.map((saved) =>
            saved === null
              ? fail("The project has as many review agents as it may have. Change one of them.")
              : ok("Saved. It holds from the next commit of a change."),
          ),
        ),
    );
  });

const setNotes = (deps: Deps, args: ProjectRules.NotesArgs, reason: string) =>
  Effect.gen(function* () {
    const asked = ProjectRules.askNotes(yield* deps.runNotes, args, reason);

    return yield* confirmed(deps, asked, ({ repository, text: notes }) =>
      deps
        .saveRunNotes(repository, notes)
        .pipe(Effect.as(ok("Saved. It holds from the next check."))),
    );
  });

const setLearning = (deps: Deps, on: boolean, reason: string) =>
  Effect.gen(function* () {
    return yield* confirmed(
      deps,
      ProjectRules.askLearning(yield* deps.learning, on, reason),
      (next) => deps.setLearning(next).pipe(Effect.as(ok("Saved."))),
    );
  });

/** The model and effort that the project's agents run on from now on. */
const setDefaults = (deps: Deps, args: ProjectRules.DefaultsArgs, reason: string) =>
  Effect.gen(function* () {
    const project = yield* deps.project;

    const threads = yield* deps.setupNamed({
      model: args.threadModel,
      effort: args.threadEffort,
    });

    if (Schema.is(Schema.String)(threads)) return fail(threads);

    const chat = args.chatModel === undefined ? null : yield* deps.modelNamed(args.chatModel);

    if (Schema.is(Schema.String)(chat)) return fail(chat);

    const asked = ProjectRules.askDefaults(
      ProjectRules.defaultsOf(project),
      {
        ...(threads.model === null ? undefined : { threadModel: threads.model.model }),
        ...(threads.effort === null ? undefined : { threadEffort: threads.effort }),
        ...(chat === null ? undefined : { chatModel: chat.model }),
      },
      reason,
    );

    return yield* confirmed(deps, asked, () =>
      deps
        .saveDefaults({
          model: threads.model ?? project.model,
          // The chat follows the threads until it has its own, so it gets the one that it has now.
          orchestratorModel: chat ?? modelOf(project, "orchestrator"),
          threadEffort: threads.effort ?? project.threadEffort,
        })
        .pipe(
          Effect.as(
            ok(
              "Saved. It holds from the next message. A thread with a choice of its own keeps it.",
            ),
          ),
        ),
    );
  });

const updateSettings = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const change = {
      setupScript: args.setupScript,
      network: args.network,
      packageManagers: args.packageManagers,
      addHosts: args.addHosts,
      removeHosts: args.removeHosts,
      webPages: args.webPages,
      setVariables: args.setVariables,
      removeVariables: args.removeVariables,
      workspaceSize: args.workspaceSize,
    };

    const none = Object.values(change).every((value) => value === undefined);

    const alone = [
      args.deploys,
      args.merge,
      args.mergeMethod,
      args.threadLimit,
      args.reviewAgent,
      args.runNotes,
      args.learnFromThreads,
      args.defaults,
    ].filter((value) => value !== undefined).length;

    if (none && alone === 0) return fail("Give at least one change.");

    if (alone > 1 || (!none && alone > 0))
      return fail(
        "Change merge, mergeMethod, threadLimit, reviewAgent, runNotes, learnFromThreads, defaults and deploys each in a call of its own.",
      );

    const reason = reasonOf(args);

    if (reason === null) return fail(REASON_WANTED);

    if (args.deploys !== undefined) return yield* setDeploys(deps, args.deploys, reason);

    if (args.merge !== undefined) return yield* setRule(deps, args.merge, reason);

    if (args.mergeMethod !== undefined) return yield* setMethod(deps, args.mergeMethod, reason);

    if (args.threadLimit !== undefined)
      return yield* setThreadLimit(deps, args.threadLimit, reason);

    if (args.reviewAgent !== undefined) return yield* setReviewer(deps, args.reviewAgent, reason);

    if (args.runNotes !== undefined) return yield* setNotes(deps, args.runNotes, reason);

    if (args.learnFromThreads !== undefined)
      return yield* setLearning(deps, args.learnFromThreads, reason);

    if (args.defaults !== undefined) return yield* setDefaults(deps, args.defaults, reason);

    const environment = (yield* deps.environment) ?? deps.newEnvironment();
    const next = changed(environment, args);

    if (Schema.is(Schema.String)(next)) return fail(next);

    // An environment can serve several projects: the owner sees which one changes. The reason is
    // not a part of what the yes is for: agents word it anew when they call again.
    const verdict = yield* agreed(
      deps,
      SETTINGS_TOOL,
      JSON.stringify({ environment: environment.name, ...change }),
      environmentWanted(environment, change),
      settingsCard(environment, change, reason),
    );

    if (!verdict.ok) return fail(verdict.message);

    // The question to the owner took a call: the change goes on top of what is stored by now.
    const problem = yield* deps.editEnvironment((newest) => changed(newest, args));

    if (problem !== null) return fail(problem);

    return ok("Saved. A workspace that runs already keeps its setup; new ones get the change.");
  });

const requestHosts = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const wanted = [...new Set((args.hosts ?? []).map((host) => host.trim().toLowerCase()))];
    const wrong = wanted.find((host) => !HOST.test(host) || host.startsWith("*"));
    const reason = reasonOf(args);

    if (wrong !== undefined) return fail(`${wrong} is not the full name of one host.`);

    if (wanted.length === 0 || wanted.length > HOSTS_LIMIT)
      return fail(`Give 1 to ${HOSTS_LIMIT} hosts.`);

    if (reason === null) return fail(REASON_WANTED);

    const environment = yield* deps.environment;
    const policy = environment ?? DEFAULT_POLICY;

    if (policy.network === "none")
      return fail(
        "This environment's network access is None, and only the owner changes that. Go on without these hosts, and say in your answer what is missing.",
      );

    const blocked = wanted
      .filter((host) => !requestAllowed(policy, "POST", new URL(`https://${host}/`), []))
      .toSorted();

    if (blocked.length === 0) return ok("Nothing to ask: the network access allows these hosts.");

    const asked: HostsRequest = { hosts: blocked, environment: environment?.name ?? null };

    // The reason is not a part of what the yes is for: agents word it anew when they call again.
    const verdict = yield* agreed(
      deps,
      NETWORK_TOOL,
      JSON.stringify(asked),
      hostsWanted(blocked),
      hostsCard(asked, reason),
    );

    if (!verdict.ok) return fail(verdict.message);

    yield* deps.allowHosts(blocked);

    return ok(`Allowed now, also for a workspace that runs: ${blocked.join(", ")}.`);
  });

const installExtension = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const source = sourceOf(args.source ?? "");
    const reason = reasonOf(args);

    if (source === null)
      return fail(
        "Give the source as owner/name of a repository on GitHub, with /folder after it for a part of one.",
      );

    if (reason === null) return fail(REASON_WANTED);

    const look = yield* deps.lookAtExtension(source, args.ref?.trim() || null);

    if (Schema.is(Schema.String)(look)) return fail(`Not installed. ${look}`);

    const { before, extension } = look;

    if (before === extension.commit)
      return ok(`${extension.source} is installed at this commit already.`);

    // The commit is what the yes is for: a newer one is another question.
    const verdict = yield* agreed(
      deps,
      INSTALL_TOOL,
      JSON.stringify({ source: extension.source, commit: extension.commit }),
      installWanted(look),
      extensionCard({ ...look, environment: (yield* deps.environment) ?? DEFAULT_POLICY }, reason),
    );

    if (!verdict.ok) return fail(verdict.message);

    yield* deps.installExtension(extension);

    return ok(
      `Installed ${extension.source} at ${extension.commit}. It works from now on. Its agents: ${look.agents.map(({ name }) => name).join(", ") || "none"}. Its actions: ${look.actions.map(({ name }) => name).join(", ") || "none"}. Its screens: ${look.screens.map(({ name }) => name).join(", ") || "none"}.`,
    );
  });

const removeExtension = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const installed = yield* deps.extensions;
    const wanted = sourceOf(args.source ?? "") ?? "";
    const found = installed.find(({ source }) => isSame(source, wanted));
    const reason = reasonOf(args);

    if (found === undefined)
      return fail(
        `This extension is not installed. There are: ${installed.map(({ source }) => source).join(", ") || "none"}.`,
      );

    if (reason === null) return fail(REASON_WANTED);

    const { source } = found;

    const verdict = yield* agreed(
      deps,
      UNINSTALL_TOOL,
      JSON.stringify({ source }),
      {
        what: "An extension whose agents, code and screens work in the project. Without it, its checks hold no change any more",
        before: { extension: source, installed: true },
        after: { extension: source, installed: false },
      },
      extensionRemovalCard(source, reason),
    );

    if (!verdict.ok) return fail(verdict.message);

    yield* deps.removeExtension(source);

    return ok(`Removed ${source}.`);
  });

type GrantedTime = Pick<MergeGrant, "until" | "allPaths">;

/** What the owner's words must ask for, for a grant with no card (also scripts/merge-eval.ts). */
export const grantWanted = (
  before: GrantedTime | null,
  after: GrantedTime,
  zone: string | null,
): Wanted => {
  const inWords = ({ allPaths, until }: GrantedTime) => ({
    until: localTime(until, zone),
    allPaths,
  });

  return {
    what: "A permission for a time: finished changes of all threads merge without a question, after their checks and reviews passed",
    before: before === null ? null : inWords(before),
    after: inWords(after),
  };
};

/** A person gives a grant, in words or on a card. Its end only makes merges ask again. */
const askGrant = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const { grant, rules } = yield* deps.merges;

    if (args.end === true) {
      if (grant === null) return ok("No such permission holds now.");

      yield* deps.endGrant;

      return ok("Ended. The project's merge rule holds again.");
    }

    const until = Date.parse(args.until ?? "");
    const problem = grantProblem(until, deps.now());

    if (problem !== null) return fail(problem);

    const asked: GrantRequest = {
      until: new Date(until).toISOString(),
      allPaths: args.allPaths === true,
    };

    // A yes on the card saved it already.
    if (grant?.until === until && grant.allPaths === asked.allPaths)
      return ok("This permission holds already.");

    const zone = yield* deps.timeZone;

    const verdict = yield* agreed(
      deps,
      GRANT_TOOL,
      JSON.stringify(asked),
      grantWanted(grant, { until, allPaths: asked.allPaths }, zone),
    );

    if (!verdict.ok) return fail(verdict.message);

    yield* deps.grantMerges(until, asked.allPaths);

    const paths = new Set(
      [rules.project, ...Object.values(rules.repositories)].flatMap(({ askPaths }) => askPaths),
    );

    return ok(
      `Done. Until then, finished changes with a report of done go into the merge queue by themselves. You need no change_merge for them.${asked.allPaths && paths.size > 0 ? ` This includes changes of the files that ask at other times: ${[...paths].join(", ")}. Say once in your answer, in plain words, that these are included.` : ""}`,
    );
  });

const named = (items: ReadonlyArray<string>) => [
  ...new Set(items.flatMap((item) => (item.trim() === "" ? [] : [item.trim()]))),
];

/** The secret that the agent asks for, in the form that is saved. */
const secretOf = (args: Args): NetworkSecret => {
  const header = (args.header ?? "").trim() || "Authorization";
  const template = (args.template ?? "").trim();
  const host = (args.host ?? "").trim().toLowerCase();

  return {
    name: (args.name ?? "").trim().toUpperCase(),
    host,
    header,
    template:
      template || (header.toLowerCase() === "authorization" ? "Bearer {secret}" : "{secret}"),
    otherHosts: named((args.otherHosts ?? []).map((item) => item.toLowerCase())).filter(
      (item) => item !== host,
    ),
    paths: named(args.paths ?? []),
    moreHeaders: [],
  };
};

const requestSecret = (deps: Deps, args: Args) =>
  Effect.gen(function* () {
    const secret = secretOf(args);
    const { host, name } = secret;
    const wrong = secretProblem(secret);

    if (wrong !== null) return fail(wrong);

    const known = (yield* deps.environment)?.secrets.find((item) => item.name === name);

    if (known !== undefined && hostsOf(known).includes(host))
      return ok(`${name} is set for ${host}. Send requests there with no key: Farstep adds it.`);

    // The new key would take the place of that one.
    if (known !== undefined)
      return fail(`${name} is the secret for ${hostsOf(known).join(", ")}. Give another name.`);

    // An app from before the prompt shows these words and the choices. A new one draws the prompt.
    const problem = yield* deps.ask(
      `Add the key ${name} for ${hostsOf(secret).join(" and ")}.\n\n${(args.reason ?? "").trim()}`.trim(),
      [
        { label: SECRET_ADDED, says: "In the project's settings, under Environment. Never here." },
        { label: "Go on without it", says: "" },
      ],
      secret,
    );

    return problem === null ? ok(ASKED) : fail(problem);
  });

const SECRET_ADDED = "I added it";

const ASKED = `The owner has the question. End your turn now; the answer arrives as your next message. If it needs no answer any more later, take it back with ${WITHDRAW_TOOL}.`;

const withdraw = (deps: Deps, words: string) =>
  Effect.gen(function* () {
    const open = yield* deps.openAsks;

    const found = open.filter(({ question }) =>
      question.toLowerCase().includes(words.trim().toLowerCase()),
    );

    const [only, ...more] = found;

    if (open.length === 0) return ok("No question of this chat is open.");

    if (only === undefined || more.length > 0)
      return fail(
        `Give words that only one open question has:\n${open.map(({ question }) => `- ${question}`).join("\n")}`,
      );

    yield* deps.withdraw(only.id);

    return ok(`Taken back: ${only.question}`);
  });

const OPTIONS_LIMIT = 6;

/** The choices of a question, each label once, and at most one that is recommended. */
const choicesOf = (options: NonNullable<Args["options"]>): ReadonlyArray<AskChoice> => {
  const all = options.map((item) => (Schema.is(Schema.String)(item) ? { label: item } : item));
  const best = all.find((item) => item.recommended === true)?.label.trim();
  const says = new Map(all.map((item) => [item.label.trim(), (item.says ?? "").trim()] as const));

  says.delete("");

  return [...says].map(([label, after]) => {
    const choice = { label, says: after };

    return label === best ? { ...choice, recommended: true } : choice;
  });
};

/** Run one of these tools. */
export const call = (deps: Deps, name: string, args: Args) =>
  Effect.gen(function* () {
    switch (name) {
      case "wake_me": {
        const note = (args.note ?? "").trim();

        if (note === "" || args.minutes === undefined) return fail("Give minutes and a note.");

        const problem = yield* deps.remind(args.minutes, note.slice(0, 4000));

        return problem === null
          ? ok(`This thread wakes in ${Math.round(args.minutes)} minutes. End your turn now.`)
          : fail(problem);
      }

      case "automation_list":
        return ok(listAutomations(yield* deps.automations));

      case "automation_create":
        return yield* createAutomation(deps, args);

      case "automation_update":
        return yield* updateAutomation(deps, args);

      case "automation_runs":
        return ok(listRuns(yield* deps.automationRuns(AutomationId.make(args.id ?? ""))));

      case "settings_read":
        return yield* readSettings(deps);

      case GRANT_TOOL:
        return yield* askGrant(deps, args);

      case SETTINGS_TOOL:
        return yield* updateSettings(deps, args);

      case NETWORK_TOOL:
        return yield* requestHosts(deps, args);

      case INSTALL_TOOL:
        return yield* installExtension(deps, args);

      case UNINSTALL_TOOL:
        return yield* removeExtension(deps, args);

      case "secret_request":
        return yield* requestSecret(deps, args);

      case WITHDRAW_TOOL:
        return yield* withdraw(deps, args.question ?? "");

      case REACT_TOOL: {
        const problem = yield* deps.react((args.emoji ?? "").trim(), args.remove !== true);

        return problem === null ? ok("Done.") : fail(problem);
      }

      case SHARE_TOOL: {
        const paths = [...new Set((args.paths ?? []).map((path) => path.trim()))].filter(
          (path) => path !== "",
        );

        if (paths.length === 0) return fail("Give paths.");

        if (paths.length > MAX_ATTACHMENTS) return fail(`Give at most ${MAX_ATTACHMENTS} files.`);

        const problem = yield* deps.share(paths, (args.note ?? "").trim());

        return problem === null
          ? ok("The owner sees them in this chat now.")
          : fail(`Nothing was shown. ${problem}`);
      }

      default: {
        const question = (args.question ?? "").trim();

        const options = choicesOf(args.options ?? []);

        if (question === "") return fail("Give a question.");

        if (options.length > OPTIONS_LIMIT) return fail(`Give at most ${OPTIONS_LIMIT} options.`);

        const problem = yield* deps.ask(question.slice(0, 4000), options);

        return problem === null ? ok(ASKED) : fail(problem);
      }
    }
  });
