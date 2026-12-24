import { Entry } from "@farstep/contract/Thread";
import { abbreviated, resultOf } from "./Abbreviate.ts";
import * as Team from "./Team.ts";

/**
 * A thread's conversation as text for a model that has not seen it: the whole of it for a new
 * session (Thread.carryOf), or its recent part for a turn in a new context (`recentOf`).
 */

/** Of one tool result, in characters. */
const RESULT_LIMIT = 500;

/** Of the last tool result: the verdict of a test or a build stands at its end. */
const LAST_RESULT_LIMIT = 2_000;

type ToolResult = Extract<Entry, { _tag: "ToolResult" }>;

const labelOf = (result: ToolResult) => (result.isError ? "Tool error: " : "Tool result: ");

const resultLine = (result: ToolResult, limit: number) =>
  `${labelOf(result)}${resultOf(result.output, limit)}`;

/** The conversation as text, one item for each entry that says something. */
export const conversationLines = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry): ReadonlyArray<string> =>
    Entry.match(entry, {
      User: (value) => [
        `${
          value.author === undefined
            ? `Owner: ${value.text}`
            : Team.withAuthor(value.text, value.author)
        }${(value.attachments ?? []).map((file) => `\n(with the file ${file.path})`).join("")}`,
      ],
      Assistant: (value) => [
        `${value.shell === true ? "Output of the owner's command" : "You"}: ${value.text}${(value.attachments ?? []).map((file) => `\n(you shared ${file.path})`).join("")}`,
        ...(value.reactions ?? []).map(
          (item) => `${item.author?.name ?? "Owner"} reacted to that with ${item.emoji}.`,
        ),
      ],
      Thinking: () => [],
      ToolCall: (value) => [`You called ${value.name}: ${value.input.slice(0, 300)}`],
      ToolResult: (value) => [resultLine(value, RESULT_LIMIT)],
      Routed: (value) => [`You ${value.action} thread "${value.title}".`],
      Report: (value) => [`Report from a thread: ${value.report.summary.slice(0, 500)}`],
      Message: (value) => [
        `${value.direction === "in" ? "Message from" : "Message to"} thread "${value.title}": ${value.text}`,
      ],
      StateChanged: () => [],
      Artifact: (value) => [`You saved artifact "${value.title}" (${value.artifactId}).`],
      Notice: (value) => [`Notice: ${value.text}`],
      McpInput: () => [],
      McpInputDone: () => [],
      McpApp: () => [],
      Approval: () => [],
      ApprovalDone: () => [],
    }),
  );

/** How much of the recent conversation a fresh turn carries, in characters (about 10K tokens). */
export const RECENT_LIMIT = 40_000;

/** How many of the newest entries `recentOf` gets: storage reads no more of a long chat. */
export const RECENT_ENTRIES = 400;

/**
 * The entries before the message that a turn answers: the model gets that one as its prompt.
 * A message from a thread is stored without the line that names its sender.
 */
export const beforeMessage = (entries: ReadonlyArray<Entry>, text: string) => {
  const own = entries.findLastIndex(
    (entry) =>
      (Entry.guards.User(entry) && entry.text === text) ||
      (Entry.guards.Message(entry) && entry.direction === "in" && text.endsWith(entry.text)),
  );

  return own < 0 ? entries : entries.slice(0, own);
};

const RECENT_HEAD =
  "This is the recent part of the project chat, oldest first. Older turns are not shown: what lasts is in project memory, the thread list and the threads' reports. Save to memory what a later turn will need.";

/**
 * The recent conversation for a turn that starts in a new context (`TurnContext.freshTurns`):
 * whole entries from the newest back, up to `RECENT_LIMIT` characters, without tool steps.
 */
export const recentOf = (entries: ReadonlyArray<Entry>, limit = RECENT_LIMIT) => {
  const lines = conversationLines(
    entries.filter((entry) => !Entry.guards.ToolCall(entry) && !Entry.guards.ToolResult(entry)),
  );

  const kept: Array<string> = [];
  let size = 0;

  for (const line of lines.toReversed()) {
    // The newest line always goes, cut to the limit if it must be.
    const text = kept.length === 0 && line.length > limit ? line.slice(-limit) : line;

    if (kept.length > 0 && size + text.length > limit) break;

    kept.push(text);
    size += text.length + 2;
  }

  if (kept.length === 0) return "";

  const left = kept.length < lines.length ? "(Older turns left out.)\n\n" : "";

  return `<recent-conversation>\n${RECENT_HEAD}\n\n${left}${kept.toReversed().join("\n\n")}\n</recent-conversation>\n\n`;
};

/** How much of an earlier conversation a new session gets, in characters (about 15K tokens). */
export const CARRY_LIMIT = 60_000;

/** The most of one entry when not all fits, so that one pasted log does not take all the room. */
const ENTRY_SHARE = 1 / 6;

const isStep = (entry: Entry) => Entry.guards.ToolCall(entry) || Entry.guards.ToolResult(entry);

/**
 * The conversation for a session that has not seen it. All of it when it fits. Else what the
 * work cannot go on without comes first: the last and the first request, the last answer and the
 * last result. Then the messages from the newest back, and then the tool steps. A line stands
 * where something is left out.
 */
export const carried = (entries: ReadonlyArray<Entry>, limit = CARRY_LIMIT) => {
  const lastResult = entries.findLast(Entry.guards.ToolResult);

  const items = entries.flatMap((entry) => {
    const text =
      entry === lastResult
        ? resultLine(lastResult, LAST_RESULT_LIMIT)
        : conversationLines([entry]).join("\n\n");

    return text === "" ? [] : [{ entry, text }];
  });

  const whole = items.map(({ text }) => text).join("\n\n");

  if (whole.length <= limit) return whole;

  const kept = new Map<number, string>();
  const share = Math.floor(limit * ENTRY_SHARE);
  let room = limit;

  /** Keep an entry, or say that there is no room for it. */
  const keep = (at: number, { entry, text }: (typeof items)[number]) => {
    if (kept.has(at)) return true;

    const short =
      text.length > share && Entry.guards.ToolResult(entry)
        ? resultLine(entry, share - labelOf(entry).length)
        : abbreviated(text, share);

    if (short.length + 2 > room) return false;

    kept.set(at, short);
    room -= short.length + 2;

    return true;
  };

  // What matters most comes first, for when the room ends.
  const needed = [
    items.findLastIndex(({ entry }) => Entry.guards.User(entry)),
    items.findLastIndex(({ entry }) => Entry.guards.Assistant(entry)),
    items.findIndex(({ entry }) => Entry.guards.User(entry)),
    items.findIndex(({ entry }) => entry === lastResult),
  ];

  for (const at of needed) {
    const item = items[at];

    if (item !== undefined) keep(at, item);
  }

  const newestFirst = [...items.entries()].toReversed();

  for (const steps of [false, true])
    for (const [at, item] of newestFirst)
      if (isStep(item.entry) === steps && !keep(at, item)) break;

  const out: Array<string> = [];
  let missing = 0;

  const markMissing = () => {
    if (missing > 0) out.push(`(${missing} ${missing === 1 ? "entry" : "entries"} left out here.)`);

    missing = 0;
  };

  for (const at of items.keys()) {
    const text = kept.get(at);

    if (text === undefined) missing += 1;
    else {
      markMissing();
      out.push(text);
    }
  }

  markMissing();

  return `${CARRY_HEAD}\n\n${out.join("\n\n")}`;
};

const CARRY_HEAD =
  "The conversation is too long to give in full. You have the first request, the newest messages and the last result. For a message that is left out, read this thread with the tool `thread_read` of the `project` server, when you have it.";
