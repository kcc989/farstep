import * as Schema from "effect/Schema";

/**
 * Before auto mode checked calls, "Allow" was the only way to say "do not ask me". The tools that
 * a person set to it back then still run with no check. Farstep says so once, in the project chat,
 * and the person picks: switch them to Auto, or keep them.
 */
export const AutoNotice = Schema.Struct({
  /** The tools that the notice is about, in words. Empty: nothing to say. */
  tools: Schema.Array(Schema.String),
  /** Some are set in Settings, so a switch to Auto changes the other projects too. */
  everywhere: Schema.Boolean,
});

export type AutoNotice = typeof AutoNotice.Type;

export const AutoNoticeAnswer = Schema.Literals(["auto", "keep"]);

export type AutoNoticeAnswer = typeof AutoNoticeAnswer.Type;
