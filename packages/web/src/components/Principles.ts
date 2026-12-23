import { PrinciplesAnswer } from "@farstep/contract/Principles";
import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AnswerPrinciples, GetPrinciples } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";

/**
 * PRODUCT.md, DESIGN.md and SECURITY.md: Farstep offers once, in the project chat, to draft
 * them. The project's settings can start the draft at any time.
 */

const Message = UiSchema.TaggedEnum({
  Answered: { answer: PrinciplesAnswer },
  Started: { threadId: Schema.String },
  Done: {},
  Failed: {},
});

/** Started: the thread that drafts them, which the page shows beside the chat. */
const Events = UiSchema.TaggedEnum({ Opened: { threadId: Schema.String } });

const parts = {
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
  events: Events,
  queries: {
    principles: {
      query: GetPrinciples,
      args: ({ props }: { readonly props: { readonly projectId: string } }) => ({
        projectId: ProjectId.make(props.projectId),
      }),
    },
  },
};

const answerOf = (projectId: string, answer: PrinciplesAnswer) =>
  AnswerPrinciples.make({ projectId: ProjectId.make(projectId), answer }).pipe(
    Command.match({
      onSuccess: ({ threadId }) =>
        threadId === null ? Message.Done() : Message.Started({ threadId }),
      onFailure: () => Message.Failed(),
    }),
  );

const FAILED = "That did not work. Try again.";

/** Over the message box of the project chat, while Farstep offers the draft. */
export const PrinciplesOffer = Html.component({ name: "PrinciplesOffer", ...parts })
  .make({
    init: () => ({ failed: false }),
    update: {
      Answered: ($, { answer }) =>
        $.evolve({ failed: false }).run(answerOf($.props.projectId, answer)),
      Started: ($, { threadId }) => $.emit(Events.Opened({ threadId })),
      Done: ($) => $.model,
      Failed: ($) => $.evolve({ failed: true }),
    },
    view: (h, model) => {
      const busy = h.isRunning(AnswerPrinciples);

      if (!AsyncResult.getOrElse(h.queries.principles, () => null)?.offer) {
        return h.div.class("offer-none").attr("hidden", "");
      }

      return h.div.class("offer").children(
        h.div
          .class("offer-text")
          .children(
            h.span.class("offer-title").children("Write down how to build this project?"),
            h.span
              .class("offer-about")
              .children(
                model.failed
                  ? FAILED
                  : "An agent drafts PRODUCT.md, DESIGN.md and SECURITY.md from your code, and asks you what it cannot know. After you merge them, agents and reviewers follow them.",
              ),
          ),
        h.div.class("button-row").children(
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .disabled(busy)
            .on("click", Message.Answered({ answer: "no" }))
            .children("No thanks"),
          h.button
            .class("button button-small button-primary")
            .attr("type", "button")
            .disabled(busy)
            .on("click", Message.Answered({ answer: "draft" }))
            .children("Draft them"),
        ),
      );
    },
  })
  .pipe(Component.provide([GetPrinciples.layer, AnswerPrinciples.layer]));

/** In the project's settings: start the draft, or open the thread that made it. */
export const PrinciplesSetting = Html.component({ name: "PrinciplesSetting", ...parts })
  .make({
    init: () => ({ failed: false }),
    update: {
      Answered: ($, { answer }) =>
        $.evolve({ failed: false }).run(answerOf($.props.projectId, answer)),
      Started: ($) => $.model,
      Done: ($) => $.model,
      Failed: ($) => $.evolve({ failed: true }),
    },
    view: (h, model) => {
      const threadId = AsyncResult.getOrElse(h.queries.principles, () => null)?.threadId ?? null;
      const { projectId } = h.props;

      return h.div.class("setting").children(
        h.div.class("setting-head").children(
          h.div.children(
            h.h2.class("setting-title").children("Principles"),
            h.p
              .class("setting-sub")
              .children(
                "Agents and reviewers follow PRODUCT.md, DESIGN.md and SECURITY.md when the repository has them. An agent can draft them from your code.",
              ),
            model.failed ? h.p.class("setting-sub bad").children(FAILED) : null,
          ),
          threadId === null
            ? h.button
                .class("button")
                .attr("type", "button")
                .disabled(h.isRunning(AnswerPrinciples))
                .on("click", Message.Answered({ answer: "draft" }))
                .children("Draft them")
            : h.a
                .class("button")
                .attr("href", AppRoute.Thread.href({ params: { projectId, threadId } }))
                .children("Open the thread"),
        ),
      );
    },
  })
  .pipe(Component.provide([GetPrinciples.layer, AnswerPrinciples.layer]));
