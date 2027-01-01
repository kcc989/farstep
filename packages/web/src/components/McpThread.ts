import { ThreadId } from "@farstep/contract/Ids";
import {
  MCP_APP_MESSAGE_LIMIT,
  McpInputRequest,
  type McpInputAnswer,
} from "@farstep/contract/Thread";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { MCP_SANDBOX_PATH } from "@farstep/contract/McpSandbox";
import { ApiClient } from "../client/ApiClient.ts";
import { AnswerMcpInput, GetMcpApp } from "../client/Rpc.ts";
import * as Session from "../client/Session.ts";
import { answeredCard, choiceRows, FocusQuestion, pickedBy, threadLinks } from "../ui/AskCard.ts";
import { icon } from "../ui/Icons.ts";
import { writtenWords, wordsToAllow } from "./Words.ts";
import { Dropdown } from "./Dropdown.ts";
import { SecretPrompt } from "./SecretPrompt.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

/* ---------- Elicitation form ---------- */

/** One field of an elicitation form, read from its JSON Schema. */
const FieldSpec = Schema.Struct({
  type: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(Schema.String)),
  enumNames: Schema.optional(Schema.Array(Schema.String)),
  oneOf: Schema.optional(
    Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.optional(Schema.String) })),
  ),
  items: Schema.optional(
    Schema.Struct({
      enum: Schema.optional(Schema.Array(Schema.String)),
      anyOf: Schema.optional(
        Schema.Array(
          Schema.Struct({ const: Schema.String, title: Schema.optional(Schema.String) }),
        ),
      ),
    }),
  ),
  default: Schema.optional(
    Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Array(Schema.String)]),
  ),
});

type FieldSpec = typeof FieldSpec.Type;

const FormSchema = Schema.fromJsonString(
  Schema.Struct({
    properties: Schema.Record(Schema.String, FieldSpec),
    required: Schema.optional(Schema.Array(Schema.String)),
  }),
);

type Field = {
  readonly name: string;
  readonly spec: FieldSpec;
  readonly required: boolean;
  readonly kind: "text" | "number" | "integer" | "boolean" | "select" | "multi";
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
};

const fieldsOf = (schema: string | null): ReadonlyArray<Field> => {
  if (schema === null) return [];

  const decoded = Schema.decodeUnknownOption(FormSchema)(schema);

  if (Option.isNone(decoded)) return [];

  const required = new Set(decoded.value.required ?? []);

  return Object.entries(decoded.value.properties).map(([name, spec]): Field => {
    const single =
      spec.oneOf?.map((item) => ({ value: item.const, label: item.title ?? item.const })) ??
      spec.enum?.map((value, index) => ({ value, label: spec.enumNames?.[index] ?? value }));

    const multi =
      spec.items?.anyOf?.map((item) => ({ value: item.const, label: item.title ?? item.const })) ??
      spec.items?.enum?.map((value) => ({ value, label: value }));

    const kind =
      spec.type === "array" && multi !== undefined
        ? "multi"
        : single !== undefined
          ? "select"
          : spec.type === "boolean"
            ? "boolean"
            : spec.type === "integer"
              ? "integer"
              : spec.type === "number"
                ? "number"
                : "text";

    return {
      name,
      spec,
      required: required.has(name),
      kind,
      options: (kind === "multi" ? multi : single) ?? [],
    };
  });
};

const defaultOf = (field: Field) => {
  const value = field.spec.default;

  if (value === undefined) return field.kind === "boolean" ? "false" : "";

  return Array.isArray(value) ? value.join("\n") : String(value);
};

/** The form's answer as ElicitResult content, or the first problem. */
const contentOf = (fields: ReadonlyArray<Field>, values: Readonly<Record<string, string>>) => {
  const content: Record<string, string | number | boolean | ReadonlyArray<string>> = {};

  for (const field of fields) {
    const raw = values[field.name] ?? defaultOf(field);

    if (raw.trim() === "" && field.kind !== "boolean") {
      if (field.required) return { error: `${field.spec.title ?? field.name} is required.` };
      continue;
    }

    if (field.kind === "boolean") content[field.name] = raw === "true";
    else if (field.kind === "number" || field.kind === "integer") {
      const number = Number(raw);

      if (!Number.isFinite(number) || (field.kind === "integer" && !Number.isInteger(number)))
        return { error: `${field.spec.title ?? field.name} must be a ${field.kind}.` };

      content[field.name] = number;
    } else if (field.kind === "multi")
      content[field.name] = raw.split("\n").filter((item) => item !== "");
    else content[field.name] = raw;
  }

  return { content };
};

