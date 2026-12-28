import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/**
 * What all of Farstep's own MCP servers have in common: the stateless JSON form of MCP's
 * streamable HTTP transport, with tools only. A server gives its tools and how to run one.
 */

const Id = Schema.Union([Schema.String, Schema.Number, Schema.Null]);

export const Request = Schema.Struct({
  jsonrpc: Schema.optional(Schema.String),
  id: Schema.optional(Id),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      arguments: Schema.optional(Schema.Unknown),
      protocolVersion: Schema.optional(Schema.String),
    }),
  ),
});

export type Request = typeof Request.Type;

/** A POSTed body: one message or a batch. */
export const Body = Schema.Union([Request, Schema.Array(Request)]);

export type Body = typeof Body.Type;

export const BodyText = Schema.fromJsonString(Body);

export interface ToolCall {
  readonly name: string;
  readonly arguments?: unknown;
}

export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
  /** A picture after the text, as base64. */
  readonly image?: { readonly data: string; readonly mimeType: string } | undefined;
  /** The same for a program to read. */
  readonly structured?: object;
}

export type Reply = { readonly jsonrpc: "2.0"; readonly id: string | number | null } & (
  | { readonly result: object }
  | { readonly error: { readonly code: number; readonly message: string } }
);

/** The answer to a body that is not JSON-RPC. */
export const invalidRequest: Reply = {
  jsonrpc: "2.0",
  id: null,
  error: { code: -32600, message: "Invalid request" },
};

const isBatch = <R>(body: R | ReadonlyArray<R>): body is ReadonlyArray<R> => Array.isArray(body);

/** Answer one message or a batch. Null when nothing needs an answer. */
export const each = <M, A, E, R>(
  body: M | ReadonlyArray<M>,
  answer: (request: M) => Effect.Effect<A | null, E, R>,
) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(body);

    const answers = yield* Effect.forEach(body, answer);
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });

export interface Server<E, R> {
  readonly name: string;
  readonly instructions?: string;
  readonly tools: Effect.Effect<ReadonlyArray<object>, E, R>;
  /** Errors are results too, so the agent can read them and recover. */
  readonly call: (call: ToolCall) => Effect.Effect<ToolResult, E, R>;
}

const resultOf = <E, R>(
  { call, instructions, name, tools }: Server<E, R>,
  { method, params }: Request,
): Effect.Effect<object | null, E, R> => {
  switch (method) {
    case "initialize":
      return Effect.succeed({
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name, version: "1.0.0" },
        instructions,
      });
    case "ping":
      return Effect.succeed({});
    case "tools/list":
      return Effect.map(tools, (list) => ({ tools: list }));
    case "tools/call":
      return Effect.map(
        call({ name: params?.name ?? "", arguments: params?.arguments }),
        ({ image, isError, structured, text }) => ({
          content: [
            { type: "text", text },
            ...(image === undefined ? [] : [{ type: "image", ...image }]),
          ],
          isError,
          structuredContent: structured,
        }),
      );
    default:
      return Effect.succeed(null);
  }
};

/** Answer a parsed body as this server. Null when nothing needs an answer. */
export const handle = <E, R>(server: Server<E, R>, body: Body) =>
  each(body, (request) => {
    const { id } = request;

    // A notification gets no answer.
    if (id === undefined) return Effect.succeed(null);

    return Effect.map(resultOf(server, request), (result): Reply =>
      result === null
        ? {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${request.method}` },
          }
        : { jsonrpc: "2.0", id, result },
    );
  });
