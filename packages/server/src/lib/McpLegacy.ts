import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Modern from "./McpModern.ts";

/**
 * An MCP client for the protocol revisions before 2026-07-28 (2024-11-05 to
 * 2025-11-25): the `initialize` handshake, a session id, and requests that the
 * server sends to the client while a call is open (elicitation, sampling,
 * roots). `McpModern.ts` covers the stateless revision.
 *
 * A request is one POST. Its answer is JSON, or an event stream that carries
 * notifications and server requests before the answer. A server request is
 * answered with a POST of its own while the stream stays open.
 */

/** The revisions this client speaks, newest first. */
export const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** URLElicitationRequiredError: the call needs the owner to visit a URL first. */
export const URL_ELICITATION_REQUIRED = -32042;

const Json = Schema.JsonObject;

type JsonObject = Schema.JsonObject;

const fail = (
  message: string,
  code: number | null = null,
  data: Schema.Json | null = null,
  status: number | null = null,
) => new LegacyError({ message, code, data, status });

export class LegacyError extends Schema.TaggedError<LegacyError>()("LegacyError", {
  message: Schema.String,
  code: Schema.NullOr(Schema.Number),
  /** The error's `data`, when the server sent JSON there. */
  data: Schema.NullOr(Schema.Json),
  /** The HTTP status of an answer that was not a JSON-RPC one. */
  status: Schema.NullOr(Schema.Number),
}) {}

/** An answer that decoded as JSON-RPC but not as the method's result. */
export const unexpected = (cause: { readonly message: string }) => fail(cause.message);

const Id = Schema.Union([Schema.Number, Schema.String]);

const Message = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Id)),
  method: Schema.optionalKey(Schema.String),
  params: Schema.optionalKey(Json),
  result: Schema.optionalKey(Json),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.Number,
      message: Schema.String,
      data: Schema.optionalKey(Schema.Json),
    }),
  ),
});

type Message = typeof Message.Type;

const MessageText = Schema.fromJsonString(Message);

const InitializeResult = Schema.Struct({
  protocolVersion: Schema.String,
  capabilities: Schema.optionalKey(Json),
  instructions: Schema.optionalKey(Schema.String),
});

/** What a server asked the client while a call was open, and the answer to send. */
export type ServerRequestHandler = (
  method: string,
  params: JsonObject,
) => Effect.Effect<
  | { readonly result: JsonObject }
  | { readonly error: { readonly code: number; readonly message: string } }
>;

export interface Session {
  readonly server: Modern.Server;
  readonly sessionId: string | null;
  readonly version: string;
  readonly capabilities: JsonObject;
  readonly instructions: string | null;
}

/** How often to take up a stream that the server closed before the answer. */
const RESUMES = 20;

let nextId = 1;

const post = (server: Modern.Server, headers: Readonly<Record<string, string>>, body: JsonObject) =>
  server.client
    .execute(
      HttpClientRequest.post(server.url).pipe(
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          ...headers,
        }),
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    )
    .pipe(Effect.mapError((cause) => fail(`request failed: ${String(cause)}`)));

const sessionHeaders = (session: Session) => {
  const headers = new Map([["mcp-protocol-version", session.version]]);

  if (session.sessionId !== null) headers.set("mcp-session-id", session.sessionId);

  return Object.fromEntries(headers);
};

/** Where a stream stopped: the last event's id, and the server's wish for the wait. */
interface Position {
  id: string | null;
  retryMs: number;
}

/** The JSON-RPC messages of an answer, in order: one for JSON, many for an event stream. */
const messagesOf = (response: HttpClientResponse.HttpClientResponse, position: Position) => {
  const contentType = response.headers["content-type"] ?? "";

  if (!contentType.includes("text/event-stream")) {
    return Stream.fromEffect(
      response.text.pipe(Effect.mapError(() => fail("could not read the answer"))),
    );
  }

  let data: Array<string> = [];

  return response.stream.pipe(
    Stream.mapError(() => fail("the answer stream broke")),
    Stream.decodeText(),
    Stream.splitLines,
    // An event ends at an empty line; the stream's end closes a last one.
    Stream.concat(Stream.make("")),
    Stream.filterMap((line) => {
      if (line.startsWith("data:")) {
        data.push(line.slice(5).trimStart());

        return Result.fail(undefined);
      }

      if (line.startsWith("id:")) position.id = line.slice(3).trim();

      if (line.startsWith("retry:")) position.retryMs = Number(line.slice(6)) || position.retryMs;

      if (line !== "" || data.length === 0) return Result.fail(undefined);

      const event = data.join("\n");

      data = [];

      return Result.succeed(event);
    }),
  );
};

