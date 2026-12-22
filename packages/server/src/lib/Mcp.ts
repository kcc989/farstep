import type * as Effect from "effect/Effect";
import type { HttpClientError } from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

/**
 * What the MCP parts of a thread share. Requests go through the project's MCP
 * gateway on a loopback Fetcher, so tokens stay in the gateway: a thread never
 * sees them, just as a container never does. The clients are in `McpModern.ts`
 * (2026-07-28) and `McpLegacy.ts` (older revisions).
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

/** Tool arguments, as the model produced them. */
export type ToolArguments = Schema.JsonObject;

/** A model-safe tool name: `server__tool`, letters, digits, `_` and `-`, at most 64. */
export const toolName = (server: string, tool: string) =>
  `${server}__${tool}`.replaceAll(/[^\w-]/g, "_").slice(0, 64);
