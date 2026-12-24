import { McpConnectionId, ProjectId } from "@farstep/contract/Ids";
import { Invalid } from "@farstep/contract/Errors";
import type { McpEventSubscription, McpEventType } from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ListMcpEventSubscriptions,
  ListMcpEvents,
  SubscribeMcpEvent,
  UnsubscribeMcpEvent,
} from "../client/Rpc.ts";
import { Dropdown } from "./Dropdown.ts";

const Message = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClosedForm: {},
  ChangedField: {
    field: Schema.Literals(["event", "argumentsJson", "instructions"]),
    value: Schema.String,
  },
  Submitted: {},
  ClickedRemove: { id: Schema.String },
  Done: { ok: Schema.Boolean, message: Schema.NullOr(Schema.String) },
});

const Form = Schema.Struct({
  event: Schema.String,
  argumentsJson: Schema.String,
  instructions: Schema.String,
});

const emptyForm: typeof Form.Type = { event: "", argumentsJson: "{}", instructions: "" };

const JsonObject = Schema.fromJsonString(Schema.JsonObject);

const ago = (at: number) => {
  const minutes = Math.round((Date.now() - at) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes} min ago`;

  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;

  return `${Math.round(minutes / 60 / 24)} d ago`;
};

const subscriptionLine = (subscription: McpEventSubscription) =>
  [
    subscription.delivery === "webhook" ? "Pushed by the server" : "Checked every few minutes",
    subscription.lastEventAt === null
      ? "no events yet"
      : `last event ${ago(subscription.lastEventAt)}`,
  ].join(" · ");

const finish = Command.match({
  onSuccess: () => Message.Done({ ok: true, message: null }),
  onFailure: (error) =>
    Message.Done({
      ok: false,
      message: error instanceof Invalid ? error.message : "The server did not accept it.",
    }),
});

/**
 * One connection's MCP events: each subscription starts a thread when the
 * server reports the event. Shows nothing for servers without events.
 */
export const McpEvents = Html.component({
  name: "McpEvents",
  props: Schema.Struct({ projectId: Schema.String, connectionId: Schema.String }),
  model: Schema.Struct({
    open: Schema.Boolean,
    form: Form,
    notice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    types: {
      query: ListMcpEvents,
      args: ({ props }) => ({
        projectId: ProjectId.make(props.projectId),
        connectionId: McpConnectionId.make(props.connectionId),
      }),
    },
    subscriptions: {
      query: ListMcpEventSubscriptions,
      args: ({ props }) => ({ projectId: ProjectId.make(props.projectId) }),
    },
  },
})
  .make({
    init: () => ({ open: false, form: emptyForm, notice: null }),
    update: {
      ClickedAdd: ($) => {
        const types = AsyncResult.getOrElse($.queries.types, (): ReadonlyArray<McpEventType> => []);

        return $.evolve({
          open: true,
          form: { ...emptyForm, event: types[0]?.name ?? "" },
          notice: null,
        });
      },
      ClosedForm: ($) => $.evolve({ open: false, notice: null }),
      ChangedField: ($, { field, value }) =>
        $.evolve({ form: (form) => ({ ...form, [field]: value }) }),
      Submitted: ($) => {
        const { event, argumentsJson, instructions } = $.model.form;

        if (event === "") return $.evolve({ notice: "Choose an event." });

        if (Option.isNone(Schema.decodeUnknownOption(JsonObject)(argumentsJson.trim() || "{}")))
          return $.evolve({ notice: "Arguments must be a JSON object." });

        if (instructions.trim() === "")
          return $.evolve({ notice: "Say what the thread should do." });

        return $.evolve({ notice: null }).run(
          SubscribeMcpEvent.make({
            projectId: ProjectId.make($.props.projectId),
            connectionId: McpConnectionId.make($.props.connectionId),
            event,
            argumentsJson: argumentsJson.trim() || "{}",
            instructions: instructions.trim(),
          }).pipe(finish),
        );
      },
      ClickedRemove: ($, { id }) =>
        $.run(
          UnsubscribeMcpEvent.make({
            projectId: ProjectId.make($.props.projectId),
            subscriptionId: id,
          }).pipe(finish),
        ),
      Done: ($, { ok, message }) =>
        ok
          ? $.evolve({ open: false, form: emptyForm, notice: null })
          : $.evolve({ notice: message }),
    },
    view: (h, model) => {
      const types = AsyncResult.getOrElse(h.queries.types, (): ReadonlyArray<McpEventType> => []);

      const subscriptions = AsyncResult.getOrElse(
        h.queries.subscriptions,
        (): ReadonlyArray<McpEventSubscription> => [],
      ).filter((subscription) => subscription.connectionId === h.props.connectionId);

      if (types.length === 0 && subscriptions.length === 0) return h.div.class("mcp-events-none");

      const chosen = types.find((type) => type.name === model.form.event);

      return h.div.class("mcp-detail mcp-events").children(
        h.div
          .class("mcp-event")
          .children(
            h.span.class("field-label small").children("Events"),
            model.open || types.length === 0
              ? null
              : h.button
                  .class("button")
                  .on("click", Message.ClickedAdd())
                  .children("Start a thread on an event"),
          ),
        ...subscriptions.map((subscription) =>
          h.div
            .key(subscription.id)
            .class("mcp-event")
            .children(
              h.div
                .class("mcp-event-main")
                .children(
                  h.span.class("mono").children(subscription.event),
                  h.span.class("field-hint").children(subscription.instructions),
                  h.span.class("field-hint").children(subscriptionLine(subscription)),
                  subscription.error === null
                    ? null
                    : h.span
                        .class("field-hint bad")
                        .attr("role", "alert")
                        .children(subscription.error),
                ),
              h.button
                .class("button button-quiet")
                .disabled(h.isRunning(UnsubscribeMcpEvent))
                .on("click", Message.ClickedRemove({ id: subscription.id }))
                .children("Stop"),
            ),
        ),
        !model.open
          ? null
          : h.form
              .class("mcp-form")
              .on("submit", Message.Submitted(), { preventDefault: true })
              .children(
                h.label.class("field").children(
                  h.span.class("field-label").children("Event"),
                  Dropdown(h, {
                    key: "event",
                    props: {
                      label: "Event",
                      options: types.map((type) => ({
                        value: type.name,
                        label: type.title ?? type.name,
                      })),
                      value: model.form.event,
                    },
                    onEmit: {
                      Picked: ({ value }) => Message.ChangedField({ field: "event", value }),
                    },
                  }),
                  chosen === undefined
                    ? null
                    : h.span.class("field-hint").children(chosen.description),
                ),
                h.label.class("field").children(
                  h.span.class("field-label").children("Arguments"),
                  h.textarea
                    .class("mono")
                    .attr("rows", "3")
                    .value(model.form.argumentsJson)
                    .on("input", ({ value }) =>
                      Message.ChangedField({ field: "argumentsJson", value }),
                    ),
                  chosen === undefined
                    ? null
                    : h.span.class("field-hint mono").children(`Schema: ${chosen.inputSchema}`),
                ),
                h.label.class("field").children(
                  h.span.class("field-label").children("What should the thread do?"),
                  h.textarea
                    .attr("rows", "3")
                    .attr("placeholder", "Triage the new issue and suggest an owner.")
                    .value(model.form.instructions)
                    .on("input", ({ value }) =>
                      Message.ChangedField({ field: "instructions", value }),
                    ),
                ),
                h.div
                  .class("button-row end")
                  .children(
                    model.notice === null
                      ? null
                      : h.span.class("save-notice").children(model.notice),
                    h.button
                      .class("button button-quiet")
                      .attr("type", "button")
                      .on("click", Message.ClosedForm())
                      .children("Cancel"),
                    h.button
                      .class("button button-primary")
                      .attr("type", "submit")
                      .disabled(h.isRunning(SubscribeMcpEvent))
                      .children("Subscribe"),
                  ),
              ),
        model.open || model.notice === null
          ? null
          : h.span.class("save-notice bad").attr("role", "alert").children(model.notice),
      );
    },
  })
  .pipe(
    Component.provide([
      ListMcpEvents.layer,
      ListMcpEventSubscriptions.layer,
      SubscribeMcpEvent.layer,
      UnsubscribeMcpEvent.layer,
    ]),
  );
