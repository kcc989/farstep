import * as Schema from "effect/Schema";

/** What a small model can decide in place of an agent's turn (docs/system-one.md). */
export const FastPart = Schema.Literals([
  /** Where a message of the project chat goes. */
  "routes",
  /** The result of a turn that ended with no report. */
  "results",
]);

export type FastPart = typeof FastPart.Type;

/** Whether a small model decides each part. */
export const FastDecisions = Schema.Struct({
  routes: Schema.Boolean,
  results: Schema.Boolean,
});

export type FastDecisions = typeof FastDecisions.Type;