const InputMessage = UiSchema.TaggedEnum({
  ChangedField: { key: Schema.String, field: Schema.String, value: Schema.String },
  ToggledOption: { key: Schema.String, field: Schema.String, option: Schema.String },
  OpenedUrl: { key: Schema.String },
  Submitted: {},
  Declined: {},
  Picked: { option: Schema.String },
  ChangedOwn: { text: Schema.String },
  /** All answers of a question that has its answer, or only that one. */
  Toggled: {},
  Answered: { ok: Schema.Boolean, error: Schema.NullOr(Schema.String) },
});

type InputMsg = typeof InputMessage.Type;

const fieldView = (
  h: Html.H<InputMsg>,
  key: string,
  field: Field,
  value: string,
  disabled: boolean,
) => {
  const label = field.spec.title ?? field.name;

  const hint =
    field.spec.description === undefined
      ? null
      : h.span.class("field-hint").children(field.spec.description);

  if (field.kind === "boolean")
    return h.label.class("check-row").children(
      h.input
        .attr("type", "checkbox")
        .disabled(disabled)
        .prop("checked", value === "true")
        .on("change", ({ checked }) =>
          InputMessage.ChangedField({ key, field: field.name, value: checked ? "true" : "false" }),
        ),
      h.span.children(label),
      hint,
    );

  if (field.kind === "multi") {
    const chosen = new Set(value.split("\n"));

    return h.fieldset.class("field").children(
      h.legend.class("field-label").children(label),
      ...field.options.map((option) =>
        h.label.class("check-row").children(
          h.input
            .attr("type", "checkbox")
            .disabled(disabled)
            .prop("checked", chosen.has(option.value))
            .on("change", () =>
              InputMessage.ToggledOption({ key, field: field.name, option: option.value }),
            ),
          h.span.children(option.label),
        ),
      ),
      hint,
    );
  }

  return h.label.class("field").children(
    h.span.class("field-label").children(field.required ? `${label} *` : label),
    field.kind === "select"
      ? Dropdown(h, {
          key: `${key}-${field.name}`,
          props: {
            label: label,
            options: [{ value: "", label: "Choose" }, ...field.options],
            value: value,
            disabled,
          },
          onEmit: {
            Picked: ({ value: next }) =>
              InputMessage.ChangedField({ key, field: field.name, value: next }),
          },
        })
      : h.input
          .attr("type", field.kind === "text" ? "text" : "number")
          .disabled(disabled)
          .value(value)
          .on("input", ({ value: next }) =>
            InputMessage.ChangedField({ key, field: field.name, value: next }),
          ),
    hint,
  );
};

/** A question of the agent's own (`ask_owner`), not of an MCP server. */
const isQuestion = (tool: string) => tool === "ask_owner";

const headline = (server: string, tool: string, done: string | null) => {
  if (done === null) return `${server} needs your input to finish ${tool}`;

  if (done === "accept") return `You answered ${server}`;

  return `You declined ${server}'s request`;
};

