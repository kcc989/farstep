import type { RuntimeContext } from "alchemy";
import { LINEAR_SERVER } from "@farstep/contract/Linear";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { ARTIFACTS_SERVER } from "./Artifacts.ts";
import { FILES_SERVER } from "./FilesMcp.ts";
import { PROJECT_SERVER } from "./ProjectMcp.ts";
import type * as Modern from "./McpModern.ts";
import type { Catalog, McpThreadError, McpTool } from "./McpThread.ts";

/**
 * A connected MCP server as a CLI agent in a container sees it (Claude Code,
 * Antigravity). The CLI does not talk to the real server: the thread does, as
 * its client, and this module serves the CLI a plain server in front of it.
 *
 * So a CLI thread gets what a chat that Farstep runs itself gets. A tool that
 * asks for input shows the owner a form, a long task is polled by the thread,
 * an MCP App is shown in the transcript, and the late result of each arrives
 * as a new turn. The CLI needs only tools, prompts and resources of the old
 * handshake protocol, which every CLI has.
 */

/**
 * Farstep's own servers that can change things. Claude Code asks before each call to them.
 * A CLI that does not ask gets their address with this prefix: the thread then stands in
 * front of them too, and applies the chat's controls.
 */
export const GATED: ReadonlyArray<string> = [
  ARTIFACTS_SERVER,
  FILES_SERVER,
  LINEAR_SERVER,
  PROJECT_SERVER,
];

export const GATE_PREFIX = "gated~";

const Json = Schema.JsonObject;

export const Request = Schema.Struct({
  jsonrpc: Schema.optional(Schema.String),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.String,
  params: Schema.optional(Json),
});

export type Request = typeof Request.Type;

export const Body = Schema.Union([Request, Schema.Array(Request)]);

export type Body = typeof Body.Type;

export const BodyText = Schema.fromJsonString(Body);

type Reply = { readonly jsonrpc: "2.0"; readonly id: string | number | null } & (
  | { readonly result: Modern.JsonObject }
  | { readonly error: { readonly code: number; readonly message: string } }
);

/** The protocol revisions of the old handshake that this server answers in. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface Deps {
  readonly server: string;
  /** The tools this chat's controls allow. */
  readonly tools: Effect.Effect<ReadonlyArray<McpTool>, McpThreadError, RuntimeContext>;
  /**
   * Run one call as the thread. `result` is the server's whole answer when the call
   * finished at once; null when the text says that the result comes later, or is an error.
   */
  readonly call: (
    tool: McpTool,
    args: Modern.JsonObject,
  ) => Effect.Effect<
    { readonly text: string; readonly result: Modern.JsonObject | null },
    never,
    RuntimeContext
  >;
  readonly catalog: Effect.Effect<Catalog, McpThreadError, RuntimeContext>;
  readonly prompt: (
    name: string,
    args: Readonly<Record<string, string>>,
  ) => Effect.Effect<string, McpThreadError, RuntimeContext>;
  readonly contents: (
    uri: string,
  ) => Effect.Effect<ReadonlyArray<Modern.JsonObject>, McpThreadError, RuntimeContext>;
  readonly complete: (
    ref: Modern.CompletionRef,
    argument: { readonly name: string; readonly value: string },
    context: Readonly<Record<string, string>>,
  ) => Effect.Effect<ReadonlyArray<string>, never, RuntimeContext>;
}

const Strings = Schema.Record(Schema.String, Schema.String);

const CompleteParams = Schema.Struct({
  ref: Schema.Union([
    Schema.Struct({ type: Schema.Literal("ref/prompt"), name: Schema.String }),
    Schema.Struct({ type: Schema.Literal("ref/resource"), uri: Schema.String }),
  ]),
  argument: Schema.Struct({ name: Schema.String, value: Schema.String }),
  context: Schema.optionalKey(Schema.Struct({ arguments: Schema.optionalKey(Strings) })),
});

/** The fields that have a value, as JSON. */
const defined = (fields: Readonly<Record<string, Schema.Json | undefined>>) => {
  const out: Record<string, Schema.Json> = {};

  for (const [key, value] of Object.entries(fields)) if (value !== undefined) out[key] = value;

  return out;
};

/** A tool as the CLI should see it: no App link, which only the thread can show. */
const toolOf = (tool: McpTool) =>
  defined({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? { type: "object" },
    annotations: tool.annotations,
  });