/**
 * Send one request and read to its answer. Notifications on the way go to the
 * server's `onNotice`; server requests go to `onRequest` and are answered at once.
 */
const send = (
  server: Modern.Server,
  headers: Readonly<Record<string, string>>,
  method: string,
  params: JsonObject,
  onRequest?: ServerRequestHandler,
) =>
  Effect.gen(function* () {
    const id = nextId++;
    const response = yield* post(server, headers, { jsonrpc: "2.0", id, method, params });

    const answers: Array<Message> = [];
    let raw = "";

    const onMessage = (text: string) =>
      Effect.gen(function* () {
        raw = text;

        const decoded = Schema.decodeUnknownOption(MessageText)(text);

        if (Option.isNone(decoded)) return true;

        const message = decoded.value;

        if (message.method === undefined) {
          if (message.id !== id && message.id !== null) return true;

          answers.push(message);

          return false;
        }

        // A notification: a log line, a list change or progress.
        if (message.id === undefined || message.id === null) {
          if (server.onNotice !== undefined)
            yield* Effect.forEach(
              Modern.noticesOf(`data: ${text}\n\n`, "text/event-stream"),
              server.onNotice,
              { discard: true },
            );

          return true;
        }

        const reply =
          message.method === "ping"
            ? { result: {} }
            : onRequest === undefined
              ? { error: { code: -32601, message: `Method not found: ${message.method}` } }
              : yield* onRequest(message.method, message.params ?? {});

        yield* post(server, headers, { jsonrpc: "2.0", id: message.id, ...reply }).pipe(
          Effect.flatMap((sent) => sent.text),
          Effect.ignore,
        );

        return true;
      });

    const position: Position = { id: null, retryMs: 1_000 };

    yield* messagesOf(response, position).pipe(Stream.runForEachWhile(onMessage));

    // A server may close the stream early and let the client go on from its last event.
    for (let tries = 0; answers.length === 0 && position.id !== null && tries < RESUMES; tries++) {
      yield* Effect.sleep(Math.min(Math.max(position.retryMs, 100), 30_000));

      const again = yield* server.client
        .execute(
          HttpClientRequest.get(server.url).pipe(
            HttpClientRequest.setHeaders({
              accept: "text/event-stream",
              ...headers,
              "last-event-id": position.id,
            }),
          ),
        )
        .pipe(Effect.mapError((cause) => fail(`request failed: ${String(cause)}`)));

      if (again.status >= 400) break;

      yield* messagesOf(again, position).pipe(Stream.runForEachWhile(onMessage));
    }

    const final = answers[0];

    if (final === undefined)
      return yield* fail(
        `HTTP ${response.status}: ${raw.slice(0, 200) || "no answer"}`,
        null,
        null,
        response.status,
      );

    if (final.error !== undefined)
      return yield* fail(
        final.error.message,
        final.error.code,
        final.error.data ?? null,
        response.status,
      );

    return {
      result: final.result ?? {},
      sessionId: response.headers["mcp-session-id"] ?? null,
    };
  }).pipe(Effect.scoped);

/** The handshake. The server picks the revision; one this client does not know is an error. */
export const open = (server: Modern.Server) =>
  Effect.gen(function* () {
    const { result, sessionId } = yield* send(server, {}, "initialize", {
      protocolVersion: VERSIONS[0] ?? "2025-11-25",
      capabilities: {
        elicitation: { form: {}, url: {} },
        sampling: {},
        roots: { listChanged: false },
        extensions: { [Modern.APPS]: { mimeTypes: [Modern.APP_MIME] } },
      },
      clientInfo: { name: "Farstep", version: "0.1.0" },
    });

    const init = yield* Schema.decodeUnknownEffect(InitializeResult)(result).pipe(
      Effect.mapError(() => fail("unexpected answer to initialize")),
    );

    if (!VERSIONS.includes(init.protocolVersion))
      return yield* fail(`unsupported protocol version ${init.protocolVersion}`);

    const session: Session = {
      server,
      sessionId,
      version: init.protocolVersion,
      capabilities: init.capabilities ?? {},
      instructions: init.instructions ?? null,
    };

    yield* post(server, sessionHeaders(session), {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    }).pipe(
      Effect.flatMap((response) => response.text),
      Effect.ignore,
    );

    return session;
  });

/** End the session on the server. Servers without sessions answer 405: ignored. */
const close = (session: Session) =>
  session.sessionId === null
    ? Effect.void
    : session.server.client
        .execute(
          HttpClientRequest.delete(session.server.url).pipe(
            HttpClientRequest.setHeaders(sessionHeaders(session)),
          ),
        )
        .pipe(
          Effect.flatMap((response) => response.text),
          Effect.scoped,
          Effect.ignore,
        );