/** A server's request for input, answered in place. */
export const McpInputCard = Html.component({
  name: "McpInputCard",
  props: Schema.Struct({
    threadId: Schema.String,
    inputId: Schema.String,
    server: Schema.String,
    tool: Schema.String,
    requests: Schema.Array(McpInputRequest),
    done: Schema.NullOr(Schema.String),
    /** The answer to a question of the agent's own. */
    said: Schema.NullOr(Schema.String),
    /** The thread that asks, when the card stands in the project chat. */
    from: Schema.optional(Schema.Struct({ title: Schema.String, href: Schema.String })),
  }),
  model: Schema.Struct({
    values: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String)),
    opened: Schema.Array(Schema.String),
    sent: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    own: Schema.String,
    /** The answer that is on its way. */
    picked: Schema.NullOr(Schema.String),
    open: Schema.Boolean,
  }),
  message: InputMessage,
})
  .make({
    init: () => ({
      values: {},
      opened: [],
      sent: false,
      error: null,
      own: "",
      picked: null,
      open: false,
    }),
    update: {
      ChangedField: ($, { key, field, value }) =>
        $.evolve({
          values: (values) => ({ ...values, [key]: { ...values[key], [field]: value } }),
        }),
      ToggledOption: ($, { key, field, option }) =>
        $.evolve({
          values: (values) => {
            const current = (values[key]?.[field] ?? "").split("\n").filter((item) => item !== "");

            const next = current.includes(option)
              ? current.filter((item) => item !== option)
              : [...current, option];

            return { ...values, [key]: { ...values[key], [field]: next.join("\n") } };
          },
        }),
      OpenedUrl: ($, { key }) => $.evolve({ opened: (opened) => [...opened, key] }),
      Submitted: ($) => {
        const answers: Record<string, McpInputAnswer> = {};

        for (const request of $.props.requests) {
          if (request.mode === "url") {
            answers[request.key] = {
              action: $.model.opened.includes(request.key) ? "accept" : "decline",
            };
            continue;
          }

          if (request.mode === "sampling") {
            answers[request.key] = { action: "accept" };
            continue;
          }

          const result = contentOf(fieldsOf(request.schema), $.model.values[request.key] ?? {});

          if ("error" in result) return $.evolve({ error: result.error ?? "Check the form." });

          answers[request.key] = { action: "accept", content: result.content };
        }

        return $.evolve({ sent: true, error: null }).run(
          AnswerMcpInput.make({
            threadId: ThreadId.make($.props.threadId),
            inputId: $.props.inputId,
            answers,
          }).pipe(
            Command.match({
              onSuccess: () => InputMessage.Answered({ ok: true, error: null }),
              onFailure: () =>
                InputMessage.Answered({ ok: false, error: "Could not send the answer." }),
            }),
          ),
        );
      },
      ChangedOwn: ($, { text }) => $.evolve({ own: text }),
      Toggled: ($) => $.evolve({ open: (open) => !open }),
      Picked: ($, { option }) =>
        $.evolve({ sent: true, error: null, picked: option }).run(
          AnswerMcpInput.make({
            threadId: ThreadId.make($.props.threadId),
            inputId: $.props.inputId,
            answers: { answer: { action: "accept", content: { answer: option } } },
          }).pipe(
            Command.match({
              onSuccess: () => InputMessage.Answered({ ok: true, error: null }),
              onFailure: () =>
                InputMessage.Answered({ ok: false, error: "Could not send the answer." }),
            }),
          ),
        ),
      Declined: ($) => {
        const answers: Record<string, McpInputAnswer> = {};

        for (const request of $.props.requests) answers[request.key] = { action: "decline" };

        return $.evolve({ sent: true, error: null }).run(
          AnswerMcpInput.make({
            threadId: ThreadId.make($.props.threadId),
            inputId: $.props.inputId,
            answers,
          }).pipe(
            Command.match({
              onSuccess: () => InputMessage.Answered({ ok: true, error: null }),
              onFailure: () =>
                InputMessage.Answered({ ok: false, error: "Could not send the answer." }),
            }),
          ),
        );
      },
      Answered: ($, { ok, error }) =>
        ok ? $.model : $.evolve({ sent: false, error, picked: null }),
    },
    view: (h, model) => {
      const props = h.props;
      const closed = props.done !== null || model.sent;
      const question = props.requests[0];

      if (isQuestion(props.tool) && question?.secret !== undefined)
        return SecretPrompt(h, {
          key: "secret",
          props: {
            threadId: props.threadId,
            inputId: props.inputId,
            message: question.message,
            secret: question.secret,
            done: props.done !== null,
            // An answer in words is the one to go on without it.
            hasKey: props.done === "accept" && props.said === null,
          },
        });

      if (isQuestion(props.tool) && question !== undefined) {
        const asked = writtenWords(h, `${props.inputId}-asked`, question.message);
        const head = h.div.class("ask-question").children(asked);

        const choices =
          question.choices ??
          (fieldsOf(question.schema)[0]?.options ?? []).map(({ label }) => ({ label, says: "" }));

        const said = props.said ?? (props.done === null ? model.picked : null);

        const { from } = props;

        const thread =
          from === undefined
            ? null
            : threadLinks(h, [{ id: props.threadId, title: from.title }], [from.href]);

        if (said !== null)
          return answeredCard(h, {
            thread,
            id: props.inputId,
            question: asked,
            ran: null,
            choices,
            said,
            open: model.open,
            toggled: InputMessage.Toggled(),
          });

        if (closed) return h.div.class("ask closed").children(thread, head);

        const pick = (index: number) =>
          InputMessage.Picked({ option: choices[index]?.label ?? "" });

        const card = h.div
          .class("ask")
          .attr("role", "group")
          .attr("aria-label", question.message)
          .attr("tabindex", "-1");

        // A card of another thread must not take the keys from the chat.
        return (from === undefined ? card.onMount(FocusQuestion()) : card)
          .on(
            "keydown",
            ({ key }) => {
              const index = pickedBy(key, choices.length);

              return index === null ? undefined : pick(index);
            },
            { preventDefault: true },
          )
          .children(
            thread,
            head,
            choiceRows(h, choices, pick, {
              hint: choices.length === 0 ? "Write your answer" : "Something else",
              text: model.own,
              changed: (text) => InputMessage.ChangedOwn({ text }),
              send: InputMessage.Picked({ option: model.own.trim() }),
              end: h.button
                .class("button button-small button-quiet")
                .attr("type", "button")
                .attr("title", "The agent goes on with its best judgment")
                .on("click", InputMessage.Declined())
                .children("Skip"),
            }),
            model.error === null
              ? null
              : h.p.class("ask-error bad").attr("role", "alert").children(model.error),
          );
      }

      return h.div.class("mcp-input", closed && "closed").children(
        h.div
          .class("mcp-input-head")
          .children(
            h.span
              .class("mono-tile")
              .attr("aria-hidden", "true")
              .children(props.server.slice(0, 2).toUpperCase()),
            h.span.children(headline(props.server, props.tool, props.done)),
          ),
        props.done !== null
          ? null
          : h.form
              .class("mcp-input-form")
              .on("submit", InputMessage.Submitted(), { preventDefault: true })
              .children(
                ...props.requests.map((request) =>
                  h.div
                    .key(request.key)
                    .class("mcp-input-request")
                    .children(
                      h.div
                        .class("mcp-input-message")
                        .children(
                          wordsToAllow(h, `${props.inputId}-${request.key}`, request.message),
                        ),
                      request.mode === "sampling"
                        ? h.p
                            .class("field-hint")
                            .children(
                              "It runs on this thread's credential and model. The answer goes back to the server only.",
                            )
                        : null,
                      request.mode === "url" && request.url !== null
                        ? h.div.class("button-row").children(
                            h.a
                              .class("button")
                              .attr("href", request.url)
                              .attr("target", "_blank")
                              .attr("rel", "noreferrer")
                              .on("click", InputMessage.OpenedUrl({ key: request.key }))
                              .children(
                                h.span
                                  .class("button-name")
                                  .children(`Open ${new URL(request.url).host}`),
                              ),
                            model.opened.includes(request.key)
                              ? h.span
                                  .class("field-hint")
                                  .children("Opened. Send when you are done there.")
                              : null,
                          )
                        : null,
                      ...fieldsOf(request.schema).map((field) =>
                        fieldView(
                          h,
                          request.key,
                          field,
                          model.values[request.key]?.[field.name] ?? defaultOf(field),
                          closed,
                        ),
                      ),
                    ),
                ),
                h.div.class("button-row end").children(
                  model.error === null
                    ? null
                    : h.span.class("save-notice bad").attr("role", "alert").children(model.error),
                  h.button
                    .class("button button-quiet")
                    .attr("type", "button")
                    .disabled(closed)
                    .on("click", InputMessage.Declined())
                    .children("Decline"),
                  h.button
                    .class("button button-primary")
                    .attr("type", "submit")
                    .disabled(closed)
                    .children(
                      model.sent
                        ? "Sending"
                        : props.requests.some((request) => request.mode === "sampling")
                          ? "Approve"
                          : "Send",
                    ),
                ),
              ),
      );
    },
  })
  .pipe(Component.provide([AnswerMcpInput.layer]));

