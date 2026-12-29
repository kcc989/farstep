/**
 * A turn that something in the workspace stopped: a command that hung, or memory that was full.
 * The agent hears why and goes on by itself, once. A second time in a row waits for the owner.
 */

/** The exit code that `read-turn` gives a turn whose log did not change for 30 minutes. */
export const HUNG = 124;

/** The exit code of an agent's process that was killed. */
export const KILLED = 137;

/** One short line each, so the chat shows it as it is (`Fault.ts`). */
export const HUNG_TEXT =
  "It wrote nothing for 30 minutes, so Farstep stopped it. Its last command or tool call hung.";

export const KILLED_TEXT =
  "The workspace ended the agent's process, most often because its memory was full.";

export const isStall = (error: string) => error === HUNG_TEXT || error === KILLED_TEXT;

const PREFIX = "stalled:";

/** The id of the turn that goes on after this one. Null: this one went on already. */
export const goOnAfter = (requestId: string) =>
  requestId.startsWith(PREFIX) ? null : `${PREFIX}${crypto.randomUUID()}`;

/**
 * Whether a message that waits is Farstep's own, to make the agent go on: after a turn that was
 * stopped here, for a missing report, in a new session, or for work in the background. A person who
 * presses Stop ends these too. What people and other threads sent goes on.
 */
export const isGoOn = (requestId: string) =>
  /^(?:stalled|report|full:next|bg|cut):/.test(requestId);

export const NOTICE =
  "Farstep ended what still ran in the workspace. The agent goes on from there.";

/** What the agent gets. `restarted`: the workspace did not answer, so it starts from its last save. */
export const goOnText = (error: string, restarted: boolean) =>
  [
    `Your last turn was stopped before it finished. ${error}`,
    restarted
      ? "The workspace did not answer any more, so it restarted from its last save. Newer files can be missing: compare with your pushed branch."
      : "All that you had started in the workspace was ended too, such as builds and servers. Your files are there.",
    "Go on with the task. First commit work that is not committed. Find out what hung or used the memory before you run it again, and do not run it in the same way: use a time limit, fewer parallel jobs or a smaller part. If it cannot run in this workspace, finish the rest and say so in your report.",
  ].join("\n\n");
