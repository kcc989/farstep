import { ProjectId } from "@farstep/contract/Ids";
import { isTextFile, ProjectFile } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Query, UiSchema } from "effect/ui";
import { Html, HtmlMount, Markdown, MarkdownParser } from "effect/ui/html";
import { readAttachment } from "../client/Attachments.ts";
import { ShownTag, WriteTextFile } from "../client/Rpc.ts";
import { codeSpans } from "./Code.ts";
import { isPlain, languageOfPath } from "../ui/Code.ts";
import { icon } from "../ui/Icons.ts";
import { FocusStart } from "./Focus.ts";
import { pictureLinks } from "./Picture.ts";
import { FileViewer } from "./Screen.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/**
 * One file: Markdown, text, an image, a link to a PDF, or the screen of an extension that opens its type. The Context panel shows project files, whose text
 * can be edited; a chat shows the files of its messages, which stay as they were sent.
 */

/** Larger text is downloaded, not shown. */
const TEXT_LIMIT = 1_000_000;

const IMAGE_LIMIT = 30_000_000;

const Shown = Schema.Literals(["markdown", "text", "image", "pdf"]);

type Kind = typeof Shown.Type | "none";

const kindOf = (file: ProjectFile): Kind => {
  if (file.contentType.startsWith("image/")) return file.size > IMAGE_LIMIT ? "none" : "image";

  if (file.contentType === "application/pdf") return file.size > IMAGE_LIMIT ? "none" : "pdf";

  if (!isTextFile(file.path, file.contentType) || file.size > TEXT_LIMIT) return "none";

  return /\.(md|markdown)$/i.test(file.path) ? "markdown" : "text";
};

/**
 * A file's text, or a URL of its content for an image or a PDF. `updatedAt` makes a changed file load
 * again.
 */
class FileContent extends Query.Service<FileContent>()("farstep/FileContent", {
  args: {
    projectId: ProjectId,
    path: Schema.String,
    updatedAt: Schema.Number,
    kind: Shown,
  },
  success: Schema.String,
  error: Schema.String,
  staleTime: "1 hour",
  tags: [ShownTag],
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectId, path, kind }) =>
      readAttachment(projectId, path).pipe(
        Effect.flatMap((blob) =>
          kind === "text" || kind === "markdown"
            ? Effect.tryPromise(() => blob.text())
            : kind === "image" && /xml/i.test(blob.type)
              ? // An SVG can hold a script, and a tab with an object URL has this page's origin. A
                // tab with a data URL has none.
                Effect.tryPromise(() => blob.text()).pipe(
                  Effect.map((text) => `data:image/svg+xml,${encodeURIComponent(text)}`),
                )
              : Effect.sync(() =>
                  URL.createObjectURL(
                    // The tab has this page's origin: nothing else than a PDF or a picture may load.
                    kind === "pdf" || !blob.type.startsWith("image/")
                      ? new Blob([blob], {
                          type: kind === "pdf" ? "application/pdf" : "application/octet-stream",
                        })
                      : blob,
                  ),
                ),
        ),
        Effect.mapError(() => "not loaded"),
      ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  ClickedEdit: { text: Schema.String },
  Changed: { value: Schema.String },
  ClickedCancel: {},
  Submitted: {},
  Saved: { ok: Schema.Boolean },
});

