import {
  ARTIFACT_SANDBOX,
  ArtifactId,
  type ArtifactToolState,
  type ArtifactView,
  sandboxDocument,
  usesArtifactBridge,
} from "@farstep/contract/Artifact";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { type Project, PROJECT_TAB_LIMIT, tabNameOf, tabOf } from "@farstep/contract/Project";
import { withArtifactStyle } from "@farstep/design/Artifact";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Mount, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  DeleteArtifact,
  ForgetArtifactTool,
  GetArtifact,
  GetProject,
  SetArtifactTab,
  AskForFix,
} from "../client/Rpc.ts";
import { Sought } from "../client/Passage.ts";
import { pickedTheme } from "../client/Theme.ts";
import { AppRoute } from "../routes.ts";
import { icon } from "../ui/Icons.ts";
import { wordsToAllow } from "./Words.ts";
import { artifactGone, loadFailed, lastGood } from "./LoadFailed.ts";
import { ago } from "../ui/View.ts";
import { DocumentBody, untilLoaded } from "./Lazy.ts";
import { ArtifactBridge, ArtifactHost, BridgeEvent, ToolQuestion } from "./ArtifactBridge.ts";

/**
 * One artifact: an HTML page an agent made, or a document (Document.ts). A page renders in a sandboxed frame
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
  ClickedFull: {},
  /** Esc was pressed in the page, which has the focus. */
  Escaped: {},
  /** Show the page as a tab in the project's side panel, or take the tab away. */
  ClickedTab: { on: Schema.Boolean, title: Schema.String, document: Schema.Boolean },
  ChangedTab: {},
  FailedTab: {},
  /** The first press asks, the second deletes. */
  ClickedDelete: {},
  Deleted: {},
  FailedDelete: {},
  /** The page of its own that showed the artifact is left. */
  Left: {},
  ToggledTools: {},
  Asked: { question: ToolQuestion },
  Allowed: { name: Schema.String },
  Answered: { grant: Schema.Literals(["none", "once", "always"]) },
  ClickedForget: { server: Schema.String, tool: Schema.String },
  Forgot: { name: Schema.String },
  /** The page's own code failed while the owner looked at it. */
  Failed: { text: Schema.String },
  ClickedFix: { threadId: Schema.String, version: Schema.Number },
  SentFix: { sent: Schema.Boolean },
  ClickedIgnore: {},
  /** Make the page of a change again, at its newest commit. */
  /** The person saved an edit of the document: show the newest version from now on. */
  SavedDocument: {},
  /** The person came for a passage: the same holds. */
  CameForPassage: {},
});

const Events = UiSchema.TaggedEnum({
  Closed: {},
  /** Show the page in place of the chat, or the chat again. */
  ToggledFull: {},
});

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const Navigation = Router.navigable(AppRoute);

const CopyLink = Command.make("farstep/CopyLink", { args: { text: Schema.String } }, ({ text }) =>
  Effect.promise(() => globalThis.navigator.clipboard.writeText(text)).pipe(Effect.ignore),
);

const linkOf = (projectId: string, artifactId: string) =>
  `${globalThis.location.origin}${AppRoute.Artifact.href({ params: { projectId, artifactId } })}`;

const isDocument = (view: ArtifactView) => view.current.markdown !== undefined;

const fileName = (view: ArtifactView) =>
  `${view.summary.id}-v${view.current.version}.${isDocument(view) ? "md" : "html"}`;

const downloadOf = ({ current }: ArtifactView) =>
  current.markdown === undefined
    ? `data:text/html;charset=utf-8,${encodeURIComponent(withArtifactStyle(current.html))}`
    : `data:text/markdown;charset=utf-8,${encodeURIComponent(current.markdown)}`;

const ageOf = ({ current }: ArtifactView) => {
  const age = ago(current.at, Date.now());
  const who = current.edited === undefined ? "Updated" : "Edited by ";

  return `${who}${current.edited === undefined ? "" : (current.edited.author?.name ?? "you")} ${age === "now" ? "just now" : `${age} ago`}`;
};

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
      h.p
        .class("artifact-tools-note")
        .children("This artifact can call these tools and no others."),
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

const SENDS = "This artifact wants to send a message to the project chat, as you";

/**
 * The page wants to call a tool, or to send a message. No number keys and no focus here, unlike an
 * agent's question: the page picks the moment, and the owner may be typing in it.
 */
