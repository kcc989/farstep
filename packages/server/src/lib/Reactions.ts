import type { Author, Entry, Reaction } from "@farstep/contract/Thread";
import { Entry as Entries } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { plainName } from "./Team.ts";

/**
 * What an agent learns of the emoji people put on its messages. A plain yes or no to a
 * question it just asked is an answer and starts its next turn (`answers`). Any other
 * reaction goes ahead of the next message (`block`), so a heart costs no turn.
 */

/** The agent's own mark for "I have seen this, the answer takes a while". It goes when the answer is there. */
export const SEEN = "👀";

/** A person's reaction that the agent has not heard of. */
export const News = Schema.Struct({
  entryId: Schema.String,
  emoji: Schema.String,
  userId: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
});

export type News = typeof News.Type;

/** At most this many wait for the next turn; the newest stay. */
export const NEWS_LIMIT = 20;

/** Different emoji on one message, and people on one emoji, stop here. */
const REACTIONS_LIMIT = 100;

const YES: ReadonlySet<string> = new Set(["👍", "✅"]);
const NO: ReadonlySet<string> = new Set(["👎", "❌"]);

/** Without the skin tone and the variation mark. */
const plain = (emoji: string) => emoji.replaceAll(/\p{Emoji_Modifier}|\uFE0F/gu, "");

const same = (reaction: Reaction, by: Reaction["by"], author: Author | undefined) =>
  reaction.by === by && reaction.author?.userId === author?.userId;

/** The reactions after one is put on or taken off. The same list when nothing changes. */
export const changed = (
  before: ReadonlyArray<Reaction>,
  reaction: Reaction,
  on: boolean,
): ReadonlyArray<Reaction> => {
  const has = before.some(
    (item) => item.emoji === reaction.emoji && same(item, reaction.by, reaction.author),
  );

  if (has === on || (on && before.length >= REACTIONS_LIMIT)) return before;

  return on
    ? [...before, reaction]
    : before.filter(
        (item) => item.emoji !== reaction.emoji || !same(item, reaction.by, reaction.author),
      );
};

/** What an entry says to a person, or null when it is not a message to react to. */
export const textOf = (entry: Entry): string | null => {
  if (Entries.guards.User(entry) || Entries.guards.Assistant(entry)) return entry.text;

  if (Entries.guards.Report(entry)) return entry.report.failureCause ?? entry.report.summary;

  return Entries.guards.Message(entry) && entry.direction === "in" ? entry.text : null;
};

/** Whether a text asks the reader something, outside of its code. */
const asks = (text: string) =>
  /[?？](?=["'”’)\]*_\s]|$)/u.test(text.replaceAll(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, " "));

/** Whether this emoji answers the question that this message asks. */
export const answers = (emoji: string, entry: Entry) => {
  const text = textOf(entry);

  return (
    text !== null &&
    !Entries.guards.User(entry) &&
    (YES.has(plain(emoji)) || NO.has(plain(emoji))) &&
    asks(text)
  );
};

const nameOf = (news: News) => (news.name === null ? "The owner" : plainName(news.name));

const QUOTE_LIMIT = 200;

/** The end of a message says best which one it was: a question stands there. */
const quote = (text: string) => {
  const line = text.replaceAll(/\s+/g, " ").trim();

  return line.length > QUOTE_LIMIT ? `…${line.slice(-QUOTE_LIMIT)}` : line;
};

const which = (entry: Entry) =>
  Entries.guards.Report(entry) || Entries.guards.Message(entry)
    ? `the message from thread ${entry.threadId}`
    : "your message";

/** The turn that an answer by emoji starts. */
export const answerText = (news: News, entry: Entry) =>
  `${nameOf(news)} answered with ${news.emoji} on ${which(entry)}: "${quote(textOf(entry) ?? "")}"

Take it as ${YES.has(plain(news.emoji)) ? "a yes" : "a no"} to what that message asked, and to nothing else. When the message asked more than one thing and the answer is not clear, ask again.`;

/** The reactions since the last turn, ahead of the next message. Empty when there are none. */
export const block = (news: ReadonlyArray<News>, entryOf: ReadonlyMap<string, Entry>) => {
  const lines = news.flatMap((item) => {
    const entry = entryOf.get(item.entryId);

    return entry === undefined
      ? []
      : [`- ${nameOf(item)} put ${item.emoji} on ${which(entry)}: "${quote(textOf(entry) ?? "")}"`];
  });

  return lines.length === 0
    ? ""
    : `<reactions>\nSince your last turn. Use them as context; they need no answer.\n${lines.join("\n")}\n</reactions>\n\n`;
};
