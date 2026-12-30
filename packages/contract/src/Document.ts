import * as Schema from "effect/Schema";
import { Author, type SentComments } from "./Thread.ts";

/**
 * Documents: artifacts whose text is Markdown (`format: "markdown"`), for a plan, a report or a
 * spec. The app draws them itself, a person edits the text, which saves a new version, and
 * comments on a passage. The comments go to the agent together, as one message.
 */

/** The most characters of the passage that a comment is about. */
export const COMMENT_QUOTE_LIMIT = 400;

/** The most characters of one comment or reply. */
export const COMMENT_TEXT_LIMIT = 4000;

/** The most comments that one document keeps, resolved ones included. */
export const COMMENT_COUNT_LIMIT = 200;

/** The most replies under one comment. */
export const COMMENT_REPLY_LIMIT = 20;

export const DocumentReply = Schema.Struct({
  by: Schema.Literals(["person", "agent"]),
  /** Which person; missing outside shared projects. */
  author: Schema.optionalKey(Author),
  text: Schema.String,
  at: Schema.Number,
});

export type DocumentReply = typeof DocumentReply.Type;

/** One comment of a person on a passage of a document. */
export const DocumentComment = Schema.Struct({
  id: Schema.String,
  /** The passage as it reads, with no Markdown marks. Empty: the whole document. */
  quote: Schema.String,
  /** The same passage can be there more than once: which one it is, from 0. */
  nth: Schema.Number,
  text: Schema.String,
  /** The version that the person read. */
  version: Schema.Number,
  at: Schema.Number,
  /** Which person; missing outside shared projects. */
  author: Schema.optionalKey(Author),
  replies: Schema.Array(DocumentReply),
  /** The agent has not got the comment, or the newest reply of a person to it. */
  waiting: Schema.Boolean,
  resolved: Schema.Boolean,
});

export type DocumentComment = typeof DocumentComment.Type;

/** What a person does with the comments of a document. */
export const CommentChange = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("add"),
    quote: Schema.String,
    nth: Schema.Number,
    text: Schema.String,
    version: Schema.Number,
  }),
  Schema.Struct({ op: Schema.Literal("reply"), id: Schema.String, text: Schema.String }),
  Schema.Struct({ op: Schema.Literal("resolve"), id: Schema.String, resolved: Schema.Boolean }),
  Schema.Struct({ op: Schema.Literal("delete"), id: Schema.String }),
]);

export type CommentChange = typeof CommentChange.Type;

/** The comments that the next message to the agent takes along. */
export const waitingComments = (comments: ReadonlyArray<DocumentComment>) =>
  comments.filter((comment) => comment.waiting && !comment.resolved);

/** A passage as a comment keeps it: one line, and not longer than the limit. */
export const quoteOf = (text: string) =>
  text.replaceAll(/\s+/g, " ").trim().slice(0, COMMENT_QUOTE_LIMIT).trim();

/** Text with no Markdown marks. It takes away too much rather than too little. */
const bare = (markdown: string) =>
  markdown
    .replaceAll(/\]\([^)\n]*\)/g, "")
    .replaceAll(/^[ \t]*(?:(?:#{1,6}|>|[-+*]|\d+[.)])[ \t]+)+/gm, "")
    .replaceAll(/[*_`~\\[\]!]/g, "")
    .replaceAll(/[\s|]+/g, " ");

/**
 * Which passage a comment is about, for the agent, when the document has the same words more than
 * once; else null. `nth` counts in the text as the apps show it, so words in a longer word count too.
 */
export const occurrenceOf = (
  { nth, quote, version }: Pick<DocumentComment, "nth" | "quote" | "version">,
  markdown: string,
) => {
  if (quote === "") return null;

  const text = bare(markdown);
  const words = bare(quote).trim();
  const first = words === "" ? -1 : text.indexOf(words);
  const isRepeated = nth > 0 || (first !== -1 && text.includes(words, first + 1));

  return isRepeated
    ? `occurrence ${nth + 1} of this text from the top, in version ${version}`
    : null;
};

/** The comments as the message that the person sends to the agent. */
export const commentsMessage = (
  document: { readonly id: string; readonly title: string; readonly markdown: string },
  comments: ReadonlyArray<DocumentComment>,
) => {
  const count = comments.length === 1 ? "My comment" : `My ${comments.length} comments`;

  return [
    `${count} on the document "${document.title}" (${document.id}):`,
    ...comments.map((comment) => {
      const asked = [
        comment.text,
        ...comment.replies.map((reply) =>
          reply.by === "agent" ? `(You: ${reply.text})` : reply.text,
        ),
      ].join("\n\n");

      if (comment.quote === "") return asked;

      const which = occurrenceOf(comment, document.markdown);

      return `> ${comment.quote}\n\n${which === null ? "" : `(${which})\n\n`}${asked}`;
    }),
  ].join("\n\n");
};

/** The same comments for the cards in the chat. */
export const sentFromDocument = (
  { id, title, version }: { readonly id: string; readonly title: string; readonly version: number },
  comments: ReadonlyArray<DocumentComment>,
): SentComments => ({
  on: "document",
  document: { id, title, version },
  note: "",
  items: comments.map(({ quote, nth, replies, text }) => ({
    place: "",
    quote,
    ...(nth > 0 && { nth }),
    text,
    ...(replies.length > 0 && {
      replies: replies.map((reply) => ({ fromAgent: reply.by === "agent", text: reply.text })),
    }),
  })),
});
