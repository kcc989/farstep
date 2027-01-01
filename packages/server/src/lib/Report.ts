import type { ThreadId } from "@farstep/contract/Ids";
import type { MessageSource } from "@farstep/contract/Run";
import {
  type Attachment,
  Entry,
  isPicture,
  type OwnerWord,
  safeFileName,
  type ThreadAsk,
  type ThreadSummary,
  type WorkerReport,
} from "@farstep/contract/Thread";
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
  result: Schema.optional(Schema.NullOr(NOT_BLANK)),
  decisions: Schema.optional(Schema.NullOr(Schema.Array(NOT_BLANK))),
  openQuestions: Schema.optional(Schema.NullOr(Schema.Array(NOT_BLANK))),
  files: Schema.optional(Schema.NullOr(Schema.Array(NOT_BLANK))),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  prUrl: Schema.optional(Schema.NullOr(Schema.String)),
  testsPassed: Schema.optional(Schema.NullOr(Schema.Number)),
  testsFailed: Schema.optional(Schema.NullOr(Schema.Number)),
  failureCause: Schema.optional(Schema.NullOr(Schema.String)),
  left: Schema.optional(Schema.NullOr(Schema.String)),
  picture: Schema.optional(Schema.NullOr(Schema.String)),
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
  const summary = textOf(given.summary) ?? textOf(given.result);

  if (summary !== null) return { ...given, summary };

  const reply = textOf(given.reply);

  if (reply === null) return null;

  if (given.outcome !== "done" || last?.outcome !== "done") return { ...given, summary: reply };

  return {
    ...given,
    summary: last.summary,
    result: last.handoff?.result ?? last.summary,
    decisions: given.decisions ?? last.handoff?.decisions,
    openQuestions: given.openQuestions ?? last.handoff?.openQuestions,
    files: given.files ?? last.handoff?.files,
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
    'Report the result of your turn, once, after your last commit: Farstep ends the turn there. `summary` tells what the work gives, and `reply` answers the owner in this chat. Give the project chat `result`, `decisions`, `openQuestions` and `files` (empty lists when none). The result doubles as the summary unless you give both. On a later turn that did not change the work, keep the previous result and lists, and give the new answer in `reply`. When the owner needs a longer answer or links, put all of it in `reply`, and write nothing ahead of the call: the owner can get that text cut short. With "done", Farstep pushes your commits and opens the pull request.',
  inputSchema: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: ["done", "blocked", "failed"],
        description:
          "done: you did all that the message asked, and not something easier, or answered it. blocked: you need something from the owner first. failed: you could not do it.",
      },
      reply: {
        type: "string",
        description:
          'Your answer in this chat, when you have reported on this work before: only what is new, most often one short sentence, such as "It merges by itself in a few minutes." for "Merge it". What the owner asked to see, such as a plan or a list, goes here whole, also in a first report. Without it, this chat shows the summary.',
      },
      result: {
        type: "string",
        description: "What the work achieved or what stopped it. Short and plain.",
      },
      decisions: {
        type: "array",
        items: { type: "string" },
        description: "Choices that affect the project or another thread, and why.",
      },
      openQuestions: {
        type: "array",
        items: { type: "string" },
        description: "Questions still to settle, one per item.",
      },
      files: {
        type: "array",
        items: { type: "string" },
        description: "Paths of relevant files changed or produced. This does not share them.",
      },
      summary: {
        type: "string",
        description:
          'One to three short sentences for an owner who does not know the code. Start with what they can do or see now, or the answer: "Photos open at once now, also in large albums.", not "Added a thumbnail cache; all 31 tests pass." Then only what they must know or do: a choice that you made, what is left out, does not work or is not proved. How it works inside, files and tests go in `body`. When blocked: the question. Omit it when your last report still stands.',
      },
      title: {
        type: "string",
        description:
          "The title of the pull request that this report opens. Omit it when the thread's title is right.",
      },
      body: {
        type: "string",
        description:
          "The text of that pull request, for its reviewer: what was wrong, what you changed and how you checked it. Without it, the summary is used.",
      },
      prUrl: { type: "string", description: "The address of the pull request, if there is one." },
      testsPassed: { type: "integer", description: "Omit when you ran no tests." },
      testsFailed: { type: "integer", description: "Omit when you ran no tests." },
      failureCause: { type: "string", description: "Only when blocked or failed: why." },
      picture: {
        type: "string",
        description:
          "The path of one picture that you showed with `share_files`, for the project chat. Only when the owner must see it there to decide, such as designs to choose from, or asked there to see it. Omit it for proof that the work is right: your pictures stay in this thread, and the project chat links to them.",
      },
      left: {
        type: "string",
        description: "Only when Farstep says that your context is full: the work that is left.",
      },
    },
    required: ["outcome", "result", "decisions", "openQuestions", "files"],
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
    handoff: {
      result: given.result ?? given.summary,
      decisions: given.decisions ?? [],
      openQuestions: given.openQuestions ?? [],
      files: given.files ?? [],
    },
    // A model also writes a branch here.
    prUrl: PR_URL.exec(given.prUrl ?? "")?.[0] ?? linked,
    branch: null,
    testsPassed: given.testsPassed ?? null,
    testsFailed: given.testsFailed ?? null,
    failureCause: given.failureCause ?? null,
  };
};

/** A thread saved before structured reports has only its summary. */
export const handoffOf = (report: WorkerReport) =>
  report.handoff ?? { result: report.summary, decisions: [], openQuestions: [], files: [] };

