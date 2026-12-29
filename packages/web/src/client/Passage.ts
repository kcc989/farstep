import * as Schema from "effect/Schema";

/** Some words of a document: which of the places with these words, from 0. */
export const Passage = Schema.Struct({ quote: Schema.String, nth: Schema.Number });

export type Passage = typeof Passage.Type;

/** The passage that a person came for. `at` is new for each press, so the same one works again. */
export const Sought = Schema.Struct({ ...Passage.fields, at: Schema.Number });
