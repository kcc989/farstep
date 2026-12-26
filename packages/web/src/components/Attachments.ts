import { ProjectId } from "@farstep/contract/Ids";
import { Attachment, IMAGE_TYPES } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { attachmentOf, AttachmentUrl, isStored, type StagedFile } from "../client/Attachments.ts";
import { DownloadFile } from "../client/Files.ts";
import { formatBytes } from "../ui/Files.ts";
import { icon } from "../ui/Icons.ts";
import { fileView } from "./FileView.ts";

/**
 * Files and images on a message: images as thumbnails, other files as chips. A press opens the
 * file over the app. Staged files show the same way in the composer, each with a remove button.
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
        onInitial: () => h.span.class("attach-wait"),
        onFailure: () =>
          h.span
            .class("attach-wait")
            .attr("title", `${h.props.attachment.name} could not load`)
            .children(icon(h, "file", 18)),
        onSuccess: ({ value }) =>
          h.img.attr("src", value).attr("alt", h.props.attachment.name).attr("draggable", "false"),
      }),
  })
  .pipe(Component.provide([AttachmentUrl.layer]));

const ItemMessage = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ClickedDownload: {},
  Downloaded: {},
});

/** The file over the app: a modal of the browser, so that nothing around the message clips it. */
const preview = (h: Html.H<typeof ItemMessage.Type>, projectId: string, attachment: Attachment) => {
  const image = isImage(attachment.contentType);

  return h.dialog
    .class("file-preview")
    .attr("aria-label", attachment.name)
    .modal(true)
    .on("cancel", ItemMessage.Closed())
    .children(
      h.div.class("file-preview-sheet", image && "file-preview-picture").children(
        h.div.class("file-preview-head").children(
          h.span.class("file-preview-name").children(attachment.name),
          h.span.class("file-preview-size").children(formatBytes(attachment.size)),
          isStored(attachment)
            ? h.button
                .class("icon-button")
                .attr("type", "button")
                .attr("aria-label", `Download ${attachment.name}`)
                .attr("title", "Download")
                .on("click", ItemMessage.ClickedDownload())
                .children(icon(h, "download", 17))
            : null,
          h.button
            .class("icon-button")
            .attr("type", "button")
            .attr("aria-label", "Close")
            .attr("title", "Close")
            .on("click", ItemMessage.Closed())
            .children(icon(h, "close", 17)),
        ),
        h.div
          .class("file-preview-body")
          .children(
            image
              ? AttachmentImage(h, { key: "image", props: { projectId, attachment } })
              : fileView(h, projectId, { ...attachment, pinned: false, updatedAt: 0 }, false, () =>
                  ItemMessage.Closed(),
                ),
          ),
      ),
      // Escape presses the scrim (`Shortcuts.ts`). It comes last: the first button gets the focus.
      h.button
        .class("sheet-scrim")
        .attr("type", "button")
        .attr("tabindex", "-1")
        .attr("aria-label", "Close")
        .on("click", ItemMessage.Closed()),
    );
};

const AttachmentItem = Html.component({
  name: "AttachmentItem",
  props: Props,
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ItemMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: ($) => $.evolve({ open: true }),
    Closed: ($) => $.evolve({ open: false }),
    ClickedDownload: ($) =>
      $.run(
        DownloadFile.make({ projectId: $.props.projectId, path: $.props.attachment.path }).pipe(
          Command.map(() => ItemMessage.Downloaded()),
        ),
      ),
    Downloaded: ($) => $.model,
  },
  view: (h, model) => {
    const { projectId, attachment } = h.props;
    const image = isImage(attachment.contentType);

    return h.div.class("attach-item").children(
      h.button
        .class(image ? "attach-thumb" : "attach-chip")
        .attr("type", "button")
        .attr("title", attachment.name)
        .attr("aria-label", `Open ${attachment.name}`)
        .on("click", ItemMessage.Opened())
        .children(
          image
            ? AttachmentImage(h, { key: "thumb", props: h.props })
            : [
                icon(h, "file", 15),
                h.span.class("attach-chip-name").children(attachment.name),
                h.span.class("attach-chip-size").children(formatBytes(attachment.size)),
              ],
        ),
      model.open ? preview(h, projectId, attachment) : null,
    );
  },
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
            AttachmentItem(h, { key: attachment.path, props: { projectId, attachment } }),
          ),
        );

/** Files waiting in the composer. With no `remove`, they show without a remove button. */
export const stagedFiles = <M>(
  h: Html.H<M>,
  projectId: string,
  files: ReadonlyArray<StagedFile>,
  remove?: (file: StagedFile) => M,
) =>
  files.length === 0
    ? null
    : h.div.class("attach-list attach-staged").children(
        files.map((file) =>
          h.div
            .key(file.id)
            .class("attach-staged-item")
            .children(
              AttachmentItem(h, {
                key: `staged-${file.id}`,
                props: { projectId, attachment: attachmentOf(file) },
              }),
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

/**
 * While files are dragged over the window, a line around the whole chat shows that it takes them;
 * `dragging` says that a drop now adds them.
 */
export const dropHint = <M>(
  h: Html.H<M>,
  { dragging, filesNear }: { readonly dragging: boolean; readonly filesNear: boolean },
) =>
  dragging || filesNear
    ? h.div
        .class("drop-hint", dragging && "drop-hint-over")
        .attr("aria-hidden", "true")
        .children(...(dragging ? [icon(h, "plus", 16, 2), "Drop to add to your message"] : []))
    : null;
