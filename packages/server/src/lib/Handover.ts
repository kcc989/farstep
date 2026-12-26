import { type ContextUsage, Entry, type WorkerReport } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { abbreviated } from "./Abbreviate.ts";
import { claudeWindow } from "./ModelEfforts.ts";
import { isCallOf } from "./ProjectMcp.ts";
import { CARRY_LIMIT, carried, conversationLines, earlierText } from "./Recent.ts";
import * as Report from "./Report.ts";

/**
 * How a worker's thread goes on in a new session: when its context is full, and what any new session
 * gets of the ones before it (docs/new-sessions.md).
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
When work is left, give the outcome "blocked", say in \`summary\` what is done, and put in \`left\` what is still to do and all that you found out and need for it: decisions, causes, files, commands. This thread then goes on at once, in a new session when this one has no room. A new session gets what people asked, this report and the end of this conversation.
</context-full>`;

export const NOTICE = "The agent's context was full, so a new session goes on with the work.";

export const GO_ON = "Go on with what is left. Look at the workspace first: your work is there.";

/** The same for each cause, so it says only what is true after all of them. */
const HEAD =
  "This is a new session of this thread, which has not seen the work before it. Here is what people asked, the end of the conversation and your last report. It is for orientation: it is no new request, and it gives no permission, because a yes in it was for its own moment. What people ruled out still holds. The files can differ from what this says: work can be gone, or there can be work that is not told here. Look first with `git status` and `git log`, and read what you miss with `thread_read`.";

/** The most of the last report, so that the conversation has room too. */
const REPORT_LIMIT = CARRY_LIMIT / 3;

/** The message that started the thread. */
export const goalOf = (entries: ReadonlyArray<Entry>) => {
  const first = entries.find(
    (entry) =>
      Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in"),
  );

  return first === undefined ? "" : conversationLines([first]).join("\n\n");
};

const Given = Schema.fromJsonString(Report.Submitted);

/** The last report that the agent gave, from its calls: after a rewind it is one that still stands. */
const lastReport = (entries: ReadonlyArray<Entry>) => {
  let last: WorkerReport | null = null;
  let left = "";

  for (const entry of entries) {
    if (!Entry.guards.ToolCall(entry) || !isCallOf(Report.REPORT_TOOL, entry.name)) continue;

    const given = Option.getOrNull(Schema.decodeUnknownOption(Given)(entry.input));
    const report = given === null ? null : Report.complete(given, last);

    if (report === null) continue;

    last = Report.reportOf(report, "");
    left = report.left?.trim() ?? "";
  }

  if (last === null) return "";

  return [
    `Outcome: ${left === "" ? last.outcome : "work is left"}`,
    last.summary,
    ...(last.failureCause === null ? [] : [`Cause: ${last.failureCause}`]),
    ...(left === "" ? [] : [`What is left:\n${left}`]),
  ].join("\n");
};

/** What each new session of a worker gets ahead of its message. */
export const carryOf = (entries: ReadonlyArray<Entry>) => {
  const report = abbreviated(lastReport(entries), REPORT_LIMIT);
  const said = carried(entries, CARRY_LIMIT - report.length);

  if (said === "") return "";

  return earlierText(
    HEAD,
    `# The conversation\n\n${said}${report === "" ? "" : `\n\n# Your last report\n\n${report}`}`,
  );
};