const content = Html.component({
  name: "FileText",
  props: Schema.Struct({
    projectId: Schema.String,
    file: ProjectFile,
    kind: Shown,
    editable: Schema.Boolean,
  }),
  model: Schema.Struct({ draft: Schema.NullOr(Schema.String), failed: Schema.Boolean }),
  message: Message,
  queries: {
    content: {
      query: FileContent,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        path: props.file.path,
        updatedAt: props.file.updatedAt,
        kind: props.kind,
      }),
    },
  },
}).make({
  init: () => ({ draft: null, failed: false }),
  update: {
    ClickedEdit: ($, { text }) => $.evolve({ draft: text, failed: false }),
    Changed: ($, { value }) => $.evolve({ draft: value }),
    ClickedCancel: ($) => $.evolve({ draft: null, failed: false }),
    Submitted: ($) =>
      $.model.draft === null
        ? $.model
        : $.evolve({ failed: false }).run(
            WriteTextFile.make({
              projectId: ProjectId.make($.props.projectId),
              path: $.props.file.path,
              content: $.model.draft,
            }).pipe(
              Command.match({
                onSuccess: () => Message.Saved({ ok: true }),
                onFailure: () => Message.Saved({ ok: false }),
              }),
            ),
          ),
    // The draft stays when the save failed: nothing the person wrote is lost.
    Saved: ($, { ok }) => $.evolve(ok ? { draft: null } : { failed: true }),
  },
  view: (h, model) => {
    if (model.draft !== null)
      return h.form
        .class("file-edit")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.textarea
            .class("ctx-textarea file-textarea")
            .attr("aria-label", `Text of ${h.props.file.path}`)
            .onMount(FocusStart())
            .value(model.draft)
            .on("input", ({ value }) => Message.Changed({ value })),
          model.failed
            ? h.p.class("ctx-notice").attr("role", "alert").children("The file was not saved.")
            : null,
          h.div
            .class("ctx-actions")
            .children(
              h.button
                .class("button button-quiet")
                .attr("type", "button")
                .on("click", Message.ClickedCancel())
                .children("Cancel"),
              h.button
                .class("button button-primary")
                .attr("type", "submit")
                .disabled(h.isRunning(WriteTextFile))
                .children("Save"),
            ),
        );

    return AsyncResult.match(lastGood(h.queries.content), {
      onInitial: () => h.p.class("ctx-empty").children("Loading the file"),
      onFailure: (failure) => loadFailed(h, failure, "The file did not load"),
      onSuccess: ({ value }) => {
        if (h.props.kind === "image")
          return h.img.class("file-image").attr("src", value).attr("alt", h.props.file.path);

        // The page may frame only the server (`lockFrames`), so a PDF gets a tab of its own.
        if (h.props.kind === "pdf")
          return h.a
            .class("button button-primary")
            .attr("href", value)
            .attr("target", "_blank")
            .attr("rel", "noopener")
            .children("Open in a new tab");

        const body =
          value.trim() === ""
            ? h.p.class("ctx-empty").children("This file is empty.")
            : h.props.kind === "markdown"
              ? Markdown.view(
                  h,
                  MarkdownParser.parseMarkdownLenient(value, { islands: {} }).document,
                  { views: pictureLinks() },
                ).class("prose file-prose")
              : h.pre
                  .class("file-code", isPlain(languageOfPath(h.props.file.path)) && "file-text")
                  .children(
                    h.code.children(codeSpans(h, value, languageOfPath(h.props.file.path))),
                  );

        return h.div.class("file-body").children(
          h.props.editable
            ? h.button
                .class("button button-quiet file-edit-button")
                .attr("type", "button")
                .on("click", Message.ClickedEdit({ text: value }))
                .children("Edit")
            : null,
          body,
        );
      },
    });
  },
});

/** Larger images show the file icon in the list: a small picture is not worth the bytes. */
const THUMB_LIMIT = 5_000_000;

export const hasThumb = (file: ProjectFile) =>
  file.contentType.startsWith("image/") && file.size <= THUMB_LIMIT;

const ThumbProps = Schema.Struct({
  projectId: Schema.String,
  path: Schema.String,
  updatedAt: Schema.Number,
});

const ThumbImage = Html.component({
  name: "FileThumbImage",
  props: ThumbProps,
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: {
    content: {
      query: FileContent,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        path: props.path,
        updatedAt: props.updatedAt,
        kind: Shown.literals[2],
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      AsyncResult.match(h.queries.content, {
        onInitial: () => h.span.class("ctx-thumb-wait"),
        onFailure: () => icon(h, "file", 22),
        onSuccess: ({ value }) => h.img.class("ctx-thumb-image").attr("src", value).attr("alt", ""),
      }),
  })
  .pipe(Component.provide([FileContent.layer]));

const ThumbMessage = UiSchema.TaggedEnum({ Showed: { visible: Schema.Boolean } });

/** A small picture of an image file, loaded when its row first comes on screen. */
export const FileThumb = Html.component({
  name: "FileThumb",
  props: ThumbProps,
  model: Schema.Struct({ seen: Schema.Boolean }),
  message: ThumbMessage,
}).make({
  init: () => ({ seen: false }),
  update: {
    Showed: ($, { visible }) => $.evolve({ seen: (seen) => seen || visible }),
  },
  view: (h, model) =>
    h.span
      .class("ctx-thumb")
      .onMount(
        HtmlMount.OnScreen({}).pipe(Mount.map((visible) => ThumbMessage.Showed({ visible }))),
      )
      .children(model.seen ? ThumbImage(h, { key: "image", props: h.props }) : null),
});

const FileText = content.pipe(Component.provide([FileContent.layer, WriteTextFile.layer]));

export const fileView = <M>(
  h: Html.H<M>,
  projectId: string,
  file: ProjectFile,
  editable = true,
  /** Esc was pressed in the screen of an extension that shows the file. */
  onEscaped?: () => M,
) => {
  const found = kindOf(file);
  const kind = found === "pdf" && editable ? "none" : found;

  return kind === "none"
    ? FileViewer(h, {
        key: `viewer-${file.path}`,
        props: {
          projectId,
          file,
          none: editable
            ? "This file has no preview here. Download it to open it. Agents can still use it."
            : "This type of file has no preview here.",
        },
        ...(onEscaped === undefined ? undefined : { onEmit: { Escaped: onEscaped } }),
      })
    : FileText(h, { key: `file-${file.path}`, props: { projectId, file, kind, editable } });
};
