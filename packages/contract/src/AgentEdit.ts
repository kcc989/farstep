import * as Schema from "effect/Schema";

/**
 * A change that an agent made, or asks to make, to how agents work: a skill, a subagent, a
 * command, hooks and plugins, or a project's instructions or buttons. The record is kept with the
 * storage it changes: a project's, or the person's general `.claude` folder.
 */

/** The target that is not a file: the project's instructions. */
export const INSTRUCTIONS_TARGET = "instructions";

/** The other one: the buttons in the project chat, as a JSON list of `ProjectButton`. */
export const BUTTONS_TARGET = "buttons";

/** Before the id of an automation: agents change those with tools of their own. */
export const AUTOMATION_TARGET = "automation:";

/**
 * Before a host that the network access refused, in records from before agents asked for hosts
 * with `network_request`. A yes adds it to the project's environment.
 */
export const HOST_TARGET = "host:";

export const AgentEditState = Schema.Literals([
  /** Waits for a person. Nothing has changed. */
  "proposed",
  "applied",
  "dismissed",
  "undone",
]);

export type AgentEditState = typeof AgentEditState.Type;

export const AgentEdit = Schema.Struct({
  id: Schema.String,
  at: Schema.Number,
  /** The thread whose agent did it. */
  threadId: Schema.String,
  threadTitle: Schema.String,
  /** What happened, or what a yes does, such as `Updated the “release-notes” skill`. */
  title: Schema.String,
  /** A path under `.claude/`, `instructions`, `buttons`, `automation:<id>` or `host:<name>`. */
  target: Schema.String,
  /** The agent's words: what it saw that asks for this. */
  reason: Schema.String,
  /** Why it waits for a person, or null when it took effect at once. */
  asks: Schema.NullOr(Schema.String),
  state: AgentEditState,
  /** The changed lines, as the hunks of a unified diff. */
  patch: Schema.String,
});

export type AgentEdit = typeof AgentEdit.Type;

/** What a person does with one. */
export const AgentEditAction = Schema.Literals(["apply", "dismiss", "undo"]);

export type AgentEditAction = typeof AgentEditAction.Type;

/** Points a chat's notice at an edit. */
export const AgentEditRef = Schema.Struct({
  /** The project, or `general` for the person's own folder. */
  projectId: Schema.String,
  editId: Schema.String,
});

export type AgentEditRef = typeof AgentEditRef.Type;
