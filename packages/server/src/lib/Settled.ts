import { type Environment, parseEnv } from "@farstep/contract/Environment";
import { GRANT_TOOL, GrantRequest, type MergeGrant } from "@farstep/contract/Merge";
import { MESSAGE_PROJECT, RUN_DEPLOY } from "@farstep/contract/Controls";
import { DEFAULT_POLICY, requestAllowed } from "@farstep/contract/Network";
import { hostsOf } from "@farstep/contract/Secrets";
import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { MergeAsked } from "./MergeQueue.ts";
import * as OwnerTools from "./OwnerTools.ts";
import * as ProjectRules from "./ProjectRules.ts";

/**
 * Whether a question to the owner is over, because what it asks was decided or done in another
 * place: on the Git host, on a thread's page or in the settings. The inbox shows a question for as
 * long as it is open, so each kind of question that something else can settle has its rule here.
 */

/** A question that waits in a chat. */
export const Open = Schema.Struct({
  id: Schema.String,
  /** The call that waits for approval; null for a question in words. */
  tool: Schema.NullOr(Schema.String),
  input: Schema.String,
  /** What the card asks. */
  question: Schema.String,
  /** The change that a yes merges. */
  merge: Schema.NullOr(
    Schema.Struct({ threadId: Schema.String, repository: Schema.String, head: Schema.String }),
  ),
  /** The changes that the same yes merges after that one. */
  rest: Schema.optionalKey(
    Schema.Array(Schema.Struct({ threadId: Schema.String, repository: Schema.String })),
  ),
  /** The secret that the question asks for. */
  secret: Schema.NullOr(OwnerTools.SecretAsked),
});

export type Open = typeof Open.Type;

export interface Over {
  readonly id: string;
  /** Whether it went the way that the question asked. */
  readonly done: boolean;
  /** For people, on the closed card. */
  readonly how: string;
  /** For the agent, which then goes on with a turn. Null: nothing is left to do for it. */
  readonly tell: string | null;
}

/** What the project knows now. */
export interface Now {
  /** The chat that asked. */
  readonly chat: Pick<ThreadSummary, "id" | "kind">;
  readonly threads: ReadonlyArray<ThreadSummary>;
  readonly environment: Environment | null;
  readonly grant: MergeGrant | null;
  readonly project: ProjectRules.Now;
  readonly messages: {
    /** Whether this project may message others. */
    readonly on: boolean;
    /** The projects that the owner just allowed for good. */
    readonly allowed: ReadonlyArray<string>;
    /** The projects where the owner just turned messages off. */
    readonly off: ReadonlyArray<string>;
  };
  /** The repository whose deploy to production just ended, and whether it is live now. */
  readonly deploy?: { readonly repository: string; readonly live: boolean } | undefined;
  readonly at: number;
}

export type End = Omit<Over, "id">;

const MERGE_ENDS: Readonly<Record<"merged" | "closed", End>> = {
  merged: { done: true, how: "The change was merged.", tell: null },
  closed: { done: false, how: "The change was closed without a merge.", tell: null },
};

/** How the question to merge a change ends when the change has this state; null while it is open. */
export const ofChange = (state: "open" | "draft" | "merged" | "closed"): End | null =>
  state === "merged" || state === "closed" ? MERGE_ENDS[state] : null;

/**
 * This end, for a chat that asked to merge the change of this thread. The project chat hears of a
 * merge as news, and the thread of the change follows it itself. Any other thread must be told.
 */
const toldIn = (chat: Now["chat"], threadId: string, end: End): End =>
  chat.kind === "worker" && chat.id !== threadId
    ? {
        ...end,
        tell: `${end.how} Your question about its merge is closed, so do not call change_merge for it again. Go on with what is left of your task, or end your turn.`,
      }
    : end;

/** The owner wrote to the thread of the change, so there is more to do before a merge. */
export const ofReply = (chat: Now["chat"], threadId: string): End =>
  toldIn(chat, threadId, {
    done: false,
    how: "You replied in the thread of this change.",
    tell: null,
  });

const ofMerge = (
  { repository, threadId }: Pick<MergeAsked, "repository"> & { readonly threadId: string },
  { chat, threads }: Now,
): End | null => {
  const told = (end: End) => toldIn(chat, threadId, end);

  const thread = threads.find((item) => item.id === threadId);

  if (thread === undefined)
    return told({ done: false, how: "The thread of this change was deleted.", tell: null });

  const change = changesOf(thread).find((item) => item.repository === repository);
  const end = change === undefined ? null : ofChange(change.state);

  if (end !== null) return told(end);

  return thread.state === "Resolved"
    ? told({ done: false, how: "The thread of this change was resolved.", tell: null })
    : null;
};

const Hosts = Schema.fromJsonString(Schema.Struct({ hosts: Schema.Array(Schema.String) }));

const ofHosts = (input: string, environment: Now["environment"]): End | null => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Hosts)(input));
  const policy = environment ?? DEFAULT_POLICY;

  const allowed =
    asked?.hosts.every((host) =>
      requestAllowed(policy, "POST", new URL(`https://${host}/`), []),
    ) === true;

  return allowed
    ? {
        done: true,
        how: "The settings allow this now.",
        tell: `The owner allowed these hosts in the settings: ${asked?.hosts.join(", ")}. Go on with the task.`,
      }
    : null;
};

