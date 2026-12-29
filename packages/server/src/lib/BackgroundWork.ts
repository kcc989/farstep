import { BackgroundTask } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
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

/** Ends the CLI that waits for such work, and all that it left running. */
export const STOP =
  "if [ -x /opt/farstep/bin/stop-turn ]; then /opt/farstep/bin/stop-turn --open; fi";

export const isWork = (requestId: string) => requestId.startsWith(PREFIX);

/** The agent gets this only when the workspace stopped before the thread could follow the work. */
export const textOf = ({ text }: Work) =>
  [
    "Something that you left running in the background ended after your turn.",
    ...(text.trim() === "" ? [] : [text.trim().slice(0, 2000)]),
    "The workspace restarted before you could go on from it. Look at the result if it is still there, and finish what you waited for.",
  ].join("\n\n");

/** Lists show at most this many. */
const TASKS_LIMIT = 20;

const TITLE_LIMIT = 200;

/** A task as `chat-turn` writes it, with Claude Code's own word for what it is. */
const Running = Schema.Struct({
  id: Schema.String,
  call: Schema.optional(Schema.String),
  type: Schema.String,
  title: Schema.String,
  at: Schema.Number,
});

const decodeRunning = Schema.decodeUnknownOption(Running);

const kindOf = (type: string): BackgroundTask["kind"] => {
  if (type === "local_bash") return "command";

  return type === "local_agent" ? "subagent" : "other";
};

/** What runs in the background, from a line of `chat-turn`. */
export const tasksIn = (
  tasks: ReadonlyArray<Schema.Json> | undefined,
): ReadonlyArray<BackgroundTask> =>
  (tasks ?? [])
    .flatMap((task) => Option.toArray(decodeRunning(task)))
    .slice(0, TASKS_LIMIT)
    .map(({ at, call, id, title, type }) =>
      BackgroundTask.make({
        id,
        ...(call !== undefined && { callId: call }),
        kind: kindOf(type),
        title: title.slice(0, TITLE_LIMIT),
        startedAt: at,
      }),
    );

/** Starts the id of a turn that tells the agent that its work in the background was cut off. */
const CUT = "cut:";

/** Whether a turn tells of such a cut-off. */
export const isCut = (requestId: string) => requestId.startsWith(CUT);

/** An agent that starts the same long command each time would go on for ever. */
const CUTS_LIMIT = 3;

/** Something still ran in the background when the last turn ended, and the agent waits for it. */
export const Left = Schema.Struct({
  /** The turns in a row that a cut-off started before this one. */
  times: Schema.Number,
  /** The id of the turn that tells of a cut-off, so that it is told once. */
  id: Schema.String,
});

export type Left = typeof Left.Type;

const cutsBefore = (requestId: string) =>
  requestId.startsWith(CUT) ? Number(requestId.split(":")[1]) || 0 : 0;

/** What the agent waits for after a turn, or null. */
export const leftAfter = (turn: {
  readonly requestId: string;
  /** What it waited for before the turn. */
  readonly before: Left | null;
  /** Something runs in the background now. */
  readonly waits: boolean;
  /** The outcome that the agent reported in this turn. */
  readonly outcome: string | null;
}): Left | null => {
  // What still runs after finished work is a server that nobody waits for.
  if (!turn.waits || turn.outcome === "done") return null;

  // One of several things ended. That says nothing new about the others.
  if (isWork(turn.requestId) && turn.outcome === null) return turn.before;

  const times = cutsBefore(turn.requestId);

  return { times, id: `${CUT}${times + 1}:${crypto.randomUUID()}` };
};

const MINUTE = 60 * 1000;

/** The agent waits for something, but it can also be a command that hangs. */
const WAITED_MAX_MS = 6 * 60 * MINUTE;

/** Something uses the processor, and nobody waits for it. */
const BUSY_MAX_MS = 2 * 60 * MINUTE;

/** Something runs that nobody waits for and that does nothing: most often a forgotten server. */
const LEFT_MAX_MS = 30 * MINUTE;

/** How long a workspace with no turn stays up for what still runs in it. */
export const staysFor = (use: {
  readonly busy: boolean;
  /** Something of the agent runs in the background. */
  readonly waits: boolean;
  /** The agent goes on when it ends (`leftAfter`). */
  readonly awaited: boolean;
}) => {
  if (use.waits && use.awaited) return WAITED_MAX_MS;

  if (use.busy) return BUSY_MAX_MS;

  return use.waits ? LEFT_MAX_MS : 0;
};

/** Whether a cut-off may start a turn. */
export const mayTell = ({ times }: Left) => times < CUTS_LIMIT;

/**
 * What the chat shows when work was cut off. `why`: what is known of a stop that Farstep did not
 * make. `unknown`: nothing says what the agent waited for.
 */
export const cutNotice = (tells: boolean, why: string | null = null, unknown = false) => {
  const reason = why === null ? "" : `${why} `;

  if (tells)
    return `The workspace stopped and cut off a command in the background. ${reason}The agent goes on from there.`;

  return unknown
    ? `The workspace stopped, and with it what the agent waited for. ${reason}Send a message to go on.`
    : `The workspace stopped and cut off a command in the background, again. ${reason}The agent does not start by itself after ${CUTS_LIMIT} times in a row: send a message to go on.`;
};

/** Why a thread waits for its owner when a command ended and nothing came of it. */
export const ENDED =
  "The command in the background ended, but the agent did not go on. Send a message to go on.";

/** What the agent gets. `unused`: Farstep stopped the workspace, because no turn used it. */
export const cutText = (unused: boolean) =>
  [
    "The workspace stopped after your last turn. That cut off what you left running in the background, so its result will not come.",
    unused
      ? "Farstep stopped it. With no turn running, a workspace stays up for 6 hours at most while a command that you wait for runs."
      : "It was not stopped for its idle time. Files written shortly before the stop can be missing.",
    "Check what was done before the stop: logs, files, and what the command changed outside the workspace. Then go on with the task, and run again only what is missing. Take care with a step that costs money or changes something outside.",
    ...(unused
      ? [
          "If it hung, find out why before you run it again. If it needs more than 6 hours, run it in parts.",
        ]
      : []),
    "If you did not need it any more, such as a server for a test, start nothing and say so in one sentence.",
  ].join("\n\n");
