import type { McpFetch } from "@earendil-works/pi-mcp";
import * as Effect from "effect/Effect";
import type { HttpClientError } from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

/**
 * What the MCP parts of a thread share. Requests go through the project's MCP
 * gateway on a loopback Fetcher, so tokens stay in the gateway: a thread never
 * sees them, just as a container never does. The client is in `McpClient.ts`.
 */

export class McpError extends Schema.TaggedError<McpError>()("McpError", {
  message: Schema.String,
}) {}

/** What this module needs from a Fetcher: the loopback stub to the gateway. */
export interface GatewayFetcher {
  readonly fetch: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError>;
}

/** The gateway as a plain `fetch`. The signal ends an answer that still streams, too. */
export const fetchBy =
  (fetcher: GatewayFetcher): McpFetch =>
  async (url, { body, headers = {}, method = "GET", signal } = {}) => {
    const bare = HttpClientRequest.fromWeb(new Request(url, { method, headers }));

    const request = Predicate.isString(body)
      ? HttpClientRequest.bodyText(bare, body, "application/json")
      : bare;

    const answer = await Effect.runPromise(fetcher.fetch(request), signal ? { signal } : {});
    const response = Option.getOrThrow(HttpClientResponse.toWeb(answer));

    return response.body === null || !signal
      ? response
      : new Response(response.body.pipeThrough(new TransformStream(), { signal }), response);
  };

/** Tool arguments, as the model produced them. */
export type ToolArguments = Schema.JsonObject;

/** A model-safe tool name: `server__tool`, letters, digits, `_` and `-`, at most 64. */
export const toolName = (server: string, tool: string) =>
  `${server}__${tool}`.replaceAll(/[^\w-]/g, "_").slice(0, 64);