/* ---------- MCP Apps ---------- */

const Csp = Schema.Struct({
  connectDomains: Schema.Array(Schema.String),
  resourceDomains: Schema.Array(Schema.String),
  frameDomains: Schema.Array(Schema.String),
  baseUriDomains: Schema.Array(Schema.String),
});

const RpcMessage = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optional(Schema.String),
  params: Schema.optionalKey(Schema.JsonObject),
});

const JsonRecord = Schema.fromJsonString(Schema.JsonObject);

const parseJson = (text: string) =>
  Option.getOrElse(Schema.decodeUnknownOption(JsonRecord)(text), () => ({}));

const MAX_APP_HEIGHT = 720;

/** After this many cancels, the App gets no more questions until it is opened again. */
const DENIAL_LIMIT = 3;

/** A message that the App wants to send. The person reads it first. */
const AppMessage = Schema.Struct({ id: Schema.String, text: Schema.String });

const AppEvent = UiSchema.TaggedEnum({
  Asked: { message: AppMessage },
  Answered: { send: Schema.Boolean },
});

/** What an App may ask of its host: calls to its own server, and a message to the thread. */
class AppHost extends Context.Service<
  AppHost,
  {
    readonly request: (
      threadId: string,
      appId: string,
      method: "tools/call" | "resources/read",
      params: Schema.JsonObject,
    ) => Effect.Effect<Schema.JsonObject | null>;
    /** Sends a message of the App that the person agreed to. False: it was not sent. */
    readonly say: (threadId: string, appId: string, text: string) => Effect.Effect<boolean>;
  }
