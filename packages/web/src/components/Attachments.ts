import { ProjectId } from "@farstep/contract/Ids";
import { Attachment, IMAGE_TYPES } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AttachmentUrl, type StagedFile } from "../client/Attachments.ts";
import { DownloadFile } from "../client/Files.ts";
import { formatBytes } from "../ui/Files.ts";
import { icon } from "../ui/Icons.ts";

/**
 * Files and images on a message: images as thumbnails (opened full size in a
 * new tab), other files as chips that download. Staged files show the same
 * way in the composer, each with a remove button.
 */

const isImage = (contentType: string) => IMAGE_TYPES.includes(contentType);

const Props = Schema.Struct({ projectId: Schema.String, attachment: Attachment });

const AttachmentImage = Html.component({
  name: "AttachmentImage",
  props: Props,
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: {
    url: {
      query: AttachmentUrl,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        path: props.attachment.path,
      }),
    },
  },
})
  .make({
    init: () => ({}),
    update: {},
    view: (h) =>
      AsyncResult.match(h.queries.url, {
        onInitial: () =>
          h.span
            .class("attach-thumb attach-thumb-wait")
            .attr("aria-label", h.props.attachment.name),
        onFailure: () =>
          h.span
            .class("attach-thumb attach-thumb-wait")
            .attr("title", `${h.props.attachment.name} could not load`)
            .children(icon(h, "file", 18)),
        onSuccess: ({ value }) =>
          h.a
            .class("attach-thumb")
            .attr("href", value)
            .attr("target", "_blank")
            .attr("rel", "noopener")
            .attr("title", h.props.attachment.name)
            .children(h.img.attr("src", value).attr("alt", h.props.attachment.name)),
      }),
  })
  .pipe(Component.provide([AttachmentUrl.layer]));

const FileMessage = UiSchema.TaggedEnum({ Clicked: {}, Done: {} });

const AttachmentFile = Html.component({
  name: "AttachmentFile",
  props: Props,
  model: Schema.Struct({}),
  message: FileMessage,
}).make({
  init: () => ({}),
  update: {
    Clicked: ($) =>
      $.run(
        DownloadFile.make({ projectId: $.props.projectId, path: $.props.attachment.path }).pipe(
          Command.map(() => FileMessage.Done()),
        ),
      ),
    Done: ($) => $.model,
  },
  view: (h) =>
    h.button
      .class("attach-chip")
      .attr("type", "button")
      .attr("title", `Download ${h.props.attachment.name}`)
      .on("click", FileMessage.Clicked())
      .children(
        icon(h, "file", 15),
        h.span.class("attach-chip-name").children(h.props.attachment.name),
        h.span.class("attach-chip-size").children(formatBytes(h.props.attachment.size)),
      ),
});

/** The attachments of a sent message. */
export const messageAttachments = <M>(
  h: Html.H<M>,
  projectId: string,
  attachments: ReadonlyArray<Attachment> | undefined,
) =>
  attachments === undefined || attachments.length === 0
    ? null
    : h.div
        .class("attach-list")
        .children(
          attachments.map((attachment) =>
            isImage(attachment.contentType)
              ? AttachmentImage(h, { key: attachment.path, props: { projectId, attachment } })
              : AttachmentFile(h, { key: attachment.path, props: { projectId, attachment } }),
          ),
        );

/** Files waiting in the composer. With no `remove`, they show without a remove button. */
export const stagedFiles = <M>(
  h: Html.H<M>,
  files: ReadonlyArray<StagedFile>,
  remove?: (file: StagedFile) => M,
) =>
  files.length === 0
    ? null
    : h.div.class("attach-list attach-staged").children(
        files.map((file) =>
          h.div
            .key(file.id)
            .class("attach-staged-item", file.preview !== null && "attach-staged-image")
            .children(
              file.preview === null
                ? h.span
                    .class("attach-chip")
                    .children(
                      icon(h, "file", 15),
                      h.span.class("attach-chip-name").children(file.name),
                      h.span.class("attach-chip-size").children(formatBytes(file.size)),
                    )
                : h.span
                    .class("attach-thumb")
                    .attr("title", file.name)
                    .children(h.img.attr("src", file.preview).attr("alt", file.name)),
              remove === undefined
                ? null
                : h.button
                    .class("attach-remove")
                    .attr("type", "button")
                    .attr("aria-label", `Remove ${file.name}`)
                    .on("click", remove(file))
                    .children(icon(h, "close", 11, 2.4)),
            ),
        ),
      );
