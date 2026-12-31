import {
  BrowserComment,
  BrowserElement,
  BrowserFrame,
  type BrowserInput,
  type BrowserState,
  MAX_BROWSER_COMMENT,
  MAX_BROWSER_COMMENTS,
  HistoryInput,
  MouseInput,
  NavigateInput,
  PressInput,
  TextInput,
  WheelInput,
} from "@farstep/contract/Browser";
import { ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  FetchBrowserFrame,
  FindBrowserElement,
  GetBrowser,
  SendBrowserInput,
  SendReview,
  SetBrowserController,
  StartBrowser,
} from "../client/Rpc.ts";
import { icon, spinner } from "../ui/Icons.ts";
import { writtenWords } from "./Words.ts";
import { FocusText } from "./Focus.ts";

/**
 * The workspace browser beside the chat: the screen of the Chromium in the
 * thread's container, a few frames a second. The agent drives it with the
 * `browser` command; the person watches, and can take it over to sign in or
 * fix something, then hand it back. While the person drives, their clicks,
 * keys and pastes go to the page and the agent's commands are refused.
 *
 * With Comment on, the element under the pointer shows an outline, and a click
 * opens a comment on it. This changes nothing in the page, so it works while
 * the agent drives. The comments wait on this device until they are sent.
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
  ToggledComments: {},
  Pointed: { x: Schema.Number, y: Schema.Number, keep: Schema.Boolean },
  PointedAway: {},
  PointedAt: { x: Schema.Number, y: Schema.Number, keep: Schema.Boolean },
  PointedNowhere: { keep: Schema.Boolean },
  Found: { element: Schema.NullOr(BrowserElement), keep: Schema.Boolean },
  NotFound: { reason: Schema.String, keep: Schema.Boolean },
  ChangedComment: { text: Schema.String },
  AddedComment: {},
  CancelledComment: {},
  EditedComment: { comment: BrowserComment },
  RemovedComment: { id: Schema.String },
  SentComments: {},
  Sent: {},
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
    },
  },
  ({ x, y }) =>
    Effect.sync(() => {
      const image = globalThis.document.getElementById(SCREEN);

      if (!(image instanceof HTMLImageElement)) return null;

      const box = image.getBoundingClientRect();

      if (box.width === 0 || box.height === 0) return null;

      return {
        // The picture has the size of the page, also after the agent changed it.
        x: Math.round(((x - box.left) / box.width) * image.naturalWidth),
        y: Math.round(((y - box.top) / box.height) * image.naturalHeight),
      };
    }),
);

/* ---------- Comments kept on this device until they are sent ---------- */

const SavedJson = Schema.fromJsonString(Schema.Array(BrowserComment));

const storageKey = (threadId: string) => `farstep.browser-comments.${threadId}`;

const loadSaved = (threadId: string): ReadonlyArray<BrowserComment> => {
  try {
    return Option.getOrElse(
      Schema.decodeUnknownOption(SavedJson)(globalThis.localStorage.getItem(storageKey(threadId))),
      () => [],
    );
  } catch {
    return [];
  }
};

const SaveComments = Command.make(
  "farstep/SaveBrowserComments",
  { args: { threadId: Schema.String, comments: Schema.Array(BrowserComment) } },
  ({ threadId, comments }) =>
    Effect.sync(() => {
      try {
        if (comments.length === 0) globalThis.localStorage.removeItem(storageKey(threadId));
        else globalThis.localStorage.setItem(storageKey(threadId), JSON.stringify(comments));
      } catch {
        // Private mode: the comments stay in the open panel only.
      }
    }),
);

/** The comments that wait, with the one that is open and has words. */
const withOpen = (comments: ReadonlyArray<BrowserComment>, open: BrowserComment | null) => {
  if (open === null || open.text.trim() === "") return comments;

  const comment = { ...open, text: open.text.trim() };
  const at = comments.findIndex((item) => item.element.id === comment.element.id);

  return at === -1 ? [...comments, comment] : comments.with(at, comment);
};

