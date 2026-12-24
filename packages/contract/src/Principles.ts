import * as Schema from "effect/Schema";
import { ThreadId } from "./Ids.ts";

/**
 * The principles files of a repository: what the product is for, how it looks and behaves, and
 * what it protects. They stand at the root or in `docs/`. Agents and reviewers follow them.
 * No project has them from the start: Farstep offers once to draft them, and a person decides.
 */
export const PRINCIPLES_FILES = ["PRODUCT.md", "DESIGN.md", "SECURITY.md"] as const;

export const PrinciplesFile = Schema.Literals(PRINCIPLES_FILES);

export type PrinciplesFile = typeof PrinciplesFile.Type;

export const Principles = Schema.Struct({
  /** Farstep should offer the draft now. Never again once a person answered. */
  offer: Schema.Boolean,
  /** The thread that drafts them or did, while it exists. */
  threadId: Schema.NullOr(ThreadId),
});

export type Principles = typeof Principles.Type;

/** The files that the project's first repository has. Null: Farstep could not read it. */
export const PrinciplesFiles = Schema.Struct({
  present: Schema.NullOr(Schema.Array(PrinciplesFile)),
});

export type PrinciplesFiles = typeof PrinciplesFiles.Type;

export const PrinciplesAnswer = Schema.Literals(["draft", "no"]);

export type PrinciplesAnswer = typeof PrinciplesAnswer.Type;
