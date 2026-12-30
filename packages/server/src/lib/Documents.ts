import {
  COMMENT_COUNT_LIMIT,
  COMMENT_REPLY_LIMIT,
  COMMENT_TEXT_LIMIT,
  type CommentChange,
  DocumentComment,
  type DocumentReply,
  occurrenceOf,
  quoteOf,
} from "@farstep/contract/Artifact";
import type { Author } from "@farstep/contract/Thread";
import { ARTIFACT_STYLE_LINK } from "@farstep/design/Artifact";
import * as Effect from "effect/Effect";
import type * as Kv from "./Kv.ts";
import { textKey } from "./TextKey.ts";

/**
 * The comments of documents, in the project's Durable Object storage: one record per comment
 * (`artm:<document>:<comment>`). The rules are plain functions over the list, so that the
 * sample server of the clients (scripts/dev-api.ts) has the same ones.
 */

type Store = Pick<Effect.Success<typeof Kv.make>, "list" | "put" | "remove">;

type Comments = ReadonlyArray<DocumentComment>;

interface Refused {
  readonly error: string;
}

export type Changed = { readonly comments: Comments } | Refused;

/** Who writes, when it matters, and the id and time of what they write. */
export interface Stamp {
  /** The new comment's id. Ids sort by time, so that the list does too. */
  readonly id: string;
  readonly at: number;
  readonly author: Author | undefined;
}

export const stamp = (at: number, author: Author | undefined): Stamp => ({
  id: `${at.toString(36).padStart(9, "0")}-${crypto.randomUUID().slice(0, 4)}`,
  at,
  author,
});

/** One comment changed, or why it cannot be. */
const changeOne = (
  comments: Comments,
  id: string,
  change: (comment: DocumentComment) => DocumentComment | Refused,
): Changed => {
  const found = comments.find((comment) => comment.id === id);

  if (found === undefined) return { error: "This comment is not there any more." };

  const next = change(found);

  return "error" in next
    ? next
    : { comments: comments.map((comment) => (comment === found ? next : comment)) };
};

const withReply = (comment: DocumentComment, reply: DocumentReply): DocumentComment | Refused =>
  comment.replies.length >= COMMENT_REPLY_LIMIT
    ? { error: `A comment has at most ${COMMENT_REPLY_LIMIT} replies.` }
    : { ...comment, replies: [...comment.replies, reply] };

const textProblem = (text: string) => {
  if (text.trim() === "") return "The comment is empty.";

  return text.length > COMMENT_TEXT_LIMIT
    ? `A comment has at most ${COMMENT_TEXT_LIMIT} characters.`
    : null;
};

/**
 * What a person does with the comments. The same words again, while the first ones still wait, are
 * a second try after an answer that was lost.
 */
export const changeComments = (
  comments: Comments,
  change: CommentChange,
  { id, at, author }: Stamp,
): Changed => {
  const by = author === undefined ? undefined : { author };

  if (change.op === "delete")
    return { comments: comments.filter((comment) => comment.id !== change.id) };

  if (change.op === "resolve")
    return changeOne(comments, change.id, (comment) => ({ ...comment, resolved: change.resolved }));

  const problem = textProblem(change.text);

  if (problem !== null) return { error: problem };

  const text = change.text.trim();
  const isMine = (other: Author | undefined) => other?.userId === author?.userId;

  if (change.op === "reply")
    return changeOne(comments, change.id, (comment) => {
      const last = comment.replies.at(-1);

      if (comment.waiting && last?.by === "person" && last.text === text && isMine(last.author))
        return comment;

      const next = withReply(comment, { by: "person", ...by, text, at });

      return "error" in next ? next : { ...next, waiting: true, resolved: false };
    });

  const quote = quoteOf(change.quote);

  const isThere = comments.some(
    (comment) =>
      comment.waiting &&
      !comment.resolved &&
      comment.replies.length === 0 &&
      comment.quote === quote &&
      comment.nth === change.nth &&
      comment.text === text &&
      isMine(comment.author),
  );

  if (isThere) return { comments };

  if (comments.length >= COMMENT_COUNT_LIMIT)
    return { error: `A document has at most ${COMMENT_COUNT_LIMIT} comments. Delete some first.` };

  return {
    comments: [
      ...comments,
      {
        id,
        quote,
        nth: change.nth,
        text,
        version: change.version,
        at,
        ...by,
        replies: [],
        waiting: true,
        resolved: false,
      },
    ],
  };
};

