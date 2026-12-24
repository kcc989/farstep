import { Entry, type WorkerReport } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * A worker's report on its turn. The agent gives it with the tool `work_report` of the
 * `project` server, so the server checks its form and the agent hears of a mistake while it
 * can still correct it. An agent whose prompt is from before the tool writes a
 * `farstep-report` block. A turn with neither has no report, and never counts as done.
 */
export const REPORT_TOOL = "work_report";

const NOT_BLANK = Schema.String.check(Schema.isPattern(/\S/));

export const Submitted = Schema.Struct({
  outcome: Schema.Literals(["done", "blocked", "failed"]),
  summary: NOT_BLANK,
  title: Schema.optional(Schema.NullOr(Schema.String)),
  body: Schema.optional(Schema.NullOr(Schema.String)),
  prUrl: Schema.optional(Schema.NullOr(Schema.String)),
  testsPassed: Schema.optional(Schema.NullOr(Schema.Number)),
  testsFailed: Schema.optional(Schema.NullOr(Schema.Number)),
  failureCause: Schema.optional(Schema.NullOr(Schema.String)),
});

export type Submitted = typeof Submitted.Type;

/** The report as a thread keeps it until its turn ends. */
export const Kept = Schema.Struct({ requestId: Schema.String, report: Submitted });

export const TOOL = {
  name: REPORT_TOOL,
  description:
    "Report the result of your turn to the owner and the project chat. Call it once at the end of every turn, after your last commit: Farstep ends your turn there and shows the summary in this chat too. When the owner needs more than a summary, such as the answer to a question, write that whole message ahead of the call, in the same step; this chat then shows it in place of the summary. When the outcome is done, Farstep pushes your commits and opens the pull request if there is none yet, so you need no other call for that. If you did more work after a call, call it again: the last one counts.",
  inputSchema: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: ["done", "blocked", "failed"],
        description:
          "done: you did what the message asked, or answered it. blocked: you need something from the owner first. failed: you could not do it.",
      },
      summary: {
        type: "string",
        description:
          "What the owner reads about this thread in the project chat, so write it for a person who has not seen your work: two to four short, plain sentences. Start with the result: what works now, or the answer to the question. Then, in a few words, how you checked it, and only what the owner must know, decide or do: a limit, a choice that you made for them, a restart, or a check that did not run. Leave out your steps, the setup of your workspace, lists of files, names in code and test counts, unless the owner asked for them; the pull request and the tests have their own fields. It replaces your last report, so when a turn adds little, such as checks that passed, keep what the last report said and add that. When blocked: the question for the owner.",
      },
      title: {
        type: "string",
        description:
          "The title of the pull request that this report opens. Omit it when the thread's title says the same, or when the pull request is open.",
      },
      body: {
        type: "string",
        description:
          "The text of the pull request that this report opens, for its reviewer: what was wrong or missing, what you changed, and how you checked it. Omit it for a small change: the summary is used.",
      },
      prUrl: { type: "string", description: "The address of the pull request, if there is one." },
      testsPassed: { type: "integer", description: "Omit when you ran no tests." },
      testsFailed: { type: "integer", description: "Omit when you ran no tests." },
      failureCause: { type: "string", description: "Only when blocked or failed: why." },
    },
    required: ["outcome", "summary"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false },
};

const REPORT_FENCE = /```farstep-report\s*([\s\S]*?)```/;

const PR_URL = /https:\/\/[^\s)]+\/(?:pull|-\/merge_requests)\/\d+/;

/** The text a worker shows, without its report block. */
export const withoutReportBlock = (text: string) => text.replace(REPORT_FENCE, "").trim();

/** The block of an agent whose prompt is from before the tool. */
const Block = Schema.Struct({ ...Submitted.fields, summary: Schema.optional(Schema.String) });

const blockOf = (text: string) =>
  Option.fromNullishOr(REPORT_FENCE.exec(text)?.[1]).pipe(
    Option.flatMap((json) => Schema.decodeUnknownOption(Schema.fromJsonString(Block))(json)),
    Option.getOrNull,
  );

/** The report of a turn, from the tool call that reported it and the turn's last text. */
export const reportOf = (submitted: Submitted | null, text: string): WorkerReport => {
  const given = submitted ?? blockOf(text);
  const prose = withoutReportBlock(text);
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
    summary: given.summary ?? prose,
    // A model also writes a branch here.
    prUrl: PR_URL.exec(given.prUrl ?? "")?.[0] ?? linked,
    branch: null,
    testsPassed: given.testsPassed ?? null,
    testsFailed: given.testsFailed ?? null,
    failureCause: given.failureCause ?? null,
  };
};

/**
 * Whether the thread's chat needs the report's summary as the agent's last message. Not when the
 * agent wrote one in the step of its report, or after it.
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
    .some((entry) => Entry.guards.Assistant(entry) && entry.text.trim() !== "");
};

/** Why a thread waits for the owner after this report, or null. */
export const waitingReasonOf = (report: WorkerReport) => {
  if (report.missing === true)
    return `The agent ended its turn with no report, so check if the work is done.${report.summary === "" ? "" : ` Its last message:\n\n${report.summary}`}`;

  if (report.outcome === "blocked") return report.summary;

  if (report.outcome === "failed") return `Failed: ${report.failureCause ?? report.summary}`;

  return null;
};
