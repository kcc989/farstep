import { SCREEN_SANDBOX, screenDocument } from "@farstep/contract/ArtifactPage";
import { ProjectId } from "@farstep/contract/Ids";
import { ProjectFile, ProjectScreen, viewerOf } from "@farstep/contract/Project";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ApiClient } from "../client/ApiClient.ts";
import { readAttachment } from "../client/Attachments.ts";
import { GetProject, GetScreen } from "../client/Rpc.ts";
import { pickedTheme } from "../client/Theme.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/**
 * A screen of an extension in its sandboxed frame: as a tab of the side panel, or as the viewer of a
 * file. A stranger wrote it. It can only ask for files, and the server gives it those that the
 * owner allowed at the install, and the one that the person opened.
 */

/** A file as the screen's code sees it. */
const seenFile = ({ contentType, path, size, updatedAt }: ProjectFile) => ({
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  size,
  type: contentType,
  updatedAt,
});

/** What a screen gets for a request. */
type Value =
  | ReturnType<typeof seenFile>
  | ReadonlyArray<ReturnType<typeof seenFile>>
  | { readonly bytes: ArrayBuffer; readonly type: string }
  | null;

type Answer =
  | { readonly id: number; readonly ok: true; readonly value: Value }
  | { readonly id: number; readonly ok: false; readonly message: string };

/** The frame's origin is opaque, so "*" is the only target that reaches it. */
const post = (frame: HTMLIFrameElement, answer: Answer) =>
  Effect.sync(() => frame.contentWindow?.postMessage({ farstep: 1, ...answer }, "*"));

const Asked = Schema.Struct({
  farstep: Schema.Literal(1),
  id: Schema.Number,
  op: Schema.Literals(["files.opened", "files.list", "files.read"]),
  params: Schema.Struct({ path: Schema.optional(Schema.String) }),
});

/** What the page says by itself: its code failed, or Esc was pressed in it. */
const Told = Schema.Struct({
  farstep: Schema.Literal(1),
  fault: Schema.optional(Schema.Struct({ kind: Schema.String, text: Schema.String })),
  key: Schema.optional(Schema.String),
});

/** The requests to the server that a screen can cause. */
class ScreenHost extends Context.Service<
  ScreenHost,
  {
    readonly list: (
      projectId: string,
      screenId: string,
    ) => Effect.Effect<ReadonlyArray<ProjectFile>, string>;
  }
>()("farstep/ScreenHost") {
  static readonly layer = Layer.effect(
    ScreenHost,
    Effect.gen(function* () {
      const api = yield* ApiClient;

      return {
        list: (projectId, screenId) =>
          api.GetScreen({ projectId: ProjectId.make(projectId), screenId }).pipe(
            Effect.map(({ files }) => files),
            Effect.mapError(() => "Farstep could not be reached."),
          ),
      };
    }),
  );
}

const FrameEvent = UiSchema.TaggedEnum({
  Failed: { text: Schema.String },
  Escaped: {},
});

type FrameEvent = typeof FrameEvent.Type;

const ScreenFrame = Mount.makeStream(
  "ScreenFrame",
  {
    args: {
      projectId: Schema.String,
      screenId: Schema.String,
      opened: Schema.NullOr(ProjectFile),
    },
  },
  (frame: HTMLIFrameElement, { opened, projectId, screenId }) =>
    Stream.callback<FrameEvent, never, ScreenHost>((queue) =>
      Effect.gen(function* () {
        const host = yield* ScreenHost;
        const requests = Semaphore.makeUnsafe(4);

        const answerTo = ({ op, params }: typeof Asked.Type): Effect.Effect<Value, string> => {
          const { path = "" } = params;

          switch (op) {
            case "files.opened":
              return Effect.succeed(opened === null ? null : seenFile(opened));
            case "files.list":
              return host
                .list(projectId, screenId)
                .pipe(Effect.map((files) => files.map(seenFile)));
            case "files.read":
              return readAttachment(projectId, path, {
                screen: screenId,
                ...(path === opened?.path ? { opened: "1" } : undefined),
              }).pipe(
                Effect.flatMap((blob) =>
                  Effect.tryPromise(() => blob.arrayBuffer()).pipe(
                    Effect.map((bytes) => ({ bytes, type: blob.type })),
                  ),
                ),
                Effect.mapError(() => `${path} cannot be read by this screen.`),
              );
          }
        };

        const asked = Schema.decodeUnknownOption(Asked);
        const told = Schema.decodeUnknownOption(Told);

        yield* Stream.fromEventListener<MessageEvent>(window, "message").pipe(
          Stream.filter((event) => event.source === frame.contentWindow),
          Stream.runForEach((event) => {
            const question = Option.getOrNull(asked(event.data));

            if (question !== null)
              return answerTo(question).pipe(
                Semaphore.withPermit(requests),
                Effect.matchEffect({
                  onSuccess: (value) => post(frame, { id: question.id, ok: true, value }),
                  onFailure: (message) => post(frame, { id: question.id, ok: false, message }),
                }),
                Effect.forkScoped,
              );

            return Effect.sync(() => {
              const news = Option.getOrNull(told(event.data));

              if (news?.key === "Escape") Queue.offerUnsafe(queue, FrameEvent.Escaped());

              // A file that did not load can be the reader's own network or ad filter.
              if (news?.fault?.kind === "script")
                Queue.offerUnsafe(
                  queue,
                  FrameEvent.Failed({ text: news.fault.text.slice(0, 300) }),
                );
            });
          }),
        );
      }),
    ),
);