/** The agent answers a comment. A comment that the person has not sent yet still waits. */
export const agentReply = (
  comments: Comments,
  id: string,
  text: string,
  resolve: boolean,
  at: number,
): Changed => {
  const problem = textProblem(text);

  return problem === null
    ? changeOne(comments, id, (comment) => {
        const next = withReply(comment, { by: "agent", text: text.trim(), at });

        return "error" in next
          ? next
          : { ...next, resolved: comment.resolved || (resolve && !comment.waiting) };
      })
    : { error: problem };
};

/** The agent has got these comments. One that changed since then still waits. */
export const markSent = (comments: Comments, sent: Comments): Comments =>
  comments.map((comment) => {
    const same = sent.find((item) => item.id === comment.id);

    return same !== undefined && same.replies.length === comment.replies.length
      ? { ...comment, waiting: false }
      : comment;
  });

/**
 * The request id of the message with these comments. It comes from them and not from the app: a
 * second try then sends the same comments once, and never drops one that was added in between.
 */
export const sendId = (documentId: string, waiting: Comments) => {
  const all = waiting.map(({ id, replies }) => `${id}.${replies.length}`);

  return `document:${documentId}:${all.at(-1) ?? ""}:${textKey(all.join())}`;
};

/** The open comments that the agent has got, as it reads them ahead of the text. */
export const commentsText = (comments: Comments, markdown: string) => {
  const open = comments.filter((comment) => !comment.resolved && !comment.waiting);

  const placeOf = (comment: DocumentComment) => {
    if (comment.quote === "") return "the whole document";

    const which = occurrenceOf(comment, markdown);

    return `${JSON.stringify(comment.quote)}${which === null ? "" : ` (${which})`}`;
  };

  return open.length === 0
    ? ""
    : `Open comments (answer each one with comment_reply):\n${open
        .map((comment) =>
          [
            `- ${comment.id}, on ${placeOf(comment)}: ${comment.text}`,
            ...comment.replies.map((reply) => `  ${reply.by}: ${reply.text}`),
          ].join("\n"),
        )
        .join("\n")}`;
};

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A document as a page, for an app from before documents: its text as it is written. */
export const plainPage = (title: string, markdown: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>${ARTIFACT_STYLE_LINK}</head><body><main><div style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(markdown)}</div></main></body></html>`;

const prefixOf = (documentId: string) => `artm:${documentId}:`;

export const make = (kv: Store) => {
  const list = (documentId: string) =>
    kv
      .list(DocumentComment, prefixOf(documentId))
      .pipe(Effect.map((rows) => rows.map(([, comment]) => comment)));

  /** Keep `next` in place of `before`: only what changed is written. */
  const keep = (documentId: string, before: Comments, next: Comments) =>
    Effect.gen(function* () {
      for (const comment of next)
        if (!before.includes(comment))
          yield* kv.put(DocumentComment, `${prefixOf(documentId)}${comment.id}`, comment);

      for (const comment of before)
        if (!next.some((item) => item.id === comment.id))
          yield* kv.remove(`${prefixOf(documentId)}${comment.id}`);
    });

  const change = (documentId: string, by: (comments: Comments) => Changed) =>
    Effect.gen(function* () {
      const before = yield* list(documentId);
      const changed = by(before);

      if ("comments" in changed) yield* keep(documentId, before, changed.comments);

      return changed;
    });

  const clear = (documentId: string) =>
    Effect.flatMap(list(documentId), (before) => keep(documentId, before, []));

  return { list, change, clear };
};
