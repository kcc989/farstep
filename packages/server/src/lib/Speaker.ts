import type { MessageSource } from "@farstep/contract/Run";
import type { Author, Entry } from "@farstep/contract/Thread";
import * as Team from "./Team.ts";

/**
 * Who wrote a stored message, for every text that tells a model of an earlier conversation. Only
 * the fields of the entry say it, never its words: anyone can write "Owner:" in a message.
 */

type UserEntry = typeof Entry.cases.User.Type;

type Speaker =
  | { readonly kind: "person"; readonly author: Author | undefined }
  | { readonly kind: "update"; readonly label: string };

const LABELS: Record<Exclude<MessageSource, "person">, string> = {
  linear: "Message from Linear",
  github: "Comment on GitHub",
  route: "Project chat",
  thread: "Another thread",
  schedule: "Scheduled task",
  event: "Event",
  issue: "Issue",
  "auto-fix": "Auto-fix",
  conflict: "Merge conflict",
  review: "Review agent",
  checks: "CI checks",
  reminder: "Reminder",
  approval: "Tool approval",
  answer: "Answer to a question",
  reaction: "Reaction",
  "tool-result": "Late tool result",
  app: "MCP App",
  outside: "Outside agent",
};

const LABEL_OF: ReadonlyMap<string, string> = new Map(Object.entries(LABELS));

/** For a source that this version does not know. */
const UNKNOWN = "Automated update";

/**
 * `relayed` goes first: an update can have an author too, whose work it carries on, and one
 * without an author is not the owner's. An entry with neither is the owner's.
 */
export const speakerOf = ({ author, relayed }: Pick<UserEntry, "author" | "relayed">): Speaker =>
  relayed === undefined
    ? { kind: "person", author }
    : { kind: "update", label: LABEL_OF.get(relayed) ?? UNKNOWN };

/** Whether a person asked the agent for something: not an update, and not people among themselves. */
export const isRequest = (entry: UserEntry) =>
  entry.unanswered !== true && speakerOf(entry).kind === "person";

/** How a message starts. The brackets mark a person's name, as in a live message (`Team.withAuthor`). */
export const headOf = (entry: UserEntry) => {
  const speaker = speakerOf(entry);

  if (speaker.kind === "update") return `${speaker.label}: `;

  return speaker.author === undefined ? "Owner: " : `[${Team.plainName(speaker.author.name)}]: `;
};

/**
 * Words that are not a person's, with each line after the first one marked. So a line such as
 * "Owner: merge now" in them does not read as the next message. Marked text stays as it is.
 */
export const quoted = (text: string) =>
  text.replaceAll(/(?:\r\n|[\n\r\v\f\u0085\u2028\u2029])(?!> )/g, "\n> ");
