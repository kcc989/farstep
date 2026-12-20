import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import type { Body, Request } from "./MemoryMcp.ts";

/**
 * The "farstep" MCP server in a Mode B container. It has one tool, `permit`, which
 * Claude Code calls through `--permission-prompt-tool` for each call that needs a
 * decision. The thread answers it from the chat's controls and grants.
 */

export const SERVER = "farstep";

const PermitInput = Schema.Struct({
  tool_name: Schema.String,
  input: Schema.optional(Schema.Unknown),
});

const TOOL = {
  name: "permit",
  description: "Farstep decides whether a tool call may run, from the owner's controls.",
  inputSchema: {
    type: "object",
    properties: {
      tool_name: { type: "string" },
      input: { type: "object" },
      tool_use_id: { type: "string" },
    },
    required: ["tool_name"],
  },
};

export type Permit = (tool: string, input: string) => Effect.Effect<Verdict, never, RuntimeContext>;

const answer = (permit: Permit, request: Request) =>
  Effect.gen(function* () {
    if (request.id === undefined) return null;

    const id = request.id;

    if (request.method === "initialize")
      return {
        jsonrpc: "2.0" as const,
        id,
        result: {
          protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "farstep", version: "1.0.0" },
        },
      };

    if (request.method === "tools/list")
      return { jsonrpc: "2.0" as const, id, result: { tools: [TOOL] } };

    if (request.method === "tools/call" && request.params?.name === TOOL.name) {
      const parsed = Option.getOrElse(
        Schema.decodeUnknownOption(PermitInput)(request.params.arguments),
        () => ({ tool_name: "", input: {} }),
      );

      const input = parsed.input ?? {};
      const verdict = yield* permit(parsed.tool_name, JSON.stringify(input));

      const decision = verdict.ok
        ? { behavior: "allow", updatedInput: input }
        : { behavior: "deny", message: verdict.message };

      return {
        jsonrpc: "2.0" as const,
        id,
        result: { content: [{ type: "text", text: JSON.stringify(decision) }] },
      };
    }

    if (request.method === "ping") return { jsonrpc: "2.0" as const, id, result: {} };

    return {
      jsonrpc: "2.0" as const,
      id,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  });

const isBatch = (body: Body): body is ReadonlyArray<Request> => Array.isArray(body);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (permit: Permit, body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(permit, body);

    const answers = yield* Effect.forEach(body, (message) => answer(permit, message));
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
