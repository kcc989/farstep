import { ThreadId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";
import {
  AskSide,
  ClearSide,
  PassOn,
  readTalk,
  SideTalk,
  type SideTurn,
} from "../client/SideChat.ts";
import { icon, workingDots } from "../ui/Icons.ts";
import { bubble } from "./Bubble.ts";
import { codeBlock } from "./Code.ts";
import { FocusText } from "./Focus.ts";
import { pictureLinks } from "./Picture.ts";

/**
 * The side chat of a thread: another agent reads the thread and its code and answers, while the
 * thread's own agent works on. It changes no file, and the thread learns nothing of it until the
 * person sends an answer to the main chat.
 */

const Message = UiSchema.TaggedEnum({
  Changed: { text: Schema.String },
  Submitted: {},
  Talked: { talk: SideTalk },
  Looked: {},
  ClickedSend: { at: Schema.Number },
  NotSent: { reason: Schema.String },
  ClickedClear: {},
  ClickedClose: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

type H = Html.H<typeof Message.Type>;

/** The newest question goes to the top of the list, so that its answer is read from its start. */
const ShowTurn = Mount.make("ShowSideTurn", {}, (part: HTMLElement) =>
  Effect.sync(() => {
    const log = part.closest(".side-chat-log");
    const turn = part.closest(".side-turn");

    if (log !== null && turn !== null)
      log.scrollTop += turn.getBoundingClientRect().top - log.getBoundingClientRect().top - 16;

    return Component.noop;
  }),
);

const written = (h: H, id: string, text: string) =>
  Markdown.view(h, MarkdownParser.parseMarkdownLenient(text, { islands: {} }).document, {
    views: {
      ...pictureLinks(),
      CodeBlock: (inner, block, index) => codeBlock(inner, block, `${id}-${index}`),
    },
  }).class("prose");

const answered = (
  h: H,
  turn: SideTurn,
  at: number,
  send: { readonly shown: boolean; readonly busy: boolean },
) =>
  h.div
    .key("answer")
    .class("side-answer")
    .onMount(ShowTurn())
    .children(
      turn.looked === null || turn.looked.length === 0
        ? null
        : h.details
            .class("side-looked")
            .children(
              h.summary.children(
                icon(h, "chevronRight", 13),
                turn.looked.length === 1
                  ? "Looked at 1 thing"
                  : `Looked at ${turn.looked.length} things`,
              ),
              h.ul.children(turn.looked.map((words) => h.li.children(words))),
            ),
      h.lazy(written, `side-${at}`, turn.answer),
      !send.shown || turn.looked === null
        ? null
        : turn.sent
          ? h.span
              .class("side-sent")
              .attr("role", "status")
              .children(icon(h, "check", 14), "The main chat has it")
          : h.button
              .class("button button-small side-send")
              .attr("type", "button")
              .attr("title", "The agent of this thread gets the question and this answer")
              .disabled(send.busy)
              .on("click", Message.ClickedSend({ at }))
              .children(icon(h, "reply", 14), "Send to main chat"),
    );

export const SideChat = Html.component({
  name: "SideChat",
  props: Schema.Struct({
    threadId: Schema.String,
    /** The thread takes messages, so an answer can go to it. */
    sends: Schema.Boolean,
  }),
  model: Schema.Struct({
    draft: Schema.String,
    talk: SideTalk,
    /** Why an answer did not reach the main chat. */
    notSent: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: ($) => ({ draft: "", talk: readTalk($.props.threadId), notSent: null }),
    update: {
      Changed: ($, { text }) => $.evolve({ draft: text }),
      Submitted: ($) => {
        const question = $.model.draft.trim();

        if (question === "" || $.model.talk.asked !== null) return $.model;

        return $.evolve({
          draft: "",
          notSent: null,
          talk: { ...$.model.talk, asked: question, problem: null },
        }).run(
          AskSide.make({ threadId: ThreadId.make($.props.threadId), question }).pipe(
            Command.map((talk) => Message.Talked({ talk })),
          ),
        );
      },
      // With no answer the question goes back in the box, unless the person writes the next one.
      Talked: ($, { talk }) =>
        $.evolve({
          talk,
          draft:
            talk.problem !== null && $.model.draft === ""
              ? ($.model.talk.asked ?? "")
              : $.model.draft,
        }),
      Looked: ($) => {
        const talk = readTalk($.props.threadId);

        return talk.asked === null ? $.evolve({ talk }) : $.model;
      },
      ClickedSend: ($, { at }) =>
        $.evolve({ notSent: null }).run(
          PassOn.make({
            threadId: ThreadId.make($.props.threadId),
            at,
            requestId: crypto.randomUUID(),
          }).pipe(
            Command.match({
              onSuccess: (talk) => Message.Talked({ talk }),
              onFailure: (reason) => Message.NotSent({ reason }),
            }),
          ),
        ),
      NotSent: ($, { reason }) => $.evolve({ notSent: reason }),
      ClickedClear: ($) =>
        $.evolve({ notSent: null }).run(
          ClearSide.make({ threadId: $.props.threadId }).pipe(
            Command.map((talk) => Message.Talked({ talk })),
          ),
        ),
      ClickedClose: ($) => $.emit(Events.Closed()),
    },
    subscriptions: ({ model }) => [
      // The answer to a question from before the person left the thread and came back.
      model.talk.asked !== null &&
        Subscription.make("side-answer", Stream.tick("1 second").pipe(Stream.as(Message.Looked()))),
    ],
    view: (h, { draft, notSent, talk }) => {
      const { asked, problem, turns } = talk;
      const send = { shown: h.props.sends, busy: h.isRunning(PassOn) };
      const wrong = notSent ?? problem;

      return h.section.class("artifact side-chat").children(
        h.header.class("artifact-head").children(
          icon(h, "chat", 16),
          h.div
            .class("artifact-title-block")
            .children(
              h.h2.class("artifact-title").children("Side chat"),
              h.span.class("artifact-sub").children("Reads the code, changes nothing"),
            ),
          h.span.class("spacer"),
          turns.length === 0 || asked !== null
            ? null
            : h.button
                .class("button button-small")
                .attr("type", "button")
                .attr("title", "Start again with an empty side chat")
                .on("click", Message.ClickedClear())
                .children("Clear"),
          h.button
            .class("icon-button artifact-close")
            .attr("type", "button")
            .attr("aria-label", "Close side chat")
            .on("click", Message.ClickedClose())
            .children(icon(h, "close", 16)),
        ),
        h.div.class("side-chat-log").children(
          turns.length === 0 && asked === null
            ? h.p
                .class("side-chat-empty")
                .children(
                  "Ask about the work or the code. The agent of this chat works on, and does not see it.",
                )
            : null,
          turns.map((turn, at) =>
            h.div
              .key(`turn-${at}`)
              .class("side-turn")
              .children(
                h.div.class("msg-user").children(bubble(h, `side-question-${at}`, turn.question)),
                answered(h, turn, at, send),
              ),
          ),
          asked === null
            ? null
            : h.div
                .key(`turn-${turns.length}`)
                .class("side-turn")
                .children(
                  h.div
                    .class("msg-user")
                    .children(bubble(h, `side-question-${turns.length}`, asked)),
                  h.p
                    .key("busy")
                    .class("aside-busy muted")
                    .attr("role", "status")
                    .onMount(ShowTurn())
                    .children(workingDots(h), h.span.class("shimmer").children("Reading")),
                ),
        ),
        wrong === null
          ? null
          : h.p.class("danger small side-chat-wrong").attr("role", "alert").children(wrong),
        h.form
          .class("side-chat-foot")
          .on("submit", Message.Submitted(), { preventDefault: true })
          .children(
            h.textarea
              .class("side-chat-input")
              .onMount(FocusText())
              .attr("rows", "1")
              .attr("aria-label", "Ask in the side chat")
              .attr("placeholder", "Why did it change that file?")
              .attr("maxlength", "2000")
              .value(draft)
              .on("input", ({ value }) => Message.Changed({ text: value }))
              .on(
                "keydown",
                ({ composing, key, shift }) =>
                  !composing && key === "Enter" && !shift ? Message.Submitted() : undefined,
                { preventDefault: true },
              ),
            h.button
              .class("send-button")
              .attr("type", "submit")
              .attr("aria-label", "Ask")
              .disabled(draft.trim() === "" || asked !== null)
              .children(icon(h, "arrowUp", 16, 2.4)),
          ),
      );
    },
  })
  .pipe(Component.provide([AskSide.layer, PassOn.layer]));
