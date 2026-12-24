import { AsyncLocalStorage } from "node:async_hooks";
import {
  type JsonRpcMessage,
  McpClient,
  McpError,
  type McpFetch,
  McpHttpError,
  STATELESS_PROTOCOL_VERSION,
  StreamableHttpTransport,
} from "@earendil-works/pi-mcp";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { Skill } from "./McpSkills.ts";

/**
 * The MCP client: `@earendil-works/pi-mcp` speaks the protocol (the stateless revision
 * 2026-07-28 and the older ones with a handshake and a session). This file adds what it
 * leaves to its host: which revision to try first, a call that waits for the owner without
 * staying open, and the Tasks, Events, Skills and Apps extensions.
 */

export const TASKS = "io.modelcontextprotocol/tasks";
export const EVENTS = "io.modelcontextprotocol/events";
export const SKILLS = "io.modelcontextprotocol/skills";
export const APPS = "io.modelcontextprotocol/ui";
export const APP_MIME = "text/html;profile=mcp-app";

export class McpClientError extends Schema.TaggedError<McpClientError>()("McpClientError", {
  message: Schema.String,
  /** The JSON-RPC error code, when the server sent one. */
  code: Schema.NullOr(Schema.Number),
  /** The error's `data`, when the server sent JSON there. */
  data: Schema.NullOr(Schema.Json),
  /** The server ended the session of this connection: open a new one. */
  gone: Schema.Boolean,
}) {}

const fail = (message: string) =>
  new McpClientError({ message, code: null, data: null, gone: false });

const Json = Schema.JsonObject;

export type JsonObject = Schema.JsonObject;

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
  /** Hints such as readOnlyHint. */
  annotations: Schema.optionalKey(Json),
  _meta: Schema.optionalKey(Json),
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
  // An absent cursor is the same as null, everywhere in this extension.
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  truncated: Schema.optionalKey(Schema.Boolean),
  hasMore: Schema.optionalKey(Schema.Boolean),
  nextPollMs: Schema.optionalKey(Schema.Number),
});

