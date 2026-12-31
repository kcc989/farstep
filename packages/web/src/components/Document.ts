import {
  ArtifactId,
  ArtifactView,
  COMMENT_TEXT_LIMIT,
  type CommentChange,
  type DocumentComment,
  type DocumentReply,
  waitingComments,
} from "@farstep/contract/Artifact";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, type UiRpc, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DocumentDraft,
  isUnsaved,
  KeepDocumentDraft,
  openDraft,
  readDocumentDraft,
} from "../client/DocumentDrafts.ts";
import { KeepHidden, readHidden } from "../client/HiddenComments.ts";
import {
  ChangeDocumentComment,
  ListDocumentComments,
  ReadCommentsAgain,
  SaveDocument,
  SendDocumentComments,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { writtenWords } from "./Words.ts";
import { Sought } from "../client/Passage.ts";
import { DocumentEditor, DocumentEvent } from "./DocumentEditor.ts";
import { FocusText } from "./Focus.ts";

/**
 * A document: the text on the page, which the person edits in place, and the comments on it. A
 * wide panel has the comments beside the text, and a narrow one has them at its foot. "Send"
 * gives the comments that wait to the thread that wrote the document, as one message.
 */

/** What the person writes: a new comment on a passage, or a reply. */
const Writing = Schema.Struct({
  /** The comment that it answers; null for a new one. */
  id: Schema.NullOr(Schema.String),
  quote: Schema.String,
  nth: Schema.Number,
  text: Schema.String,
});

type Writing = typeof Writing.Type;

const Message = UiSchema.TaggedEnum({
  Placed: { ids: Schema.Array(Schema.String) },
  Asked: { quote: Schema.String, nth: Schema.Number },
  Picked: { id: Schema.String },
  Sought: { found: Schema.Boolean },
  ClickedGone: {},
  Typed: { markdown: Schema.String },
  /** `over`: the person saw that there is a newer version. */
  ClickedSave: { over: Schema.Boolean },
  /** `send`: the comments go to the agent after the save. */
  Saved: {
    saved: Schema.Boolean,
    version: Schema.Number,
    text: Schema.String,
    send: Schema.Boolean,
  },
  ClickedDrop: {},
  ToggledList: {},
  ToggledHidden: {},
  ToggledResolved: {},
  ClickedComment: {},
  ChangedComment: { value: Schema.String },
  CancelledComment: {},
  SubmittedComment: {},
  /** What the person wrote is saved. */
  SavedComment: { writing: Writing },
  ClickedReply: { id: Schema.String },
  ClickedResolve: { id: Schema.String, resolved: Schema.Boolean },
  ClickedDelete: { id: Schema.String },
  ClickedSend: {},
  SawReplies: {},
  Failed: { text: Schema.String },
  Done: {},
});

const Events = UiSchema.TaggedEnum({
  /** There is a new version, so the panel shows the newest one from now on. */
  Saved: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Appeared = Mount.make(
  "DocumentRepliesAppeared",
  {},
  (_element: HTMLSpanElement) => Effect.void,
);

/** The server's own words when it has some. */
const messageOf = (error: ApiError | UiRpc.UiRpcError, fallback: string) =>
  error instanceof Invalid ? error.message : fallback;

const idsOf = (view: ArtifactView) => ({
  projectId: ProjectId.make(view.summary.projectId),
  artifactId: ArtifactId.make(view.summary.id),
});

const placeOf = ({ summary }: ArtifactView) => `document.${summary.projectId}.${summary.id}`;

const keepHidden = (view: ArtifactView, hidden: boolean) =>
  KeepHidden.make({ place: placeOf(view), hidden }).pipe(Command.asNoop);

const textOf = (view: ArtifactView) => view.current.markdown ?? "";

const isLatest = (view: ArtifactView) => view.current.version === view.summary.version;

/** What the person wrote that counts now. An older version shows as it was. */
const draftOf = (draft: DocumentDraft | null, view: ArtifactView) =>
  isLatest(view)
    ? openDraft(draft, { version: view.current.version, markdown: textOf(view) })
    : null;

const change = (view: ArtifactView, what: CommentChange, done: Msg = Message.Done()) =>
  ChangeDocumentComment.make({ ...idsOf(view), change: what }).pipe(
    Command.match({
      onSuccess: () => done,
      onFailure: (error) =>
        Message.Failed({ text: messageOf(error, "The comment was not saved. Try again.") }),
    }),
  );

const isBehind = (draft: DocumentDraft, view: ArtifactView) => view.summary.version > draft.base;

const save = (view: ArtifactView, { markdown }: DocumentDraft, send: boolean) =>
  SaveDocument.make({ ...idsOf(view), markdown, base: view.summary.version }).pipe(
    Command.match({
      onSuccess: ({ saved, summary }) =>
        Message.Saved({ saved, version: summary.version, text: markdown, send }),
      onFailure: (error) =>
        Message.Failed({ text: messageOf(error, "Your changes were not saved. Try again.") }),
    }),
  );

const sendComments = (view: ArtifactView) =>
  SendDocumentComments.make({
    ...idsOf(view),
    requestId: globalThis.crypto.randomUUID(),
  }).pipe(
    Command.match({
      onSuccess: () => Message.Done(),
      onFailure: (error) =>
        Message.Failed({ text: messageOf(error, "The comments were not sent. Try again.") }),
    }),
  );

const eventMessage = (event: DocumentEvent) =>
  DocumentEvent.match(event, {
    Changed: ({ markdown }) => Message.Typed({ markdown }),
    Placed: ({ ids }) => Message.Placed({ ids }),
    Asked: ({ quote, nth }) => Message.Asked({ quote, nth }),
    Picked: ({ id }) => Message.Picked({ id }),
    Sought: ({ found }) => Message.Sought({ found }),
    Saves: () => Message.ClickedSave({ over: false }),
  });

/* ---------- Comments ---------- */

const reply = (h: H, commentId: string, item: DocumentReply, index: number) =>
  h.div
    .key(`reply-${index}`)
    .class("doc-reply")
    .children(
      h.span.class("doc-by").children(item.by === "agent" ? "Agent" : (item.author?.name ?? "You")),
      writtenWords(h, `${commentId}-${index}`, item.text),
    );

const composer = (h: H, writing: Writing, busy: boolean) =>
  h.form
    .key(`writing-${writing.id ?? `${writing.quote}-${writing.nth}`}`)
    .class("doc-composer")
    .on("submit", Message.SubmittedComment(), { preventDefault: true })
    .children(
      writing.id === null && writing.quote !== ""
        ? h.p.class("doc-quote").children(writing.quote)
        : null,
      h.textarea
        .class("ctx-textarea")
        .attr("rows", "3")
        .attr("aria-label", writing.id === null ? "Comment" : "Reply")
        .attr(
          "placeholder",
          writing.id !== null
            ? "Reply"
            : writing.quote === ""
              ? "Comment on the whole document"
              : "What should change here?",
        )
        .attr("maxlength", String(COMMENT_TEXT_LIMIT))
        .value(writing.text)
        .on("input", ({ value }) => Message.ChangedComment({ value }))
        .onMount(FocusText()),
      h.div.class("ctx-actions").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.CancelledComment())
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "submit")
          .disabled(busy || writing.text.trim() === "")
          .children(writing.id === null ? "Comment" : "Reply"),
      ),
    );

