import { Entry, type Forwarded } from "@farstep/contract/Thread";
import { abbreviated, resultOf } from "./Abbreviate.ts";
import * as Prompt from "./Prompt.ts";
import * as Replies from "./Replies.ts";
import * as Report from "./Report.ts";
import * as Speaker from "./Speaker.ts";

/**
 * A thread's conversation as text for a model that has not seen it: the whole of it for a new
 * session (Thread.carryOf), or its recent part for a turn in a new context (`recentOf`).
 */

/** A message in its parts: when it is too long, only its words are cut, never who wrote it. */
interface Saying {
  readonly head: string;
  readonly words: string;
  /** Not the words of a person here or of this agent. */
  readonly foreign: boolean;
  readonly tail: string;
}

/** What the project chat did with a person's message. A question is told, not asked again. */
const passedOn = (forwarded: Forwarded | undefined) =>
  forwarded === undefined
    ? ""
    : `${forwarded.question === true ? "\n(The project chat passed this on as a question about the work.)" : ""}${
        forwarded.note === ""
          ? ""
          : `\nNote from the project chat: ${Speaker.quoted(forwarded.note)}`
      }`;

const sayingOf = (entry: Entry): Saying | null => {
  if (Entry.guards.User(entry))
    return {
      head: Speaker.headOf(entry),
      words: entry.text,
      foreign: Speaker.speakerOf(entry).kind === "update",
      tail: `${(entry.attachments ?? []).map((file) => `\n(with the file ${file.path})`).join("")}${Replies.told(entry.replyTo, entry.forwarded !== undefined)}${passedOn(entry.forwarded)}`,
    };

  if (Entry.guards.Assistant(entry))
    return {
      head: `${entry.shell === true ? "Output of the owner's command" : "You"}: `,
      words: entry.text,
      foreign: false,
      tail: (entry.attachments ?? []).map((file) => `\n(you shared ${file.path})`).join(""),
    };

  if (Entry.guards.Message(entry))
    return {
      head: `${entry.direction === "in" ? "Message from" : "Message to"} ${entry.project === undefined ? "thread" : "the project"} "${entry.title}": `,
      words: entry.text,
      foreign: entry.direction === "in",
      tail: "",
    };

  return null;
};

const same = (text: string) => text;

/** The message as text. `cut` shortens its words; what it cuts open gets its marks again. */
const written = ({ foreign, head, tail, words }: Saying, cut: (text: string) => string = same) =>
  `${head}${foreign ? Speaker.quoted(cut(Speaker.quoted(words))) : cut(words)}${tail}`;

const saidIn = (entry: Entry): ReadonlyArray<string> => {
  const saying = sayingOf(entry);

  return saying === null ? [] : [written(saying)];
};

/** Of one tool result, in characters. */
const RESULT_LIMIT = 500;

/** Of the last tool result: the verdict of a test or a build stands at its end. */
const LAST_RESULT_LIMIT = 2_000;

type ToolResult = Extract<Entry, { _tag: "ToolResult" }>;

const labelOf = (result: ToolResult) => (result.isError ? "Tool error: " : "Tool result: ");

const resultLine = (result: ToolResult, limit: number) =>
  `${labelOf(result)}${resultOf(result.output, limit)}`;

/** The most of each step or report, in characters. */
export interface LineLimits {
  readonly input: number;
  readonly result: number;
  readonly report: number;
}

const SHORT: LineLimits = { input: 300, result: RESULT_LIMIT, report: 500 };