const textResult = (text: string): Modern.JsonObject => ({
  content: [{ type: "text", text: text.replace(/^error: /, "") }],
  isError: text.startsWith("error: "),
});

/** The server's own result, with the thread's note (an App is shown) after its content. */
const wholeResult = (result: Modern.JsonObject, text: string): Modern.JsonObject => {
  const note = /\n(\(The .+ app for this result is shown to the owner\.\))$/.exec(text)?.[1];
  const content = Array.isArray(result["content"]) ? result["content"] : [];

  return note === undefined
    ? { ...result, content }
    : { ...result, content: [...content, { type: "text", text: note }] };
};

const answer = (deps: Deps, request: Request) =>
  Effect.gen(function* () {
    // A notification (initialized, cancelled) gets no answer.
    if (request.id === undefined) return null;

    const id = request.id;
    const params = request.params ?? {};
    const ok = (result: Modern.JsonObject): Reply => ({ jsonrpc: "2.0", id, result });

    const bad = (message: string, code = -32602): Reply => ({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });

    const name = Predicate.isString(params["name"]) ? params["name"] : "";

    switch (request.method) {
      case "initialize": {
        const asked = params["protocolVersion"];

        return ok({
          protocolVersion:
            Predicate.isString(asked) && VERSIONS.includes(asked) ? asked : "2025-06-18",
          capabilities: {
            tools: { listChanged: false },
            prompts: { listChanged: false },
            resources: { listChanged: false, subscribe: false },
            completions: {},
          },
          serverInfo: { name: deps.server, version: "1.0.0" },
        });
      }

      case "ping":
        return ok({});

      case "tools/list": {
        const tools = yield* deps.tools;

        return ok({ tools: tools.map(toolOf) });
      }

      case "tools/call": {
        const tools = yield* deps.tools;
        const tool = tools.find((item) => item.name === name);

        if (tool === undefined) return bad(`Unknown tool: ${name}`);

        const args = Option.getOrElse(
          Schema.decodeUnknownOption(Json)(params["arguments"]),
          (): Modern.JsonObject => ({}),
        );

        const { text, result } = yield* deps.call(tool, args);

        return ok(result === null ? textResult(text) : wholeResult(result, text));
      }

      case "prompts/list": {
        const catalog = yield* deps.catalog;

        return ok({
          prompts: catalog.prompts.map((prompt) =>
            defined({
              name: prompt.name,
              title: prompt.title,
              description: prompt.description,
              arguments: prompt.arguments?.map((argument) => ({ ...argument })),
            }),
          ),
        });
      }

      case "prompts/get": {
        const args = Option.getOrElse(
          Schema.decodeUnknownOption(Strings)(params["arguments"]),
          () => ({}),
        );

        const text = yield* deps.prompt(name, args);

        return ok({ messages: [{ role: "user", content: { type: "text", text } }] });
      }

      case "resources/list": {
        const catalog = yield* deps.catalog;

        return ok({ resources: catalog.resources.map((resource) => ({ ...resource })) });
      }

      case "resources/templates/list": {
        const catalog = yield* deps.catalog;

        return ok({ resourceTemplates: catalog.templates.map((template) => ({ ...template })) });
      }

      case "resources/read": {
        const uri = Predicate.isString(params["uri"]) ? params["uri"] : "";

        return ok({ contents: [...(yield* deps.contents(uri))] });
      }

      case "completion/complete": {
        const decoded = Schema.decodeUnknownOption(CompleteParams)(params);

        if (Option.isNone(decoded)) return bad("Invalid completion request");

        const values = yield* deps.complete(
          decoded.value.ref,
          decoded.value.argument,
          decoded.value.context?.arguments ?? {},
        );

        return ok({ completion: { values: [...values], hasMore: false } });
      }

      default:
        return {
          jsonrpc: "2.0" as const,
          id,
          error: { code: -32601, message: `Method not found: ${request.method}` },
        };
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed<Reply | null>(
        request.id === undefined
          ? null
          : { jsonrpc: "2.0", id: request.id, error: { code: -32603, message: error.message } },
      ),
    ),
  );

const isBatch = (body: Body): body is ReadonlyArray<Request> => Array.isArray(body);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (deps: Deps, body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(deps, body);

    const answers = yield* Effect.forEach(body, (message) => answer(deps, message));
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