const card = (
  h: H,
  comment: DocumentComment,
  state: { readonly picked: boolean; readonly placed: boolean; readonly writing: Writing | null },
  busy: boolean,
) =>
  h.article
    .key(comment.id)
    .class("doc-card", state.picked && "picked", comment.resolved && "resolved")
    .children(
      comment.quote === ""
        ? h.p.class("doc-quote").children("The whole document")
        : h.button
            .class("doc-quote")
            .attr("type", "button")
            .attr("title", state.placed ? comment.quote : "This text is not in the document now")
            .on("click", Message.Picked({ id: comment.id }))
            .children(comment.quote),
      comment.author === undefined ? null : h.span.class("doc-by").children(comment.author.name),
      writtenWords(h, comment.id, comment.text),
      ...comment.replies.map((item, index) => reply(h, comment.id, item, index)),
      state.writing?.id === comment.id
        ? composer(h, state.writing, busy)
        : h.div.class("doc-card-foot").children(
            comment.waiting && !comment.resolved
              ? h.span.class("doc-by").children("Not sent yet")
              : null,
            h.span.class("spacer"),
            comment.resolved
              ? null
              : h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .on("click", Message.ClickedReply({ id: comment.id }))
                  .children("Reply"),
            h.button
              .class("button button-quiet")
              .attr("type", "button")
              .on("click", Message.ClickedResolve({ id: comment.id, resolved: !comment.resolved }))
              .children(comment.resolved ? "Open again" : "Resolve"),
            h.button
              .class("icon-button")
              .attr("type", "button")
              .attr("aria-label", "Delete the comment")
              .attr("title", "Delete")
              .on("click", Message.ClickedDelete({ id: comment.id }))
              .children(icon(h, "trash", 14)),
          ),
    );

