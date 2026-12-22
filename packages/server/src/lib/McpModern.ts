import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/**
 * A small MCP client for protocol revision 2026-07-28 (stateless), with the
 * features Effect's client leaves out: multi round-trip input (elicitation),
 * the Tasks extension, the Events extension and MCP Apps resources. It also
 * covers resources, templates, prompts and completion, and reads the log and
 * list_changed notifications a server streams before its answer.
 *
 * Every request is one POST that carries its protocol version and client
 * capabilities in `_meta`. The caller gives the HttpClient: the gateway
 * loopback for threads (no token), or a signed client for the Project DO.
 */

export const PROTOCOL = "2026-07-28";

export const TASKS = "io.modelcontextprotocol/tasks";
export const EVENTS = "io.modelcontextprotocol/events";
export const APPS = "io.modelcontextprotocol/ui";
export const APP_MIME = "text/html;profile=mcp-app";

export class McpModernError extends Schema.TaggedError<McpModernError>()("McpModernError", {
  message: Schema.String,
  /** The JSON-RPC error code, when the server sent one. */
  code: Schema.NullOr(Schema.Number),
}) {}

const fail = (message: string, code: number | null = null) => new McpModernError({ message, code });

const Json = Schema.JsonObject;

export type JsonObject = Schema.JsonObject;

const RpcResponse = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  result: Schema.optionalKey(Json),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.Number,
      message: Schema.String,
      data: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});

/** One input request from a server: elicitation, sampling/createMessage or roots/list. */
export const InputRequest = Schema.Struct({
  method: Schema.String,
  params: Schema.optionalKey(Json),
});

export type InputRequest = typeof InputRequest.Type;

export const InputRequests = Schema.Record(Schema.String, InputRequest);

export type InputRequests = typeof InputRequests.Type;

/** An elicitation answer, as ElicitResult. */
export const ElicitResult = Schema.Struct({
  action: Schema.Literals(["accept", "decline", "cancel"]),
  content: Schema.optionalKey(Json),
});

export type ElicitResult = typeof ElicitResult.Type;

export const TaskStatus = Schema.Literals([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled",
]);

export type TaskStatus = typeof TaskStatus.Type;

const TaskFields = Schema.Struct({
  taskId: Schema.String,
  status: TaskStatus,
  statusMessage: Schema.optionalKey(Schema.String),
  pollIntervalMs: Schema.optionalKey(Schema.Number),
  inputRequests: Schema.optionalKey(InputRequests),
  result: Schema.optionalKey(Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
});

export type Task = typeof TaskFields.Type;

const InputRequired = Schema.Struct({
  inputRequests: Schema.optionalKey(InputRequests),
  requestState: Schema.optionalKey(Schema.String),
});

/** What a tools/call can come back as on this revision. */
export type CallOutcome =
  | { readonly kind: "complete"; readonly result: JsonObject }
  | {
      readonly kind: "input_required";
      readonly inputRequests: InputRequests;
      readonly requestState: string | null;
    }
  | { readonly kind: "task"; readonly task: Task };

export const Tool = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Json),
  _meta: Schema.optionalKey(Json),
  /** Hints such as readOnlyHint. */
  annotations: Schema.optionalKey(Json),
});

export type Tool = typeof Tool.Type;

export const EventType = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  delivery: Schema.Array(Schema.Literals(["poll", "push", "webhook"])),
  inputSchema: Schema.optionalKey(Json),
});

export type EventType = typeof EventType.Type;

