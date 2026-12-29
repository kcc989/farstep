import { Entry } from "@farstep/contract/Thread";
import * as Speaker from "./Speaker.ts";

/**
 * A thread as another agent of its project reads it: what people and the agent wrote, without
 * the steps. The newest part comes first out of storage, so a long thread is read in pieces.
 */

/** One message is cut here: a long paste must not hide the messages around it. */
const MESSAGE_LIMIT = 3000;

/** And the message that it answers here. */
const REPLY_LIMIT = 300;

/** One read gives about this many characters. */
const READ_LIMIT = 14_000;

export interface Line {
  readonly id: number;
  readonly text: string;
}

const files = (list: ReadonlyArray<{ readonly path: string }> | undefined) =>
  list === undefined || list.length === 0
    ? ""
    : `\n(files: ${list.map((file) => file.path).join(", ")})`;

const cut = (text: string) =>
  text.length <= MESSAGE_LIMIT ? text : `${text.slice(0, MESSAGE_LIMIT)} [cut]`;

const answered = (text: string | undefined) => (text === undefined ? "" : `Owner: ${cut(text)}`);

/** Text that is not from a person here keeps marks on its lines, so it cannot pose as one. */
const foreign = (text: string, marked: boolean) => (marked ? Speaker.quoted(text) : text);

/** The entry as one message. Empty for a step, which only its own thread needs. */
export const said = (entry: Entry) =>
  Entry.match(entry, {
    User: (value) =>
      `${Speaker.headOf(value)}${foreign(cut(value.text), Speaker.speakerOf(value).kind === "update")}${
        // Another thread reads this: "your message" would be wrong there.
        value.replyTo === undefined
          ? ""
          : `\n(in reply to: ${Speaker.quoted(value.replyTo.text.slice(0, REPLY_LIMIT))})`
      }${
        (value.forwarded?.note ?? "") === ""
          ? ""
          : `\n(project chat adds: ${Speaker.quoted(value.forwarded?.note ?? "")})`
      }${files(value.attachments)}`,
    Assistant: (value) => `Agent: ${cut(value.text)}${files(value.attachments)}`,
    Report: (value) =>
      `Report of thread ${value.threadId}: ${Speaker.quoted(cut(value.report.summary))}`,
    Message: (value) =>
      `Message ${value.direction === "in" ? "from" : "to"} ${value.project === undefined ? "thread" : "the project"} "${value.title}": ${foreign(cut(value.text), value.direction === "in")}`,
    Routed: (value) => `Agent ${value.action} the thread "${value.title}" (id ${value.threadId}).`,
    Artifact: (value) => `Agent saved the artifact "${value.title}" (${value.artifactId}).`,
    Notice: () => "",
    Thinking: () => "",
    ToolCall: () => "",
    ToolResult: () => "",
    StateChanged: () => "",
    McpInput: (value) =>
      value.tool === "ask_owner"
        ? `Agent asked: ${cut(value.requests.map((request) => request.message).join("\n"))}`
        : "",
    McpInputDone: (value) => answered(value.said),
    McpApp: () => "",
    Approval: (value) => (value.card === undefined ? "" : `Agent asked: ${value.card.question}`),
    ApprovalDone: (value) => answered(value.said),
  });

export const linesOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<Line> =>
  entries.flatMap((entry) => {
    const text = said(entry);

    return text === "" ? [] : [{ id: Number(entry.id), text }];
  });

/** The newest lines that fit in one read, and whether they are all of `lines`. */
export const newest = (lines: ReadonlyArray<Line>) => {
  let size = 0;

  const over = lines.findLastIndex((line) => {
    size += line.text.length;

    return size > READ_LIMIT;
  });

  // The newest one always goes, however long it is.
  const kept = over === lines.length - 1 ? lines.slice(-1) : lines.slice(over + 1);

  return { kept, full: kept.length < lines.length };
};
