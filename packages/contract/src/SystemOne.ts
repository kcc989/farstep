import * as Schema from "effect/Schema";

/** What a small model can decide in place of an agent's turn (docs/system-one.md). */
export const TrialPart = Schema.Literals([
  /** Where a message of the project chat goes. */
  "routes",
  /** The result of a turn that ended with no report. */
  "results",
]);

export type TrialPart = typeof TrialPart.Type;

/** `trial`: both decide, the agent acts, and the two answers are compared. */
export const TrialMode = Schema.Literals(["off", "trial", "on"]);

export type TrialMode = typeof TrialMode.Type;

/** Which of two answers was right. */
export const TrialRight = Schema.Literals(["now", "small", "neither"]);

export type TrialRight = typeof TrialRight.Type;

/** A real example where the two answers differ, for the person to judge. */
export const TrialCase = Schema.Struct({
  key: Schema.String,
  at: Schema.Number,
  /** What both read. */
  text: Schema.String,
  /** What the agent decided, in words. */
  now: Schema.String,
  /** What the small model would have decided. */
  small: Schema.String,
});

export type TrialCase = typeof TrialCase.Type;

export const Trial = Schema.Struct({
  part: TrialPart,
  mode: TrialMode,
  /** Whether the numbers allow `on`. */
  passed: Schema.Boolean,
  /** How the trial stands, in a sentence or two. Empty when it is off. */
  says: Schema.String,
  /** The cases that wait for the person, oldest first. */
  open: Schema.Array(TrialCase),
});

export type Trial = typeof Trial.Type;