/** Ask what is at a point of the window. */
const pointAt = (at: { readonly x: number; readonly y: number }, keep: boolean) =>
  MapPoint.make(at).pipe(
    Command.map((point) =>
      point === null ? Message.PointedNowhere({ keep }) : Message.PointedAt({ ...point, keep }),
    ),
  );

const share = (part: number, whole: number) => `${(part / whole) * 100}%`;

/** The outline over the picture of the page, around an element. */
const outline = (h: H, element: BrowserElement, picked: boolean) =>
  h.div
    .class("browser-outline", picked && "browser-outline-picked")
    .attr("aria-hidden", "true")
    .style({
      left: share(element.x, element.pageWidth),
      top: share(element.y, element.pageHeight),
      width: share(element.width, element.pageWidth),
      height: share(element.height, element.pageHeight),
    });

const commentBox = (h: H, { element, text }: BrowserComment) =>
  h.div
    .key(`open-${element.id}`)
    .class("review-compose")
    .children(
      h.div.class("browser-element").attr("title", element.selector).children(element.label),
      h.textarea
        .class("review-input")
        .attr("rows", "2")
        .onMount(FocusText())
        .attr("maxlength", String(MAX_BROWSER_COMMENT))
        .attr("placeholder", "Tell the agent what to change here")
        .attr("aria-label", "Comment")
        .value(text)
        .on("input", ({ value }) => Message.ChangedComment({ text: value }))
        .on(
          "keydown",
          ({ key, meta, ctrl, composing }) =>
            composing
              ? undefined
              : key === "Enter" && (meta || ctrl)
                ? Message.AddedComment()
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
          .class("button button-small")
          .attr("type", "button")
          .disabled(text.trim() === "")
          .on("click", Message.AddedComment())
          .children("Add comment"),
      ),
    );