export const EventOccurrence = Schema.Struct({
  eventId: Schema.String,
  name: Schema.String,
  timestamp: Schema.String,
  data: Json,
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export type EventOccurrence = typeof EventOccurrence.Type;

const PollResult = Schema.Struct({
  events: Schema.Array(EventOccurrence),
  cursor: Schema.NullOr(Schema.String),
  truncated: Schema.optionalKey(Schema.Boolean),
  hasMore: Schema.optionalKey(Schema.Boolean),
  nextPollMs: Schema.optionalKey(Schema.Number),
});

const SubscribeResult = Schema.Struct({
  id: Schema.String,
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const DiscoverResult = Schema.Struct({
  supportedVersions: Schema.Array(Schema.String),
  capabilities: Schema.optionalKey(
    Schema.Struct({ extensions: Schema.optionalKey(Schema.JsonObject) }),
  ),
});

const clientMeta = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL,
  "io.modelcontextprotocol/clientInfo": { name: "Farstep", version: "0.1.0" },
  "io.modelcontextprotocol/clientCapabilities": {
    elicitation: { form: {}, url: {} },
    sampling: {},
    roots: {},
    extensions: { [TASKS]: {}, [EVENTS]: {}, [APPS]: { mimeTypes: [APP_MIME] } },
  },
};

/** A header value, in the base64 sentinel form when it is not plain visible ASCII. */
const headerValue = (value: string) =>
  /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/.test(value)
    ? value
    : `=?base64?${Base64.encode(new TextEncoder().encode(value))}?=`;

/** The one JSON-RPC response in a JSON or SSE body. */
const eventData = (body: string) =>
  body
    .split(/\r?\n\r?\n/)
    .map((event) =>
      event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter((data) => data !== "");

const responseOf = (body: string, contentType: string) => {
  const candidates = contentType.includes("text/event-stream") ? eventData(body) : [body];

  for (const candidate of candidates) {
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(RpcResponse))(candidate);

    if (
      Option.isSome(decoded) &&
      (decoded.value.result !== undefined || decoded.value.error !== undefined)
    )
      return Option.some(decoded.value);
  }

  return Option.none<typeof RpcResponse.Type>();
};

/** A notification a server sent in an SSE answer: a log line or a list_changed. */
export type Notice =
  | { readonly kind: "log"; readonly level: LogLevel; readonly text: string }
  | { readonly kind: "changed"; readonly list: "tools" | "prompts" | "resources" };

export const LogLevel = Schema.Literals([
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
]);

export type LogLevel = typeof LogLevel.Type;

const LogParams = Schema.Struct({
  level: LogLevel,
  logger: Schema.optionalKey(Schema.String),
  data: Schema.Unknown,
});

const RpcNotification = Schema.Struct({
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
});

/** The notifications in an SSE body that this client acts on. */
export const noticesOf = (body: string, contentType: string): ReadonlyArray<Notice> => {
  if (!contentType.includes("text/event-stream")) return [];

  const notices: Array<Notice> = [];

  for (const data of eventData(body)) {
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(RpcNotification))(data);

    if (Option.isNone(decoded)) continue;

    const { method, params } = decoded.value;

    if (method === "notifications/message") {
      const log = Schema.decodeUnknownOption(LogParams)(params);

      if (Option.isNone(log)) continue;

      const text = Predicate.isString(log.value.data)
        ? log.value.data
        : JSON.stringify(log.value.data);

      notices.push({
        kind: "log",
        level: log.value.level,
        text: `${log.value.logger === undefined ? "" : `${log.value.logger}: `}${text}`.slice(
          0,
          2000,
        ),
      });
    }

    const changed = /^notifications\/(tools|prompts|resources)\/list_changed$/.exec(method)?.[1];

    if (changed === "tools" || changed === "prompts" || changed === "resources")
      notices.push({ kind: "changed", list: changed });
  }

  return notices;
};

export interface Server {
  readonly client: HttpClient.HttpClient;
  readonly url: string;
  /** Called with each log line or list_changed the server streams. */
  readonly onNotice?: (notice: Notice) => Effect.Effect<void>;
}

let nextId = 1;

/** Send one request. `name` goes in Mcp-Name; `params` gets the client `_meta`. */
export const request = (
  server: Server,
  method: string,
  params: JsonObject,
  extraHeaders: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const id = nextId++;

    const name = Predicate.isString(params["name"])
      ? params["name"]
      : Predicate.isString(params["uri"])
        ? params["uri"]
        : null;

    let http = HttpClientRequest.post(server.url).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        "mcp-method": method,
        ...extraHeaders,
      }),
      HttpClientRequest.bodyJsonUnsafe({
        jsonrpc: "2.0",
        id,
        method,
        params: { ...params, _meta: clientMeta },
      }),
    );

    if (name !== null) http = HttpClientRequest.setHeader(http, "mcp-name", headerValue(name));

    const response = yield* server.client
      .execute(http)
      .pipe(Effect.mapError((cause) => fail(`request failed: ${String(cause)}`)));

    const body = yield* response.text.pipe(
      Effect.mapError(() => fail("could not read the answer")),
    );

    const contentType = response.headers["content-type"] ?? "";

    if (server.onNotice !== undefined)
      yield* Effect.forEach(noticesOf(body, contentType), server.onNotice, { discard: true });

    const rpc = responseOf(body, contentType);

    if (Option.isNone(rpc)) return yield* fail(`HTTP ${response.status}: ${body.slice(0, 200)}`);

    if (rpc.value.error !== undefined)
      return yield* fail(rpc.value.error.message, rpc.value.error.code);

    return rpc.value.result ?? {};
  }).pipe(Effect.scoped);

