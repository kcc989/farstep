import {
  type CodemodeRemote,
  type CodemodeResult,
  type CodemodeSandboxBase,
  type CodemodeSandboxBaseOptions,
  type CodemodeTool,
  RemoteCodemodeSandbox,
} from "@earendil-works/pi-codemode/portable";
import { discover, DISCOVERY_GLOBALS } from "@earendil-works/pi-codemode/discovery";
import type { RuntimeContext } from "alchemy";
import { WorkerEnvironment } from "alchemy/Workers/WorkerEnvironment";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Verdict } from "./Approvals.ts";
import { mcpToolKey } from "@farstep/contract/Controls";
import { CARDS_SERVER } from "@farstep/contract/Card";
import type { ThreadKind } from "./ContextBudget.ts";
import type { McpTool } from "./McpThread.ts";
import { type ToolArguments, toolName } from "./Mcp.ts";
import { isOwn, type ServerTools } from "./ToolSearch.ts";

/**
 * Code mode: the agent writes a small JavaScript program that calls tools, and only the
 * program's result enters the conversation. The program runs in the `Programs` Worker, which
 * has no network, no secret and no binding; each tool call comes back here and passes the
 * chat's gate like a call from the model.
 *
 * Mode A threads use Pi's code mode, which survives a restart. Claude Code gets the
 * `run_program` tool of the built-in `farstep` server (`run` below).
 */

/** The controls key: the owner can turn programs off, or be asked before each one. */
export const CODE_KEY = "code_mode";

/** The name of the binding in the Api Worker. */
export const BINDING = "PROGRAMS";

interface SandboxNamespace {
  readonly getByName: (name: string) => CodemodeRemote;
}

const isNamespace = (value: unknown): value is SandboxNamespace =>
  Predicate.hasProperty(value, "getByName");

/** The sandbox of one thread: its programs share an object and take turns there. */
export const makeSandbox = Effect.map(
  WorkerEnvironment,
  (env) =>
    (threadId: string, options: CodemodeSandboxBaseOptions = {}) =>
      new RemoteCodemodeSandbox({
        ...options,
        remote: () => {
          const namespace: unknown = env[BINDING];

          if (!isNamespace(namespace)) throw new Error("the Programs Worker is not bound");

          return namespace.getByName(threadId);
        },
      }),
);

/**
 * Whether a chat gets code mode: in a project, where programs join threads, issues, changes and
 * checks, and in any chat with connected tools. A plain chat without them keeps its short list.
 */
export const usefulWith = (servers: ReadonlyArray<string>, kind: ThreadKind) =>
  kind === "orchestrator" || kind === "worker" || servers.some((server) => !isOwn(server));

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.MutableJson));

/** A tool's text for a program: parsed when the server answered in JSON. */
export const valueOf = (text: string): Schema.MutableJson =>
  /^\s*[[{]/.test(text) ? Option.getOrElse(decodeJson(text), () => text) : text;

/** What programs read about results that carry no schema of their own. */
export const RESULT_SCHEMA = { description: "The tool's JSON, parsed, or its text" };

/** Longest result the model gets from one program, in characters. */
const OUTPUT_LIMIT = 40_000;

/** A program may wait this long on its tools. */
const TIMEOUT_MS = 120_000;

/** The `run_program` tool's description for Claude Code. */
export const describe = (servers: ReadonlyArray<string>) =>
  `Run a JavaScript program that calls this project's tools and the connected ones, and gives you only what it returns. Use it when a task needs several calls of these tools, or when their results are long and you need a part, a count or a join. For one short call, call the tool itself.
\`code\` is the body of an async function. Call tools as \`await tools.<server>__<tool>(args)\`, and several at once with Promise.all. A call resolves to the tool's JSON, already parsed, or to its text, and rejects when it fails or is not allowed. End with \`return\`; \`console.log()\` also comes back.
Servers: ${servers.filter((server) => server !== CARDS_SERVER).join(", ")}. Before the first use, \`return await api("<server>")\` shows a server's tools and their types, and \`api({ query: "what you want to do" })\` searches all of them.
It is plain JavaScript with no files, shell, fetch or timers.`;

/** A program's result as text for the model. A failed one lists the calls that already ran. */
export const report = (result: CodemodeResult) => {
  const printed = result.output.flatMap((item) => (item.type === "text" ? [item.text] : []));

  const value =
    !result.ok || result.value === undefined
      ? []
      : [Predicate.isString(result.value) ? result.value : JSON.stringify(result.value)];

  const failure = result.ok
    ? []
    : [
        `The program failed: ${result.error.message}`,
        result.calls.length === 0
          ? "It made no tool calls."
          : `Tool calls it made: ${result.calls.map((call) => `${call.name} (${call.status})`).join(", ")}. Do not repeat the ones that changed something.`,
      ];

  const text = [...printed, ...value, ...failure].join("\n");

  if (text === "") return "The program returned nothing. End it with `return`.";

  return text.length <= OUTPUT_LIMIT
    ? text
    : `${text.slice(0, OUTPUT_LIMIT)}\n[cut: ${text.length - OUTPUT_LIMIT} more characters. Return less.]`;
};

export interface RunDeps {
  readonly sandbox: (options: CodemodeSandboxBaseOptions) => CodemodeSandboxBase;
  readonly groups: ReadonlyArray<ServerTools>;
  /** The chat's gate. A program is no way around it, so each call asks as a direct one would. */
  readonly gate: (tool: string, input: string) => Effect.Effect<Verdict, never, RuntimeContext>;
  readonly call: (
    server: string,
    tool: McpTool,
    args: ToolArguments,
  ) => Effect.Effect<string, never, RuntimeContext>;
}

const isArguments = Schema.is(Schema.JsonObject);

/** Run one program for Claude Code. Never fails: a program's error is text for the model. */
export const run = (deps: RunDeps, code: string) =>
  Effect.gen(function* () {
    const runtime = yield* Effect.context<RuntimeContext>();

    const tools = deps.groups.flatMap(({ server, tools: list }) =>
      list.map((tool): CodemodeTool & { namespace: string } => ({
        name: toolName(server, tool.name),
        description: tool.description ?? tool.name,
        inputSchema: tool.inputSchema ?? { type: "object" },
        outputSchema: RESULT_SCHEMA,
        namespace: server,
        execute: async (given) => {
          const args = isArguments(given) ? given : {};

          const text = await Effect.runPromiseWith(runtime)(
            deps
              .gate(mcpToolKey(server, tool.name), JSON.stringify(args))
              .pipe(
                Effect.flatMap((verdict) =>
                  verdict.ok
                    ? deps.call(server, tool, args)
                    : Effect.succeed(`error: not run: ${verdict.message}`),
                ),
              ),
          );

          if (text.startsWith("error: ")) throw new Error(text.slice("error: ".length));

          return valueOf(text);
        },
      })),
    );

    const catalog = { tools, namespaces: deps.groups.map(({ server }) => ({ name: server })) };

    const globals = DISCOVERY_GLOBALS.map((name): CodemodeTool => ({
      name,
      spread: true,
      execute: (args) =>
        Promise.resolve(discover(catalog, name, Array.isArray(args) ? args : [args])),
    }));

    const sandbox = deps.sandbox({ tools, globals });

    const result = yield* Effect.promise((signal) =>
      sandbox.execute(code, { signal, timeoutMs: TIMEOUT_MS }),
    ).pipe(Effect.ensuring(Effect.promise(() => sandbox.close())));

    return { text: report(result), isError: !result.ok };
  });
