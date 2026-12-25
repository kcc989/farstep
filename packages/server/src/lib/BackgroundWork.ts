import * as Schema from "effect/Schema";

/**
 * Work that Claude Code does with no message: a command or a helper that it left in the background
 * ended after its turn, and it went on by itself. `bin/chat-turn` writes a log of that work and
 * asks the thread to follow it, which then is a turn like any other.
 */

/** Starts the id of such a turn. `chat-turn` makes the id, which also names the log. */
const PREFIX = "bg:";

/** The tool of the `farstep` server that `chat-turn` calls. The server does not list it. */
export const TOOL = "background";

export const Work = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^bg:[0-9a-f-]{36}$/)),
  /** The conversation of the CLI that works. */
  session: Schema.String,
  /** What ended, in the words of the CLI. */
  text: Schema.String,
});

export type Work = typeof Work.Type;

export const isWork = (requestId: string) => requestId.startsWith(PREFIX);

/** The agent gets this only when the workspace stopped before the thread could follow the work. */
export const textOf = ({ text }: Work) =>
  [
    "Something that you left running in the background ended after your turn.",
    ...(text.trim() === "" ? [] : [text.trim().slice(0, 2000)]),
    "The workspace restarted before you could go on from it. Look at the result if it is still there, and finish what you waited for.",
  ].join("\n\n");
