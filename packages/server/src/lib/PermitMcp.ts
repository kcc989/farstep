import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import * as CodeMode from "./CodeMode.ts";
import type { Body, Request } from "./MemoryMcp.ts";

/**
 * The "farstep" MCP server in a Mode B container. Claude Code calls its tool `permit`
 * through `--permission-prompt-tool` for each call that needs a decision, and the thread
 * answers it from the chat's controls and grants. With connected servers it also has
 * `run_program` (code mode).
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

/** Code mode for Claude Code: the servers that programs can call, and one run. */
export interface Programs {
  /** Empty: the chat has no use for programs, or its controls turn them off. */
  readonly servers: Effect.Effect<ReadonlyArray<string>, never, RuntimeContext>;
  readonly run: (
    code: string,
  ) => Effect.Effect<{ readonly text: string; readonly isError: boolean }, never, RuntimeContext>;
}

const RUN = "run_program";

const ProgramInput = Schema.Struct({ code: Schema.String });

const runTool = (servers: ReadonlyArray<string>) => ({
  name: RUN,
  description: CodeMode.describe(servers),
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", description: "The body of an async function" } },
    required: ["code"],
  },
  // Claude Code searches for MCP tools on demand; this one is there from the start.
  _meta: { "anthropic/alwaysLoad": true },
});

export type Permit = (tool: string, input: string) => Effect.Effect<Verdict, never, RuntimeContext>;

const answer = (permit: Permit, programs: Programs, request: Request) =>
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

    if (request.method === "tools/list") {
      const servers = yield* programs.servers;
      const tools = servers.length === 0 ? [TOOL] : [TOOL, runTool(servers)];

      return { jsonrpc: "2.0" as const, id, result: { tools } };
    }

    if (request.method === "tools/call" && request.params?.name === RUN) {
      const { code } = Option.getOrElse(
        Schema.decodeUnknownOption(ProgramInput)(request.params.arguments),
        () => ({ code: "" }),
      );

      const { isError, text } = yield* programs.run(code);

      return {
        jsonrpc: "2.0" as const,
        id,
        result: { content: [{ type: "text", text }], isError },
      };
    }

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
export const handle = (permit: Permit, programs: Programs, body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(permit, programs, body);

    const answers = yield* Effect.forEach(body, (message) => answer(permit, programs, message));
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
