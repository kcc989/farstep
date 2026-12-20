import {
  ARTIFACT_SANDBOX,
  ArtifactId,
  type ArtifactView,
  sandboxDocument,
} from "@farstep/contract/Artifact";
import { ProjectId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetArtifact } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";

/**
 * One artifact: an HTML page an agent made. It renders in a sandboxed frame
 * with an opaque origin and a strict content policy, beside the chat as a
 * panel or alone on its own page (its link). The owner steps through
 * versions, reads the code, copies the link or downloads the file.
 */

const Message = UiSchema.TaggedEnum({
  PickedVersion: { version: Schema.Number },
  PickedMode: { mode: Schema.Literals(["preview", "code"]) },
  ClickedCopy: {},
  Copied: {},
  ClickedClose: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const CopyLink = Command.make("farstep/CopyLink", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const linkOf = (projectId: string, artifactId: string) =>
  `${globalThis.location.origin}${AppRoute.Artifact.href({ params: { projectId, artifactId } })}`;

const fileName = (view: ArtifactView) => `${view.summary.id}-v${view.current.version}.html`;

const versionStepper = (h: H, view: ArtifactView) => {
  const index = view.versions.indexOf(view.current.version);
  const previous = view.versions[index - 1];
  const next = view.versions[index + 1];

  return h.div
    .class("artifact-versions")
    .attr("role", "group")
    .attr("aria-label", "Versions")
    .children(
      h.button
        .class("icon-button")
        .attr("aria-label", "Earlier version")
        .disabled(previous === undefined)
        .on("click", Message.PickedVersion({ version: previous ?? view.current.version }))
        .children(icon(h, "back", 14, 2.2)),
      h.span
        .class("artifact-version-label")
        .children(`v${view.current.version} of ${view.summary.version}`),
      h.button
        .class("icon-button")
        .attr("aria-label", "Later version")
        .disabled(next === undefined)
        .on("click", Message.PickedVersion({ version: next ?? view.current.version }))
        .children(icon(h, "forward", 14, 2.2)),
    );
};

const modeSwitch = (h: H, mode: "preview" | "code") =>
  h.div
    .class("artifact-modes")
    .attr("role", "tablist")
    .children(
      (["preview", "code"] as const).map((item) =>
        h.button
          .key(item)
          .class("artifact-mode", mode === item && "selected")
          .attr("role", "tab")
          .attr("aria-selected", mode === item ? "true" : "false")
          .on("click", Message.PickedMode({ mode: item }))
          .children(item === "preview" ? "Preview" : "Code"),
      ),
    );

export const ArtifactPanel = Html.component({
  name: "ArtifactPanel",
  props: Schema.Struct({
    projectId: Schema.String,
    artifactId: Schema.String,
    /** The version to open first; null opens the latest. */
    version: Schema.NullOr(Schema.Number),
    /** Alone on its own page instead of beside the chat. */
    standalone: Schema.Boolean,
  }),
  model: Schema.Struct({
    version: Schema.NullOr(Schema.Number),
    mode: Schema.Literals(["preview", "code"]),
    copied: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: {
    artifact: {
      query: GetArtifact,
      args: ({ props, model }) => ({
        projectId: ProjectId.make(props.projectId),
        artifactId: ArtifactId.make(props.artifactId),
        version: model.version,
      }),
    },
  },
})
  .make({
    init: ($) => ({ version: $.props.version, mode: "preview" as const, copied: false }),
    update: {
      PickedVersion: ($, { version }) => $.evolve({ version }),
      PickedMode: ($, { mode }) => $.evolve({ mode }),
      ClickedCopy: ($) =>
        $.run(
          CopyLink.make({ text: linkOf($.props.projectId, $.props.artifactId) }).pipe(
            Command.map(() => Message.Copied()),
          ),
        ),
      Copied: ($) => $.evolve({ copied: true }),
      ClickedClose: ($) => $.emit(Events.Closed()),
    },
    view: (h, model) =>
      h.section.class("artifact", h.props.standalone && "artifact-standalone").children(
        AsyncResult.match(h.queries.artifact, {
          onInitial: () => h.div.class("artifact-loading").children("Loading artifact"),
          onFailure: () =>
            h.div.class("artifact-loading").children("This artifact could not be loaded."),
          onSuccess: ({ value: view }) => [
            h.header.class("artifact-head").children(
              h.props.standalone
                ? h.a
                    .class("icon-button")
                    .attr(
                      "href",
                      AppRoute.Project.href({ params: { projectId: h.props.projectId } }),
                    )
                    .attr("aria-label", "Back to the project")
                    .children(icon(h, "back", 18))
                : icon(h, "artifact", 16),
              h.div
                .class("artifact-title-block")
                .children(
                  h.h2.class("artifact-title").children(view.current.title),
                  h.span
                    .class("artifact-sub")
                    .children(`Updated ${ago(view.current.at, Date.now())} ago`),
                ),
              h.span.class("spacer"),
              view.versions.length > 1 ? versionStepper(h, view) : null,
              modeSwitch(h, model.mode),
              h.button
                .class("icon-button")
                .attr("aria-label", model.copied ? "Link copied" : "Copy link")
                .attr("title", model.copied ? "Link copied" : "Copy link")
                .on("click", Message.ClickedCopy())
                .children(icon(h, model.copied ? "check" : "link", 16)),
              h.a
                .class("icon-button")
                .attr(
                  "href",
                  `data:text/html;charset=utf-8,${encodeURIComponent(view.current.html)}`,
                )
                .attr("download", fileName(view))
                .attr("aria-label", "Download")
                .attr("title", "Download")
                .children(icon(h, "download", 16)),
              h.props.standalone
                ? null
                : h.a
                    .class("icon-button artifact-external")
                    .attr(
                      "href",
                      AppRoute.Artifact.href({
                        params: { projectId: h.props.projectId, artifactId: h.props.artifactId },
                      }),
                    )
                    .attr("target", "_blank")
                    .attr("aria-label", "Open in a new tab")
                    .attr("title", "Open in a new tab")
                    .children(icon(h, "external", 16)),
              h.props.standalone
                ? null
                : h.button
                    .class("icon-button")
                    .attr("aria-label", "Close")
                    .on("click", Message.ClickedClose())
                    .children(icon(h, "close", 16)),
            ),
            model.mode === "preview"
              ? h.iframe
                  .key(`${view.summary.id}-${view.current.version}`)
                  .class("artifact-frame")
                  .attr("title", view.current.title)
                  .attr("sandbox", ARTIFACT_SANDBOX)
                  .attr("referrerpolicy", "no-referrer")
                  .attr("srcdoc", sandboxDocument(view.current.html))
              : h.pre.class("code artifact-code").children(view.current.html),
          ],
        }),
      ),
  })
  .pipe(Component.provide([GetArtifact.layer]));

/** An artifact's own page: the link the panel copies. */
export const ArtifactPage = Html.component({
  name: "ArtifactPage",
  props: Schema.Struct({ projectId: Schema.String, artifactId: Schema.String }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Closed: {} }),
}).make({
  init: () => ({}),
  update: { Closed: ($) => $.model },
  view: (h) =>
    h.div.class("artifact-page").children(
      ArtifactPanel(h, {
        key: `artifact-${h.props.artifactId}`,
        props: {
          projectId: h.props.projectId,
          artifactId: h.props.artifactId,
          version: null,
          standalone: true,
        },
      }),
    ),
});