const waitingComment = (h: H, comment: BrowserComment) =>
  h.div
    .key(comment.element.id)
    .class("review-comment")
    .children(
      h.div
        .class("browser-element")
        .attr("title", comment.element.selector)
        .children(comment.element.label),
      h.div
        .class("review-comment-text")
        .children(writtenWords(h, comment.element.id, comment.text)),
      h.div.class("review-comment-foot").children(
        h.button
          .class("button-quiet")
          .attr("type", "button")
          .on("click", Message.EditedComment({ comment }))
          .children("Edit"),
        h.button
          .class("button-quiet")
          .attr("type", "button")
          .on("click", Message.RemovedComment({ id: comment.element.id }))
          .children("Remove"),
      ),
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
    /** A click on the page picks an element for a comment. */
    commenting: Schema.Boolean,
    /** The element under the pointer. */
    under: Schema.NullOr(BrowserElement),
    /** The server looks for the element under the pointer; the newest point waits in `next`. */
    looking: Schema.Boolean,
    next: Schema.NullOr(Schema.Struct({ x: Schema.Number, y: Schema.Number })),
    /** Comments added and not sent yet. */
    comments: Schema.Array(BrowserComment),
    /** The comment whose box is open. */
    open: Schema.NullOr(BrowserComment),
    /** The agent got the comments. */
    sent: Schema.Boolean,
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
    init: ($) => {
      const comments = loadSaved($.props.threadId);

      return {
        frame: null,
        fetching: false,
        urlDraft: null,
        notice: null,
        commenting: comments.length > 0,
        under: null,
        looking: false,
        next: null,
        comments,
        open: null,
        sent: false,
      };
    },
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
          MapPoint.make({ x, y }).pipe(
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
      ToggledComments: ($) =>
        $.evolve({
          commenting: !$.model.commenting,
          under: null,
          next: null,
          open: null,
          sent: false,
          notice: null,
        }),
      Pointed: ($, { x, y, keep }) => {
        if (!$.model.commenting) return $.model;

        // One question at a time for the outline. A click does not wait for it.
        if (!keep && $.model.looking) return $.evolve({ next: { x, y } });

        return $.evolve(keep ? { sent: false } : { looking: true, next: null }).run(
          pointAt({ x, y }, keep),
        );
      },
      PointedAway: ($) => $.evolve({ under: null, next: null }),
      PointedNowhere: ($, { keep }) => (keep ? $.model : $.evolve({ looking: false })),
      PointedAt: ($, { x, y, keep }) =>
        $.run(
          FindBrowserElement.make({
            threadId: ThreadId.make($.props.threadId),
            at: { x, y, keep },
          }).pipe(
            Command.match({
              onSuccess: ({ element }) =>
                element === undefined
                  ? Message.NotFound({ reason: "Update Farstep to comment on the page.", keep })
                  : Message.Found({ element, keep }),
              onFailure: (error) =>
                Message.NotFound({
                  reason: Predicate.isTagged(error, "Invalid")
                    ? error.message
                    : "The page did not say what is there. Try again.",
                  keep,
                }),
            }),
          ),
        ),
      Found: ($, { element, keep }) => {
        if (keep)
          return element === null || !$.model.commenting
            ? $.model
            : $.evolve({
                // A click on another element keeps what was written on the one before.
                comments: withOpen($.model.comments, $.model.open),
                open: { element, text: "" },
                notice: null,
              }).run(
                SaveComments.make({
                  threadId: $.props.threadId,
                  comments: withOpen($.model.comments, $.model.open),
                }).pipe(Command.asNoop),
              );

        const { next } = $.model;

        // The pointer went on while the server looked.
        return next === null
          ? $.evolve({ looking: false, under: element })
          : $.evolve({ next: null, under: element }).run(pointAt(next, false));
      },
      NotFound: ($, { reason, keep }) =>
        $.evolve(
          keep ? { notice: reason } : { notice: reason, looking: false, next: null, under: null },
        ),
      ChangedComment: ($, { text }) =>
        $.evolve({ open: (open) => (open === null ? null : { ...open, text }) }),
      AddedComment: ($) => {
        const comments = withOpen($.model.comments, $.model.open);

        if ($.model.open === null || $.model.open.text.trim() === "") return $.model;

        return $.evolve({ comments, open: null, under: null }).run(
          SaveComments.make({ threadId: $.props.threadId, comments }).pipe(Command.asNoop),
        );
      },
      CancelledComment: ($) => $.evolve({ open: null }),
      EditedComment: ($, { comment }) => $.evolve({ open: comment }),
      RemovedComment: ($, { id }) => {
        const comments = $.model.comments.filter(({ element }) => element.id !== id);

        return $.evolve({ comments }).run(
          SaveComments.make({ threadId: $.props.threadId, comments }).pipe(Command.asNoop),
        );
      },
      SentComments: ($) => {
        const comments = withOpen($.model.comments, $.model.open);

        if (comments.length === 0) return $.model;

        if (comments.length > MAX_BROWSER_COMMENTS)
          return $.evolve({ notice: `Send at most ${MAX_BROWSER_COMMENTS} comments at once.` });

        return $.evolve({ comments, open: null, notice: null }).run(
          SendReview.make({
            threadId: ThreadId.make($.props.threadId),
            comments: [],
            note: "",
            page: comments,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Sent(),
              onFailure: () => Message.Failed({ reason: "The comments were not sent. Try again." }),
            }),
          ),
        );
      },
      Sent: ($) =>
        $.evolve({ comments: [], commenting: false, under: null, next: null, sent: true }).run(
          SaveComments.make({ threadId: $.props.threadId, comments: [] }).pipe(Command.asNoop),
        ),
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
      const commenting = model.commenting;
      /** The person's clicks and keys go to the page. */
      const live = human && !commenting;
      const waiting = withOpen(model.comments, model.open).length;
      const sending = h.isRunning(SendReview);
      const shown = model.open?.element ?? model.under;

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
            ? h.button
                .key("comment")
                .class("button browser-control")
                .attr("type", "button")
                .attr("aria-pressed", commenting ? "true" : "false")
                .attr("title", "Click a part of the page to tell the agent what to change")
                .on("click", Message.ToggledComments())
                .children(icon(h, "chat", 14), commenting ? "Stop commenting" : "Comment")
            : null,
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
                .class(
                  "browser-screen",
                  live && "browser-screen-live",
                  commenting && "browser-screen-pick",
                )
                .attr("tabindex", "0")
                .attr(
                  "aria-label",
                  commenting
                    ? "Browser screen: click a part of it to comment"
                    : live
                      ? "Browser screen: your clicks and keys go to the page"
                      : "Browser screen",
                )
                .on(
                  "keydown",
                  ({ key, ctrl, meta, composing }) =>
                    live && !composing ? Message.Key({ key, ctrl, meta }) : undefined,
                  { preventDefault: true },
                )
                .on("paste", ({ text }) => (live ? Message.Pasted({ text }) : undefined), {
                  preventDefault: true,
                })
                .on("mousedown", ({ x, y, button }) =>
                  live ? Message.Pressed({ type: "mousePressed", x, y, button }) : undefined,
                )
                .on("click", ({ x, y }) =>
                  commenting ? Message.Pointed({ x, y, keep: true }) : undefined,
                )
                .on("pointermove", ({ x, y, pointerType }) =>
                  commenting && pointerType !== "touch"
                    ? Message.Pointed({ x, y, keep: false })
                    : undefined,
                )
                .on("pointerleave", () => (commenting ? Message.PointedAway() : undefined))
                .on("mouseup", ({ x, y, button }) =>
                  live ? Message.Pressed({ type: "mouseReleased", x, y, button }) : undefined,
                )
                .children(
                  model.frame === null
                    ? h.div.class("browser-empty").children(spinner(h, 14))
                    : h.div.class("browser-page").children(
                        h.img
                          .attr("id", SCREEN)
                          .class("browser-image")
                          .attr("alt", model.frame.title || "Browser screen")
                          .attr("draggable", "false")
                          .attr("src", `data:image/jpeg;base64,${model.frame.jpeg}`),
                        commenting && shown !== null && shown.url === model.frame.url
                          ? outline(h, shown, model.open !== null)
                          : null,
                      ),
                ),
              commenting && (model.open !== null || model.comments.length > 0)
                ? h.div.class("browser-comments").children(
                    model.open === null ? null : commentBox(h, model.open),
                    model.comments
                      .filter(({ element }) => element.id !== model.open?.element.id)
                      .map((comment) => waitingComment(h, comment)),
                  )
                : null,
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
                        .children(
                          commenting
                            ? "Click a part of the page to comment on it."
                            : "Click the page, then type. Hand back when you are done.",
                        ),
                    ]
                  : h.span
                      .class("browser-hint")
                      .children(
                        commenting
                          ? "Click a part of the page to comment on it."
                          : model.sent
                            ? "The agent has your comments."
                            : "Watching. Take over to sign in or to fix something; the agent waits until you hand it back.",
                      ),
                model.notice === null
                  ? null
                  : h.span.class("danger").attr("role", "alert").children(model.notice),
                commenting && (waiting > 0 || model.open !== null)
                  ? [
                      h.span.class("spacer"),
                      h.button
                        .class("button button-small button-primary")
                        .attr("type", "button")
                        .disabled(sending || waiting === 0)
                        .on("click", Message.SentComments())
                        .children(
                          sending
                            ? "Sending"
                            : waiting > 1
                              ? `Send ${waiting} comments`
                              : "Send comment",
                        ),
                    ]
                  : null,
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
      FindBrowserElement.layer,
      SendReview.layer,
    ]),
  );
