import {
  ARTIFACT_DATA_VALUE_LIMIT,
  type ArtifactDataReply,
  type ArtifactDataRequest,
  isArtifactId,
} from "@farstep/contract/Artifact";
import { PROJECT_TAB_NAME_LIMIT, ProjectIcon, tabNameOf } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { LIST_LIMIT } from "./ArtifactData.ts";
import { ARTIFACTS_SERVER } from "./Artifacts.ts";
import type { Body, Request, ToolCall } from "./MemoryMcp.ts";

/**
 * The built-in `artifacts` MCP server: an artifact's saved data and its tab in
 * the side panel, for every thread of its project. The page reads and writes the same data through the
 * app, so an agent can fill a tracker, read what the owner entered, or fix a
 * value, in a chat with or without a workspace.
 */

/** Tools that change nothing: never asked about. */
export const READ_TOOLS: ReadonlyArray<string> = [
  `mcp__${ARTIFACTS_SERVER}__artifact_read`,
  `mcp__${ARTIFACTS_SERVER}__data_list`,
  `mcp__${ARTIFACTS_SERVER}__data_get`,
];

/** What an agent asks for a page's tab: its new name and icon, or null to take it away. */
export type TabRequest = { readonly name: string; readonly icon: string | undefined } | null;

/** Characters of one answer the model reads. */
const RESULT_LIMIT = 60_000;

export interface Deps {
  /** `known`: the project has an artifact with this id. */
  readonly run: (
    artifactId: string,
    request: ArtifactDataRequest,
  ) => Effect.Effect<
    { readonly known: boolean; readonly reply: ArtifactDataReply },
    never,
    RuntimeContext
  >;
  /** The latest version of an artifact as an agent reads it, or null when there is none. */
  readonly read: (artifactId: string) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Give a page a tab in the side panel, or take it away. The text says what happened. */
  readonly tab: (
    artifactId: string,
    tab: TabRequest,
  ) => Effect.Effect<{ readonly ok: boolean; readonly text: string }, never, RuntimeContext>;
}

const artifact = { type: "string", description: "The artifact's id, such as sales-report." };

const key = { type: "string", description: 'The key, such as "task/42".' };