const countOf = (count: number) => (count === 1 ? "1 comment" : `${count} comments`);

const DocumentBodyBase = Html.component({
  name: "DocumentBody",
  props: Schema.Struct({
    view: ArtifactView,
    /** Goes up when an agent of the chat beside it answered a comment. */
    revision: Schema.Number,
    /** The passage that the person came for, from a comment in the chat. */
    sought: Schema.optional(Sought),
  }),
  model: Schema.Struct({
    draft: Schema.NullOr(DocumentDraft),
    resets: Schema.Number,
    /** The comments whose passage is in the text, in its order. */
    placed: Schema.Array(Schema.String),
    picked: Schema.NullOr(Schema.String),
    /** The passage that the person came for is not in the text now. */
    gone: Schema.Boolean,
    writing: Schema.NullOr(Writing),
    /** The list is open in a narrow panel. */
    list: Schema.Boolean,
    /** The text shows with no comments and no marks. */
    hidden: Schema.Boolean,
    resolved: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    comments: { query: ListDocumentComments, args: ({ props }) => idsOf(props.view) },
  },
}).make({
  init: ($) => ({
    draft: readDocumentDraft($.props.view.summary.projectId, $.props.view.summary.id),
    resets: 0,
    placed: [],
    picked: null,
    gone: false,
    writing: null,
    list: false,
    hidden: readHidden(placeOf($.props.view)),
    resolved: false,
    error: null,
  }),
  update: {
    Placed: ($, { ids }) => $.evolve({ placed: ids }),
    Asked: ($, { quote, nth }) =>
      $.evolve({
        writing: { id: null, quote, nth, text: "" },
        picked: null,
        hidden: false,
      }).run(keepHidden($.props.view, false)),
    Picked: ($, { id }) => $.evolve({ picked: id }),
    Sought: ($, { found }) => $.evolve({ gone: !found }),
    ClickedGone: ($) => $.evolve({ gone: false }),
    Typed: ($, { markdown }) => {
      const { view } = $.props;
      const open = draftOf($.model.draft, view);

      const draft: DocumentDraft = {
        markdown,
        base: open?.base ?? view.current.version,
        saved: open?.saved ?? null,
      };

      return $.evolve({ draft, error: null }).run(
        KeepDocumentDraft.make({
          projectId: view.summary.projectId,
          artifactId: view.summary.id,
          draft: openDraft(draft, { version: view.current.version, markdown: textOf(view) }),
        }).pipe(Command.asNoop),
      );
    },
    ClickedSave: ($, { over }) => {
      const { view } = $.props;
      const draft = draftOf($.model.draft, view);

      return draft === null || !isUnsaved(draft) || (isBehind(draft, view) && !over)
        ? $.model
        : $.evolve({ error: null }).run(save(view, draft, false));
    },
    Saved: ($, { saved, version, text, send }) => {
      // An agent saved in the same moment: the bar now says so, and the draft is still here.
      if (!saved || $.model.draft === null) return $.model;

      const draft = { ...$.model.draft, base: version, saved: text };

      const next = $.evolve({ draft })
        .run(
          KeepDocumentDraft.make({
            projectId: $.props.view.summary.projectId,
            artifactId: $.props.view.summary.id,
            draft: isUnsaved(draft) ? draft : null,
          }).pipe(Command.asNoop),
        )
        .emit(Events.Saved());

      return send ? next.run(sendComments($.props.view)) : next;
    },
    ClickedDrop: ($) =>
      $.evolve({ draft: null, resets: $.model.resets + 1, error: null }).run(
        KeepDocumentDraft.make({
          projectId: $.props.view.summary.projectId,
          artifactId: $.props.view.summary.id,
          draft: null,
        }).pipe(Command.asNoop),
      ),
    ToggledList: ($) =>
      $.model.hidden
        ? $.evolve({ list: true, hidden: false }).run(keepHidden($.props.view, false))
        : $.evolve({ list: !$.model.list }),
    ToggledHidden: ($) =>
      $.evolve({ hidden: !$.model.hidden, picked: null }).run(
        keepHidden($.props.view, !$.model.hidden),
      ),
    ToggledResolved: ($) => $.evolve({ resolved: !$.model.resolved }),
    ClickedComment: ($) =>
      $.evolve({ writing: { id: null, quote: "", nth: 0, text: "" }, hidden: false }).run(
        keepHidden($.props.view, false),
      ),
    ChangedComment: ($, { value }) =>
      $.model.writing === null
        ? $.model
        : $.evolve({ writing: { ...$.model.writing, text: value } }),
    CancelledComment: ($) => $.evolve({ writing: null }),
    SubmittedComment: ($) => {
      const { writing } = $.model;

      if (writing === null || writing.text.trim() === "") return $.model;

      const { id, quote, nth, text } = writing;

      // The text stays in its box until it is saved.
      return $.evolve({ error: null }).run(
        change(
          $.props.view,
          id === null
            ? { op: "add", quote, nth, text, version: $.props.view.current.version }
            : { op: "reply", id, text },
          Message.SavedComment({ writing }),
        ),
      );
    },
    // The person can write something else meanwhile.
    SavedComment: ($, { writing }) =>
      Equal.equals($.model.writing, writing) ? $.evolve({ writing: null }) : $.model,
    ClickedReply: ($, { id }) =>
      $.evolve({ picked: id, writing: { id, quote: "", nth: 0, text: "" } }),
    ClickedResolve: ($, { id, resolved }) =>
      $.evolve({ error: null }).run(change($.props.view, { op: "resolve", id, resolved })),
    ClickedDelete: ($, { id }) =>
      $.evolve({ error: null }).run(change($.props.view, { op: "delete", id })),
    ClickedSend: ($) => {
      const { view } = $.props;
      const draft = draftOf($.model.draft, view);

      // The agent reads the document for each comment, so it must be the text that they see.
      return $.evolve({ error: null }).run(
        draft !== null && isUnsaved(draft) ? save(view, draft, true) : sendComments(view),
      );
    },
    SawReplies: ($) => $.run(ReadCommentsAgain.make({}).pipe(Command.map(() => Message.Done()))),
    Failed: ($, { text }) => $.evolve({ error: text }),
    Done: ($) => $.model,
  },
  view: (h, model) => {
    const { view, revision } = h.props;
    const latest = isLatest(view);
    const draft = draftOf(model.draft, view);
    const unsaved = draft !== null && isUnsaved(draft);
    const behind = unsaved && isBehind(draft, view);
    const text = draft?.markdown ?? textOf(view);

    const comments = AsyncResult.getOrElse(h.queries.comments, () => []);
    const open = comments.filter((comment) => !comment.resolved);
    const closed = comments.filter((comment) => comment.resolved);
    const waiting = waitingComments(comments).length;
    const busy = h.isRunning(ChangeDocumentComment);

    const order = (comment: DocumentComment) => {
      const at = model.placed.indexOf(comment.id);

      return at === -1 ? model.placed.length : at;
    };

    const cards = (list: ReadonlyArray<DocumentComment>) =>
      list.map((comment) =>
        card(
          h,
          comment,
          {
            picked: model.picked === comment.id,
            placed: model.placed.includes(comment.id),
            writing: model.writing,
          },
          busy,
        ),
      );

    const asked = model.writing?.id === null ? model.writing : null;

    const bar = !unsaved
      ? null
      : h.div
          .key("unsaved")
          .class("doc-bar")
          .attr("role", "status")
          .children(
            h.span
              .class("doc-bar-text")
              .children(
                behind
                  ? "The agent saved a newer version. Yours is not saved yet."
                  : "Your changes are not saved yet.",
              ),
            h.button
              .class("button button-quiet")
              .attr("type", "button")
              .on("click", Message.ClickedDrop())
              .children(behind ? "Use the newest" : "Discard"),
            h.button
              .class("button button-primary")
              .attr("type", "button")
              .disabled(h.isRunning(SaveDocument))
              .on("click", Message.ClickedSave({ over: true }))
              .children(behind ? "Save mine over it" : "Save"),
          );

    const titled = /^\s*# /.test(text);

    const body = h.div
      .key("editor")
      .class("doc-edit")
      .onMount(
        DocumentEditor({
          text,
          title: titled ? null : view.current.title,
          version: draft?.base ?? view.current.version,
          resets: model.resets,
          editable: latest,
          marks: (model.hidden ? [] : open)
            .filter((comment) => comment.quote !== "")
            .map(({ id, quote, nth }) => ({ id, quote, nth })),
          picked: model.picked,
          asked:
            asked === null || asked.quote === "" || model.hidden
              ? null
              : { quote: asked.quote, nth: asked.nth },
          // An older version can be on show until the newest one is there.
          sought: latest ? h.props.sought : undefined,
        }).pipe(Mount.map(eventMessage)),
      );

    const side = h.aside
      .key("comments")
      .class("doc-side", model.list && "open", model.hidden && "hidden")
      .attr("aria-label", "Comments")
      .children(
        model.hidden
          ? null
          : h.div
              .key("cards")
              .class("doc-cards")
              .children(
                asked === null ? null : composer(h, asked, busy),
                ...cards(open.toSorted((a, b) => order(a) - order(b))),
                closed.length === 0
                  ? null
                  : h.button
                      .key("resolved")
                      .class("button button-quiet doc-resolved")
                      .attr("type", "button")
                      .attr("aria-expanded", model.resolved ? "true" : "false")
                      .on("click", Message.ToggledResolved())
                      .children(
                        icon(h, model.resolved ? "chevronDown" : "chevronRight", 13),
                        `${closed.length} resolved`,
                      ),
                ...(model.resolved ? cards(closed) : []),
              ),
        h.div
          .key("foot")
          .class("doc-side-foot")
          .children(
            h.button
              .class("button button-quiet doc-count")
              .attr("type", "button")
              .attr("aria-expanded", model.list && !model.hidden ? "true" : "false")
              .on("click", Message.ToggledList())
              .children(
                icon(h, "chat", 14),
                model.hidden ? `${countOf(open.length)} hidden` : countOf(open.length),
              ),
            comments.length === 0
              ? null
              : h.button
                  .key("hide")
                  .class("icon-button doc-hide")
                  .attr("type", "button")
                  .attr("aria-label", model.hidden ? "Show comments" : "Hide comments")
                  .attr("title", model.hidden ? "Show comments" : "Hide comments")
                  .on("click", Message.ToggledHidden())
                  .children(icon(h, model.hidden ? "eyeOff" : "eye", 15)),
            h.span.class("spacer"),
            h.button
              .class("button button-quiet")
              .attr("type", "button")
              .on("click", Message.ClickedComment())
              .children("Add"),
            waiting === 0
              ? null
              : h.button
                  .class("button button-primary")
                  .attr("type", "button")
                  .disabled(
                    behind || h.isRunning(SendDocumentComments) || h.isRunning(SaveDocument),
                  )
                  .on("click", Message.ClickedSend())
                  .attr("title", "Send to the agent as one message")
                  .children(`Send ${countOf(waiting)}`),
          ),
      );

    return h.div.class("doc").children(
      revision === 0
        ? null
        : h.span
            .key(`replies-${revision}`)
            .attr("hidden", "")
            .onMount(Appeared().pipe(Mount.map(() => Message.SawReplies()))),
      bar,
      model.gone && h.props.sought !== undefined
        ? h.div
            .key("gone")
            .class("doc-bar")
            .attr("role", "status")
            .children(
              h.span
                .class("doc-bar-text")
                .children("The text of this comment is not in the document now."),
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .on("click", Message.ClickedGone())
                .children("Close"),
            )
        : null,
      model.error === null
        ? null
        : h.p.key("error").class("doc-error").attr("role", "alert").children(model.error),
      h.div.key("parts").class("doc-parts").children(body, side),
    );
  },
});

export const DocumentBody = DocumentBodyBase.pipe(
  Component.provide([
    ListDocumentComments.layer,
    ChangeDocumentComment.layer,
    SendDocumentComments.layer,
    SaveDocument.layer,
    ReadCommentsAgain.layer,
  ]),
);