const SubscribeResult = Schema.Struct({
  id: Schema.String,
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
  truncated: Schema.optionalKey(Schema.Boolean),
  /** How the deliveries went since the last refresh. */
  deliveryStatus: Schema.optionalKey(
    Schema.Struct({
      active: Schema.Boolean,
      lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

/** A server that keeps closing the stream of an answer gets this many new requests for the rest. */
const RESUMES = 20;

const CONNECT_MS = 60_000;

/** A header value, in the base64 sentinel form when it is not plain visible ASCII. */
const headerValue = (value: string) =>
  /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/.test(value)
    ? value
    : `=?base64?${Base64.encode(new TextEncoder().encode(value))}?=`;

/** A notification from a server: a log line or a list_changed. */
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

const logOf = ({ data, level, logger }: typeof LogParams.Type): Notice => {
  const text = Predicate.isString(data) ? data : JSON.stringify(data);

  return {
    kind: "log",
    level,
    text: `${logger === undefined ? "" : `${logger}: `}${text}`.slice(0, 2000),
  };
};

/** What a server asked the client while a call was open, and the answer to send. */
export type ServerRequestHandler = (
  method: string,
  params: JsonObject,
) => Promise<
  | { readonly result: JsonObject }
  | { readonly error: { readonly code: number; readonly message: string } }
>;

export interface Server {
  readonly url: string;
  readonly fetch: McpFetch;
  readonly headers?: Record<string, string>;
  /** Called with each log line or list_changed the server streams. */
  readonly onNotice?: (notice: Notice) => void;
}

/** What one request adds to the connection that it shares with others. */
interface Call {
  readonly headers: Record<string, string>;
  readonly onRequest: ServerRequestHandler | null;
  resumes: number;
}

/**
 * The request that runs now. pi-mcp answers a server's questions per connection, but a form
 * belongs to the call that caused it, and the stream of that call is read in its context.
 */
const calls = new AsyncLocalStorage<Call>();

/** Where `Transport` puts the kind of a result that is not complete. */
const KIND = "farstep/resultType";

/**
 * What pi-mcp gets to see of a message. It answers a result that asks for more at once and
 * holds the call open for it. The owner may take days, so such a result goes to the caller as
 * it is.
 */
const seen = (message: JsonRpcMessage): JsonRpcMessage => {
  if (!("result" in message) || !Predicate.isObject(message.result)) return message;

  // Some older servers leave these out of their handshake, and pi-mcp refuses it then.
  if ("protocolVersion" in message.result)
    return {
      ...message,
      result: { capabilities: {}, serverInfo: { name: "", version: "" }, ...message.result },
    };

  const { resultType, ...rest } = message.result;

  return resultType === undefined || resultType === "complete"
    ? message
    : { ...message, result: { ...rest, [KIND]: resultType } };
};

class Transport extends StreamableHttpTransport {
  override send(...[message, options]: Parameters<StreamableHttpTransport["send"]>) {
    const headers = { ...options?.headers, ...calls.getStore()?.headers };

    return super.send(message, { ...options, headers });
  }

  override onMessage(listener: (message: JsonRpcMessage) => void) {
    return super.onMessage((message) => listener(seen(message)));
  }
}

/** An open connection. An older server keeps a session for it. */
export interface Connection {
  readonly client: McpClient;
  readonly transport: Transport;
  /** The server speaks 2026-07-28. */
  readonly modern: boolean;
}

const apps = { [APPS]: { mimeTypes: [APP_MIME] } };

const start = async (server: Server, modern: boolean, signal: AbortSignal) => {
  const transport = new Transport({
    url: server.url,
    openGetStream: false,
    headers: server.headers ?? {},
    fetch: (url, init) => {
      const call = calls.getStore();

      if (init?.method === "GET" && call !== undefined && ++call.resumes > RESUMES)
        throw new Error("the server kept closing the answer");

      return server.fetch(url, init);
    },
  });

  const client = new McpClient({
    name: "Farstep",
    version: "0.1.0",
    protocol: modern ? STATELESS_PROTOCOL_VERSION : "auto",
    logLevel: "warning",
    capabilities: {
      elicitation: { form: {}, url: {} },
      sampling: {},
      roots: {},
      extensions: modern ? { ...apps, [TASKS]: {}, [EVENTS]: {}, [SKILLS]: {} } : apps,
    },
    connectTimeoutMs: CONNECT_MS,
    // A tool may take hours, and so may the owner's answer to it. Callers set their own limits.
    requestTimeoutMs: Number.POSITIVE_INFINITY,
  });

  for (const method of ["elicitation/create", "sampling/createMessage", "roots/list"])
    client.setRequestHandler(method, async (params) => {
      const reply = await calls.getStore()?.onRequest?.(
        method,
        Option.getOrElse(Schema.decodeUnknownOption(Json)(params), () => ({})),
      );

      if (reply === undefined) throw new McpError(-32601, `Method not found: ${method}`);

      if ("error" in reply) throw new McpError(reply.error.code, reply.error.message);

      return reply.result;
    });

  client.onNotification("notifications/message", (params) => {
    const log = Schema.decodeUnknownOption(LogParams)(params);

    if (Option.isSome(log)) server.onNotice?.(logOf(log.value));
  });

  for (const list of ["tools", "prompts", "resources"] as const)
    client.onNotification(`notifications/${list}/list_changed`, () =>
      server.onNotice?.({ kind: "changed", list }),
    );

  signal.addEventListener("abort", () => void client.close());
  await client.connect(transport);

  return { client, transport, modern: client.protocolVersion === STATELESS_PROTOCOL_VERSION };
};

const errorOf = (cause: unknown, transport?: Transport) => {
  const message = cause instanceof Error ? cause.message : String(cause);

  return new McpClientError({
    message,
    code: cause instanceof McpError ? cause.code : null,
    data:
      cause instanceof McpError
        ? Option.getOrNull(Schema.decodeUnknownOption(Schema.Json)(cause.data))
        : null,
    // 404 by the spec; some servers answer 400.
    gone:
      transport?.sessionId !== undefined &&
      cause instanceof McpHttpError &&
      (cause.status === 404 || (cause.status === 400 && /session/i.test(cause.body))),
  });
};

/**
 * Connect. pi-mcp begins with the older handshake, but a server that speaks both revisions
 * gives tasks, events and input that can wait on the new one only: so that one goes first.
 */
export const open = (server: Server): Effect.Effect<Connection, McpClientError> => {
  const attempt = (modern: boolean) =>
    Effect.tryPromise({
      try: (signal) => start(server, modern, signal),
      catch: (cause) => errorOf(cause),
    });

  return attempt(true).pipe(Effect.catch(() => attempt(false)));
};

/** Run `use` with a connection of its own. */
export const using = <A, E, R>(
  server: Server,
  use: (connection: Connection) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(open(server), use, ({ client }) => Effect.promise(() => client.close()));

/** Whether the server offers an extension of the protocol. */
export const offers = ({ client, modern }: Connection, extension: string) =>
  modern && client.serverCapabilities?.extensions?.[extension] !== undefined;

const send = (
  { client, transport }: Connection,
  method: string,
  params: JsonObject,
  { headers = {}, onRequest = null }: Partial<Call> = {},
) =>
  Effect.tryPromise({
    try: (signal) =>
      calls.run({ headers, onRequest, resumes: 0 }, () =>
        client.request<Schema.Json>(method, { ...params }, { signal }),
      ),
    catch: (cause) => errorOf(cause, transport),
  }).pipe(Effect.flatMap((result) => decode(Json, result)));

/** Send one request that cannot carry a form to the owner: only a tool call can. */
const request = (...args: Parameters<typeof send>) =>
  send(...args).pipe(
    Effect.filterOrFail(
      (result) => result[KIND] !== "input_required",
      () => fail("the server asks for input here, which works for tool calls only"),
    ),
  );

const decode = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: Schema.Json | undefined,
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => fail(`unexpected answer: ${String(cause).slice(0, 200)}`)),
  );

/** Called with how long the server says that a list stays fresh. */
export type OnTtl = (ttlMs: number) => void;

/** Every page of one list method, up to 20 pages. */
const listAll = <S extends Schema.Codec<unknown, unknown>>(
  connection: Connection,
  method: string,
  key: string,
  item: S,
  onTtl?: OnTtl,
) =>
  Effect.gen(function* () {
    const items: Array<S["Type"]> = [];
    let cursor: Schema.Json | undefined;

    for (let page = 0; page < 20; page++) {
      const result = yield* request(connection, method, cursor === undefined ? {} : { cursor });

      if (Predicate.isNumber(result["ttlMs"])) onTtl?.(Math.max(0, result["ttlMs"]));

      items.push(...(yield* decode(Schema.Array(item), result[key] ?? [])));
      cursor = result["nextCursor"];

      if (!Predicate.isString(cursor) || cursor === "") break;
    }

    return items;
  });

/** The server's tools, without those whose `x-mcp-header` marks break the rules. */
export const listTools = (connection: Connection) =>
  listAll(connection, "tools/list", "tools", Tool).pipe(
    Effect.map((tools) =>
      connection.modern ? tools.filter((tool) => headerParams(tool.inputSchema) !== null) : tools,
    ),
  );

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

/** A list that an older server may lack: it says so when it connects. */
const optional =
  <S extends Schema.Codec<unknown, unknown>>(
    capability: "prompts" | "resources",
    method: string,
    key: string,
    item: S,
  ) =>
  (connection: Connection, onTtl?: OnTtl) =>
    connection.modern || connection.client.serverCapabilities?.[capability] !== undefined
      ? listAll(connection, method, key, item, onTtl)
      : Effect.succeed([]);

export const listResources = optional("resources", "resources/list", "resources", Resource);

export const listResourceTemplates = optional(
  "resources",
  "resources/templates/list",
  "resourceTemplates",
  ResourceTemplate,
);

export const listPrompts = optional("prompts", "prompts/list", "prompts", Prompt);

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

export const getPrompt = (
  connection: Connection,
  name: string,
  args: Readonly<Record<string, string>>,
) =>
  request(connection, "prompts/get", { name, arguments: { ...args } }).pipe(
    Effect.flatMap((result) => decode(PromptResult, result)),
  );

/** What completion/complete completes: a prompt argument or a template variable. */
export type CompletionRef =
  | { readonly type: "ref/prompt"; readonly name: string }
  | { readonly type: "ref/resource"; readonly uri: string };

export const complete = (
  connection: Connection,
  ref: CompletionRef,
  argument: { readonly name: string; readonly value: string },
  context: Readonly<Record<string, string>>,
) =>
  request(connection, "completion/complete", {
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

const HeaderSpec = Schema.Struct({
  "x-mcp-header": Schema.optionalKey(Schema.Json),
  type: Schema.optionalKey(Schema.Json),
  properties: Schema.optionalKey(Json),
});

/**
 * The `x-mcp-header` parameters of a tool: each one's path of property names and its
 * header. Null when the schema breaks a rule for them: such a tool must not be used.
 */
export const headerParams = (inputSchema: JsonObject | undefined) => {
  const found: Array<{ readonly path: ReadonlyArray<string>; readonly header: string }> = [];
  let marks = 0;

  const walk = (schema: Schema.Json | undefined, path: ReadonlyArray<string>): boolean => {
    const spec = Schema.decodeUnknownOption(HeaderSpec)(schema);

    if (Option.isNone(spec)) return true;

    const header = spec.value["x-mcp-header"];

    if (header !== undefined) {
      if (
        path.length === 0 ||
        !Predicate.isString(header) ||
        !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header) ||
        !["string", "integer", "boolean"].includes(String(spec.value.type)) ||
        found.some((item) => item.header.toLowerCase() === header.toLowerCase())
      )
        return false;

      found.push({ path, header });
    }

    return Object.entries(spec.value.properties ?? {}).every(([key, child]) =>
      walk(child, [...path, key]),
    );
  };

  // A mark anywhere but on a property reached through `properties` alone is not valid.
  const count = (value: Schema.Json | undefined, named: boolean): void => {
    if (Array.isArray(value)) {
      for (const item of value) count(item, false);

      return;
    }

    const object = Schema.decodeUnknownOption(Json)(value);

    if (Option.isNone(object)) return;

    for (const [key, child] of Object.entries(object.value)) {
      // Under `properties` the keys are parameter names, not schema keywords.
      if (key === "x-mcp-header" && !named) marks++;
      else if (key !== "default" && key !== "const" && key !== "enum" && key !== "examples")
        count(child, key === "properties" && !named);
    }
  };

  count(inputSchema, false);

  return walk(inputSchema, []) && marks === found.length ? found : null;
};

/** Mcp-Param headers for the arguments that the schema of a tool or an event marks. */
const paramHeaders = (inputSchema: JsonObject | undefined, args: JsonObject) => {
  const headers: Record<string, string> = {};

  for (const { path, header } of headerParams(inputSchema) ?? []) {
    let value: Schema.Json | undefined = args;

    for (const key of path) {
      const object: Option.Option<JsonObject> = Schema.decodeUnknownOption(Json)(value);

      value = Option.isSome(object) ? object.value[key] : undefined;
    }

    if (value === undefined || value === null) continue;

    headers[`mcp-param-${header}`] = headerValue(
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
    if (result[KIND] === "input_required") {
      const input = yield* decode(InputRequired, result);

      const outcome: CallOutcome = {
        kind: "input_required",
        inputRequests: input.inputRequests ?? {},
        requestState: input.requestState ?? null,
      };

      return outcome;
    }

    if (result[KIND] === "task") {
      const outcome: CallOutcome = { kind: "task", task: yield* decode(TaskFields, result) };

      return outcome;
    }

    const outcome: CallOutcome = { kind: "complete", result };

    return outcome;
  });

/** tools/call. A retry after input passes the answers and the server's unchanged state. */
export const callTool = (
  connection: Connection,
  tool: Tool,
  args: JsonObject,
  {
    onRequest = null,
    retry,
  }: {
    readonly onRequest?: ServerRequestHandler | null;
    readonly retry?: { readonly inputResponses: JsonObject; readonly requestState: string | null };
  } = {},
) =>
  send(connection, "tools/call", callParams(tool, args, retry), {
    headers: paramHeaders(tool.inputSchema, args),
    onRequest,
  }).pipe(Effect.flatMap(outcomeOf));

export const getTask = (connection: Connection, taskId: string) =>
  request(connection, "tasks/get", { taskId }).pipe(
    Effect.flatMap((result) => decode(TaskFields, result)),
  );

export const updateTask = (connection: Connection, taskId: string, inputResponses: JsonObject) =>
  request(connection, "tasks/update", { taskId, inputResponses }).pipe(Effect.asVoid);

/** The skills that a server lists. Entries that break the format are left out. */
export const listSkills = (connection: Connection) =>
  listAll(connection, "skills/list", "skills", Json).pipe(
    Effect.map((items) =>
      items.flatMap((item) => Option.toArray(Schema.decodeUnknownOption(Skill)(item))),
    ),
  );

/** One skill as the server has it now, also one that it does not list. */
export const getSkill = (connection: Connection, uri: string) =>
  request(connection, "skills/get", { uri }, { headers: { "mcp-name": headerValue(uri) } }).pipe(
    Effect.flatMap((result) => decode(Skill, result["skill"])),
  );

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

/** Read a resource; for an MCP App, the HTML and its `_meta.ui`. */
export const readResource = (connection: Connection, uri: string) =>
  request(connection, "resources/read", { uri }).pipe(
    Effect.flatMap((result) => decode(ReadResult, result)),
  );

/** The server's event types, without those whose `x-mcp-header` marks break the rules. */
export const listEvents = (connection: Connection) =>
  listAll(connection, "events/list", "events", EventType).pipe(
    Effect.map((events) => events.filter((event) => headerParams(event.inputSchema) !== null)),
  );

/** An event with the arguments of one subscription; the schema says which go in headers. */
export interface EventCall {
  readonly name: string;
  readonly args: JsonObject;
  readonly inputSchema: JsonObject | undefined;
}

const eventRequest = (
  connection: Connection,
  method: string,
  event: EventCall,
  params: JsonObject,
) =>
  request(
    connection,
    method,
    { name: event.name, arguments: event.args, ...params },
    {
      headers: {
        "mcp-name": headerValue(event.name),
        ...paramHeaders(event.inputSchema, event.args),
      },
    },
  );

/** `maxAgeMs`: skip events that are older, when the cursor is from long ago. */
export const pollEvents = (
  connection: Connection,
  event: EventCall,
  cursor: string | null,
  maxAgeMs: number,
) =>
  eventRequest(connection, "events/poll", event, { cursor, maxAgeMs, maxEvents: 50 }).pipe(
    Effect.flatMap((result) => decode(PollResult, result)),
  );

export const subscribeWebhook = (
  connection: Connection,
  event: EventCall,
  cursor: string | null,
  maxAgeMs: number,
  { url, secret }: { readonly url: string; readonly secret: string },
) =>
  eventRequest(connection, "events/subscribe", event, {
    cursor,
    maxAgeMs,
    delivery: { mode: "webhook", url, secret },
  }).pipe(Effect.flatMap((result) => decode(SubscribeResult, result)));

export const unsubscribeWebhook = (connection: Connection, event: EventCall, url: string) =>
  eventRequest(connection, "events/unsubscribe", event, { delivery: { url } }).pipe(Effect.asVoid);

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

/** URLElicitationRequiredError: the call needs the owner to visit a URL first. */
const URL_ELICITATION_REQUIRED = -32042;

const UrlElicitations = Schema.Struct({
  elicitations: Schema.Array(
    Schema.Struct({ mode: Schema.Literal("url"), message: Schema.String, url: Schema.String }),
  ),
});

/** The URLs a call needs the owner to visit, from a URLElicitationRequiredError. */
export const urlElicitationsOf = (error: McpClientError) =>
  error.code === URL_ELICITATION_REQUIRED
    ? Option.match(Schema.decodeUnknownOption(UrlElicitations)(error.data), {
        onNone: () => [],
        onSome: (data) => data.elicitations,
      })
    : [];
