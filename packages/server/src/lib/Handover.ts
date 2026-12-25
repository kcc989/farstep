import { type ContextUsage, Entry, type WorkerReport } from "@farstep/contract/Thread";
import * as Checkpoints from "./Checkpoints.ts";
import { claudeWindow } from "./ModelEfforts.ts";
import { conversationLines } from "./Recent.ts";

/**
 * A thread whose context is full goes on in a new session, which gets its goal and last report and
 * not the conversation (docs/architecture.md, "A full thread").
 */

/** Below the size at which the agent's own program would write a summary. */
const FULL_AT = 350_000;

const WINDOW_SHARE = 0.75;

const UNKNOWN_WINDOW = 200_000;

export const isFull = (context: ContextUsage | undefined, model: string) => {
  if (context === undefined) return false;

  const window = context.windowTokens ?? claudeWindow(model) ?? UNKNOWN_WINDOW;

  return context.usedTokens >= Math.min(FULL_AT, window * WINDOW_SHARE);
};

/** The agent gets this in the middle of its turn. */
export const ASK = `<context-full>
Farstep: your context is nearly full. Bring the step that you are at to a safe point, commit your work, and then call \`work_report\`.
When nothing is left to do, report as always.
When work is left, give the outcome "blocked", say in \`summary\` what is done, and put in \`left\` what is still to do and all that you found out and need for it: decisions, causes, files, commands. A new session of this thread then goes on at once. It gets your goal and this report, and nothing else of this conversation.
</context-full>`;

export const NOTICE =
  "The agent's context was full, so a new session goes on from the goal and the last report.";

export const GO_ON = "Go on with what is left. Look at the workspace first: your work is there.";

const HEAD =
  "Your earlier session filled its context and ended. This is a new session of the same thread, in the same workspace. You get your goal and your last report, not the conversation. The chat still has it: read it with `thread_read` when you miss something.";

const reportText = (report: WorkerReport | null, left: string) =>
  report === null
    ? "(none)"
    : [
        `Outcome: ${left === "" ? report.outcome : "work is left"}`,
        report.summary,
        ...(report.failureCause === null ? [] : [`Cause: ${report.failureCause}`]),
        ...(left === "" ? [] : [`What is left:\n${left}`]),
      ].join("\n");

/** The first request of a thread. */
export const goalOf = (entries: ReadonlyArray<Entry>) => {
  const first = entries.find(
    (entry) =>
      Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in"),
  );

  return first === undefined ? "" : conversationLines([first]).join("\n\n");
};

/** What the new session gets ahead of its message. The thread's checkpoint goes in at its start. */
export const carryOf = (given: {
  readonly goal: string;
  readonly memory: string;
  readonly report: WorkerReport | null;
  readonly left: string;
}) =>
  `${Checkpoints.CARRY_OPEN}${HEAD}\n\n# Goal\n\n${given.goal}\n\n${given.memory}# Last report\n\n${reportText(given.report, given.left)}\n</earlier-conversation>\n\n`;