const questionCard = (h: H, question: ToolQuestion) =>
  h.div
    .key(`question-${question.callId}`)
    .class("mcp-input approval artifact-question")
    .attr("role", "alertdialog")
    .attr("aria-label", question.message === null ? "This artifact wants to call a tool" : SENDS)
    .children(
      h.div
        .class("mcp-input-head")
        .children(
          icon(h, question.message === null ? "lock" : "chat", 15),
          h.span.children(
            question.message === null
              ? `This artifact wants to call ${question.tool} on ${question.server}`
              : SENDS,
          ),
        ),
      question.message === null
        ? h.pre.class("approval-input").children(prettyJson(question.argsJson))
        : h.div
            .class("approval-input artifact-message")
            .children(wordsToAllow(h, `question-${question.callId}`, question.message)),
      h.div.class("button-row end").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", Message.Answered({ grant: "none" }))
          .children(question.message === null ? "Deny" : "Cancel"),
        question.message === null
          ? h.button
              .class("button")
              .attr("type", "button")
              .on("click", Message.Answered({ grant: "always" }))
              .children("Always for this artifact")
          : null,
        h.button
          .class("button button-primary")
          .attr("type", "button")
          .on("click", Message.Answered({ grant: "once" }))
          .children(question.message === null ? "Allow once" : "Send"),
      ),
    );

const eventMessage = (event: BridgeEvent) =>
  BridgeEvent.match(event, {
    Question: ({ question }) => Message.Asked({ question }),
    Allowed: ({ server, tool }) => Message.Allowed({ name: nameOf({ server, tool }) }),
    Failed: ({ text }) => Message.Failed({ text }),
    Escaped: () => Message.Escaped(),
  });

const FAULT_TEXT = {
  no: "Something on this artifact does not work.",
  sent: "The agent corrects this artifact.",
  failed: "The message could not be sent. Try again.",
} as const;

/** The page's code failed: the thread that made it can correct it. Only for the latest version. */
const faultBar = (h: H, view: ArtifactView, fault: string, asked: "no" | "sent" | "failed") =>
  h.div
    .key("fault")
    .class("artifact-fault")
    .attr("role", "status")
    .children(
      h.div
        .class("artifact-fault-text")
        .children(
          h.span.children(FAULT_TEXT[asked]),
          h.span.class("artifact-sub").attr("title", fault).children(fault),
        ),
      asked === "sent"
        ? null
        : h.button
            .class("button")
            .attr("type", "button")
            .on(
              "click",
              Message.ClickedFix({
                threadId: view.current.threadId,
                version: view.current.version,
              }),
            )
            .children("Ask for a fix"),
      h.button
        .class("icon-button")
        .attr("type", "button")
        .attr("aria-label", "Close")
        .on("click", Message.ClickedIgnore())
        .children(icon(h, "close", 14)),
    );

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
    .class(on ? "button button-quiet" : "icon-button")
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", label)
    .attr("aria-pressed", on ? "true" : "false")
    .disabled(full)
    .on(
      "click",
      Message.ClickedTab({ on: !on, title: view.summary.title, document: isDocument(view) }),
    )
    .children(on ? "Remove tab" : icon(h, "pin", 16));
};

type Deleting = "no" | "asked" | "gone" | "failed";

const DELETE_LABEL: Record<Deleting, string> = {
  no: "Delete",
  asked: "Press again to delete it with its versions and its data",
  gone: "Deleted",
  failed: "It was not deleted. Try again.",
};

const DELETE_TEXT: Record<Deleting, string | null> = {
  no: null,
  asked: "Delete",
  gone: null,
  failed: "Not deleted",
};

/** Deletes the artifact, with a second press. A failure says so in the same place. */
const deleteButton = (h: H, state: Deleting) =>
  h.button
    .class("icon-button", DELETE_TEXT[state] !== null && "ctx-confirm")
    .attr("type", "button")
    .attr("aria-label", DELETE_LABEL[state])
    .attr("title", DELETE_LABEL[state])
    .disabled(h.isRunning(DeleteArtifact))
    .on("click", Message.ClickedDelete())
    .children(DELETE_TEXT[state] ?? icon(h, "trash", 16));

const fullButton = (h: H, full: boolean) => {
  const label = full ? "Show the chat again" : "Full screen";

  return h.button
    .class("icon-button artifact-full", full && "artifact-full-on")
    .attr("type", "button")
    .attr("aria-label", label)
    .attr("title", label)
    .on("click", Message.ClickedFull())
    .children(icon(h, full ? "shrink" : "expand", 16));
};

const closeButton = (h: H) =>
  h.button
    .class("icon-button artifact-close")
    .attr("aria-label", "Close")
    .on("click", Message.ClickedClose())
    .children(icon(h, "close", 16));

