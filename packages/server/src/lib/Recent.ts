import { Entry, type Forwarded } from "@farstep/contract/Thread";
import { abbreviated, resultOf } from "./Abbreviate.ts";
import * as Replies from "./Replies.ts";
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
      head: `${entry.direction === "in" ? "Message from" : "Message to"} thread "${entry.title}": `,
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

/** The conversation as text, one item for each entry that says something. */
export const conversationLines = (entries: ReadonlyArray<Entry>) =>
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
      ToolCall: (value) => [`You called ${value.name}: ${value.input.slice(0, 300)}`],
      ToolResult: (value) => [resultLine(value, RESULT_LIMIT)],
      Routed: (value) => [`You ${value.action} thread "${value.title}".`],
      Report: (value) => [
        `Report from a thread: ${Speaker.quoted(value.report.summary.slice(0, 500))}`,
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

/** One message as `carried` writes it, without its reactions, in at most about `limit` characters. */
export const messageLine = (entry: Entry, limit = Number.POSITIVE_INFINITY) => {
  const saying = sayingOf(entry);

  if (saying === null) return "";

  const room = Math.max(MIN_WORDS, limit - saying.head.length - saying.tail.length);

  return written(saying, (words) => abbreviated(words, room));
};

/**
 * Where the last and the first request of a person are. When no person wrote, it is the
 * message that started the thread, whoever sent it.
 */
const requestsIn = (items: ReadonlyArray<Item>) => {
  const asks = ({ entry }: Item) => Entry.guards.User(entry) && Speaker.isRequest(entry);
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

/** How much of the recent conversation a fresh turn carries, in characters (about 10K tokens). */
export const RECENT_LIMIT = 40_000;

/** How many of the newest entries `recentOf` gets: storage reads no more of a long chat. */
export const RECENT_ENTRIES = 400;

/**
 * The entries before the message that a turn answers: the model gets that one as its prompt.
 * A message from a thread is stored without the line that names its sender.
 */
export const beforeMessage = (entries: ReadonlyArray<Entry>, text: string) =>
  aroundMessage(entries, text).before;

/**
 * The entries before the message that a turn answers, and those after it: a message from a thread
 * goes into the transcript when it comes, while the turn before it still works.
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
  "This is the recent part of the project chat, oldest first. Older turns are not shown: what lasts is in project memory, the thread list and the threads' reports. Save to memory what a later turn will need.";

/** The most of one request in `recentOf`, so that the newest entry has room beside two of them. */
const REQUEST_SHARE = 1 / 3;

/**
 * The recent conversation for a turn that starts in a new context (`TurnContext.freshTurns`),
 * without tool steps. All of it when it fits in `limit` characters. Else the first and the last
 * request of a person and the newest entry, then whole entries from the newest back.
 */
export const recentOf = (entries: ReadonlyArray<Entry>, limit = RECENT_LIMIT) => {
  const items = itemsOf(entries.filter((entry) => !isStep(entry)));
  const last = items.length - 1;
  const newest = items[last];

  if (newest === undefined) return "";

  const kept = new Map<number, string>();
  let room = limit;

  const keep = (at: number, text: string) => {
    kept.set(at, text);
    room -= text.length + 2;
  };

  const whole = items.reduce((size, { text }) => size + text.length + 2, -2) <= limit;

  if (whole) for (const [at, { text }] of items.entries()) keep(at, text);
  else {
    // The newest entry always goes, cut to its end if it must be. The agent's own last answer
    // may take all the room. Anything else leaves room for the requests.
    if (Entry.guards.Assistant(newest.entry))
      keep(
        last,
        fitted(newest, limit, (words) => ending(words, limit)),
      );

    for (const at of requestsIn(items)) {
      const item = items[at];

      if (item === undefined || at === last || kept.has(at)) continue;

      const text = fitted(item, Math.floor(limit * REQUEST_SHARE));

      if (text.length <= room) keep(at, text);
    }

    if (!kept.has(last)) keep(last, fitted(newest, room, ending));

    for (const [at, { text }] of [...items.entries()].toReversed()) {
      if (kept.has(at)) continue;

      if (text.length > room) break;

      keep(at, text);
    }
  }

  const lines = [...items.keys()].flatMap((at) => {
    const text = kept.get(at);

    if (text !== undefined) return [text];

    // One line for each gap.
    return at === 0 || kept.has(at - 1) ? ["(Older turns left out.)"] : [];
  });

  return `<recent-conversation>\n${RECENT_HEAD}\n\n${lines.join("\n\n")}\n</recent-conversation>\n\n`;
};

/** How much of an earlier conversation a new session gets, in characters (about 15K tokens). */
export const CARRY_LIMIT = 60_000;

/** The most of one entry when not all fits, so that one pasted log does not take all the room. */
const ENTRY_SHARE = 1 / 6;

const ending = (text: string, limit: number) => text.slice(-limit);

const isStep = (entry: Entry) => Entry.guards.ToolCall(entry) || Entry.guards.ToolResult(entry);

/**
 * The conversation for a session that has not seen it. All of it when it fits. Else what the
 * work cannot go on without comes first: the last and the first request of a person, the last
 * answer, the last result, the message that started the thread and the last update. Then the
 * messages from the newest back, and then the tool steps. A line stands where something is
 * left out.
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
  "The conversation is too long to give in full. You have the first and the last request, the newest messages and the last result. For a message that is left out, read this thread with the tool `thread_read` of the `project` server, when you have it.";
