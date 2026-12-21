import {
  BrowserFrame,
  type BrowserInput,
  type BrowserState,
  HistoryInput,
  MouseInput,
  NavigateInput,
  PressInput,
  TextInput,
  WheelInput,
} from "@farstep/contract/Browser";
import { ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  FetchBrowserFrame,
  GetBrowser,
  SendBrowserInput,
  SetBrowserController,
  StartBrowser,
} from "../client/Rpc.ts";
import { icon, spinner } from "../ui/Icons.ts";

/**
 * The workspace browser beside the chat: the screen of the Chromium in the
 * thread's container, a few frames a second. The agent drives it with the
 * `browser` command; the person watches, and can take it over to sign in or
 * fix something, then hand it back. While the person drives, their clicks,
 * keys and pastes go to the page and the agent's commands are refused.
 */

/** Named keys sent as key presses; any other single character is typed as text. */
const NAMED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "Delete",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

const Button = Schema.Literals(["left", "middle", "right", "none"]);

const Message = UiSchema.TaggedEnum({
  Tick: {},
  GotFrame: { frame: Schema.NullOr(BrowserFrame) },
  FrameFailed: {},
  ClickedStart: {},
  ClickedTakeOver: {},
  ClickedHandBack: {},
  ClickedClose: {},
  Pressed: {
    type: Schema.Literals(["mousePressed", "mouseReleased"]),
    x: Schema.Number,
    y: Schema.Number,
    button: Schema.Number,
  },
  Mapped: {
    type: Schema.Literals(["mousePressed", "mouseReleased"]),
    x: Schema.Number,
    y: Schema.Number,
    button: Button,
  },
  Key: { key: Schema.String, ctrl: Schema.Boolean, meta: Schema.Boolean },
  Pasted: { text: Schema.String },
  Scrolled: { dy: Schema.Number },
  Navigated: { kind: Schema.Literals(["back", "forward", "reload"]) },
  ChangedUrl: { value: Schema.String },
  SubmittedUrl: {},
  Done: {},
  Failed: { reason: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type Msg = typeof Message.Type;

type H = Html.H<Msg>;

const SCREEN = "browser-screen-image";

/** Where a press on the screen image lands on the page, in page pixels. */
const MapPoint = Command.make(
  "farstep/MapBrowserPoint",
  {
    args: {
      x: Schema.Number,
      y: Schema.Number,
      width: Schema.Number,
      height: Schema.Number,
    },
  },
  ({ x, y, width, height }) =>
    Effect.sync(() => {
      const image = globalThis.document.getElementById(SCREEN);

      if (image === null) return null;

      const box = image.getBoundingClientRect();

      if (box.width === 0 || box.height === 0) return null;

      return {
        x: Math.round(((x - box.left) / box.width) * width),
        y: Math.round(((y - box.top) / box.height) * height),
      };
    }),
);

const BUTTONS = ["left", "middle", "right"] as const;

const buttonOf = (button: number) => BUTTONS[button] ?? "none";

const toolbar = (h: H, state: BrowserState, human: boolean, urlDraft: string | null) =>
  h.div.class("browser-bar").children(
    h.button
      .class("icon-button")
      .attr("aria-label", "Back")
      .disabled(!human)
      .on("click", Message.Navigated({ kind: "back" }))
      .children(icon(h, "back", 14, 2.2)),
    h.button
      .class("icon-button")
      .attr("aria-label", "Forward")
      .disabled(!human)
      .on("click", Message.Navigated({ kind: "forward" }))
      .children(icon(h, "forward", 14, 2.2)),
    h.button
      .class("icon-button")
      .attr("aria-label", "Reload")
      .disabled(!human)
      .on("click", Message.Navigated({ kind: "reload" }))
      .children(icon(h, "reload", 14, 2.2)),
    h.form
      .class("browser-url-form")
      .on("submit", Message.SubmittedUrl(), { preventDefault: true })
      .children(
        h.input
          .class("browser-url")
          .attr("aria-label", "Address")
          .attr("spellcheck", "false")
          .attr("readonly", human ? undefined : "readonly")
          .value(urlDraft ?? state.url)
          .on("input", ({ value }) => Message.ChangedUrl({ value })),
      ),
  );

/** Send one input; a refusal shows as a notice. */
const sendInput = (threadId: string, input: BrowserInput) =>
  SendBrowserInput.make({ threadId: ThreadId.make(threadId), input }).pipe(
    Command.match({
      onSuccess: () => Message.Done(),
      onFailure: () => Message.Failed({ reason: "The browser did not take that input." }),
    }),
  );

export const BrowserPanel = Html.component({
  name: "BrowserPanel",
  props: Schema.Struct({ threadId: Schema.String }),
  model: Schema.Struct({
    frame: Schema.NullOr(BrowserFrame),
    /** A frame request is out: the next tick waits for it. */
    fetching: Schema.Boolean,
    /** The address the person is typing; null shows the page's own. */
    urlDraft: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    state: {
      query: GetBrowser,
      args: ({ props }) => ({ threadId: ThreadId.make(props.threadId) }),
    },
  },
})
  .make({
    init: () => ({ frame: null, fetching: false, urlDraft: null, notice: null }),
    update: {
      Tick: ($) => {
        const state = AsyncResult.getOrElse($.queries.state, () => null);

        if ($.model.fetching || state === null || !state.running) return $.model;

        return $.evolve({ fetching: true }).run(
          FetchBrowserFrame.make({
            threadId: ThreadId.make($.props.threadId),
            after: $.model.frame?.seq ?? 0,
          }).pipe(
            Command.match({
              onSuccess: (frame) => Message.GotFrame({ frame }),
              onFailure: () => Message.FrameFailed(),
            }),
          ),
        );
      },
      GotFrame: ($, { frame }) => $.evolve({ fetching: false, frame: frame ?? $.model.frame }),
      FrameFailed: ($) => $.evolve({ fetching: false }),
      ClickedStart: ($) =>
        $.evolve({ notice: null }).run(
          StartBrowser.make({ threadId: ThreadId.make($.props.threadId) }).pipe(
            Command.match({
              onSuccess: (state) =>
                state.running ? Message.Done() : Message.Failed({ reason: state.reason }),
              onFailure: () => Message.Failed({ reason: "The browser could not start." }),
            }),
          ),
        ),
      ClickedTakeOver: ($) =>
        $.run(
          SetBrowserController.make({
            threadId: ThreadId.make($.props.threadId),
            controller: "human",
          }).pipe(
            Command.match({
              onSuccess: () => Message.Done(),
              onFailure: () => Message.Failed({ reason: "Could not take over the browser." }),
            }),
          ),
        ),
      ClickedHandBack: ($) =>
        $.evolve({ urlDraft: null }).run(
          SetBrowserController.make({
            threadId: ThreadId.make($.props.threadId),
            controller: "agent",
          }).pipe(
            Command.match({
              onSuccess: () => Message.Done(),
              onFailure: () => Message.Failed({ reason: "Could not hand the browser back." }),
            }),
          ),
        ),
      ClickedClose: ($) => $.emit(Events.Closed()),
      Pressed: ($, { type, x, y, button }) => {
        const state = AsyncResult.getOrElse($.queries.state, () => null);

        if (state === null || state.controller !== "human") return $.model;

        return $.run(
          MapPoint.make({ x, y, width: state.width, height: state.height }).pipe(
            Command.map((point) =>
              point === null
                ? Message.Done()
                : Message.Mapped({ type, x: point.x, y: point.y, button: buttonOf(button) }),
            ),
          ),
        );
      },
      Mapped: ($, { type, x, y, button }) =>
        $.run(
          sendInput(
            $.props.threadId,
            MouseInput.make({
              type,
              x,
              y,
              button,
              clickCount: 1,
              modifiers: 0,
            }),
          ),
        ),
      Key: ($, { key, ctrl, meta }) => {
        if (NAMED_KEYS.has(key))
          return $.run(sendInput($.props.threadId, PressInput.make({ key })));

        if (key.length === 1 && !ctrl && !meta)
          return $.run(sendInput($.props.threadId, TextInput.make({ text: key })));

        return $.model;
      },
      Pasted: ($, { text }) =>
        text === "" ? $.model : $.run(sendInput($.props.threadId, TextInput.make({ text }))),
      Scrolled: ($, { dy }) => {
        const state = AsyncResult.getOrElse($.queries.state, () => null);

        return $.run(
          sendInput(
            $.props.threadId,
            WheelInput.make({
              x: (state?.width ?? 1280) / 2,
              y: (state?.height ?? 800) / 2,
              dx: 0,
              dy,
            }),
          ),
        );
      },
      Navigated: ($, { kind }) =>
        $.run(sendInput($.props.threadId, HistoryInput.make({ action: kind }))),
      ChangedUrl: ($, { value }) => $.evolve({ urlDraft: value }),
      SubmittedUrl: ($) => {
        const url = ($.model.urlDraft ?? "").trim();

        return url === ""
          ? $.model
          : $.evolve({ urlDraft: null }).run(
              sendInput($.props.threadId, NavigateInput.make({ url })),
            );
      },
      Done: ($) => $.evolve({ notice: null }),
      Failed: ($, { reason }) => $.evolve({ notice: reason }),
    },
    // Ask for a frame every 200 ms; the server holds each request until the screen changes.
    subscriptions: () => [
      Subscription.make(
        "browser-frames",
        Stream.tick("200 millis").pipe(Stream.as(Message.Tick())),
      ),
    ],
    view: (h, model) => {
      const state = AsyncResult.getOrElse(h.queries.state, () => null);
      const human = state?.controller === "human";

      return h.section.class("artifact browser").children(
        h.header.class("artifact-head").children(
          icon(h, "globe", 16),
          h.div
            .class("artifact-title-block")
            .children(
              h.h2
                .class("artifact-title")
                .children(state?.running === true ? state.title || "Browser" : "Browser"),
              h.span
                .class("artifact-sub")
                .children(
                  state === null
                    ? "Connecting"
                    : !state.running
                      ? "Not running"
                      : human
                        ? "You control the browser"
                        : "The agent controls the browser",
                ),
            ),
          h.span.class("spacer"),
          state?.running === true
            ? human
              ? h.button
                  .class("button button-primary browser-control")
                  .on("click", Message.ClickedHandBack())
                  .children("Hand back")
              : h.button
                  .class("button browser-control")
                  .on("click", Message.ClickedTakeOver())
                  .children("Take over")
            : null,
          h.button
            .class("icon-button")
            .attr("aria-label", "Close")
            .on("click", Message.ClickedClose())
            .children(icon(h, "close", 16)),
        ),
        state === null || !state.running
          ? h.div
              .class("browser-empty")
              .children(
                h.p.children(state?.reason ?? "Connecting to the workspace"),
                state === null
                  ? spinner(h, 14)
                  : h.button
                      .class("button")
                      .on("click", Message.ClickedStart())
                      .children("Open the browser"),
                model.notice === null
                  ? null
                  : h.p.class("danger").attr("role", "alert").children(model.notice),
              )
          : [
              toolbar(h, state, human, model.urlDraft),
              h.div
                .class("browser-screen", human && "browser-screen-live")
                .attr("tabindex", "0")
                .attr(
                  "aria-label",
                  human ? "Browser screen: your clicks and keys go to the page" : "Browser screen",
                )
                .on(
                  "keydown",
                  ({ key, ctrl, meta, composing }) =>
                    human && !composing ? Message.Key({ key, ctrl, meta }) : undefined,
                  { preventDefault: true },
                )
                .on("paste", ({ text }) => (human ? Message.Pasted({ text }) : undefined), {
                  preventDefault: true,
                })
                .on("mousedown", ({ x, y, button }) =>
                  human ? Message.Pressed({ type: "mousePressed", x, y, button }) : undefined,
                )
                .on("mouseup", ({ x, y, button }) =>
                  human ? Message.Pressed({ type: "mouseReleased", x, y, button }) : undefined,
                )
                .children(
                  model.frame === null
                    ? h.div.class("browser-empty").children(spinner(h, 14))
                    : h.img
                        .attr("id", SCREEN)
                        .class("browser-image")
                        .attr("alt", model.frame.title || "Browser screen")
                        .attr("draggable", "false")
                        .attr("src", `data:image/jpeg;base64,${model.frame.jpeg}`),
                ),
              h.div.class("browser-foot").children(
                human
                  ? [
                      h.button
                        .class("button button-small")
                        .on("click", Message.Scrolled({ dy: -600 }))
                        .children("Scroll up"),
                      h.button
                        .class("button button-small")
                        .on("click", Message.Scrolled({ dy: 600 }))
                        .children("Scroll down"),
                      h.span
                        .class("browser-hint")
                        .children("Click the page, then type. Hand back when you are done."),
                    ]
                  : h.span
                      .class("browser-hint")
                      .children(
                        "Watching. Take over to sign in or to fix something; the agent waits until you hand it back.",
                      ),
                model.notice === null
                  ? null
                  : h.span.class("danger").attr("role", "alert").children(model.notice),
              ),
            ],
      );
    },
  })
  .pipe(
    Component.provide([
      GetBrowser.layer,
      StartBrowser.layer,
      SetBrowserController.layer,
      FetchBrowserFrame.layer,
      SendBrowserInput.layer,
    ]),
  );