const backLink = (h: H, projectId: string) =>
  h.a
    .class("icon-button")
    .attr("href", AppRoute.Project.href({ params: { projectId } }))
    .attr("aria-label", "Back to the project")
    .children(icon(h, "back", 18));

/** The page in its sandboxed frame. Only a page that uses the bridge gets answers. */
const frame = (
  h: H,
  view: ArtifactView,
  dataRevision: number,
  answer: { readonly callId: string; readonly grant: "none" | "once" | "always" } | null,
) =>
  h.iframe
    .key(`${view.summary.id}-${view.current.version}`)
    .class("artifact-frame")
    .attr("title", view.current.title)
    .attr("sandbox", ARTIFACT_SANDBOX)
    .attr("referrerpolicy", "no-referrer")
    .attr("srcdoc", sandboxDocument(view.current.html, pickedTheme()))
    .onMount(
      ArtifactBridge({
        projectId: view.summary.projectId,
        artifactId: view.summary.id,
        bridge: usesArtifactBridge(view.current.html),
        dataRevision,
        answer,
      }).pipe(Mount.map(eventMessage)),
    );

const Appeared = Mount.make(
  "ArtifactPassageAppeared",
  {},
  (_element: HTMLSpanElement) => Effect.void,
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
    /** In the side panel as a tab: the tab names it, so its own bar is short. */
    tab: Schema.optional(Schema.Boolean),
    /** In place of the chat that it was beside. */
    full: Schema.optional(Schema.Boolean),
    /** Goes up when an agent of the chat beside it changed the page's data. */
    dataRevision: Schema.optional(Schema.Number),
    /** The passage of a document to go to, in its newest version. */
    sought: Schema.optional(Sought),
  }),
  model: Schema.Struct({
    tabFailed: Schema.Boolean,
    deleting: Schema.Literals(["no", "asked", "gone", "failed"]),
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
    /** What failed in the page, and whether the agent was asked to correct it. */
    fault: Schema.NullOr(Schema.String),
    asked: Schema.Literals(["no", "sent", "failed"]),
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
      version: $.props.sought === undefined ? $.props.version : null,
      mode: "preview" as const,
      copied: false,
      tools: false,
      question: null,
      answer: null,
      allowed: [],
      tabFailed: false,
      deleting: "no" as const,
      fault: null,
      asked: "no" as const,
    }),
    update: {
      PickedVersion: ($, { version }) =>
        $.evolve({ version, question: null, answer: null, fault: null, asked: "no" }),
      PickedMode: ($, { mode }) => $.evolve({ mode, question: null, answer: null }),
      ClickedCopy: ($) =>
        $.run(
          CopyLink.make({ text: linkOf($.props.projectId, $.props.artifactId) }).pipe(
            Command.map(() => Message.Copied()),
          ),
        ),
      Copied: ($) => $.evolve({ copied: true }),
      Failed: ($, { text }) => ($.model.fault === null ? $.evolve({ fault: text }) : $.model),
      ClickedIgnore: ($) => $.evolve({ fault: null, asked: "no" }),
      ClickedFix: ($, { threadId, version }) =>
        $.evolve({ asked: "sent" }).run(
          AskForFix.make({
            threadId: ThreadId.make(threadId),
            text: `The artifact "${$.props.artifactId}" (version ${version}) shows this error when I use it. Please correct it.\n\n    ${($.model.fault ?? "").replaceAll("\n", " ")}`,
          }).pipe(
            Command.match({
              onSuccess: () => Message.SentFix({ sent: true }),
              onFailure: () => Message.SentFix({ sent: false }),
            }),
          ),
        ),
      SentFix: ($, { sent }) => $.evolve({ asked: sent ? "sent" : "failed" }),
      ClickedClose: ($) => $.emit(Events.Closed()),
      ClickedFull: ($) => $.emit(Events.ToggledFull()),
      Escaped: ($) => ($.props.full === true ? $.emit(Events.ToggledFull()) : $.model),
      ClickedTab: ($, { on, title, document }) =>
        $.evolve({ tabFailed: false }).run(
          SetArtifactTab.make({
            projectId: ProjectId.make($.props.projectId),
            artifactId: ArtifactId.make($.props.artifactId),
            tab: on ? { name: tabNameOf(title), icon: document ? "book" : "chart" } : null,
          }).pipe(
            Command.match({
              onSuccess: () => Message.ChangedTab(),
              onFailure: () => Message.FailedTab(),
            }),
          ),
        ),
      ChangedTab: ($) => $.model,
      FailedTab: ($) => $.evolve({ tabFailed: true }),
      ClickedDelete: ($) =>
        $.model.deleting === "asked"
          ? $.evolve({ deleting: "no" }).run(
              DeleteArtifact.make({
                projectId: ProjectId.make($.props.projectId),
                artifactId: ArtifactId.make($.props.artifactId),
              }).pipe(
                Command.match({
                  onSuccess: () => Message.Deleted(),
                  onFailure: () => Message.FailedDelete(),
                }),
              ),
            )
          : $.evolve({ deleting: "asked" }),
      Deleted: ($) =>
        $.props.standalone
          ? $.evolve({ deleting: "gone" }).run(
              Navigation.Project.replace({ params: { projectId: $.props.projectId } }).pipe(
                Command.map(() => Message.Left()),
              ),
            )
          : $.evolve({ deleting: "gone" }).emit(Events.Closed()),
      FailedDelete: ($) => $.evolve({ deleting: "failed" }),
      Left: ($) => $.model,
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
      SavedDocument: ($) => $.evolve({ version: null }),
      CameForPassage: ($) => $.evolve({ version: null }),
      Forgot: ($, { name }) =>
        $.evolve({ allowed: $.model.allowed.filter((item) => item !== name) }),
    },
    // Beside a chat, the title of the tab stays that of the chat.
    head: ({ props, queries }) => {
      const view = AsyncResult.getOrElse(queries.artifact, () => null);

      return props.standalone && view !== null ? [Head.title(view.summary.title)] : [];
    },
    view: (h, model) =>
      h.section
        .class(
          "artifact",
          h.props.standalone && "artifact-standalone",
          h.props.tab === true && "artifact-in-tab",
        )
        .children(
          h.props.sought === undefined
            ? null
            : h.span
                .key(`sought-${h.props.sought.at}`)
                .attr("hidden", "")
                .onMount(Appeared().pipe(Mount.map(() => Message.CameForPassage()))),
          model.deleting === "gone"
            ? h.div.class("artifact-loading").children("Deleted")
            : AsyncResult.match(lastGood(h.queries.artifact), {
                onInitial: () => h.div.class("artifact-loading").children("Loading artifact"),
                onFailure: (failure) => [
                  h.header
                    .class("artifact-head")
                    .children(
                      h.props.standalone ? backLink(h, h.props.projectId) : null,
                      h.div.class("artifact-title-block"),
                      h.span.class("spacer"),
                      h.props.standalone || h.props.tab === true ? null : closeButton(h),
                    ),
                  h.div
                    .class("failed-screen")
                    .children(
                      loadFailed(
                        h,
                        failure,
                        "This artifact did not load",
                        artifactGone(h.props.projectId),
                      ),
                    ),
                ],
                onSuccess: ({ value: view }) => [
                  h.header.class("artifact-head").children(
                    h.props.tab === true
                      ? null
                      : h.props.standalone
                        ? backLink(h, h.props.projectId)
                        : icon(h, isDocument(view) ? "file" : "artifact", 16),
                    h.div
                      .class("artifact-title-block")
                      .children(
                        h.props.tab === true
                          ? null
                          : h.h2.class("artifact-title").children(view.current.title),
                        h.span.class("artifact-sub").children(ageOf(view)),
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
                    view.versions.length > 1 && h.props.tab !== true
                      ? versionStepper(h, view)
                      : null,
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
                      .attr("href", downloadOf(view))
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
                              params: {
                                projectId: h.props.projectId,
                                artifactId: h.props.artifactId,
                              },
                            }),
                          )
                          .attr("target", "_blank")
                          .attr("aria-label", "Open in a new tab")
                          .attr("title", "Open in a new tab")
                          .children(icon(h, "external", 16)),
                    deleteButton(h, model.deleting),
                    h.props.standalone || h.props.tab === true
                      ? null
                      : fullButton(h, h.props.full === true),
                    h.props.standalone || h.props.tab === true ? null : closeButton(h),
                  ),
                  model.tools && view.tools.length > 0 ? toolList(h, view, model.allowed) : null,
                  model.fault !== null && view.current.version === view.summary.version
                    ? faultBar(h, view, model.fault, model.asked)
                    : null,
                  isDocument(view)
                    ? DocumentBody(h, {
                        fallback: untilLoaded(h),
                        key: `document-${view.summary.id}`,
                        props: {
                          view,
                          revision: h.props.dataRevision ?? 0,
                          sought: h.props.sought,
                        },
                        onEmit: { Saved: () => Message.SavedDocument() },
                      })
                    : model.mode === "preview"
                      ? frame(h, view, h.props.dataRevision ?? 0, model.answer)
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
      DeleteArtifact.layer,
      ForgetArtifactTool.layer,
      AskForFix.layer,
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