const Message = UiSchema.TaggedEnum({
  Failed: { text: Schema.String },
  Escaped: {},
});

const Events = UiSchema.TaggedEnum({ Escaped: {} });

/** One screen, with a line that says whose it is. */
export const ScreenPanel = Html.component({
  name: "ScreenPanel",
  props: Schema.Struct({
    projectId: Schema.String,
    screen: ProjectScreen,
    /** The file that the person opened with it; null in a tab. */
    file: Schema.NullOr(ProjectFile),
  }),
  model: Schema.Struct({ fault: Schema.NullOr(Schema.String) }),
  message: Message,
  events: Events,
  queries: {
    view: {
      query: GetScreen,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        screenId: props.screen.id,
      }),
    },
  },
})
  .make({
    init: () => ({ fault: null }),
    update: {
      Failed: ($, { text }) => $.evolve({ fault: (fault) => fault ?? text }),
      Escaped: ($) => $.emit(Events.Escaped()),
    },
    view: (h, model) => {
      const { file, projectId, screen } = h.props;

      return h.section
        .class("screen", file !== null && "screen-of-file")
        .attr("aria-label", screen.name)
        .children(
          h.p
            .class("screen-from")
            .children(`${screen.name} · from the extension ${screen.extension}`),
          model.fault === null
            ? null
            : h.p
                .class("screen-fault")
                .attr("role", "status")
                .attr("title", model.fault)
                .children(
                  // Safari does not tell what is wrong in a page of a sandbox.
                  model.fault.startsWith("Script error")
                    ? "Something on this screen does not work."
                    : `Something on this screen does not work: ${model.fault}`,
                ),
          AsyncResult.match(lastGood(h.queries.view), {
            onInitial: () => h.div.class("artifact-loading").children("Loading the screen"),
            onFailure: (failure) =>
              h.div
                .class("failed-screen")
                .children(loadFailed(h, failure, "This screen did not load")),
            onSuccess: ({ value }) =>
              h.iframe
                .key(`${screen.id}-${file?.path ?? ""}-${file?.updatedAt ?? 0}`)
                .class("artifact-frame")
                .attr("title", screen.name)
                .attr("sandbox", SCREEN_SANDBOX)
                .attr("referrerpolicy", "no-referrer")
                .attr("srcdoc", screenDocument(value.html, value.sources, pickedTheme()))
                .onMount(
                  ScreenFrame({ projectId, screenId: screen.id, opened: file }).pipe(
                    Mount.map((event) =>
                      FrameEvent.match(event, {
                        Failed: ({ text }) => Message.Failed({ text }),
                        Escaped: () => Message.Escaped(),
                      }),
                    ),
                  ),
                ),
          }),
        );
    },
  })
  .pipe(Component.provide([GetScreen.layer, ScreenHost.layer]));

const ViewerMessage = UiSchema.TaggedEnum({ Escaped: {} });

/** A file that Farstep has no preview for: the screen that opens its type, or `none` in words. */
export const FileViewer = Html.component({
  name: "FileViewer",
  props: Schema.Struct({ projectId: Schema.String, file: ProjectFile, none: Schema.String }),
  model: Schema.Struct({}),
  message: ViewerMessage,
  events: Events,
  queries: {
    project: {
      query: GetProject,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: { Escaped: ($) => $.emit(Events.Escaped()) },
    view: (h) => {
      const { file, none, projectId } = h.props;
      const project = AsyncResult.getOrElse(h.queries.project, () => null);
      const screen = viewerOf(project?.screens, file.path);

      return screen === undefined
        ? h.p.class("ctx-empty").children(none)
        : ScreenPanel(h, {
            key: `screen-${screen.id}-${file.path}`,
            props: { projectId, screen, file },
            onEmit: { Escaped: () => ViewerMessage.Escaped() },
          });
    },
  })
  .pipe(Component.provide([GetProject.layer]));