const decode = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: Schema.Json | undefined,
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => fail(`unexpected answer: ${String(cause).slice(0, 200)}`)),
  );

/** Whether the server speaks 2026-07-28, and the extensions it offers. null: an older server. */
export const discover = (server: Server) =>
  request(server, "server/discover", {}).pipe(
    Effect.flatMap((result) => decode(DiscoverResult, result)),
    Effect.map((result) =>
      result.supportedVersions.includes(PROTOCOL)
        ? { extensions: Object.keys(result.capabilities?.extensions ?? {}) }
        : null,
    ),
    Effect.orElseSucceed(() => null),
  );

/** Every page of one list method, up to 20 pages. */
const listAll = <S extends Schema.Codec<unknown, unknown>>(
  server: Server,
  method: string,
  key: string,
  item: S,
) =>
  Effect.gen(function* () {
    const items: Array<S["Type"]> = [];
    let cursor: string | undefined;

    for (let page = 0; page < 20; page++) {
      const result = yield* request(server, method, cursor === undefined ? {} : { cursor });

      const decoded = yield* decode(
        Schema.Struct({ nextCursor: Schema.optionalKey(Schema.String) }),
        result,
      );

      const list = yield* decode(Schema.Array(item), result[key] ?? []);

      items.push(...list);
      cursor = decoded.nextCursor;

      if (cursor === undefined) break;
    }

    return items;
  });

export const listTools = (server: Server) => listAll(server, "tools/list", "tools", Tool);

export const Resource = Schema.Struct({
  uri: Schema.String,
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
});

export type Resource = typeof Resource.Type;

export const ResourceTemplate = Schema.Struct({
  uriTemplate: Schema.String,
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
});

export type ResourceTemplate = typeof ResourceTemplate.Type;

export const Prompt = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  arguments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optionalKey(Schema.String),
        required: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
});

export type Prompt = typeof Prompt.Type;

export const listResources = (server: Server) =>
  listAll(server, "resources/list", "resources", Resource);

export const listResourceTemplates = (server: Server) =>
  listAll(server, "resources/templates/list", "resourceTemplates", ResourceTemplate);

export const listPrompts = (server: Server) => listAll(server, "prompts/list", "prompts", Prompt);

const PromptResult = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.String,
      content: Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
        resource: Schema.optionalKey(
          Schema.Struct({ uri: Schema.String, text: Schema.optionalKey(Schema.String) }),
        ),
      }),
    }),
  ),
});

