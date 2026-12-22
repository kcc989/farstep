import {
  ArtifactId,
  ArtifactView,
  COMMENT_TEXT_LIMIT,
  commentKey,
  commentsOf,
  DOCUMENT_COMMENT_PREFIX,
  type DocumentComment,
  headingIds,
  quoteOf,
  tableOfContents,
} from "@farstep/contract/Artifact";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, type UiRpc, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  ListDocumentComments,
  SaveDocument,
  SendDocumentComments,
  SetDocumentComment,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { codeBlock } from "./Code.ts";

/**
 * A document: an artifact in Markdown (format "markdown"). The app renders it
 * itself, with no frame, as a page to read. The owner edits the Markdown, which
 * saves a new version, and comments on its blocks. Comments are the artifact's
 * saved data (contract/Document.ts); "Send" gives the waiting ones to the
 * thread that wrote the document, as one message.
 */

const Message = UiSchema.TaggedEnum({
  ClickedEdit: { text: Schema.String, base: Schema.Number },
  Changed: { value: Schema.String },
  ClickedCancel: {},
  Submitted: {},
  Saved: { error: Schema.NullOr(Schema.String) },
  ClickedComment: { block: Schema.Number, quote: Schema.String },
  ChangedComment: { value: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  ClickedDelete: { key: Schema.String },
  ClickedSend: {},
  Sent: { error: Schema.NullOr(Schema.String) },
  ClickedCopy: { text: Schema.String },
  Copied: {},
  Done: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const CopyText = Command.make(
  "farstep/CopyDocument",
  { args: { text: Schema.String } },
  ({ text }) =>
    Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const parse = (text: string) => MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document;

type Stored = { readonly key: string; readonly comment: DocumentComment };

/** How a block reads, with links that open outside the app and tables that scroll. */
const viewsOf = (
  id: string,
  ids: ReadonlyMap<Markdown.Block, string>,
): Partial<Markdown.Views<Msg>> => ({
  CodeBlock: (h, block, index) => codeBlock(h, block, `${id}-${index}`),
  Heading: (h, heading, content) =>
    // SAFETY: h1 to h6 take the same attributes; Markdown's own default view casts the same way.
    (h[`h${heading.level}`] as typeof h.h1).attr("id", ids.get(heading)).children(content),
  Link: (h, link, content) =>
    h.a
      .attr("href", link.url)
      .attr("title", Option.getOrUndefined(link.title))
      .attr("target", link.url.startsWith("#") ? undefined : "_blank")
      .attr("rel", "noreferrer")
      .children(content),
  Table: (h, _table, headerRow, bodyRows) =>
    h.div
      .class("doc-table")
      .children(h.table.children(h.thead.children(headerRow), h.tbody.children(bodyRows))),
});

/** The server's message when it sent one, else a plain fallback. */
const messageOf = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const commentCard = (h: H, { key, comment }: Stored, quoted: boolean) =>
  h.div
    .key(key)
    .class("doc-comment", comment.sentAt !== null && "sent")
    .children(
      quoted && comment.quote !== ""
        ? h.p.class("doc-comment-quote").children(comment.quote)
        : null,
      h.p.class("doc-comment-text").children(comment.text),
      h.div
        .class("doc-comment-foot")
        .children(
          h.span.children(comment.sentAt === null ? "Not sent yet" : "Sent to the agent"),
          h.button
            .class("button button-quiet")
            .attr("type", "button")
            .attr("aria-label", "Delete comment")
            .on("click", Message.ClickedDelete({ key }))
            .children("Delete"),
        ),
    );

const composer = (h: H, text: string, busy: boolean) =>
  h.form
    .key("composer")
    .class("doc-composer")
    .on("submit", Message.SubmittedComment(), { preventDefault: true })
    .children(
      h.textarea
        .class("ctx-textarea")
        .attr("aria-label", "Comment")
        .attr("placeholder", "What should change here?")
        .attr("maxlength", String(COMMENT_TEXT_LIMIT))
        .attr("autofocus", "autofocus")
        .value(text)
        .on("input", ({ value }) => Message.ChangedComment({ value })),
      h.div.class("ctx-actions").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.CancelledComment())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(busy || text.trim() === "")
          .children("Comment"),
      ),
    );

/** The text, block by block, each with its comments and a way to add one. */
const reader = (
  h: H,
  view: ArtifactView,
  comments: ReadonlyArray<Stored>,
  composing: { readonly block: number; readonly text: string } | null,
  busy: boolean,
) => {
  const document = parse(view.current.html);
  const ids = headingIds(document);
  const views = viewsOf(`doc-${view.summary.id}-${view.current.version}`, ids);
  const toc = tableOfContents(document);
  const quotes = document.blocks.map(quoteOf);
  const placed = new Set<string>();

  const blocks = document.blocks.map((block, index) => {
    const quote = quotes[index] ?? "";

    // A comment stays with the first block that still has its text.
    const mine = comments.filter(
      (item) =>
        !placed.has(item.key) && item.comment.quote === quote && quotes.indexOf(quote) === index,
    );

    for (const item of mine) placed.add(item.key);

    return h.div
      .key(`block-${index}`)
      .class("doc-block", mine.length > 0 && "has-comments")
      .children(
        h.div
          .class("doc-block-body")
          .children(Markdown.viewBlocks(h, { blocks: [block] }, { views })),
        Predicate.isTagged(block, "ThematicBreak")
          ? null
          : h.button
              .class("icon-button doc-comment-button")
              .attr("type", "button")
              .attr("aria-label", "Comment on this part")
              .attr("title", "Comment")
              .on("click", Message.ClickedComment({ block: index, quote }))
              .children(icon(h, "chat", 15)),
        mine.length === 0 && composing?.block !== index
          ? null
          : h.div
              .class("doc-thread")
              .children(
                ...mine.map((item) => commentCard(h, item, false)),
                composing?.block === index ? composer(h, composing.text, busy) : null,
              ),
      );
  });

  const loose = comments.filter((item) => !placed.has(item.key));

  const contents =
    toc.length < 3
      ? null
      : h.nav
          .key("contents")
          .class("doc-toc")
          .attr("aria-label", "Contents")
          .children(
            h.p.class("doc-toc-title").children("Contents"),
            h.ol.children(
              toc.map((entry) =>
                h.li
                  .key(entry.id)
                  .class(`doc-toc-${entry.level}`)
                  .children(h.a.attr("href", `#${entry.id}`).children(entry.text)),
              ),
            ),
          );

  // The contents go under the title, when the document starts with one.
  const first = document.blocks[0];
  const at = Predicate.isTagged(first, "Heading") && first.level === 1 ? 1 : 0;

  return h.article
    .class("doc")
    .children(
      h.div
        .class("prose doc-prose")
        .children([...blocks.slice(0, at), contents, ...blocks.slice(at)]),
      loose.length === 0
        ? null
        : h.section
            .class("doc-loose")
            .children(
              h.h3.children("Comments on earlier text"),
              ...loose.map((item) => commentCard(h, item, true)),
            ),
    );
};

const commentList = (reply: { readonly ok: boolean; readonly json?: string }) =>
  reply.ok && reply.json !== undefined ? commentsOf(reply.json) : [];

const DocumentBodyBase = Html.component({
  name: "DocumentBody",
  props: Schema.Struct({ view: ArtifactView }),
  model: Schema.Struct({
    /** The Markdown being edited, and the version it started from. */
    draft: Schema.NullOr(Schema.String),
    base: Schema.Number,
    composing: Schema.NullOr(
      Schema.Struct({ block: Schema.Number, quote: Schema.String, text: Schema.String }),
    ),
    error: Schema.NullOr(Schema.String),
    copied: Schema.Boolean,
  }),
  message: Message,
  queries: {
    comments: {
      query: ListDocumentComments,
      args: ({ props }) => ({
        projectId: props.view.summary.projectId,
        artifactId: props.view.summary.id,
        request: {
          op: "list" as const,
          prefix: DOCUMENT_COMMENT_PREFIX,
          after: "",
          limit: 200,
        },
      }),
    },
  },
}).make({
  init: () => ({ draft: null, base: 0, composing: null, error: null, copied: false }),
  update: {
    ClickedEdit: ($, { text, base }) =>
      $.evolve({ draft: text, base, error: null, composing: null }),
    Changed: ($, { value }) => $.evolve({ draft: value }),
    ClickedCancel: ($) => $.evolve({ draft: null, error: null }),
    Submitted: ($) =>
      $.model.draft === null
        ? $.model
        : $.evolve({ error: null }).run(
            SaveDocument.make({
              projectId: ProjectId.make($.props.view.summary.projectId),
              artifactId: ArtifactId.make($.props.view.summary.id),
              text: $.model.draft,
              base: $.model.base,
            }).pipe(
              Command.match({
                onSuccess: () => Message.Saved({ error: null }),
                onFailure: (error) =>
                  Message.Saved({ error: messageOf(error, "The document was not saved.") }),
              }),
            ),
          ),
    // The draft stays when the save failed: nothing the owner wrote is lost.
    Saved: ($, { error }) => $.evolve(error === null ? { draft: null } : { error }),
    ClickedComment: ($, { block, quote }) =>
      $.evolve({
        composing:
          $.model.composing?.block === block ? $.model.composing : { block, quote, text: "" },
        error: null,
      }),
    ChangedComment: ($, { value }) =>
      $.model.composing === null
        ? $.model
        : $.evolve({ composing: { ...$.model.composing, text: value } }),
    CancelledComment: ($) => $.evolve({ composing: null }),
    SubmittedComment: ($) => {
      const composing = $.model.composing;

      if (composing === null || composing.text.trim() === "") return $.model;

      const at = Date.now();

      const comment: DocumentComment = {
        quote: composing.quote,
        text: composing.text.trim().slice(0, COMMENT_TEXT_LIMIT),
        version: $.props.view.current.version,
        at,
        sentAt: null,
      };

      return $.evolve({ composing: null, error: null }).run(
        SetDocumentComment.make({
          projectId: ProjectId.make($.props.view.summary.projectId),
          artifactId: ArtifactId.make($.props.view.summary.id),
          request: {
            op: "set",
            key: commentKey(at, crypto.randomUUID().slice(0, 8)),
            json: JSON.stringify(comment),
          },
        }).pipe(
          Command.match({
            onSuccess: () => Message.Done(),
            onFailure: () => Message.Sent({ error: "The comment was not saved." }),
          }),
        ),
      );
    },
    ClickedDelete: ($, { key }) =>
      $.run(
        SetDocumentComment.make({
          projectId: ProjectId.make($.props.view.summary.projectId),
          artifactId: ArtifactId.make($.props.view.summary.id),
          request: { op: "delete", key },
        }).pipe(
          Command.match({
            onSuccess: () => Message.Done(),
            onFailure: () => Message.Sent({ error: "The comment was not deleted." }),
          }),
        ),
      ),
    ClickedSend: ($) =>
      $.evolve({ error: null }).run(
        SendDocumentComments.make({
          projectId: ProjectId.make($.props.view.summary.projectId),
          artifactId: ArtifactId.make($.props.view.summary.id),
          requestId: crypto.randomUUID(),
        }).pipe(
          Command.match({
            onSuccess: () => Message.Sent({ error: null }),
            onFailure: (error) =>
              Message.Sent({ error: messageOf(error, "The comments were not sent.") }),
          }),
        ),
      ),
    Sent: ($, { error }) => $.evolve({ error }),
    ClickedCopy: ($, { text }) =>
      $.run(CopyText.make({ text }).pipe(Command.map(() => Message.Copied()))),
    Copied: ($) => $.evolve({ copied: true }),
    Done: ($) => $.model,
  },
  view: (h, model) => {
    const view = h.props.view;
    const latest = view.current.version === view.summary.version;

    const comments = AsyncResult.match(h.queries.comments, {
      onInitial: () => [],
      onFailure: () => [],
      onSuccess: ({ value }) => commentList(value),
    });

    const waiting = comments.filter((item) => item.comment.sentAt === null).length;
    const busy = h.isRunning(SetDocumentComment);

    const notice =
      model.error === null
        ? null
        : h.p.class("doc-notice").attr("role", "alert").children(model.error);

    if (model.draft !== null)
      return h.form
        .class("doc-edit")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.textarea
            .class("ctx-textarea doc-textarea")
            .attr("aria-label", `Markdown of ${view.summary.title}`)
            .attr("spellcheck", "true")
            .attr("autofocus", "autofocus")
            .value(model.draft)
            .on("input", ({ value }) => Message.Changed({ value })),
          notice,
          h.div.class("ctx-actions doc-edit-actions").children(
            h.span.class("doc-hint").children("Markdown"),
            h.button
              .class("button button-quiet")
              .attr("type", "button")
              .on("click", Message.ClickedCancel())
              .children("Cancel"),
            h.button
              .class("button button-primary")
              .attr("type", "submit")
              .disabled(h.isRunning(SaveDocument) || model.draft.trim() === "")
              .children("Save"),
          ),
        );

    return h.div.class("doc-body").children(
      h.div.class("doc-bar").children(
        waiting === 0
          ? null
          : h.button
              .class("button button-primary")
              .attr("type", "button")
              .disabled(h.isRunning(SendDocumentComments))
              .on("click", Message.ClickedSend())
              .children(
                waiting === 1
                  ? "Send 1 comment to the agent"
                  : `Send ${waiting} comments to the agent`,
              ),
        h.span.class("spacer"),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.ClickedCopy({ text: view.current.html }))
          .children(model.copied ? "Copied" : "Copy Markdown"),
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .attr("title", latest ? "Edit the Markdown" : "Only the newest version can be edited")
          .disabled(!latest)
          .on("click", Message.ClickedEdit({ text: view.current.html, base: view.current.version }))
          .children("Edit"),
      ),
      notice,
      reader(h, view, comments, model.composing, busy),
    );
  },
});

export const DocumentBody = DocumentBodyBase.pipe(
  Component.provide([
    ListDocumentComments.layer,
    SetDocumentComment.layer,
    SaveDocument.layer,
    SendDocumentComments.layer,
  ]),
);
