import type { AsideTurn } from "@farstep/contract/Api";
import { Entry, type ReplyTo } from "@farstep/contract/Thread";
import { abbreviated } from "./Abbreviate.ts";
import * as Reactions from "./Reactions.ts";
import { quoted } from "./Speaker.ts";

/**
 * The message that a person answers with Reply. It is stored beside their words and never in them,
 * so clients can link to it, and nothing takes quoted text for what the person said.
 */

/** Of the answered message, in characters. */
const TEXT_LIMIT = 2_000;

/** Of an answer from a side chat: the agent has it nowhere else. */
const ASIDE_LIMIT = 12_000;

/** Of it in a conversation that is told again, where the message itself is often there too. */
const TOLD_LIMIT = 300;

const speakerOf = (entry: Entry): Pick<ReplyTo, "from" | "threadId"> =>
  Entry.guards.Report(entry) || Entry.guards.Message(entry)
    ? { from: "thread", threadId: entry.threadId }
    : { from: Entry.guards.User(entry) ? "person" : "agent" };

const filesOf = (entry: Entry) =>
  Entry.guards.User(entry) || Entry.guards.Assistant(entry) || Entry.guards.Report(entry)
    ? (entry.attachments ?? []).map((file) => file.name).join(", ")
    : "";

/** What a reply to this entry keeps of it. Null when it is not a message. */
export const of = (entry: Entry): ReplyTo | null => {
  const text = Reactions.textOf(entry);

  return text === null
    ? null
    : {
        id: entry.id,
        ...speakerOf(entry),
        text: abbreviated(text.trim() || filesOf(entry), TEXT_LIMIT),
      };
};

/**
 * What a message keeps of the side chat that it passes on. It counts as an agent's words: the
 * person read it, but did not write it, so it says yes to nothing for them.
 */
export const ofAside = ({ answer, question }: AsideTurn): ReplyTo => ({
  from: "agent",
  aside: true,
  text: abbreviated(`${answer.trim()}\n\n(The question was: ${question.trim()})`, ASIDE_LIMIT),
});

/** The field of a message that has one. */
export const kept = (replyTo: ReplyTo | null | undefined) =>
  replyTo === null || replyTo === undefined ? {} : { replyTo };

/** The same for a message that goes to another chat, where the id names something else. */
export const passedOn = (replyTo: ReplyTo | undefined) => {
  if (replyTo === undefined) return undefined;

  const { id: _there, ...rest } = replyTo;

  return rest;
};

/** An entry copied to another transcript, whose entries have the new ids in `ids`. */
export const copied = (entry: Entry, ids: ReadonlyMap<string, string>): Entry => {
  if (!Entry.guards.User(entry) || entry.replyTo?.id === undefined) return entry;

  const { id: before, ...rest } = entry.replyTo;
  const id = ids.get(before);

  return { ...entry, replyTo: id === undefined ? rest : { ...rest, id } };
};

const whose = ({ aside, from, threadId }: ReplyTo, elsewhere: boolean) =>
  aside === true
    ? "an answer that another agent gave the person in a side chat, after a look at this conversation and the code"
    : from === "thread"
      ? `a message from thread ${threadId ?? "of this project"}`
      : from === "person"
        ? "a person's own message"
        : elsewhere
          ? "a message of the project chat's agent"
          : "your message";

/** A person's words with what they answer, for the agent. A command stays alone: a CLI reads it so. */
export const withReply = (words: string, replyTo: ReplyTo | undefined, elsewhere = false) =>
  replyTo === undefined || words.startsWith("/")
    ? words
    : `${words}\n\n<in-reply-to>\nThe message above ${replyTo.aside === true ? "passes on" : "answers"} ${whose(replyTo, elsewhere)}:\n> ${quoted(replyTo.text)}\n</in-reply-to>`;

/** The same for a conversation that is told again. Empty with no reply. */
export const told = (replyTo: ReplyTo | undefined, elsewhere: boolean) =>
  replyTo === undefined
    ? ""
    : `\n(in reply to ${whose(replyTo, elsewhere)}: ${quoted(abbreviated(replyTo.text, TOLD_LIMIT))})`;