/** A prompts/get result as one block of text for the composer. */
export const textOfPrompt = (result: typeof PromptResult.Type) =>
  result.messages
    .map((message) => {
      const { content } = message;

      if (content.type === "text") return content.text ?? "";

      if (content.type === "resource" && content.resource !== undefined)
        return content.resource.text ?? `@${content.resource.uri}`;

      return `[${content.type}]`;
    })
    .filter((text) => text !== "")
    .join("\n\n");

/** A prompts/get result, from either client. */
export const decodePromptResult = (result: JsonObject) => decode(PromptResult, result);

export const getPrompt = (server: Server, name: string, args: Readonly<Record<string, string>>) =>
  request(server, "prompts/get", { name, arguments: { ...args } }).pipe(
    Effect.flatMap(decodePromptResult),
  );

/** What completion/complete completes: a prompt argument or a template variable. */
export type CompletionRef =
  | { readonly type: "ref/prompt"; readonly name: string }
  | { readonly type: "ref/resource"; readonly uri: string };

export const complete = (
  server: Server,
  ref: CompletionRef,
  argument: { readonly name: string; readonly value: string },
  context: Readonly<Record<string, string>>,
) =>
  request(server, "completion/complete", {
    ref: { ...ref },
    argument: { ...argument },
    context: { arguments: { ...context } },
  }).pipe(
    Effect.flatMap((result) =>
      decode(
        Schema.Struct({ completion: Schema.Struct({ values: Schema.Array(Schema.String) }) }),
        result,
      ),
    ),
    Effect.map((result) => result.completion.values.slice(0, 100)),
  );

/** Mcp-Param headers for arguments whose schema names an `x-mcp-header`. */
const paramHeaders = (tool: Tool, args: JsonObject) => {
  const headers: Record<string, string> = {};

  const properties = Schema.decodeUnknownOption(Schema.Struct({ properties: Json }))(
    tool.inputSchema,
  );

  if (Option.isNone(properties)) return headers;

  for (const [key, spec] of Object.entries(properties.value.properties)) {
    const header = Schema.decodeUnknownOption(Schema.Struct({ "x-mcp-header": Schema.String }))(
      spec,
    );

    const value = args[key];

    if (Option.isNone(header) || value === undefined || value === null) continue;

    headers[`mcp-param-${header.value["x-mcp-header"]}`] = headerValue(
      Predicate.isString(value) ? value : JSON.stringify(value),
    );
  }

  return headers;
};

type CallParams = {
  name: string;
  arguments: JsonObject;
  inputResponses?: JsonObject;
  requestState?: string;
};

/** tools/call params; a retry adds the answers and the server's state. */
const callParams = (
  tool: Tool,
  args: JsonObject,
  retry: { readonly inputResponses: JsonObject; readonly requestState: string | null } | undefined,
) => {
  const params: CallParams = { name: tool.name, arguments: args };

  if (retry !== undefined) params["inputResponses"] = retry.inputResponses;

  if (retry !== undefined && retry.requestState !== null)
    params["requestState"] = retry.requestState;

  return params;
};

const outcomeOf = (result: JsonObject) =>
  Effect.gen(function* () {
    if (result["resultType"] === "input_required") {
      const input = yield* decode(InputRequired, result);

      const outcome: CallOutcome = {
        kind: "input_required",
        inputRequests: input.inputRequests ?? {},
        requestState: input.requestState ?? null,
      };

      return outcome;
    }

    if (result["resultType"] === "task") {
      const outcome: CallOutcome = { kind: "task", task: yield* decode(TaskFields, result) };

      return outcome;
    }

    const outcome: CallOutcome = { kind: "complete", result };

    return outcome;
  });

/** tools/call. A retry after input passes the answers and the server's unchanged state. */
export const callTool = (
  server: Server,
  tool: Tool,
  args: JsonObject,
  retry?: { readonly inputResponses: JsonObject; readonly requestState: string | null },
) =>
  request(server, "tools/call", callParams(tool, args, retry), paramHeaders(tool, args)).pipe(
    Effect.flatMap(outcomeOf),
  );

