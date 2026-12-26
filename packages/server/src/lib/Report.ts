import { Entry, type ThreadSummary, type WorkerReport } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";

/**
 * A worker's report on its turn. The agent gives it with the tool `work_report` of the
 * `project` server, so the server checks its form and the agent hears of a mistake while it
 * can still correct it. A turn without the call has no report, and never counts as done.
 */
export const REPORT_TOOL = "work_report";

const NOT_BLANK = Schema.String.check(Schema.isPattern(/\S/));

export const Submitted = Schema.Struct({
  outcome: Schema.Literals(["done", "blocked", "failed"]),
  reply: Schema.optional(Schema.NullOr(Schema.String)),
  summary: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  prUrl: Schema.optional(Schema.NullOr(Schema.String)),
  testsPassed: Schema.optional(Schema.NullOr(Schema.Number)),
  testsFailed: Schema.optional(Schema.NullOr(Schema.Number)),
  failureCause: Schema.optional(Schema.NullOr(Schema.String)),
  left: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Submitted = typeof Submitted.Type;

/** A report that has its summary, from this call or from the turn before. */
export const Complete = Schema.Struct({ ...Submitted.fields, summary: NOT_BLANK });

export type Complete = typeof Complete.Type;

/** The report as a thread keeps it until its turn ends. */
export const Kept = Schema.Struct({ requestId: Schema.String, report: Complete });

const textOf = (value: string | null | undefined) =>
  value?.trim() === "" ? null : (value ?? null);

/**
 * The report with its summary, or null when the call has no words at all. "Merge it" gets a reply
 * of a few words, and the project chat, the inbox and the merge commit go on with what the last
 * report said about the work. A question or a failure is always news, so its reply is the summary.
 */
export const complete = (given: Submitted, last: WorkerReport | null): Complete | null => {
  const summary = textOf(given.summary);

  if (summary !== null) return { ...given, summary };

  const reply = textOf(given.reply);

  if (reply === null) return null;

  if (given.outcome !== "done" || last?.outcome !== "done") return { ...given, summary: reply };

  return {
    ...given,
    summary: last.summary,
    prUrl: given.prUrl ?? last.prUrl,
    testsPassed: given.testsPassed ?? last.testsPassed,
    testsFailed: given.testsFailed ?? last.testsFailed,
  };
};

/** What the agent says in its own chat with a report. */
export const wordsOf = (report: Complete) => textOf(report.reply) ?? report.summary;

export const TOOL = {
  name: REPORT_TOOL,
  description:
    'Report the result of your turn to the owner and the project chat. Call it once at the end of every turn, after your last commit: Farstep ends your turn there. `summary` tells the project chat what the work gives; `reply` answers the owner in this chat. Your first report needs only a `summary`, unless the owner asked to see something, such as a plan: that goes whole in `reply`. Later, a turn that did not change the work, such as "Merge it" or a question, needs only a `reply`. When the owner needs a longer answer, write it ahead of the call, in the same step; this chat then shows it in place of both. When the outcome is done, Farstep pushes your commits and opens the pull request if there is none yet, so you need no other call for that. If you did more work after a call, call it again: the last one counts.',
  inputSchema: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: ["done", "blocked", "failed"],
        description:
          "done: you did what the message asked, all of it and not something easier, or answered it. blocked: you need something from the owner first. failed: you could not do it.",
      },
      reply: {
        type: "string",
        description:
          'Your answer to the message that started this turn, when you have reported on this work before. Most often one short sentence, such as "It merges by itself in a few minutes." for "Merge it". The owner has read your earlier messages, so say only what is new. When the owner asked to see something, such as a plan or a list, put all of it here, also in your first report. Without it, this chat shows the summary.',
      },
      summary: {
        type: "string",
        description:
          'What the work gives, for the owner, who has not seen it and may not know the code: one to three short, plain sentences. Start with what they can do or see now, or the answer to the question: "Photos open at once now, also in large albums.", not "Added a thumbnail cache, which cut the load time from 900 to 40 ms; all 31 tests pass." Then only what they must know, decide or do, such as a choice that you made for them, a case that it leaves out or a part that does not work. A reader who does not know the code must understand each word, so how it works inside, measurements, files and tests go in `body` and the test fields. When something that matters was not tested, test it before you report. When you cannot, say that it is not proved, and what the owner can try. When blocked: the question for the owner. Omit it when the work gives the same as in your last report, such as after a merge or checks that passed: that report then stands.',
      },
      title: {
        type: "string",
        description:
          "The title of the pull request that this report opens. Omit it when the thread's title says the same, or when the pull request is open.",
      },
      body: {
        type: "string",
        description:
          "The text of the pull request that this report opens, for its reviewer: what was wrong or missing, what you changed, and how you checked it. Omit it when the summary tells a reviewer enough: it is then used.",
      },
      prUrl: { type: "string", description: "The address of the pull request, if there is one." },
      testsPassed: { type: "integer", description: "Omit when you ran no tests." },
      testsFailed: { type: "integer", description: "Omit when you ran no tests." },
      failureCause: { type: "string", description: "Only when blocked or failed: why." },
      left: {
        type: "string",
        description: "Only when Farstep says that your context is full: the work that is left.",
      },
    },
    required: ["outcome"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
};

/** Starts the id of a turn that asks the agent for the report of the turn before it. */
const ASK = "report:";

/** The id of the turn that asks for the missing report of this one. Null: this one asked already. */
export const askAfter = (requestId: string) =>
  requestId.startsWith(ASK) ? null : `${ASK}${requestId}`;

/** What the agent gets then. */
export const ASK_TEXT = `Farstep: your last turn ended with no report, so nobody knows if the work is done. If a part is left that you can do, do it now. Then call \`${REPORT_TOOL}\` with the outcome as it really is. Do not do finished work again.`;

export const ASK_NOTICE = "The agent ended its turn with no report, so Farstep asked it for one.";

const PR_URL = /https:\/\/[^\s)]+\/(?:pull|-\/merge_requests)\/\d+/;