export const event = (
  threadId: ThreadId,
  report: WorkerReport,
  attachments: ReadonlyArray<Attachment>,
) =>
  Entry.cases.Report.make({
    id: "",
    at: 0,
    threadId,
    report: report.missing === true ? report : { ...report, handoff: handoffOf(report) },
    attachments: [...attachments],
  });

export const forCoordinator = (report: WorkerReport) => {
  if (report.missing === true) return `No report. Last message: ${report.summary}`;

  const { result, decisions, openQuestions, files } = handoffOf(report);

  return [
    `Result: ${result}`,
    `Decisions: ${decisions.join("; ") || "none"}`,
    `Open questions: ${openQuestions.join("; ") || "none"}`,
    `Files: ${files.join(", ") || "none"}`,
    ...(report.summary === result ? [] : [`Summary: ${report.summary}`]),
  ].join("\n");
};

/** The files that the agent showed in these entries. */
export const sharedIn = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) => (Entry.guards.Assistant(entry) ? (entry.attachments ?? []) : []));

/** The picture that a report names by the path that `share_files` got. */
export const pictureAt = (shared: ReadonlyArray<Attachment>, path: string) => {
  const name = safeFileName(path.trim().split("/").at(-1) ?? "");

  return shared.findLast(
    (file) => isPicture(file) && (file.path === path.trim() || file.name === name),
  );
};

/** Turns that Farstep starts to finish the same work. The owner did not see its report yet. */
const SAME_WORK: ReadonlySet<MessageSource> = new Set([
  "auto-fix",
  "conflict",
  "review",
  "checks",
  "tool-result",
]);

/**
 * What of the turn's files goes to the project chat with the report. All pictures of all threads
 * filled it, so one goes there only when the agent chose it.
 */
export const filesOf = ({
  last,
  picture,
  reply,
  shared,
  source,
  summary,
}: {
  readonly last: WorkerReport | null;
  readonly picture: Attachment | undefined;
  readonly reply: string | null | undefined;
  /** What the agent showed in this turn. */
  readonly shared: ReadonlyArray<Attachment>;
  readonly source: MessageSource | undefined;
  readonly summary: string;
}): Pick<WorkerReport, "files" | "morePictures" | "reply"> => {
  const goesOn =
    last !== null && (last.summary === summary || (source !== undefined && SAME_WORK.has(source)));

  const before = goesOn ? (last.files ?? []) : [];

  const chosen = picture === undefined ? before.filter(isPicture) : [picture];

  const files = [
    ...chosen,
    ...before.filter((file) => !isPicture(file)),
    ...shared.filter((file) => !isPicture(file)),
  ];

  const pictures = shared.filter(
    (file) => isPicture(file) && !chosen.some(({ path }) => path === file.path),
  );

  const more = pictures.length === 0 && goesOn ? (last.morePictures ?? 0) : pictures.length;

  if (files.length === 0) return more === 0 ? {} : { morePictures: more };

  const shown = more === 0 ? { files } : { files, morePictures: more };
  const answer = textOf(reply);
  const brings = picture !== undefined || shared.some((file) => !isPicture(file));

  // The old summary says nothing about these files.
  return answer !== null && brings && last?.summary === summary
    ? { ...shown, reply: answer }
    : shown;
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

/** Each project chat turn reads these for every open thread, so they stay short. */
const WORDS_KEPT = 3;
const WORDS_LIMIT = 300;

const short = (text: string) => text.replaceAll(/\s+/g, " ").trim().slice(0, WORDS_LIMIT);

/** What the owner says with this entry, or null. `ask` is the question that the thread shows. */
const wordOf = (entry: Entry, ask: ThreadAsk | undefined): OwnerWord | null => {
  if (Entry.guards.User(entry))
    // A question from the project chat gets its answer there and changes no work.
    return entry.relayed !== undefined ||
      entry.unanswered === true ||
      entry.forwarded?.question === true
      ? null
      : {
          id: entry.requestId ?? entry.id,
          question: null,
          text: short(entry.text) || "(only files or comments)",
        };

  const answered = Entry.guards.McpInputDone(entry)
    ? { card: entry.inputId, id: entry.inputId }
    : Entry.guards.ApprovalDone(entry)
      ? { card: entry.approvalId, id: `appr-${entry.approvalId}` }
      : null;

  if (answered === null || !("said" in entry) || entry.said === undefined) return null;

  return {
    id: answered.id,
    question: ask?.id === answered.card ? short(ask.text) : null,
    text: short(entry.said),
  };
};

/** The owner's words since the last report with those of this entry, or null when it has none. */
export const withWord = (
  { ask, since = [] }: Pick<ThreadSummary, "ask" | "since">,
  entry: Entry,
): ReadonlyArray<OwnerWord> | null => {
  const word = wordOf(entry, ask);

  return word === null ? null : [...since, word].slice(-WORDS_KEPT);
};

/** The words that a new report does not know of: the agent has not read them yet. */
export const unreadWords = (
  { since = [] }: Pick<ThreadSummary, "since">,
  queue: ReadonlyArray<{ readonly requestId: string }>,
) => since.filter(({ id }) => queue.some(({ requestId }) => requestId === id));

/** What the owner said after the report, for an agent that reads the report. Empty: nothing. */
export const sinceText = ({ report, since = [] }: Pick<ThreadSummary, "report" | "since">) =>
  report === null || since.length === 0
    ? ""
    : `After this report, the owner ${since
        .map(({ question, text }) =>
          question === null
            ? `said "${text}"`
            : `answered the question "${question}" with "${text}"`,
        )
        .join(", then ")}.`;