/** The conversation as text, one item for each entry that says something. */
export const conversationLines = (entries: ReadonlyArray<Entry>, limits: LineLimits = SHORT) =>
  entries.flatMap((entry): ReadonlyArray<string> =>
    Entry.match(entry, {
      User: saidIn,
      Assistant: (value) => [
        ...saidIn(value),
        ...(value.reactions ?? []).map(
          (item) => `${item.author?.name ?? "Owner"} reacted to that with ${item.emoji}.`,
        ),
      ],
      Thinking: () => [],
      ToolCall: (value) => [`You called ${value.name}: ${value.input.slice(0, limits.input)}`],
      ToolResult: (value) => [resultLine(value, limits.result)],
      Routed: (value) => [`You ${value.action} thread "${value.title}".`],
      Report: (value) => [
        `Report from thread ${value.threadId} (${value.report.outcome}): ${Speaker.quoted(Report.forCoordinator(value.report).slice(0, limits.report))}`,
      ],
      Message: saidIn,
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

interface Item {
  readonly entry: Entry;
  readonly text: string;
}

const itemsOf = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry): ReadonlyArray<Item> => {
    const text = conversationLines([entry]).join("\n\n");

    return text === "" ? [] : [{ entry, text }];
  });

/** An entry in at most about `limit` characters. A message keeps its speaker and what goes with it. */
const fitted = (
  { entry, text }: Item,
  limit: number,
  cut: (text: string, limit: number) => string = abbreviated,
) => {
  if (text.length <= limit) return text;

  if (Entry.guards.ToolResult(entry)) return resultLine(entry, limit - labelOf(entry).length);

  const saying = sayingOf(entry);

  if (saying === null) return cut(text, limit);

  const reactions = conversationLines([entry]).slice(1);
  const rest = `${saying.tail}${reactions.map((line) => `\n\n${line}`).join("")}`;
  const room = Math.max(MIN_WORDS, limit - saying.head.length - rest.length);

  return written({ ...saying, tail: rest }, (words) => cut(words, room));
};

const asks = ({ entry }: Item) => Entry.guards.User(entry) && Speaker.isRequest(entry);

/** What a person told the agent: a request, or the answer to a question on a card. */
const isTold = (item: Item) =>
  asks(item) || (Entry.guards.User(item.entry) && item.entry.relayed === "answer");

/**
 * Where the last and the first request of a person are. When no person wrote, it is the
 * message that started the thread, whoever sent it.
 */
const requestsIn = (items: ReadonlyArray<Item>) => {
  const first = items.findIndex(asks);

  return first < 0 ? [originOf(items)] : [items.findLastIndex(asks), first];
};

const originOf = (items: ReadonlyArray<Item>) =>
  items.findIndex(
    ({ entry }) =>
      Entry.guards.User(entry) || (Entry.guards.Message(entry) && entry.direction === "in"),
  );

/** What stays of a message's words, however little room there is. */
const MIN_WORDS = 40;

/**
 * The entries before the message that a turn answers, and those after it: a message from a thread
 * goes into the transcript when it comes, while the turn before it still works. It is stored
 * without the line that names its sender.
 */
export const aroundMessage = (entries: ReadonlyArray<Entry>, text: string) => {
  const own = entries.findLastIndex(
    (entry) =>
      (Entry.guards.User(entry) && entry.text === text) ||
      (Entry.guards.Message(entry) && entry.direction === "in" && text.endsWith(entry.text)),
  );

  return own < 0
    ? { before: entries, after: [] }
    : { before: entries.slice(0, own), after: entries.slice(own + 1) };
};

const RECENT_HEAD =
  "These are the recent turns of this chat, oldest first. Older turns may be missing. Check project memory for decisions or use `search_history`. A long tool result is cut; `search_history` with its event number gives all of it.";

const RECENT: LineLimits = { input: 1_000, result: 4_000, report: 4_000 };

const recentLines = (entries: ReadonlyArray<Entry>) =>
  entries
    .flatMap((entry) => {
      const own = conversationLines([entry], RECENT);

      return Entry.guards.ToolResult(entry) && entry.output.length > RECENT.result
        ? own.map((line) => `(Event ${entry.id}) ${line}`)
        : own;
    })
    .join("\n\n");

/** The recent turns for a new session of the project chat (lib/Turns.ts), with their steps. */
export const recentOf = (
  entries: ReadonlyArray<Entry>,
  /** Above this many characters, only what matters most of them (`carried`). */
  limit = Number.POSITIVE_INFINITY,
) => {
  const said = recentLines(entries);

  return said === ""
    ? ""
    : `<recent-turns>\n${RECENT_HEAD}\n\n${said.length > limit ? carried(entries, limit) : said}\n</recent-turns>\n\n`;
};

/**
 * Stands where one turn ends and the next starts. `bin/chat-turn` sends each part as a block of its
 * own, so that the next session reads the turns before it from the provider's cache.
 */
export const PART = "\u001E";

export const withoutParts = (text: string) => text.replaceAll(PART, "");

/** The same text as `recentOf`, in parts. A part never changes when turns come after it. */
export const recentParts = (turns: ReadonlyArray<ReadonlyArray<Entry>>, limit: number) => {
  const head = `<recent-turns>\n${RECENT_HEAD}\n\n`;
  const tail = "</recent-turns>\n\n";
  const end = `\n\n${PART}`;
  const said: Array<string> = [];
  let room = limit - Prompt.bytes(head + tail);

  // Memory can be down for many turns. Stop at the first whole turn that no longer fits,
  // except that even a single enormous turn should leave its request and outcome.
  for (let i = turns.length - 1; i >= 0; i--) {
    const text = withoutParts(recentLines(turns[i] ?? []));

    if (text === "") continue;

    const size = Prompt.bytes(text) + end.length;

    if (size > room) {
      if (said.length === 0) said.push(Prompt.fitted(text, room - end.length) + end);
      break;
    }

    said.push(text + end);
    room -= size;
  }

  return said.length === 0 ? "" : head + said.toReversed().join("") + tail;
};

/** How much of an earlier conversation a new session gets, in characters (about 15K tokens). */
export const CARRY_LIMIT = 60_000;

/** How the text of an earlier conversation starts. */
export const CARRY_OPEN = "<earlier-conversation>";

export const earlierText = (head: string, body: string) =>
  `${CARRY_OPEN}\n${head}\n\n${body}\n</earlier-conversation>\n\n`;

/** The most of one entry when not all fits, so that one pasted log does not take all the room. */
const ENTRY_SHARE = 1 / 6;

const isStep = (entry: Entry) => Entry.guards.ToolCall(entry) || Entry.guards.ToolResult(entry);

/**
 * The conversation for a session that has not seen it. All of it when it fits. Else what the
 * work cannot go on without comes first: the last and the first request of a person, the last
 * answer, the last result, the message that started the thread and the last update. Then what
 * people said, in at most half of the room that is left, the messages from the newest back, and
 * the tool steps. A line stands where something is left out.
 */
export const carried = (entries: ReadonlyArray<Entry>, limit = CARRY_LIMIT) => {
  const lastResult = entries.findLast(Entry.guards.ToolResult);

  const items = itemsOf(entries).map((item) =>
    item.entry === lastResult ? { ...item, text: resultLine(lastResult, LAST_RESULT_LIMIT) } : item,
  );

  const whole = items.map(({ text }) => text).join("\n\n");

  if (whole.length <= limit) return whole;

  const kept = new Map<number, string>();
  const share = Math.floor(limit * ENTRY_SHARE);
  let room = limit;

  /** Keep an entry, or say that there is no room for it. */
  const keep = (at: number, item: Item) => {
    if (kept.has(at)) return true;

    const short = fitted(item, share);

    if (short.length + 2 > room) return false;

    kept.set(at, short);
    room -= short.length + 2;

    return true;
  };

  // What matters most comes first, for when the room ends.
  const needed = [
    ...requestsIn(items),
    items.findLastIndex(({ entry }) => Entry.guards.Assistant(entry)),
    items.findIndex(({ entry }) => entry === lastResult),
    originOf(items),
    items.findLastIndex(({ entry }) => Entry.guards.User(entry)),
  ];

  for (const at of needed) {
    const item = items[at];

    if (item !== undefined) keep(at, item);
  }

  const newestFirst = [...items.entries()].toReversed();
  const half = room / 2;

  for (const [at, item] of newestFirst)
    if (isTold(item) && (room <= half || !keep(at, item))) break;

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
  "The conversation is too long to give in full. You have the first request, the newest requests and messages, and the last result. For a message that is left out, read this thread with the tool `thread_read` of the `project` server, when you have it.";
