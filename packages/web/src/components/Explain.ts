import { type Explanation, isOldPage } from "@farstep/contract/Explain";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ExplainChange, ListExplanations } from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";

/** The page that explains a change: its line on the change's card and in the review pane. */

const Message = UiSchema.TaggedEnum({
  Clicked: {},
  ClickedOpen: { artifactId: Schema.String, version: Schema.Number },
  Finished: { ok: Schema.Boolean },
});

const Events = UiSchema.TaggedEnum({
  OpenedPage: { artifactId: Schema.String, version: Schema.Number },
});

export const ChangeExplanation = Html.component({
  name: "ChangeExplanation",
  props: Schema.Struct({
    projectId: Schema.String,
    threadId: Schema.String,
    /** The change of a thread with several; null: its only one. */
    repository: Schema.NullOr(Schema.String),
    /** The change is open, so its thread can make a page. */
    open: Schema.Boolean,
    /** The newest commit of the change; null when it is not known. */
    head: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ failed: Schema.Boolean }),
  message: Message,
  events: Events,
  queries: {
    explanations: {
      query: ListExplanations,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        threadId: ThreadId.make(props.threadId),
      }),
    },
  },
})
  .make({
    init: () => ({ failed: false }),
    update: {
      Clicked: ($) =>
        $.evolve({ failed: false }).run(
          ExplainChange.make({
            threadId: ThreadId.make($.props.threadId),
            repository: $.props.repository,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Finished({ ok: true }),
              onFailure: () => Message.Finished({ ok: false }),
            }),
          ),
        ),
      ClickedOpen: ($, page) => $.emit(Events.OpenedPage(page)),
      Finished: ($, { ok }) => $.evolve({ failed: !ok }),
    },
    view: (h, model) => {
      const { repository, open, head } = h.props;

      const item = AsyncResult.getOrElse(
        h.queries.explanations,
        (): ReadonlyArray<Explanation> => [],
      ).find((found) => repository === null || found.repository === repository);

      const page = item?.page ?? null;

      if (AsyncResult.isInitial(h.queries.explanations) || (page === null && !open))
        return h.div.class("explanation-none");

      const old = item !== undefined && isOldPage(item, head);

      return h.div.class("explanation").children(
        h.div.class("review-agent-head").children(
          icon(h, "artifact", 13, 2),
          page === null
            ? h.span.children("Explanation")
            : h.button
                .class("explanation-open")
                .attr("type", "button")
                .on(
                  "click",
                  Message.ClickedOpen({ artifactId: page.artifactId, version: page.version }),
                )
                .children("Open the explanation"),
          h.span.class("spacer"),
          open && (page === null || old)
            ? h.button
                .class("button button-quiet button-small")
                .attr("type", "button")
                .attr("title", "Ask this thread for an artifact that explains the change")
                .disabled(h.isRunning(ExplainChange))
                .on("click", Message.Clicked())
                .children(old ? "Update" : "Explain this change")
            : null,
        ),
        old
          ? h.p
              .class("review-agent-note")
              .children(`The artifact is about the older commit ${page?.head.slice(0, 7) ?? ""}.`)
          : null,
        model.failed
          ? h.p
              .class("review-agent-note danger")
              .attr("role", "alert")
              .children("The thread did not get the message. Try again.")
          : null,
      );
    },
  })
  .pipe(Component.provide([ListExplanations.layer, ExplainChange.layer]));