/** Run `use` in a session of its own. */
export const withSession = <A, E, R>(
  server: Modern.Server,
  use: (session: Session) => Effect.Effect<A, E, R>,
) => Effect.acquireUseRelease(open(server), use, close);

export const request = (
  session: Session,
  method: string,
  params: JsonObject,
  onRequest?: ServerRequestHandler,
) =>
  send(session.server, sessionHeaders(session), method, params, onRequest).pipe(
    Effect.map(({ result }) => result),
  );

/** The server ended this session: open a new one. 404 by the spec; some servers answer 400. */
export const isGone = (session: Session, error: LegacyError) =>
  session.sessionId !== null &&
  (error.status === 404 || (error.status === 400 && /session/i.test(error.message)));

export const has = (session: Session, capability: string) =>
  session.capabilities[capability] !== undefined;

const decode = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  value: Schema.Json | undefined,
) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => fail(`unexpected answer: ${String(cause).slice(0, 200)}`)),
  );

/** Every page of one list method, up to 20 pages. */
const listAll = <S extends Schema.Codec<unknown, unknown>>(
  session: Session,
  method: string,
  key: string,
  item: S,
) =>
  Effect.gen(function* () {
    const items: Array<S["Type"]> = [];
    let cursor: string | undefined;

    for (let page = 0; page < 20; page++) {
      const result = yield* request(session, method, cursor === undefined ? {} : { cursor });

      items.push(...(yield* decode(Schema.Array(item), result[key] ?? [])));

      cursor = Predicate.isString(result["nextCursor"]) ? result["nextCursor"] : undefined;

      if (cursor === undefined || cursor === "") break;
    }

    return items;
  });

/** A tool as an older server lists it; `annotations` and `_meta` stay as sent. */
export const Tool = Schema.Struct({
  name: Schema.String,
  title: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Json),
  annotations: Schema.optionalKey(Json),
  _meta: Schema.optionalKey(Json),
});

export const listTools = (session: Session) => listAll(session, "tools/list", "tools", Tool);

export const listPrompts = (session: Session) =>
  has(session, "prompts")
    ? listAll(session, "prompts/list", "prompts", Modern.Prompt)
    : Effect.succeed([]);

export const listResources = (session: Session) =>
  has(session, "resources")
    ? listAll(session, "resources/list", "resources", Modern.Resource)
    : Effect.succeed([]);

export const listResourceTemplates = (session: Session) =>
  has(session, "resources")
    ? listAll(session, "resources/templates/list", "resourceTemplates", Modern.ResourceTemplate)
    : Effect.succeed([]);

export const getPrompt = (session: Session, name: string, args: Readonly<Record<string, string>>) =>
  request(session, "prompts/get", { name, arguments: { ...args } });

export const readResource = (session: Session, uri: string) =>
  request(session, "resources/read", { uri });

export const complete = (
  session: Session,
  ref: Modern.CompletionRef,
  argument: { readonly name: string; readonly value: string },
  context: Readonly<Record<string, string>>,
) =>
  has(session, "completions")
    ? request(session, "completion/complete", {
        ref: { ...ref },
        argument: { ...argument },
        // `context` came with 2025-06-18; an older server ignores it.
        context: { arguments: { ...context } },
      }).pipe(
        Effect.flatMap((result) =>
          decode(
            Schema.Struct({ completion: Schema.Struct({ values: Schema.Array(Schema.String) }) }),
            result,
          ),
        ),
        Effect.map((result) => result.completion.values.slice(0, 100)),
      )
    : Effect.succeed<ReadonlyArray<string>>([]);

/**
 * tools/call. Asks for the server's log lines from `warning` up first, when it has
 * logging, so they reach `onNotice` with the call's other notifications.
 */
export const callTool = (
  session: Session,
  name: string,
  args: JsonObject,
  onRequest?: ServerRequestHandler,
) =>
  Effect.gen(function* () {
    if (has(session, "logging") && session.server.onNotice !== undefined)
      yield* request(session, "logging/setLevel", { level: "warning" }).pipe(Effect.ignore);

    return yield* request(session, "tools/call", { name, arguments: args }, onRequest);
  });

const UrlElicitations = Schema.Struct({
  elicitations: Schema.Array(
    Schema.Struct({ mode: Schema.Literal("url"), message: Schema.String, url: Schema.String }),
  ),
});

/** The URLs a call needs the owner to visit, from a URLElicitationRequiredError. */
export const urlElicitationsOf = (error: LegacyError) =>
  error.code === URL_ELICITATION_REQUIRED
    ? Option.getOrElse(
        Option.map(
          Schema.decodeUnknownOption(UrlElicitations)(error.data),
          (data) => data.elicitations,
        ),
        () => [],
      )
    : [];
