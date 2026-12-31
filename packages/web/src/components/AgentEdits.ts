import type { AgentEdit, AgentEditAction } from "@farstep/contract/AgentEdit";
import { GENERAL_SCOPE } from "@farstep/contract/Customization";
import { Invalid } from "@farstep/contract/Errors";
import { ProjectId } from "@farstep/contract/Ids";
import { rowsOf } from "@farstep/contract/Review";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { DecideAgentEdit, ListAgentEdits } from "../client/Rpc.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";
import { writtenWords } from "./Words.ts";
import { ago } from "../ui/View.ts";

/**
 * What agents changed, or ask to change, in how agents work: as a card in a chat, and as the
 * list on the Plugins page. Each one shows why, the changed lines, and the way back.
 */

const Message = UiSchema.TaggedEnum({
  ToggledLines: {},
  Pressed: { action: Schema.Literals(["apply", "dismiss", "undo"]) },
  Decided: { error: Schema.NullOr(Schema.String) },
});

type H = Html.H<typeof Message.Type>;

const SIGN = { add: "+", del: "-", context: " ", hunk: "" } as const;

/** The title says it for one that took effect. */
const STATE = {
  proposed: "Waits for you",
  applied: null,
  dismissed: "Dismissed",
  undone: "Undone",
} as const;

const lines = (h: H, patch: string) =>
  h.div.class("review-rows agent-edit-lines").children(
    h.div.class("review-rows-inner").children(
      rowsOf(patch).map((row, index) =>
        h.div
          .key(String(index))
          .class(
            "review-row",
            row.kind === "add" && "review-add",
            row.kind === "del" && "review-del",
          )
          .children(
            h.span.class("review-sign").children(SIGN[row.kind]),
            h.span.class("review-code").children(row.kind === "hunk" ? "⋯" : row.text || " "),
          ),
      ),
    ),
  );

const when = (at: number) => {
  const time = ago(at, Date.now());

  return time === "now" ? time : `${time} ago`;
};

const press = (h: H, action: AgentEditAction, label: string, primary = false) =>
  h.button
    .class("button", primary ? "button-primary" : "button-quiet")
    .attr("type", "button")
    .disabled(h.isRunning(DecideAgentEdit))
    .on("click", Message.Pressed({ action }))
    .children(label);

const actions = (h: H, edit: AgentEdit) => {
  if (edit.state === "proposed")
    return [press(h, "dismiss", "Dismiss"), press(h, "apply", "Apply", true)];

  return edit.state === "applied" ? [press(h, "undo", "Undo")] : [];
};

/** One change. `text` stands in until the change is read, and when it is no longer kept. */
export const AgentEditCard = Html.component({
  name: "AgentEditCard",
  props: Schema.Struct({
    projectId: Schema.String,
    editId: Schema.String,
    text: Schema.String,
  }),
  model: Schema.Struct({ open: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
  message: Message,
  queries: {
    edits: {
      query: ListAgentEdits,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ open: false, error: null }),
    update: {
      ToggledLines: ($) => $.evolve({ open: !$.model.open }),
      Pressed: ($, { action }) =>
        $.evolve({ error: null }).run(
          DecideAgentEdit.make({
            projectId: ProjectId.make($.props.projectId),
            editId: $.props.editId,
            action,
          }).pipe(
            Command.match({
              onSuccess: () => Message.Decided({ error: null }),
              onFailure: (error) =>
                Message.Decided({
                  error: error instanceof Invalid ? error.message : "Could not save. Try again.",
                }),
            }),
          ),
        ),
      Decided: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const edit = AsyncResult.getOrElse(h.queries.edits, (): ReadonlyArray<AgentEdit> => []).find(
        (item) => item.id === h.props.editId,
      );

      if (edit === undefined) return h.div.class("notice").children(h.props.text);

      const state = STATE[edit.state];

      return h.div.class("agent-edit").children(
        h.div
          .class("agent-edit-head")
          .children(
            h.div
              .class("agent-edit-text")
              .children(
                h.div.class("agent-edit-title").children(edit.title),
                h.div
                  .class("agent-edit-sub")
                  .children(
                    state === null
                      ? null
                      : h.span.class(edit.state === "proposed" && "signal").children(state),
                    state === null ? "" : " · ",
                    h.props.projectId === GENERAL_SCOPE ? "All projects · " : "",
                    `${edit.threadTitle}, ${when(edit.at)}`,
                  ),
              ),
            h.div.class("button-row").children(...actions(h, edit)),
          ),
        h.div.class("agent-edit-reason").children(writtenWords(h, edit.id, edit.reason)),
        edit.state === "proposed" && edit.asks !== null
          ? h.p.class("agent-edit-asks").children(edit.asks)
          : null,
        model.error === null
          ? null
          : h.p.class("mcp-error bad").attr("role", "alert").children(model.error),
        h.button
          .class("agent-edit-more")
          .attr("type", "button")
          .attr("aria-expanded", model.open ? "true" : "false")
          .on("click", Message.ToggledLines())
          .children(model.open ? "Hide changes" : "Show changes"),
        model.open ? lines(h, edit.patch) : null,
      );
    },
  })
  .pipe(Component.provide([ListAgentEdits.layer, DecideAgentEdit.layer]));

/** All of them for one project, or for the person's general folder. */
export const AgentEdits = Html.component({
  name: "AgentEdits",
  props: Schema.Struct({ projectId: Schema.String }),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Nothing: {} }),
  queries: {
    edits: {
      query: ListAgentEdits,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({}),
    update: { Nothing: ($) => $.model },
    view: (h) =>
      h.div.class("plug-part").children(
        h.p
          .class("setting-sub")
          .children(
            "Agents propose better skills, commands, instructions and buttons as they learn how you work, and hosts that their work needs. Each one waits for you. Controls, keys, people and spending limits are only yours to change.",
          ),
        AsyncResult.match(lastGood(h.queries.edits), {
          onInitial: () => null,
          onFailure: (failure) => loadFailed(h, failure, "The changes did not load"),
          onSuccess: ({ value }) =>
            value.length === 0
              ? h.p.class("st-none").children("No changes by agents yet.")
              : h.div.class("agent-edits").children(
                  value.map((edit) =>
                    AgentEditCard(h, {
                      key: edit.id,
                      props: {
                        projectId: h.props.projectId,
                        editId: edit.id,
                        text: edit.title,
                      },
                    }),
                  ),
                ),
        }),
      ),
  })
  .pipe(Component.provide([ListAgentEdits.layer]));
