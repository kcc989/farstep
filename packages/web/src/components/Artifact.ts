import {
  ARTIFACT_SANDBOX,
  ArtifactId,
  type ArtifactToolState,
  type ArtifactView,
  sandboxDocument,
  usesArtifactBridge,
} from "@farstep/contract/Artifact";
import { ProjectId } from "@farstep/contract/Ids";
import { type Project, PROJECT_TAB_LIMIT, tabNameOf, tabOf } from "@farstep/contract/Project";
import { withArtifactStyle } from "@farstep/design/Artifact";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ForgetArtifactTool, GetArtifact, GetProject, SetArtifactTab } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { ago } from "../ui/View.ts";
import { ArtifactBridge, ArtifactHost, BridgeEvent, ToolQuestion } from "./ArtifactBridge.ts";
import { DocumentBody } from "./Document.ts";

/**
 * One artifact: an HTML page an agent made. It renders in a sandboxed frame
 * with an opaque origin and a strict content policy, beside the chat as a
 * panel or alone on its own page (its link). The owner steps through
 * versions, reads the code, copies the link or downloads the file. A page that
 * calls MCP tools shows which, and its questions come up under the frame.
 */

const Message = UiSchema.TaggedEnum({
  PickedVersion: { version: Schema.Number },
  PickedMode: { mode: Schema.Literals(["preview", "code"]) },
  ClickedCopy: {},
  Copied: {},
  ClickedClose: {},
  /** Show the page as a tab in the project's side panel, or take the tab away. */
  ClickedTab: { on: Schema.Boolean, title: Schema.String },
  ChangedTab: {},
  FailedTab: {},
  ToggledTools: {},
  Asked: { question: ToolQuestion },
  Allowed: { name: Schema.String },
  Answered: { grant: Schema.Literals(["none", "once", "always"]) },
  ClickedForget: { server: Schema.String, tool: Schema.String },
  Forgot: { name: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const CopyLink = Command.make("farstep/CopyLink", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const linkOf = (projectId: string, artifactId: string) =>
  `${globalThis.location.origin}${AppRoute.Artifact.href({ params: { projectId, artifactId } })}`;

const whenOf = (at: number) => {
  const since = ago(at, Date.now());

  return since === "now" ? "just now" : `${since} ago`;
};

const isDocument = (view: ArtifactView) => view.current.format === "markdown";

const fileName = (view: ArtifactView) =>
  `${view.summary.id}-v${view.current.version}.${isDocument(view) ? "md" : "html"}`;

/** The download: a page with the shared styles in place, or a document's Markdown. */
const downloadHref = (view: ArtifactView) =>
  isDocument(view)
    ? `data:text/markdown;charset=utf-8,${encodeURIComponent(view.current.html)}`
    : `data:text/html;charset=utf-8,${encodeURIComponent(withArtifactStyle(view.current.html))}`;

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

const nameOf = (tool: { readonly server: string; readonly tool: string }) =>
  `${tool.server}/${tool.tool}`;

const stateLabel = (tool: ArtifactToolState, always: boolean) => {
  if (tool.state === "missing") return "Not connected";

  if (tool.state === "off") return "Turned off in controls";

  return always ? "Always allowed" : "Asks first";
};

/** The tools the page may call, and a way to take back "always". */
const toolList = (h: H, view: ArtifactView, allowed: ReadonlyArray<string>) =>
  h.div
    .key("tools")
    .class("artifact-tools")
    .children(
      h.p.class("artifact-tools-note").children("This page can call these tools and no others."),
      ...view.tools.map((tool) => {
        const always = tool.allowed || allowed.includes(nameOf(tool));

        return h.div
          .key(nameOf(tool))
          .class("artifact-tool")
          .children(
            h.span.class("artifact-tool-name").children(`${tool.server} · ${tool.tool}`),
            h.span.class("artifact-sub").children(stateLabel(tool, always)),
            always
              ? h.button
                  .class("button button-quiet")
                  .attr("type", "button")
                  .attr("aria-label", `Ask first for ${nameOf(tool)}`)
                  .on("click", Message.ClickedForget({ server: tool.server, tool: tool.tool }))
                  .children("Ask first")
              : null,
          );
      }),
    );

const prettyJson = (json: string) => {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
};

/**
 * The page wants to call a tool. No number keys and no focus here, unlike an
 * agent's question: the page picks the moment, and the owner may be typing in it.
 */
const questionCard = (h: H, question: ToolQuestion) =>
  h.div
    .key(`question-${question.callId}`)
    .class("mcp-input approval artifact-question")
    .attr("role", "alertdialog")
    .attr("aria-label", "This page wants to call a tool")
    .children(
      h.div
        .class("mcp-input-head")
        .children(
          icon(h, "lock", 15),
          h.span.children(`This page wants to call ${question.tool} on ${question.server}`),
        ),
      h.pre.class("approval-input").children(prettyJson(question.argsJson)),
      h.div.class("button-row end").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.Answered({ grant: "none" }))
          .children("Deny"),
        h.button
          .class("button")
          .attr("type", "button")
          .on("click", Message.Answered({ grant: "always" }))
          .children("Always for this page"),
        h.button
          .class("button button-primary")
          .attr("type", "button")
          .on("click", Message.Answered({ grant: "once" }))
          .children("Allow once"),
      ),
    );

const eventMessage = (event: BridgeEvent) =>
  BridgeEvent.match(event, {
    Question: ({ question }) => Message.Asked({ question }),
    Allowed: ({ server, tool }) => Message.Allowed({ name: nameOf({ server, tool }) }),
  });

/** Puts the page in the project's side panel as a tab, or takes it out. A plain chat has no panel. */
const tabButton = (h: H, project: Project | null, view: ArtifactView, failed: boolean) => {
  if (project === null || project.kind === "conversation") return null;

  const on = tabOf(project, view.summary.id) !== undefined;
  const full = !on && (project.tabs?.length ?? 0) >= PROJECT_TAB_LIMIT;

  const label = failed
    ? "The tab could not be changed. Try again."
    : full
      ? `The side panel has ${PROJECT_TAB_LIMIT} added tabs. Remove one first.`
      : on
        ? "Remove the tab"
        : "Show as a tab";

  return h.button
    .class("icon-button", on && "artifact-tab-on")
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", label)
    .attr("aria-pressed", on ? "true" : "false")
    .disabled(full)
    .on("click", Message.ClickedTab({ on: !on, title: view.summary.title }))
    .children(icon(h, "pin", 16));
};

/** Light or dark when the owner picked one for the app; null follows the system. */
const pickedTheme = () => {
  const picked = globalThis.document.documentElement.dataset["theme"];

  return picked === "dark" || picked === "light" ? picked : null;
};

/** The page in its sandboxed frame. Only a page that uses the bridge gets answers. */
const frame = (
  h: H,
  view: ArtifactView,
  answer: { readonly callId: string; readonly grant: "none" | "once" | "always" } | null,
) => {
  const page = h.iframe
    .key(`${view.summary.id}-${view.current.version}`)
    .class("artifact-frame")
    .attr("title", view.current.title)
    .attr("sandbox", ARTIFACT_SANDBOX)
    .attr("referrerpolicy", "no-referrer")
    .attr("srcdoc", sandboxDocument(view.current.html, pickedTheme()));

  return usesArtifactBridge(view.current.html)
    ? page.onMount(
        ArtifactBridge({
          projectId: view.summary.projectId,
          artifactId: view.summary.id,
          answer,
        }).pipe(Mount.map(eventMessage)),
      )
    : page;
};

export const ArtifactPanel = Html.component({
  name: "ArtifactPanel",
  props: Schema.Struct({
    projectId: Schema.String,
    artifactId: Schema.String,
    /** The version to open first; null opens the latest. */
    version: Schema.NullOr(Schema.Number),
    /** Alone on its own page instead of beside the chat. */
    standalone: Schema.Boolean,
    /** In the side panel as a tab: the tab names it, so its own bar is short. */
    tab: Schema.optional(Schema.Boolean),
  }),
  model: Schema.Struct({
    tabFailed: Schema.Boolean,
    version: Schema.NullOr(Schema.Number),
    mode: Schema.Literals(["preview", "code"]),
    copied: Schema.Boolean,
    /** The list of tools is open. */
    tools: Schema.Boolean,
    /** The page's open question, and the owner's last answer. */
    question: Schema.NullOr(ToolQuestion),
    answer: Schema.NullOr(
      Schema.Struct({
        callId: Schema.String,
        grant: Schema.Literals(["none", "once", "always"]),
      }),
    ),
    /** Tools allowed "always" since the artifact loaded. */
    allowed: Schema.Array(Schema.String),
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
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: ($) => ({
      version: $.props.version,
      mode: "preview" as const,
      copied: false,
      tools: false,
      question: null,
      answer: null,
      allowed: [],
      tabFailed: false,
    }),
    update: {
      PickedVersion: ($, { version }) => $.evolve({ version, question: null, answer: null }),
      PickedMode: ($, { mode }) => $.evolve({ mode, question: null, answer: null }),
      ClickedCopy: ($) =>
        $.run(
          CopyLink.make({ text: linkOf($.props.projectId, $.props.artifactId) }).pipe(
            Command.map(() => Message.Copied()),
          ),
        ),
      Copied: ($) => $.evolve({ copied: true }),
      ClickedClose: ($) => $.emit(Events.Closed()),
      ClickedTab: ($, { on, title }) =>
        $.evolve({ tabFailed: false }).run(
          SetArtifactTab.make({
            projectId: ProjectId.make($.props.projectId),
            artifactId: ArtifactId.make($.props.artifactId),
            tab: on ? { name: tabNameOf(title), icon: "chart" } : null,
          }).pipe(
            Command.match({
              onSuccess: () => Message.ChangedTab(),
              onFailure: () => Message.FailedTab(),
            }),
          ),
        ),
      ChangedTab: ($) => $.model,
      FailedTab: ($) => $.evolve({ tabFailed: true }),
      ToggledTools: ($) => $.evolve({ tools: !$.model.tools }),
      Asked: ($, { question }) => $.evolve({ question }),
      Allowed: ($, { name }) => $.evolve({ allowed: [...$.model.allowed, name] }),
      Answered: ($, { grant }) =>
        $.model.question === null
          ? $.model
          : $.evolve({ question: null, answer: { callId: $.model.question.callId, grant } }),
      ClickedForget: ($, { server, tool }) =>
        $.run(
          ForgetArtifactTool.make({
            projectId: ProjectId.make($.props.projectId),
            artifactId: ArtifactId.make($.props.artifactId),
            server,
            tool,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Forgot({ name: nameOf({ server, tool }) }),
              onFailure: () => Message.Forgot({ name: "" }),
            }),
          ),
        ),
      Forgot: ($, { name }) =>
        $.evolve({ allowed: $.model.allowed.filter((item) => item !== name) }),
    },
    view: (h, model) =>
      h.section
        .class(
          "artifact",
          h.props.standalone && "artifact-standalone",
          h.props.tab === true && "artifact-in-tab",
        )
        .children(
          AsyncResult.match(h.queries.artifact, {
            onInitial: () => h.div.class("artifact-loading").children("Loading artifact"),
            onFailure: () =>
              h.div.class("artifact-loading").children("This artifact could not be loaded."),
            onSuccess: ({ value: view }) => [
              h.header.class("artifact-head").children(
                h.props.tab === true
                  ? null
                  : h.props.standalone
                    ? h.a
                        .class("icon-button")
                        .attr(
                          "href",
                          AppRoute.Project.href({ params: { projectId: h.props.projectId } }),
                        )
                        .attr("aria-label", "Back to the project")
                        .children(icon(h, "back", 18))
                    : icon(h, isDocument(view) ? "book" : "artifact", 16),
                h.div
                  .class("artifact-title-block")
                  .children(
                    h.props.tab === true
                      ? null
                      : h.h2.class("artifact-title").children(view.current.title),
                    h.span
                      .class("artifact-sub")
                      .children(
                        `${view.current.author === "owner" ? "Edited by you" : "Updated"} ${whenOf(view.current.at)}`,
                      ),
                  ),
                h.span.class("spacer"),
                view.tools.length === 0
                  ? null
                  : h.button
                      .class("button button-quiet artifact-tools-button")
                      .attr("type", "button")
                      .attr("aria-expanded", model.tools ? "true" : "false")
                      .on("click", Message.ToggledTools())
                      .children(
                        icon(h, "lock", 13),
                        view.tools.length === 1 ? "1 tool" : `${view.tools.length} tools`,
                      ),
                view.versions.length > 1 && h.props.tab !== true ? versionStepper(h, view) : null,
                h.props.tab === true || isDocument(view) ? null : modeSwitch(h, model.mode),
                tabButton(
                  h,
                  AsyncResult.getOrElse(h.queries.project, () => null),
                  view,
                  model.tabFailed,
                ),
                h.button
                  .class("icon-button")
                  .attr("aria-label", model.copied ? "Link copied" : "Copy link")
                  .attr("title", model.copied ? "Link copied" : "Copy link")
                  .on("click", Message.ClickedCopy())
                  .children(icon(h, model.copied ? "check" : "link", 16)),
                h.a
                  .class("icon-button")
                  .attr("href", downloadHref(view))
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
                h.props.standalone || h.props.tab === true
                  ? null
                  : h.button
                      .class("icon-button")
                      .attr("aria-label", "Close")
                      .on("click", Message.ClickedClose())
                      .children(icon(h, "close", 16)),
              ),
              model.tools && view.tools.length > 0 ? toolList(h, view, model.allowed) : null,
              isDocument(view)
                ? DocumentBody(h, {
                    key: `document-${view.summary.id}-${view.current.version}`,
                    props: { view },
                  })
                : model.mode === "preview"
                  ? frame(h, view, model.answer)
                  : h.pre.class("code artifact-code").children(view.current.html),
              model.question === null ? null : questionCard(h, model.question),
            ],
          }),
        ),
  })
  .pipe(
    Component.provide([
      GetArtifact.layer,
      GetProject.layer,
      SetArtifactTab.layer,
      ForgetArtifactTool.layer,
      ArtifactHost.layer,
    ]),
  );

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
