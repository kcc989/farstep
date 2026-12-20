import { McpClient, type McpClientError, McpProtocol, type McpSchema } from "effect/ai";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientError } from "effect/http/HttpClientError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { MCP_HOST } from "./Box.ts";

/**
 * MCP for Mode A threads, with Effect's MCP client. Requests go through the
 * project's MCP gateway on a loopback Fetcher, so tokens stay in the gateway:
 * this code never sees them, just as a container never does.
 */

export class McpError extends Schema.TaggedError<McpError>()("McpError", {
  message: Schema.String,
}) {}

/** What this module needs from a Fetcher: the loopback stub to the gateway. */
export interface GatewayFetcher {
  readonly fetch: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse, HttpClientError>;
}

export type McpTool = McpSchema.Tool;

/** Tool arguments, as the model produced them. */
export type ToolArguments = Schema.JsonObject;

const clientLayer = (url: string) =>
  McpClient.layerHttp({
    name: "farstep",
    version: "0.1.0",
    protocol: McpProtocol.v2025_06_18,
    url,
  });

/** One client session to one server. Each call opens and closes its own. */
const session = (fetcher: GatewayFetcher, server: string) =>
  clientLayer(`http://${MCP_HOST}/${encodeURIComponent(server)}`).pipe(
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient)(HttpClient.make((request) => fetcher.fetch(request))),
    ),
  );

/**
 * Tool names straight from the server, signed with `token`. Only the Project
 * DO calls this, to check a connection: it is the component that holds tokens.
 */
export const listToolNamesDirect = (url: string, token: string | null) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;
    const tools = yield* client.listTools();

    return tools.map((tool) => tool.name);
  }).pipe(
    Effect.provide(
      clientLayer(url).pipe(
        Layer.provide(
          Layer.effect(HttpClient.HttpClient)(
            Effect.gen(function* () {
              const client = yield* HttpClient.HttpClient;

              return token === null || token === ""
                ? client
                : client.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)));
            }),
          ),
        ),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
    Effect.mapError((cause) => new McpError({ message: String(cause) })),
  );

const failure = (server: string) => (cause: McpClientError.McpClientError) =>
  new McpError({ message: `${server}: ${String(cause)}` });

export const listTools = (fetcher: GatewayFetcher, server: string) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;

    return yield* client.listTools();
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

export const callTool = (
  fetcher: GatewayFetcher,
  server: string,
  tool: McpTool,
  args: ToolArguments,
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;
    const result = yield* client.callTool({ tool, arguments: args });

    return {
      isError: result.isError ?? false,
      text: result.content
        .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
        .join("\n"),
    };
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

/** A model-safe tool name: `server__tool`, letters, digits, `_` and `-`, at most 64. */
export const toolName = (server: string, tool: string) =>
  `${server}__${tool}`.replaceAll(/[^\w-]/g, "_").slice(0, 64);

/** The whole CallToolResult as JSON, for an MCP App that renders it. */
const JsonText = Schema.fromJsonString(Schema.JsonObject);

/** Plain JSON of an SDK result, for storage and for an App. Drops undefined fields. */
const asJsonObject = <A extends object>(value: A) =>
  Schema.decodeUnknownEffect(JsonText)(JSON.stringify(value)).pipe(
    Effect.orElseSucceed((): Schema.JsonObject => ({})),
  );

export const callToolRaw = (
  fetcher: GatewayFetcher,
  server: string,
  tool: McpTool,
  args: ToolArguments,
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;
    const result = yield* client.callTool({ tool, arguments: args });

    return yield* asJsonObject({
      content: result.content,
      structuredContent: result.structuredContent,
      isError: result.isError ?? false,
    });
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

/** Read a resource (an MCP App's ui:// page) on an older server. */
export const readResource = (fetcher: GatewayFetcher, server: string, uri: string) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;

    const result = yield* client.readResource({ uri });

    return yield* asJsonObject({ contents: result.contents });
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

/** Prompts of an older server, as the SDK gives them. */
export const listPrompts = (fetcher: GatewayFetcher, server: string) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;

    return yield* client.listPrompts();
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

/** Resources of an older server, as the SDK gives them. */
export const listResources = (fetcher: GatewayFetcher, server: string) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;

    return yield* client.listResources();
  }).pipe(Effect.provide(session(fetcher, server)), Effect.mapError(failure(server)));

/** A prompt's messages on an older server, as plain JSON. */
export const getPrompt = (
  fetcher: GatewayFetcher,
  server: string,
  name: string,
  args: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient;
    const prompts = yield* client.listPrompts();
    const prompt = prompts.find((item) => item.name === name);

    if (prompt === undefined)
      return yield* new McpError({ message: `${server} has no prompt ${name}` });

    const result = yield* client
      .getPrompt({ prompt, arguments: { ...args } })
      .pipe(Effect.mapError(failure(server)));

    return yield* asJsonObject({ messages: result.messages });
  }).pipe(
    Effect.provide(session(fetcher, server)),
    Effect.mapError((cause) =>
      cause instanceof McpError ? cause : new McpError({ message: `${server}: ${String(cause)}` }),
    ),
  );
