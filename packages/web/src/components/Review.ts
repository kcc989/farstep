import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  anchorOf,
  type BranchDiff,
  commentKey,
  type DiffFile,
  type DiffRow,
  DiffScope,
  MAX_REVIEW_COMMENTS,
  MAX_REVIEW_TEXT,
  ReviewComment,
  rowsOf,
} from "@farstep/contract/Review";
import { snippetOf } from "@farstep/contract/Thread";
import {
  type Finding,
  isAbout,
  openFindings,
  openProblems,
  type Review,
} from "@farstep/contract/ReviewAgent";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { KeepHidden, readHidden } from "../client/HiddenComments.ts";
import { DiffTag, GetThreadDiff, ListReviews, SendReview } from "../client/Rpc.ts";
import { languageOfPath } from "../ui/Code.ts";
import { codeSpans } from "./Code.ts";
import { Dropdown } from "./Dropdown.ts";
import { FocusText } from "./Focus.ts";
import { AFTER_REVIEW_TITLE, MergeNow } from "./Merging.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { writtenWords } from "./Words.ts";
import { ChangeExplanation } from "./Explain.ts";
import { severityMark } from "./ReviewAgents.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/**
 * The review pane: the diff of a thread's branch beside the chat. The owner
 * clicks a line to comment on it; the comments wait in the pane (and on this
 * device) until "Send review" gives them to the agent as one message.
 */

const Message = UiSchema.TaggedEnum({
  ClickedLine: { comment: ReviewComment },
  ChangedComment: { text: Schema.String },
  SavedComment: {},
  CancelledComment: {},
  RemovedComment: { key: Schema.String },
  ChangedNote: { text: Schema.String },
  ToggledFile: { path: Schema.String },
  PickedScope: { scope: DiffScope },
  ToggledHidden: {},
  ClickedRefresh: {},
  ClickedSend: {},
  ClickedMerge: { now: Schema.Boolean },
  Sent: {},
  Failed: { reason: Schema.String },
  Noop: {},
  ClickedClose: {},
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
  PickedChange: { value: Schema.String },
});

