import { EVENT_KINDS, MCP_EVENT } from "@farstep/contract/Automation";
import { CI_FILE } from "@farstep/contract/Checks";
import * as Schema from "effect/Schema";

/**
 * What the project and the Ci Worker tell each other about an action of `.farstep/ci.ts` that
 * listens to an event of the project. Its code runs with nothing to reach: it only says what it
 * wants, and the project does that afterwards, within its limits (EventActions.ts).
 */

/** The events that an action can listen to besides `push` and `merge`. */
export const ACTION_EVENTS: ReadonlyArray<string> = EVENT_KINDS.flatMap(({ name }) =>
  name === MCP_EVENT ? [] : [name],
);

export const CHECK_STATES = ["pending", "passed", "failed"] as const;

/** One call of the code. */
export const Call = Schema.TaggedUnion({
  /** Give an agent work. `to`: a new thread, the project chat, or the thread that the event is about. */
  Agent: {
    title: Schema.String,
    prompt: Schema.String,
    to: Schema.optionalKey(Schema.Literals(["thread", "chat", "author"])),
  },
  /** Set a check of the change that the event is about. */
  Check: {
    name: Schema.String,
    state: Schema.Literals(CHECK_STATES),
    text: Schema.optionalKey(Schema.String),
  },
  Issue: { title: Schema.String, body: Schema.optionalKey(Schema.String) },
});

export type Call = typeof Call.Type;

export const CALL_LIMIT = 10;

export const Calls = Schema.Array(Call);

const EventAction = Schema.Struct({
  name: Schema.String,
  on: Schema.Array(Schema.String),
  /** It also takes work by people outside the repository's team. */
  outside: Schema.Boolean,
});

export const EventActions = Schema.Array(EventAction);

export type EventActions = typeof EventActions.Type;

export const ListRequest = Schema.Struct({ source: Schema.String });

/** `problem`: why the file or its action cannot be used, in words for the owner. */
export const ListAnswer = Schema.Struct({
  actions: EventActions,
  problem: Schema.NullOr(Schema.String),
});

export type ListAnswer = typeof ListAnswer.Type;

/** What the code gets, as the one argument of its `run`, beside the calls. */
export const Happened = Schema.Struct({
  event: Schema.String,
  title: Schema.String,
  text: Schema.String,
  url: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  facts: Schema.Record(Schema.String, Schema.String),
  repository: Schema.String,
  defaultBranch: Schema.String,
});

export type Happened = typeof Happened.Type;

export const RunRequest = Schema.Struct({
  source: Schema.String,
  action: Schema.String,
  happened: Happened,
});

export type RunRequest = typeof RunRequest.Type;

/** For agents, who write these actions for the owner. */
export const ACTIONS_ON_EVENTS_GUIDE = `Code for events: an action in ${CI_FILE} on the default branch can listen to events of the project, with no sandbox and no agent. It works for each repository, also one on GitHub. Example:
export default { size: { on: ["change.opened", "change.updated"], run: async (e) => { await e.check({ name: "Size", state: "failed", text: "Why, for the author" }); } } };
\`e\` has event, title, text, url, thread, facts, repository and defaultBranch. Its calls are \`check({ name, state: "pending" | "passed" | "failed", text })\` on the thread's change that the event is about, \`agent({ title, prompt, to: "thread" | "chat" | "author" })\` and \`issue({ title, body })\`, ${CALL_LIMIT} at most. A failed or pending check holds a merge with no person, and a failed one goes to the author. The code has no network, no secrets and imports nothing. \`outside: true\` beside \`on\` takes events of people outside the team too. Do not mix these events with push or merge in one action. Events: ${ACTION_EVENTS.join(", ")}.`;

export const RunAnswer = Schema.Struct({ calls: Calls, problem: Schema.NullOr(Schema.String) });

export type RunAnswer = typeof RunAnswer.Type;