export const TOOLS = [
  {
    name: "artifact_read",
    description:
      "Read the latest version of an artifact: a document's Markdown with the owner's comments on it, or a page's HTML. The owner may have edited a document since you saved it.",
    inputSchema: {
      type: "object",
      properties: { artifact },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "data_list",
    description: `List an artifact's saved data in key order: each key, its value and when it was saved, at most ${LIST_LIMIT} at a time.`,
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        prefix: { type: "string", description: "Only keys that start with this. Omit for all." },
        after: { type: "string", description: "List on after this key (the last answer's next)." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "data_get",
    description: "Read one saved value of an artifact. The answer is null when the key has none.",
    inputSchema: {
      type: "object",
      properties: { artifact, key },
      required: ["artifact", "key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "data_set",
    description: `Save one value of an artifact, in place of the value the key has. The value is any JSON, at most ${ARTIFACT_DATA_VALUE_LIMIT} characters. The open page sees it when it reads the key again.`,
    inputSchema: {
      type: "object",
      properties: { artifact, key, value: { description: "Any JSON value." } },
      required: ["artifact", "key", "value"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "data_delete",
    description: "Delete one saved value of an artifact.",
    inputSchema: {
      type: "object",
      properties: { artifact, key },
      required: ["artifact", "key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  {
    name: "tab_set",
    description:
      "Show an artifact as a tab in the project's side panel, rename its tab, or take the tab away. Everyone in the project sees it, and the chat shows a card with Undo. Use it when the owner asks for it.",
    inputSchema: {
      type: "object",
      properties: {
        artifact,
        name: {
          type: "string",
          description: `One or two words, at most ${PROJECT_TAB_NAME_LIMIT} characters.`,
        },
        icon: { type: "string", enum: ProjectIcon.literals },
        remove: { type: "boolean", description: "true takes the tab away. The page stays." },
      },
      required: ["artifact"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

const Args = Schema.Struct({
  artifact: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  prefix: Schema.optional(Schema.String),
  after: Schema.optional(Schema.String),
  value: Schema.optional(Schema.Unknown),
  name: Schema.optional(Schema.String),
  icon: Schema.optional(Schema.String),
  remove: Schema.optional(Schema.Boolean),
});

const ok = (text: string) => ({ text, isError: false });

const fail = (text: string) => ({ text, isError: true });

/** The data request of one tool call, or why there is none. */
const requestOf = (
  name: string,
  args: typeof Args.Type,
): ArtifactDataRequest | { readonly error: string } => {
  if (name === "data_list")
    return { op: "list", prefix: args.prefix ?? "", after: args.after ?? "", limit: LIST_LIMIT };

  if (args.key === undefined) return { error: "Give a key." };

  if (name === "data_get") return { op: "get", key: args.key };

  if (name === "data_delete") return { op: "delete", key: args.key };

  if (name === "data_set") {
    const json = args.value === undefined ? undefined : JSON.stringify(args.value);

    return json === undefined ? { error: "Give a value." } : { op: "set", key: args.key, json };
  }

  return { error: `No tool named ${name}.` };
};

/** Run one tool. Errors become tool results, so the agent can read and recover. */
export const callTool = (deps: Deps, call: ToolCall) =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(Args)(call.arguments ?? {});

    if (Option.isNone(decoded)) return fail("The arguments do not match the tool's schema.");

    const args = decoded.value;
    const id = args.artifact ?? "";

    if (!isArtifactId(id)) return fail("Give the artifact's id.");

    if (call.name === "artifact_read") {
      const text = yield* deps.read(id);

      if (text === null) return fail(`The project has no artifact ${id}.`);

      return ok(
        text.length > RESULT_LIMIT
          ? `${text.slice(0, RESULT_LIMIT)}\n[Cut at ${RESULT_LIMIT} characters.]`
          : text,
      );
    }

    if (call.name === "tab_set") {
      const name = tabNameOf(args.name ?? "");

      if (args.remove !== true && name === "") return fail("Give the tab a name.");

      const done = yield* deps.tab(id, args.remove === true ? null : { name, icon: args.icon });

      return done.ok ? ok(done.text) : fail(done.text);
    }

    const request = requestOf(call.name, args);

    if ("error" in request) return fail(request.error);

    const { known, reply } = yield* deps.run(id, request);

    if (!reply.ok) return fail(reply.message);

    if (request.op === "set")
      return ok(
        `Saved ${request.key}.${known ? "" : ` The project has no artifact ${id} yet: save its page with this id.`}`,
      );

    if (request.op === "delete") return ok(`Deleted ${request.key}.`);

    return ok(
      reply.json.length > RESULT_LIMIT
        ? `${reply.json.slice(0, RESULT_LIMIT)}\n[Cut at ${RESULT_LIMIT} characters. List with a prefix, or read one key.]`
        : reply.json,
    );
  });

const answer = (deps: Deps, request: Request) =>
  Effect.gen(function* () {
    if (request.id === undefined) return null;

    const reply = { jsonrpc: "2.0" as const, id: request.id };

    if (request.method === "initialize")
      return {
        ...reply,
        result: {
          protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "farstep-artifacts", version: "1.0.0" },
        },
      };

    if (request.method === "ping") return { ...reply, result: {} };

    if (request.method === "tools/list") return { ...reply, result: { tools: TOOLS } };

    if (request.method === "tools/call") {
      const result = yield* callTool(deps, {
        name: request.params?.name ?? "",
        arguments: request.params?.arguments,
      });

      return {
        ...reply,
        result: { content: [{ type: "text", text: result.text }], isError: result.isError },
      };
    }

    return {
      ...reply,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  });

const isBatch = (body: Body): body is ReadonlyArray<Request> => Array.isArray(body);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (deps: Deps, body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(deps, body);

    const answers = yield* Effect.forEach(body, (message) => answer(deps, message));
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