const Settings = Schema.fromJsonString(
  Schema.Struct({ ...OwnerTools.Args.fields, environment: Schema.String }),
);

const SAVED: End = {
  done: true,
  how: "The settings have this change already.",
  tell: "The project's settings have the change that you asked for. Go on with the task.",
};

const ofSettings = (input: string, { environment, project }: Now): End | null => {
  if (ProjectRules.isSaved(input, project)) return SAVED;

  const asked = Option.getOrNull(Schema.decodeUnknownOption(Settings)(input));

  if (asked === null || environment === null || asked.environment !== environment.name) return null;

  const { setVariables = {}, ...rest } = asked;
  const { vars } = parseEnv(environment.envVars);

  const isSet = Object.entries(setVariables).every(
    ([name, value]) => vars.findLast((item) => item.name === name)?.value === value,
  );

  // The change would leave the settings as they are.
  const same =
    isSet && JSON.stringify(OwnerTools.changed(environment, rest)) === JSON.stringify(environment);

  return same ? SAVED : null;
};

const Grant = Schema.fromJsonString(GrantRequest);

const ofGrant = (input: string, grant: Now["grant"], at: number): End | null => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Grant)(input));

  if (asked === null) return null;

  const until = Date.parse(asked.until);

  if (until <= at) return { done: false, how: "The time that it asks for is over.", tell: null };

  return grant !== null && grant.until >= until && (grant.allPaths || !asked.allPaths)
    ? {
        done: true,
        how: "Merges need no question until then already.",
        tell: "The owner allowed merges without a question for this time. Go on with the task.",
      }
    : null;
};

const Message = Schema.fromJsonString(Schema.Struct({ project: Schema.String }));

const ofMessage = (input: string, { messages }: Now): End | null => {
  if (!messages.on)
    return {
      done: false,
      how: "Messages between projects are off in the settings.",
      tell: "The owner turned messages between this project and others off in the settings, so your message was not sent. Go on without it.",
    };

  const asked = Option.getOrNull(Schema.decodeUnknownOption(Message)(input));

  if (asked !== null && messages.off.includes(asked.project))
    return {
      done: false,
      how: "Messages are off in the settings of that project.",
      tell: "The owner turned messages off in the settings of that project, so your message was not sent. Go on without it.",
    };

  return asked !== null && messages.allowed.includes(asked.project)
    ? {
        done: true,
        how: "The two projects can message each other already.",
        tell: "The owner allows messages between the two projects now. Call message_project again with the same input.",
      }
    : null;
};

const Rerun = Schema.fromJsonString(Schema.Struct({ repository: Schema.String }));

/** The card names a run that failed. After a newer one, a yes would be about nothing. */
const ofDeploy = (input: string, { deploy }: Now): End | null => {
  const asked = Option.getOrNull(Schema.decodeUnknownOption(Rerun)(input));

  if (deploy === undefined || asked?.repository !== deploy.repository) return null;

  return deploy.live
    ? {
        done: true,
        how: "A newer deploy worked.",
        tell: `A newer deploy of ${deploy.repository} to production worked, so your question about the failed one is closed. Go on with the task.`,
      }
    : {
        done: false,
        how: "A newer deploy ran and failed too.",
        tell: `A newer deploy of ${deploy.repository} to production ran and failed too, so your question about the older one is closed. Read the new log with deploy_read.`,
      };
};

/** A secret that an agent asked for is in the environment. The agent gets no more than this. */
export const secretThere = (name: string, hosts: ReadonlyArray<string>): End => ({
  done: true,
  how: "The secret is there now.",
  tell: `The owner added the secret ${name} for ${hosts.join(", ")}. Send requests there with no key: Farstep adds it. Go on with the task.`,
});

const PROJECT = "mcp__project__";

const endOf = (open: Open, now: Now): End | null => {
  const { input, merge, rest = [], secret, tool } = open;

  if (merge !== null) {
    const ends = [merge, ...rest].map((one) => ofMerge(one, now));

    // One that is in leaves the others to ask about. One that cannot merge ends the order.
    return (
      ends.find((end) => end?.done === false) ?? (ends.includes(null) ? null : ends[0]) ?? null
    );
  }

  if (secret !== null) {
    const found = now.environment?.secrets.find(
      (item) => item.name === secret.name && hostsOf(item).includes(secret.host),
    );

    return found === undefined ? null : secretThere(found.name, hostsOf(found));
  }

  switch (tool) {
    case `${PROJECT}${OwnerTools.NETWORK_TOOL}`:
      return ofHosts(input, now.environment);
    case `${PROJECT}${OwnerTools.SETTINGS_TOOL}`:
      return ofSettings(input, now);
    case `${PROJECT}${GRANT_TOOL}`:
      return ofGrant(input, now.grant, now.at);
    case RUN_DEPLOY:
      return ofDeploy(input, now);
    case MESSAGE_PROJECT:
      return ofMessage(input, now);
    default:
      return null;
  }
};

/** The questions that are over, and how. */
export const overOf = (open: ReadonlyArray<Open>, now: Now): ReadonlyArray<Over> =>
  open.flatMap((item) => {
    const end = endOf(item, now);

    return end === null ? [] : [{ id: item.id, ...end }];
  });