const Events = UiSchema.TaggedEnum({
  Closed: {},
  Sent: {},
  /** `now`: without the review that runs. */
  Merged: { now: Schema.Boolean },
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
  /** Show another change of the thread. */
  Picked: { repository: Schema.NullOr(Schema.String), change: Schema.NullOr(Schema.String) },
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

/* ---------- Comments kept on this device until they are sent ---------- */

const Saved = Schema.Struct({ comments: Schema.Array(ReviewComment), note: Schema.String });

type Saved = typeof Saved.Type;

const SavedJson = Schema.fromJsonString(Saved);

const storageKey = (threadId: string) => `farstep.review.${threadId}`;

/** What the saved comments belong to: a thread, or one of its changes. */
const placeOf = (props: {
  readonly threadId: string;
  readonly repository: string | null;
  readonly change: string | null;
}) => [props.threadId, props.repository, props.change].filter((part) => part !== null).join(":");

const keepHidden = (place: string, hidden: boolean) =>
  KeepHidden.make({ place: `review.${place}`, hidden }).pipe(Command.asNoop);

const loadSaved = (place: string): Saved => {
  try {
    return Option.getOrElse(
      Schema.decodeUnknownOption(SavedJson)(globalThis.localStorage.getItem(storageKey(place))),
      () => ({ comments: [], note: "" }),
    );
  } catch {
    return { comments: [], note: "" };
  }
};

const SaveReview = Command.make(
  "farstep/SaveReview",
  { args: { place: Schema.String, saved: Saved } },
  ({ place, saved }) =>
    Effect.sync(() => {
      try {
        if (saved.comments.length === 0 && saved.note === "")
          globalThis.localStorage.removeItem(storageKey(place));
        else globalThis.localStorage.setItem(storageKey(place), JSON.stringify(saved));
      } catch {
        // Private mode: the comments stay in the open pane only.
      }
    }),
);

/** Refetch the diff, after the agent pushed. */
class RefreshDiff extends Command.Service<RefreshDiff>()("farstep/RefreshDiff", {
  args: {},
  success: Schema.Void,
  invalidates: () => [DiffTag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/* ---------- View ---------- */

/** A file with more rows than this opens only when asked, to keep the pane fast. */
const LARGE_FILE_ROWS = 800;

const statusLabel: Record<DiffFile["status"], string> = {
  added: "Added",
  modified: "",
  removed: "Deleted",
  renamed: "Renamed",
};

const scopeLabel: Record<DiffScope, string> = { all: "All changes", turn: "Last turn" };

const SIGN = { add: "+", del: "−", context: "" } as const;

const pendingHint = (pending: number) => {
  if (pending === 0) return "Click a line to comment on it.";

  return pending === 1 ? "1 comment waits to be sent." : `${pending} comments wait to be sent.`;
};

/** Beside the merge button: the agents still hold something against this change. */
const problemsHint = (problems: number) =>
  problems === 1
    ? "1 serious problem is open. You can still merge."
    : `${problems} serious problems are open. You can still merge.`;

const counts = (h: H, additions: number, deletions: number) =>
  h.span
    .class("review-counts")
    .children(
      h.span.class("review-plus").children(`+${additions}`),
      h.span.class("review-minus").children(`−${deletions}`),
    );

const commentBox = (h: H, text: string) =>
  h.div.class("review-compose").children(
    h.textarea
      .class("review-input")
      .attr("rows", "3")
      .onMount(FocusText())
      .attr("maxlength", String(MAX_REVIEW_TEXT))
      .attr("placeholder", "Tell the agent what to change on this line")
      .attr("aria-label", "Comment")
      .value(text)
      .on("input", ({ value }) => Message.ChangedComment({ text: value }))
      .on(
        "keydown",
        ({ key, meta, ctrl, composing }) =>
          composing
            ? undefined
            : key === "Enter" && (meta || ctrl)
              ? Message.SavedComment()
              : key === "Escape"
                ? Message.CancelledComment()
                : undefined,
        { preventDefault: true },
      ),
    h.div.class("review-compose-foot").children(
      h.span.class("review-hint").children("⌘ Enter to add"),
      h.span.class("spacer"),
      h.button
        .class("button button-small")
        .attr("type", "button")
        .on("click", Message.CancelledComment())
        .children("Cancel"),
      h.button
        .class("button button-small button-primary")
        .attr("type", "button")
        .disabled(text.trim() === "")
        .on("click", Message.SavedComment())
        .children("Add comment"),
    ),
  );

const savedComment = (h: H, comment: ReviewComment) =>
  h.div.class("review-comment").children(
    h.div.class("review-comment-text").children(writtenWords(h, commentKey(comment), comment.text)),
    h.div.class("review-comment-foot").children(
      h.button
        .class("button-quiet")
        .attr("type", "button")
        .on("click", Message.ClickedLine({ comment }))
        .children("Edit"),
      h.button
        .class("button-quiet")
        .attr("type", "button")
        .on("click", Message.RemovedComment({ key: commentKey(comment) }))
        .children("Remove"),
    ),
  );

/** An open finding, as the pane shows it under its line. */
interface Found {
  readonly agent: string;
  readonly finding: Finding;
}

const foundBox = (h: H, { agent, finding }: Found) =>
  h.div
    .key(`${agent}-${finding.id}`)
    .class("review-comment review-found")
    .children(
      h.div
        .class("review-found-head")
        .children(
          severityMark(h, finding.severity),
          h.span.class("finding-title").children(finding.title),
          h.span.class("spacer"),
          h.span.class("review-hint").children(agent),
        ),
      h.div
        .class("review-comment-text")
        .children(writtenWords(h, `found-${finding.id}`, finding.explanation)),
    );

type Drafts = {
  readonly found: ReadonlyArray<Found>;
  readonly comments: ReadonlyArray<ReviewComment>;
  readonly editing: ReviewComment | null;
  /** The lines show with nothing under them. */
  readonly hidden: boolean;
};

const rowView = (h: H, path: string, row: DiffRow, index: number, drafts: Drafts) => {
  const anchor = anchorOf(row);

  if (row.kind === "hunk" || anchor === null)
    return [
      h.div
        .key(`h${index}`)
        .class("review-row review-hunk")
        .children(
          h.span.class("review-num"),
          h.span.class("review-num"),
          h.span.class("review-code").children(row.text),
        ),
    ];

  const key = commentKey({ path, ...anchor });
  const saved = drafts.comments.find((item) => commentKey(item) === key);
  const editing = drafts.editing !== null && commentKey(drafts.editing) === key;
  const found = drafts.found.filter((item) => commentKey(item.finding) === key);
  const sign = SIGN[row.kind];
  const { hidden } = drafts;

  return [
    h.button
      .key(`r${index}`)
      .class("review-row", row.kind === "add" && "review-add", row.kind === "del" && "review-del")
      .attr("type", "button")
      .attr("title", "Comment on this line")
      .on(
        "click",
        Message.ClickedLine({
          comment: { path, ...anchor, code: row.text, text: saved?.text ?? "" },
        }),
      )
      .children(
        h.span.class("review-num").children(row.old === null ? "" : String(row.old)),
        h.span.class("review-num").children(row.new === null ? "" : String(row.new)),
        h.span
          .class("review-code")
          .children(
            h.span.class("review-sign").children(sign),
            ...(row.text === "" ? [" "] : codeSpans(h, row.text, languageOfPath(path))),
          ),
        h.span
          .class("review-add-mark")
          .attr("aria-hidden", "true")
          .children(icon(h, "plus", 12, 2.4)),
      ),
    hidden || found.length === 0
      ? null
      : h.div
          .key(`f${index}`)
          .class("review-thread")
          .children(found.map((item) => foundBox(h, item))),
    editing && drafts.editing !== null && !hidden
      ? h.div.key(`e${index}`).class("review-thread").children(commentBox(h, drafts.editing.text))
      : hidden || saved === undefined
        ? null
        : h.div.key(`c${index}`).class("review-thread").children(savedComment(h, saved)),
  ];
};

const fileView = (h: H, file: DiffFile, collapsed: ReadonlyArray<string>, drafts: Drafts) => {
  const rows = file.patch === null ? [] : rowsOf(file.patch);
  const noted = drafts.comments.filter((item) => item.path === file.path).length;

  // A large file starts closed; a click on its head opens it like any other.
  const large = rows.length > LARGE_FILE_ROWS;
  const closed = collapsed.includes(file.path) !== large;

  return h.section
    .key(file.path)
    .class("review-file")
    .children(
      h.button
        .class("review-file-head")
        .attr("type", "button")
        .attr("aria-expanded", closed ? "false" : "true")
        .on("click", Message.ToggledFile({ path: file.path }))
        .children(
          icon(h, closed ? "chevronRight" : "chevronDown", 14, 2.2),
          h.span
            .class("review-file-path")
            .attr("title", file.path)
            .children(
              file.previousPath === null ? file.path : `${file.previousPath} → ${file.path}`,
            ),
          statusLabel[file.status] === ""
            ? null
            : h.span.class("review-file-status").children(statusLabel[file.status]),
          noted === 0
            ? null
            : h.span
                .class("review-file-noted")
                .children(noted === 1 ? "1 comment" : `${noted} comments`),
          h.span.class("spacer"),
          counts(h, file.additions, file.deletions),
        ),
      closed
        ? null
        : file.patch === null
          ? h.div
              .class("review-file-empty")
              .children(
                "No text diff: a binary file, a rename with no edits, or a file too large to show.",
              )
          : rows.length === 0
            ? h.div.class("review-file-empty").children("No changed lines.")
            : h.div
                .class("review-rows")
                .children(
                  h.div
                    .class("review-rows-inner")
                    .children(
                      rows.flatMap((row, index) => rowView(h, file.path, row, index, drafts)),
                    ),
                ),
    );
};

const summaryLine = (diff: BranchDiff) => {
  const additions = diff.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = diff.files.reduce((sum, file) => sum + file.deletions, 0);
  const files = diff.files.length === 1 ? "1 file" : `${diff.files.length} files`;

  return { additions, deletions, files };
};

export const ReviewPanel = Html.component({
  name: "ReviewPanel",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** Which change of a thread with several; null: its only one. */
    repository: Schema.NullOr(Schema.String),
    /** One that newer work replaced, as `changeKey` names it; null: the newest one. */
    change: Schema.NullOr(Schema.String),
    /** All changes of the thread that a person can pick here, the newest first. */
    changes: Schema.Array(
      Schema.Struct({
        value: Schema.String,
        label: Schema.String,
        repository: Schema.NullOr(Schema.String),
        change: Schema.NullOr(Schema.String),
      }),
    ),
    /** Which of `changes` is on show. */
    picked: Schema.String,
    /** Whether the thread has a change. Before that, only the last turn can show something. */
    pushed: Schema.Boolean,
    /** The change is open, with its newest commit when that is known. */
    open: Schema.Boolean,
    head: Schema.NullOr(Schema.String),
    /** The words of the merge button, and what it does; null: the change cannot merge now. */
    merge: Schema.NullOr(
      Schema.Struct({
        label: Schema.String,
        title: Schema.String,
        /** A review of the change runs, and the merge waits for it. */
        reviewing: Schema.Boolean,
      }),
    ),
  }),
  model: Schema.Struct({
    scope: DiffScope,
    /** Comments added and not sent yet. */
    comments: Schema.Array(ReviewComment),
    /** The line whose comment box is open, with the text typed so far. */
    editing: Schema.NullOr(ReviewComment),
    /** A note for the whole review. */
    note: Schema.String,
    /** Files whose head was clicked: closed, or opened when large. */
    collapsed: Schema.Array(Schema.String),
    /** The diff shows with no comments: the person's, and those of the review agents. */
    hidden: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    diff: {
      query: GetThreadDiff,
      args: ({ props, model }) => ({
        threadId: ThreadId.make(props.threadId),
        repository: props.repository ?? undefined,
        change: props.change ?? undefined,
        scope: model.scope,
      }),
    },
    reviews: {
      query: ListReviews,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: ($) => ({
      ...loadSaved(placeOf($.props)),
      scope: $.props.pushed ? "all" : "turn",
      editing: null,
      collapsed: [],
      hidden: readHidden(`review.${placeOf($.props)}`),
      notice: null,
    }),
    update: {
      ClickedLine: ($, { comment }) =>
        $.evolve({ editing: comment, notice: null, hidden: false }).run(
          keepHidden(placeOf($.props), false),
        ),
      ToggledHidden: ($) =>
        $.evolve({ hidden: !$.model.hidden }).run(keepHidden(placeOf($.props), !$.model.hidden)),
      ChangedComment: ($, { text }) =>
        $.evolve({ editing: (editing) => (editing === null ? null : { ...editing, text }) }),
      CancelledComment: ($) => $.evolve({ editing: null }),
      SavedComment: ($) => {
        const editing = $.model.editing;

        if (editing === null || editing.text.trim() === "") return $.model;

        const key = commentKey(editing);
        const others = $.model.comments.filter((item) => commentKey(item) !== key);

        if (others.length >= MAX_REVIEW_COMMENTS)
          return $.evolve({
            notice: `A review holds at most ${MAX_REVIEW_COMMENTS} comments. Send these first.`,
          });

        const comments = [...others, { ...editing, text: editing.text.trim() }];

        return $.evolve({ comments, editing: null }).run(
          SaveReview.make({
            place: placeOf($.props),
            saved: { comments, note: $.model.note },
          }).pipe(Command.asNoop),
        );
      },
      RemovedComment: ($, { key }) => {
        const comments = $.model.comments.filter((item) => commentKey(item) !== key);

        return $.evolve({ comments }).run(
          SaveReview.make({
            place: placeOf($.props),
            saved: { comments, note: $.model.note },
          }).pipe(Command.asNoop),
        );
      },
      ChangedNote: ($, { text }) =>
        $.evolve({ note: text }).run(
          SaveReview.make({
            place: placeOf($.props),
            saved: { comments: $.model.comments, note: text },
          }).pipe(Command.asNoop),
        ),
      ToggledFile: ($, { path }) =>
        $.evolve({
          collapsed: (collapsed) =>
            collapsed.includes(path)
              ? collapsed.filter((item) => item !== path)
              : [...collapsed, path],
        }),
      PickedScope: ($, { scope }) => $.evolve({ scope, editing: null }),
      ClickedRefresh: ($) => $.run(RefreshDiff.make({}).pipe(Command.map(() => Message.Noop()))),
      ClickedSend: ($) =>
        $.model.comments.length === 0 && $.model.note.trim() === ""
          ? $.model
          : $.evolve({ notice: null }).run(
              SendReview.make({
                threadId: ThreadId.make($.props.threadId),
                comments: $.model.comments,
                note: $.model.note,
                repository: $.props.repository ?? undefined,
                change: $.props.change ?? undefined,
              }).pipe(
                Command.match({
                  onSuccess: () => Message.Sent(),
                  onFailure: () =>
                    Message.Failed({ reason: "The review was not sent. Try again." }),
                }),
              ),
            ),
      Sent: ($) =>
        $.evolve({ comments: [], note: "", editing: null })
          .run(
            SaveReview.make({
              place: placeOf($.props),
              saved: { comments: [], note: "" },
            }).pipe(Command.asNoop),
          )
          .emit(Events.Sent()),
      Failed: ($, { reason }) => $.evolve({ notice: reason }),
      Noop: ($) => $.model,
      ClickedMerge: ($, { now }) => $.emit(Events.Merged({ now })),
      ClickedClose: ($) => $.emit(Events.Closed()),
      OpenedPage: ($, { artifactId, version }) =>
        $.emit(Events.OpenedPage({ artifactId, version })),
      PickedChange: ($, { value }) => {
        const picked = $.props.changes.find((item) => item.value === value);

        return picked === undefined
          ? $.model
          : $.emit(Events.Picked({ repository: picked.repository, change: picked.change }));
      },
    },
    view: (h, model) => {
      const result = AsyncResult.getOrElse(h.queries.diff, () => null);
      const diff = result?.diff ?? null;

      const reviews = AsyncResult.getOrElse(h.queries.reviews, (): ReadonlyArray<Review> => []);

      const { change, changes, picked } = h.props;
      const ended = change !== null;

      const found = reviews.flatMap((review) =>
        (h.props.repository !== null && review.repository !== h.props.repository) ||
        !isAbout(review, picked, !ended)
          ? []
          : openFindings(review).map((finding): Found => ({ agent: review.agentName, finding })),
      );

      const drafts = {
        comments: model.comments,
        editing: model.editing,
        found,
        hidden: model.hidden,
      };

      const pending = model.comments.length;
      const sending = h.isRunning(SendReview);
      const written = pending > 0 || model.note.trim() !== "" || model.editing !== null;
      // Words that are not sent go first: a merge would leave them behind.
      const merge = diff === null || written || sending ? null : h.props.merge;
      const problems = reviews.reduce((total, review) => total + openProblems(review), 0);
      const total = diff === null ? null : summaryLine(diff);

      // Comments on lines the newest diff no longer has are still sent; say so.
      const keys =
        diff === null
          ? null
          : new Set(
              diff.files.flatMap((file) =>
                file.patch === null
                  ? []
                  : rowsOf(file.patch).flatMap((row) => {
                      const anchor = anchorOf(row);

                      return anchor === null ? [] : [commentKey({ path: file.path, ...anchor })];
                    }),
              ),
            );

      const orphans =
        keys === null || model.hidden
          ? []
          : model.comments.filter((item) => !keys.has(commentKey(item)));

      return h.section.class("review").children(
        h.header.class("review-head").children(
          icon(h, "pullRequest", 16),
          h.div
            .class("review-title-block")
            .children(
              h.h2.class("review-title").children("Review changes"),
              diff === null || total === null
                ? null
                : h.span
                    .class("review-sub")
                    .children(
                      h.span
                        .class("review-sub-text")
                        .children(
                          model.scope === "turn"
                            ? `Since your last message · ${total.files}`
                            : `${diff.head} → ${diff.base} · ${total.files}`,
                        ),
                      counts(h, total.additions, total.deletions),
                    ),
            ),
          h.span.class("spacer"),
          diff === null || pending + found.length === 0
            ? null
            : h.button
                .key("hide")
                .class("icon-button")
                .attr("type", "button")
                .attr("aria-label", model.hidden ? "Show comments" : "Hide comments")
                .attr("title", model.hidden ? "Show comments" : "Hide comments")
                .on("click", Message.ToggledHidden())
                .children(icon(h, model.hidden ? "eyeOff" : "eye", 16)),
          h.button
            .class("icon-button")
            .attr("type", "button")
            .attr("aria-label", "Read the diff again")
            .attr("title", "Read the diff again")
            .disabled(AsyncResult.isWaiting(h.queries.diff))
            .on("click", Message.ClickedRefresh())
            .children(
              AsyncResult.isWaiting(h.queries.diff) ? spinner(h, 14) : icon(h, "rewind", 15),
            ),
          diff === null || diff.url === null
            ? null
            : h.a
                .class("icon-button review-external")
                .attr("href", diff.url)
                .attr("target", "_blank")
                .attr("rel", "noreferrer")
                .attr("aria-label", "Open on the code host")
                .attr("title", "Open on the code host")
                .children(icon(h, "external", 16)),
          h.button
            .class("icon-button")
            .attr("type", "button")
            .attr("aria-label", "Close")
            .on("click", Message.ClickedClose())
            .children(icon(h, "close", 16)),
        ),
        ended && changes.length < 2
          ? null
          : h.div.class("review-scope").children(
              changes.length < 2
                ? null
                : Dropdown(h, {
                    key: "change",
                    props: { label: "Change to show", options: changes, value: picked },
                    onEmit: { Picked: ({ value }) => Message.PickedChange({ value }) },
                  }),
              // The last turn worked on the newest change.
              ended
                ? null
                : h.div
                    .class("segmented")
                    .attr("role", "radiogroup")
                    .attr("aria-label", "Changes to show")
                    .children(
                      DiffScope.literals.map((scope) =>
                        h.button
                          .key(scope)
                          .class("segment", model.scope === scope && "selected")
                          .attr("type", "button")
                          .attr("role", "radio")
                          .attr("aria-checked", model.scope === scope ? "true" : "false")
                          .on("click", Message.PickedScope({ scope }))
                          .children(scopeLabel[scope]),
                      ),
                    ),
            ),
        h.props.pushed && model.scope !== "turn" && !ended
          ? h.div.class("review-explanation").children(
              ChangeExplanation(h, {
                key: "explanation",
                props: {
                  projectId: h.props.projectId,
                  threadId: h.props.threadId,
                  repository: h.props.repository,
                  open: h.props.open,
                  head: h.props.head,
                },
                onEmit: { OpenedPage: (page) => Message.OpenedPage(page) },
              }),
            )
          : null,
        AsyncResult.match(lastGood(h.queries.diff), {
          onInitial: () => h.div.class("review-empty").children("Reading the diff"),
          onFailure: (failure) =>
            h.div.class("failed-screen").children(loadFailed(h, failure, "The diff did not load")),
          onSuccess: ({ value }) =>
            value.diff === null
              ? h.div.class("review-empty").children(value.problem ?? "There is no diff yet.")
              : value.diff.files.length === 0
                ? h.div
                    .class("review-empty")
                    .children(
                      model.scope === "turn"
                        ? "No changes since your last message."
                        : `No changes on ${value.diff.head} against ${value.diff.base} yet.`,
                    )
                : h.div.class("review-files").children(
                    value.diff.truncated
                      ? h.p
                          .class("review-note")
                          .children(
                            "This diff is large. Only the first files are shown here; the code host has the rest.",
                          )
                      : null,
                    value.diff.files.map((file) => fileView(h, file, model.collapsed, drafts)),
                  ),
        }),
        h.footer.class("review-foot").children(
          orphans.length === 0
            ? null
            : h.div.class("review-orphans").children(
                h.span
                  .class("review-hint")
                  .children(
                    orphans.length === 1
                      ? "1 comment is on a line the diff no longer shows. It is still sent."
                      : `${orphans.length} comments are on lines the diff no longer shows. They are still sent.`,
                  ),
                orphans.map((comment) =>
                  h.div
                    .key(commentKey(comment))
                    .class("review-orphan")
                    .children(
                      h.span
                        .class("review-orphan-where")
                        .children(`${comment.path}:${comment.line}`),
                      h.span.class("review-orphan-text").children(snippetOf(comment.text)),
                      h.button
                        .class("button-quiet")
                        .attr("type", "button")
                        .on("click", Message.RemovedComment({ key: commentKey(comment) }))
                        .children("Remove"),
                    ),
                ),
              ),
          h.textarea
            .class("review-note-input")
            .attr("rows", "1")
            .attr("maxlength", String(MAX_REVIEW_TEXT))
            .attr("placeholder", "Add a note for the whole review (optional)")
            .attr("aria-label", "Note for the whole review")
            .value(model.note)
            .on("input", ({ value }) => Message.ChangedNote({ text: value })),
          h.div.class("review-foot-row").children(
            model.notice === null
              ? h.span
                  .class("review-hint")
                  .children(
                    merge !== null && problems > 0
                      ? problemsHint(problems)
                      : ended && pending === 0
                        ? "This one has ended. The agent gets your comments as new work."
                        : pendingHint(pending),
                  )
              : h.span.class("review-hint danger").attr("role", "alert").children(model.notice),
            h.span.class("spacer"),
            h.button
              .class("button", merge === null && "button-primary")
              .attr("type", "button")
              .disabled(sending || (pending === 0 && model.note.trim() === ""))
              .on("click", Message.ClickedSend())
              .children(sending ? "Sending" : "Send review"),
            merge === null
              ? null
              : merge.reviewing
                ? h.span
                    .key("merge-verified")
                    .class("merge-split")
                    .children(
                      h.button
                        .class("button")
                        .attr("type", "button")
                        .attr("title", AFTER_REVIEW_TITLE)
                        .on("click", Message.ClickedMerge({ now: false }))
                        .children(
                          h.span.class("button-name").children(`${merge.label} when verified`),
                        ),
                      MergeNow(h, {
                        props: { label: `${merge.label} now` },
                        onEmit: { Picked: () => Message.ClickedMerge({ now: true }) },
                      }),
                    )
                : h.button
                    .key("merge")
                    .class("button button-primary")
                    .attr("type", "button")
                    .attr("title", merge.title)
                    .on("click", Message.ClickedMerge({ now: true }))
                    .children(merge.label),
          ),
        ),
      );
    },
  })
  .pipe(
    Component.provide([
      GetThreadDiff.layer,
      ListReviews.layer,
      SendReview.layer,
      RefreshDiff.layer,
    ]),
  );
