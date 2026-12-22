import { ProjectId } from "@farstep/contract/Ids";
import { isTextFile, ProjectFile } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import { readFile } from "../client/Files.ts";
import { WriteTextFile } from "../client/Rpc.ts";
import { codeSpans } from "./Code.ts";
import { languageOfPath } from "../ui/Code.ts";

/** One project file, read in the Context panel: Markdown, text or an image. Text can be edited. */

/** Larger text is downloaded, not shown. */
const TEXT_LIMIT = 1_000_000;

const IMAGE_LIMIT = 30_000_000;

type Kind = "markdown" | "text" | "image" | "none";

const kindOf = (file: ProjectFile): Kind => {
  if (file.contentType.startsWith("image/")) return file.size > IMAGE_LIMIT ? "none" : "image";

  if (!isTextFile(file.path, file.contentType) || file.size > TEXT_LIMIT) return "none";

  return /\.(md|markdown)$/i.test(file.path) ? "markdown" : "text";
};

/** A file's text, or an object URL for an image. `updatedAt` makes a changed file load again. */
class FileContent extends Query.Service<FileContent>()("farstep/FileContent", {
  args: {
    projectId: ProjectId,
    path: Schema.String,
    updatedAt: Schema.Number,
    image: Schema.Boolean,
  },
  success: Schema.String,
  error: Schema.String,
  staleTime: "1 hour",
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectId, path, image }) =>
      readFile(projectId, path).pipe(
        Effect.flatMap((blob) =>
          image
            ? Effect.sync(() => URL.createObjectURL(blob))
            : Effect.tryPromise(() => blob.text()),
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
    kind: Schema.Literals(["markdown", "text", "image"]),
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
        image: props.kind === "image",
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
            .attr("autofocus", "autofocus")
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

    return AsyncResult.match(h.queries.content, {
      onInitial: () => h.p.class("ctx-empty").children("Loading the file"),
      onFailure: () => h.p.class("ctx-empty").children("The file could not be loaded."),
      onSuccess: ({ value }) => {
        if (h.props.kind === "image")
          return h.img.class("file-image").attr("src", value).attr("alt", h.props.file.path);

        const body =
          value.trim() === ""
            ? h.p.class("ctx-empty").children("This file is empty.")
            : h.props.kind === "markdown"
              ? Markdown.view(
                  h,
                  MarkdownParser.parseMarkdownLenient(value, { islands: {} }).document,
                ).class("prose file-prose")
              : h.pre
                  .class("file-code")
                  .children(
                    h.code.children(codeSpans(h, value, languageOfPath(h.props.file.path))),
                  );

        return h.div
          .class("file-body")
          .children(
            h.button
              .class("button button-quiet file-edit-button")
              .attr("type", "button")
              .on("click", Message.ClickedEdit({ text: value }))
              .children("Edit"),
            body,
          );
      },
    });
  },
});

const FileText = content.pipe(Component.provide([FileContent.layer, WriteTextFile.layer]));

export const fileView = <M>(h: Html.H<M>, projectId: string, file: ProjectFile) => {
  const kind = kindOf(file);

  return kind === "none"
    ? h.p
        .class("ctx-empty")
        .children("This file has no preview here. Download it to open it. Agents can still use it.")
    : FileText(h, { key: `file-${file.path}`, props: { projectId, file, kind } });
};