/** The report of a turn, from the tool call that reported it and the turn's last text. */
export const reportOf = (given: Complete | null, text: string): WorkerReport => {
  const prose = text.trim();
  const linked = PR_URL.exec(prose)?.[0] ?? null;

  if (given === null)
    return {
      outcome: "blocked",
      missing: true,
      summary: prose,
      prUrl: linked,
      branch: null,
      testsPassed: null,
      testsFailed: null,
      failureCause: null,
    };

  return {
    outcome: given.outcome,
    summary: given.summary,
    // A model also writes a branch here.
    prUrl: PR_URL.exec(given.prUrl ?? "")?.[0] ?? linked,
    branch: null,
    testsPassed: given.testsPassed ?? null,
    testsFailed: given.testsFailed ?? null,
    failureCause: given.failureCause ?? null,
  };
};

/**
 * Whether the thread's chat needs the words of the report as the agent's last message. Not when the
 * agent wrote one in the step of its report, or after it. A note on the way there is none.
 */
export const lacksLastWords = (entries: ReadonlyArray<Entry>) => {
  const at = entries.findLastIndex(
    (entry) => Entry.guards.ToolCall(entry) && entry.name.endsWith(REPORT_TOOL),
  );

  if (at === -1) return false;

  const before = entries
    .slice(0, at)
    .findLastIndex((entry) => Entry.guards.ToolResult(entry) || Entry.guards.User(entry));

  return !entries
    .slice(before + 1)
    .some(
      (entry) => Entry.guards.Assistant(entry) && entry.note !== true && entry.text.trim() !== "",
    );
};

/** The approvals that the agent asked for before its last report. */
export const askedBefore = (entries: ReadonlyArray<Entry>): ReadonlySet<string> => {
  const at = entries.findLastIndex(
    (entry) => Entry.guards.ToolCall(entry) && entry.name.endsWith(REPORT_TOOL),
  );

  return new Set(
    entries
      .slice(0, Math.max(0, at))
      .flatMap((entry) => (Entry.guards.Approval(entry) ? [entry.approvalId] : [])),
  );
};

/** The last text of the agent after the newest message to it, or null. */
export const lastWordsIn = (entries: ReadonlyArray<Entry>) => {
  const asked = entries.findLastIndex(
    (entry) =>
      Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in"),
  );

  const last = entries
    .slice(asked + 1)
    .findLast((entry) => Entry.guards.Assistant(entry) && entry.text.trim() !== "");

  return last !== undefined && Entry.guards.Assistant(last) ? last.text : null;
};

/** Why a thread waits for the owner after this report, or null. */
export const waitingReasonOf = (report: WorkerReport) => {
  if (report.missing === true)
    return `The agent ended its turn with no report, so check if the work is done.${report.summary === "" ? "" : ` Its last message:\n\n${report.summary}`}`;

  if (report.outcome === "blocked") return report.summary;

  if (report.outcome === "failed") return `Failed: ${report.failureCause ?? report.summary}`;

  return null;
};

/**
 * Whether the agent's own report holds the thread: it ended its turn and said what it needs from the
 * owner. Else a card, an error or a sign-in holds it.
 */
export const waitsWithReport = ({
  report,
  state,
  waitingReason,
}: Pick<ThreadSummary, "report" | "state" | "waitingReason">) =>
  state === "WaitingOnYou" && report !== null && waitingReasonOf(report) === waitingReason;
