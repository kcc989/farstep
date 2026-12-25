import { AutoNoticeAnswer } from "@farstep/contract/AutoNotice";
import { ProjectId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AnswerAutoNotice, GetAutoNotice } from "../client/Rpc.ts";

const Message = UiSchema.TaggedEnum({
  Answered: { answer: AutoNoticeAnswer },
  Done: { ok: Schema.Boolean },
});

/**
 * Over the message box of the project chat, until a person answers: tools that they set to Allow
 * before auto mode checked calls still run with no check.
 */
export const AutoNoticeCard = Html.component({
  name: "AutoNoticeCard",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
  queries: {
    notice: {
      query: GetAutoNotice,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      Answered: ($, { answer }) =>
        $.evolve({ failed: false }).run(
          AnswerAutoNotice.make({ projectId: ProjectId.make($.props.projectId), answer }).pipe(
            Command.match({
              onSuccess: () => Message.Done({ ok: true }),
              onFailure: () => Message.Done({ ok: false }),
            }),
          ),
        ),
      Done: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const busy = h.isRunning(AnswerAutoNotice);
      const notice = AsyncResult.getOrElse(h.queries.notice, () => null);

      if (notice === null || notice.tools.length === 0) {
        return h.div.class("offer-none").attr("hidden", "");
      }

      return h.div.class("offer").children(
        h.div
          .class("offer-text")
          .children(
            h.span.class("offer-title").children("Let auto mode check these tools?"),
            h.span
              .class("offer-about")
              .children(
                model.failed
                  ? "That did not work. Try again."
                  : `${notice.tools.join(", ")}. On Allow, nothing checks them. Auto does not ask either, but can stop a harmful call.${notice.everywhere ? " Changes all your projects." : ""}`,
              ),
          ),
        h.div.class("button-row").children(
          h.button
            .class("button button-small button-quiet")
            .attr("type", "button")
            .disabled(busy)
            .on("click", Message.Answered({ answer: "keep" }))
            .children("Keep Allow"),
          h.button
            .class("button button-small button-primary")
            .attr("type", "button")
            .disabled(busy)
            .on("click", Message.Answered({ answer: "auto" }))
            .children("Use Auto"),
        ),
      );
    },
  })
  .pipe(Component.provide([GetAutoNotice.layer, AnswerAutoNotice.layer]));
