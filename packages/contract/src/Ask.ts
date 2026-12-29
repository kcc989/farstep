import * as Schema from "effect/Schema";
import { ProjectRef } from "./Project.ts";

/** What a card that waits for the person says. The server writes it, so all apps say the same. */

/** One answer to press. */
export const AskChoice = Schema.Struct({
  label: Schema.String,
  /** What happens after it. Empty: the label says it all. */
  says: Schema.String,
  recommended: Schema.optionalKey(Schema.Boolean),
  /** The answer where it stands without the card, such as with the name of a change. Missing: `label`. */
  said: Schema.optionalKey(Schema.String),
});

export type AskChoice = typeof AskChoice.Type;

/** One thing to know before the answer: a sentence, or a value with its name. */
export const AskFact = Schema.Struct({
  label: Schema.NullOr(Schema.String),
  text: Schema.String,
  /** good: a check that passed. bad: something failed. */
  tone: Schema.Literals(["plain", "good", "bad"]),
});

export type AskFact = typeof AskFact.Type;

/** The question about one call that an agent wants to make. */
export const AskCard = Schema.Struct({
  question: Schema.String,
  /** Where the person can look at what it is about. */
  link: Schema.NullOr(Schema.Struct({ label: Schema.String, url: Schema.String })),
  /** The thread that it is about, when another chat asks. Not on a card from an older server. */
  thread: Schema.optionalKey(Schema.Struct({ id: Schema.String, title: Schema.String })),
  /** The threads that it is about, when one answer is for several. Not on a card from an older server. */
  threads: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  ),
  /**
   * The other project that this one wants to write to. The question has its name, a fact with a
   * label is the message, and one without is what to know. Not on a card from an older server.
   */
  project: Schema.optionalKey(ProjectRef),
  facts: Schema.Array(AskFact),
  /** The command or program, word for word. It always shows. */
  code: Schema.NullOr(Schema.String),
  /** The card says all that the input holds. False: the exact input shows too, with no press. */
  covered: Schema.Boolean,
  once: AskChoice,
  /** Null: each such call asks. */
  always: Schema.NullOr(AskChoice),
  deny: AskChoice,
});

export type AskCard = typeof AskCard.Type;
