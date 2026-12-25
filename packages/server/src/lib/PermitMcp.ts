import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import * as BackgroundWork from "./BackgroundWork.ts";
import * as CodeMode from "./CodeMode.ts";
import * as McpServer from "./McpServer.ts";

/**
 * The "farstep" MCP server in a Mode B container. Claude Code calls its tool `permit`
 * through `--permission-prompt-tool` for each call that needs a decision, and the thread
 * answers it from the chat's controls and grants. With connected servers it also has
 * `run_program` (code mode). `chat-turn` calls its `background`, which no agent sees
 * (lib/BackgroundWork.ts).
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

const answerPermit = (permit: Permit, asked: McpServer.ToolCall["arguments"]) =>
  Effect.gen(function* () {
    const parsed = Option.getOrElse(Schema.decodeUnknownOption(PermitInput)(asked), () => ({
      tool_name: "",
      input: {},
    }));

    const input = parsed.input ?? {};
    const verdict = yield* permit(parsed.tool_name, JSON.stringify(input));

    const decision = verdict.ok
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: verdict.message };

    return { text: JSON.stringify(decision), isError: false };
  });

/** Whether the thread follows this work: false when its conversation is over. */
export type Follow = (work: BackgroundWork.Work) => Effect.Effect<boolean, never, RuntimeContext>;

const answerFollow = (follow: Follow, asked: McpServer.ToolCall["arguments"]) =>
  Option.match(Schema.decodeUnknownOption(BackgroundWork.Work)(asked), {
    onNone: () => Effect.succeed({ text: "Not such work.", isError: true }),
    onSome: (work) =>
      Effect.map(follow(work), (taken) => ({ text: JSON.stringify({ taken }), isError: false })),
  });

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (permit: Permit, programs: Programs, follow: Follow, body: McpServer.Body) =>
  McpServer.handle(
    {
      name: "farstep",
      tools: Effect.map(programs.servers, (servers) =>
        servers.length === 0 ? [TOOL] : [TOOL, runTool(servers)],
      ),
      call: ({ name, arguments: asked }) => {
        if (name === TOOL.name) return answerPermit(permit, asked);

        if (name === BackgroundWork.TOOL) return answerFollow(follow, asked);

        if (name !== RUN) return Effect.succeed({ text: `No tool named ${name}.`, isError: true });

        const { code } = Option.getOrElse(Schema.decodeUnknownOption(ProgramInput)(asked), () => ({
          code: "",
        }));

        return programs.run(code);
      },
    },
    body,
  );