export const getTask = (server: Server, taskId: string) =>
  request(server, "tasks/get", { taskId }).pipe(
    Effect.flatMap((result) => decode(TaskFields, result)),
  );

export const updateTask = (server: Server, taskId: string, inputResponses: JsonObject) =>
  request(server, "tasks/update", { taskId, inputResponses }).pipe(Effect.asVoid);

export const cancelTask = (server: Server, taskId: string) =>
  request(server, "tasks/cancel", { taskId }).pipe(Effect.asVoid);

const ReadResult = Schema.Struct({
  contents: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      mimeType: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      blob: Schema.optionalKey(Schema.String),
      _meta: Schema.optionalKey(Json),
    }),
  ),
});

/** A resources/read result, from either client. */
export const decodeReadResult = (result: JsonObject) => decode(ReadResult, result);

/** Read a resource; for an MCP App, the HTML and its `_meta.ui`. */
export const readResource = (server: Server, uri: string) =>
  request(server, "resources/read", { uri }).pipe(Effect.flatMap(decodeReadResult));

export const listEvents = (server: Server) =>
  request(server, "events/list", {}).pipe(
    Effect.flatMap((result) => decode(Schema.Struct({ events: Schema.Array(EventType) }), result)),
    Effect.map((result) => result.events),
  );

export const pollEvents = (server: Server, name: string, args: JsonObject, cursor: string | null) =>
  request(server, "events/poll", { name, arguments: args, cursor, maxEvents: 50 }).pipe(
    Effect.flatMap((result) => decode(PollResult, result)),
  );

export const subscribeWebhook = (
  server: Server,
  name: string,
  args: JsonObject,
  cursor: string | null,
  url: string,
  secret: string,
) =>
  request(server, "events/subscribe", {
    name,
    arguments: args,
    cursor,
    delivery: { mode: "webhook", url, secret },
  }).pipe(Effect.flatMap((result) => decode(SubscribeResult, result)));

export const unsubscribeWebhook = (server: Server, name: string, args: JsonObject, url: string) =>
  request(server, "events/unsubscribe", { name, arguments: args, delivery: { url } }).pipe(
    Effect.asVoid,
  );

/** A tool's App resource, in the nested form or the deprecated flat one. */
export const appResourceOf = (meta: JsonObject | undefined) => {
  const nested = Schema.decodeUnknownOption(
    Schema.Struct({ ui: Schema.Struct({ resourceUri: Schema.String }) }),
  )(meta);

  if (Option.isSome(nested)) return nested.value.ui.resourceUri;

  const flat = meta?.["ui/resourceUri"];

  return Predicate.isString(flat) ? flat : null;
};

/** Plain text of a CallToolResult for the model. */
export const textOfResult = (result: JsonObject) => {
  const content = Schema.decodeUnknownOption(
    Schema.Struct({
      content: Schema.Array(
        Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
      ),
      isError: Schema.optionalKey(Schema.Boolean),
    }),
  )(result);

  if (Option.isNone(content))
    return { isError: false, text: JSON.stringify(result).slice(0, 60_000) };

  const text = content.value.content
    .map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`))
    .join("\n");

  const structured = result["structuredContent"];

  return {
    isError: content.value.isError ?? false,
    text: text === "" && structured !== undefined ? JSON.stringify(structured) : text,
  };
};

/** A sampling/createMessage request, text parts only. */
export const SamplingRequest = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      content: Schema.Union([
        Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
        Schema.Array(
          Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
        ),
      ]),
    }),
  ),
  systemPrompt: Schema.optionalKey(Schema.String),
  maxTokens: Schema.optionalKey(Schema.Number),
});

export type SamplingRequest = typeof SamplingRequest.Type;

/** One sampling message as plain text. */
export const textOfSamplingContent = (
  content: SamplingRequest["messages"][number]["content"],
): string =>
  (Array.isArray(content) ? content : [content])
    .map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`))
    .join("\n");