>()("farstep/McpAppHost") {
  static readonly layer = Layer.effect(
    AppHost,
    Effect.gen(function* () {
      const api = yield* ApiClient;

      return {
        request: (threadId, appId, method, params) =>
          api
            .McpAppRequest({
              threadId: ThreadId.make(threadId),
              appId,
              method,
              paramsJson: JSON.stringify(params),
            })
            .pipe(
              Effect.map(({ resultJson }) => parseJson(resultJson)),
              Effect.orElseSucceed(() => null),
            ),
        say: (threadId, appId, text) =>
          api
            .SendMcpAppMessage({
              threadId: ThreadId.make(threadId),
              appId,
              text,
              requestId: crypto.randomUUID(),
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
      };
    }),
  );
}

/**
 * The host side of the MCP Apps bridge, on the frame that loads the sandbox
 * proxy. Hands the proxy the App's HTML, answers `ui/initialize`, sends the
 * tool input and result, resizes, and forwards the App's tools/call and
 * resources/read to its own server through the thread. A message that the App
 * wants to send comes out as a question for the person, and waits for `answer`.
 */
const AppBridge = Mount.makeStream(
  "McpAppBridge",
  {
    args: {
      threadId: Schema.String,
      appId: Schema.String,
      html: Schema.String,
      csp: Csp,
      toolJson: Schema.String,
      inputJson: Schema.String,
      resultJson: Schema.String,
      /** The person's answer to the last question. */
      answer: Schema.NullOr(Schema.Struct({ id: Schema.String, send: Schema.Boolean })),
    },
  },
  (frame: HTMLIFrameElement, args, changes) =>
    Stream.callback<typeof AppEvent.Type, never, AppHost>((queue) =>
      Effect.gen(function* () {
        const host = yield* AppHost;
        const sandboxOrigin = new URL(Session.sandboxUrl()).origin;

        const post = (message: Schema.JsonObject) =>
          Effect.sync(() =>
            frame.contentWindow?.postMessage({ jsonrpc: "2.0", ...message }, sandboxOrigin),
          );

        const reply = (id: number | string, result: Schema.Json) => post({ id, result });

        const replyError = (id: number | string, code: number, message: string) =>
          post({ id, error: { code, message } });

        const dark =
          document.documentElement.dataset["theme"] === "dark" ||
          (document.documentElement.dataset["theme"] === undefined &&
            window.matchMedia("(prefers-color-scheme: dark)").matches);

        let open: { readonly id: string; readonly answer: Deferred.Deferred<boolean> } | null =
          null;

        let denials = 0;

        /** Send a message of the App, if the person agrees to its text. One question at a time. */
        const say = (text: string) =>
          Effect.gen(function* () {
            if (text === "" || text.length > MCP_APP_MESSAGE_LIMIT) return false;

            if (open !== null || denials >= DENIAL_LIMIT) return false;

            const question = { id: crypto.randomUUID(), answer: Deferred.makeUnsafe<boolean>() };

            open = question;
            Queue.offerUnsafe(queue, AppEvent.Asked({ message: { id: question.id, text } }));

            const agreed = yield* Deferred.await(question.answer);

            open = null;

            if (agreed) return yield* host.say(args.threadId, args.appId, text);

            denials += 1;

            return false;
          });

        yield* changes.pipe(
          Stream.runForEach(({ answer }) =>
            answer === null || open?.id !== answer.id
              ? Effect.void
              : Deferred.succeed(open.answer, answer.send),
          ),
          Effect.forkScoped,
        );

        const handle = (message: typeof RpcMessage.Type) =>
          Effect.gen(function* () {
            if (message.method === undefined) return;

            const { id, method, params = {} } = message;

            if (method === "ui/notifications/sandbox-proxy-ready") {
              yield* post({
                method: "ui/notifications/sandbox-resource-ready",
                params: { html: args.html, csp: args.csp },
              });

              return;
            }

            if (method === "ui/notifications/initialized") {
              yield* post({
                method: "ui/notifications/tool-input",
                params: { arguments: parseJson(args.inputJson) },
              });
              yield* post({
                method: "ui/notifications/tool-result",
                params: parseJson(args.resultJson),
              });

              return;
            }

            if (method === "ui/notifications/size-changed") {
              const height = Number(params["height"]);

              if (Number.isFinite(height) && height > 0)
                yield* Effect.sync(() => {
                  frame.style.height = `${Math.min(MAX_APP_HEIGHT, Math.ceil(height))}px`;
                });

              return;
            }

            if (id === undefined) return;

            if (method === "ui/initialize") {
              yield* reply(id, {
                protocolVersion: "2026-01-26",
                hostInfo: { name: "Farstep", version: "0.1.0" },
                hostCapabilities: {
                  openLinks: {},
                  serverTools: {},
                  serverResources: {},
                  logging: {},
                },
                hostContext: {
                  toolInfo: { tool: parseJson(args.toolJson) },
                  theme: dark ? "dark" : "light",
                  displayMode: "inline",
                  availableDisplayModes: ["inline"],
                  containerDimensions: { maxHeight: MAX_APP_HEIGHT },
                  platform: "web",
                  locale: navigator.language,
                  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                },
              });

              return;
            }

            if (method === "tools/call" || method === "resources/read") {
              const result = yield* host.request(args.threadId, args.appId, method, params);

              yield* result === null
                ? replyError(id, -32603, "The request failed.")
                : reply(id, result);

              return;
            }

            if (method === "ui/open-link") {
              const url = String(params["url"] ?? "");

              if (url.startsWith("https://"))
                yield* Effect.sync(() => window.open(url, "_blank", "noopener,noreferrer"));

              yield* reply(id, {});

              return;
            }

            if (method === "ui/message") {
              const content = Array.isArray(params["content"]) ? params["content"] : [];

              const text = content
                .map(
                  (part) =>
                    Option.getOrElse(
                      Schema.decodeUnknownOption(Schema.Struct({ text: Schema.String }))(part),
                      () => ({ text: "" }),
                    ).text,
                )
                .join("\n")
                .trim();

              // The answer can take a while, and the App's other requests do not wait for it.
              yield* say(text).pipe(
                Effect.flatMap((sent) => reply(id, sent ? {} : { isError: true })),
                Effect.forkScoped,
              );

              return;
            }

            if (method === "ui/request-display-mode") {
              yield* reply(id, { mode: "inline" });

              return;
            }

            if (method === "ui/update-model-context" || method === "ping") {
              yield* reply(id, {});

              return;
            }

            yield* replyError(id, -32601, `${method} is not supported`);
          });

        yield* Stream.fromEventListener<MessageEvent>(window, "message").pipe(
          Stream.filter(
            (event) => event.source === frame.contentWindow && event.origin === sandboxOrigin,
          ),
          Stream.runForEach((event) =>
            Option.match(Schema.decodeUnknownOption(RpcMessage)(event.data), {
              onNone: () => Effect.void,
              onSome: (message) => handle(message).pipe(Effect.ignore),
            }),
          ),
        );
      }),
    ),
);

/** The App wants to send a message. It takes no focus and no keys: the App picks the moment. */
const appQuestion = (h: Html.H<typeof AppEvent.Type>, server: string, text: string) => {
  const says = `${server} wants to send this message to the agent`;

  return h.div
    .key("question")
    .class("mcp-input approval artifact-question")
    .attr("role", "alertdialog")
    .attr("aria-label", says)
    .children(
      h.div.class("mcp-input-head").children(icon(h, "chat", 15), h.span.children(says)),
      h.div
        .class("approval-input artifact-message")
        .children(wordsToAllow(h, "app-question", text)),
      h.div.class("button-row end").children(
        h.button
          .class("button button-quiet")
          .attr("type", "button")
          .on("click", AppEvent.Answered({ send: false }))
          .children("Cancel"),
        h.button
          .class("button button-primary")
          .attr("type", "button")
          .on("click", AppEvent.Answered({ send: true }))
          .children("Send"),
      ),
    );
};

/** One MCP App in a thread, rendered through the sandbox proxy. */
export const McpAppFrame = Html.component({
  name: "McpAppFrame",
  props: Schema.Struct({
    threadId: Schema.String,
    appId: Schema.String,
    server: Schema.String,
    tool: Schema.String,
  }),
  model: Schema.Struct({
    question: Schema.NullOr(AppMessage),
    answer: Schema.NullOr(Schema.Struct({ id: Schema.String, send: Schema.Boolean })),
  }),
  message: AppEvent,
  queries: {
    app: {
      query: GetMcpApp,
      args: ({ props }) => ({ threadId: ThreadId.make(props.threadId), appId: props.appId }),
    },
  },
})
  .make({
    init: () => ({ question: null, answer: null }),
    update: {
      Asked: ($, { message }) => $.evolve({ question: message }),
      Answered: ($, { send }) =>
        $.model.question === null
          ? $.model
          : $.evolve({ question: null, answer: { id: $.model.question.id, send } }),
    },
    view: (h, model) =>
      h.div.class("mcp-app").children(
        h.div.class("mcp-app-head").children(`${h.props.server} · ${h.props.tool}`),
        AsyncResult.match(lastGood(h.queries.app), {
          onInitial: () => h.div.class("mcp-app-wait").children("Loading the app"),
          onFailure: (failure) => loadFailed(h, failure, "The app did not load"),
          onSuccess: ({ value }) =>
            h.iframe
              .class("mcp-app-frame", value.prefersBorder && "bordered")
              .attr("title", `${value.server} app`)
              .attr("sandbox", "allow-scripts allow-same-origin allow-forms")
              .attr(
                "src",
                `${Session.sandboxUrl()}${MCP_SANDBOX_PATH}?host=${encodeURIComponent(location.origin)}`,
              )
              .onMount(
                AppBridge({
                  threadId: h.props.threadId,
                  appId: h.props.appId,
                  html: value.html,
                  csp: value.csp,
                  toolJson: value.toolJson,
                  inputJson: value.inputJson,
                  resultJson: value.resultJson,
                  answer: model.answer,
                }),
              ),
        }),
        model.question === null ? null : appQuestion(h, h.props.server, model.question.text),
      ),
  })
  .pipe(Component.provide([GetMcpApp.layer, AppHost.layer]));
