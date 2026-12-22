import { type ProjectFile, isTextFile, normalizeFilePath } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Body, Request, ToolCall } from "./MemoryMcp.ts";

/**
 * The built-in `files` MCP server: the project's files, for every thread of a project.
 * A thread with a workspace can also use curl (CONTEXT_HOST), which carries any bytes;
 * a chat with no workspace has only these tools.
 */

export const FILES_SERVER = "files";

/** Tools that change nothing: never asked about, and fine in plan mode. */
export const READ_TOOLS: ReadonlyArray<string> = [
  `mcp__${FILES_SERVER}__files_list`,
  `mcp__${FILES_SERVER}__files_read`,
];

/** Characters one read returns; the rest comes with `offset`. */
const READ_LIMIT = 50_000;

/** A larger file is not loaded into the Worker to be read. */
const READ_BYTES = 5_000_000;

const LIST_LIMIT = 500;

export interface Deps {
  readonly list: Effect.Effect<ReadonlyArray<ProjectFile>, never, RuntimeContext>;
  /** A file's text; null when its bytes are gone. */
  readonly read: (path: string) => Effect.Effect<string | null, never, RuntimeContext>;
  /** Save a text file. A string is why it was refused. */
  readonly write: (
    path: string,
    content: string,
  ) => Effect.Effect<string | null, never, RuntimeContext>;
}

const path = { type: "string", description: "Relative path, such as notes/plan.md." };

export const TOOLS = [
  {
    name: "files_list",
    description:
      "List the project's files, newest first: path, size, type and whether it is pinned.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Only files in this folder. Omit for all." },
        query: { type: "string", description: "Only paths that contain this text." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "files_read",
    description: `Read one text file of the project, ${READ_LIMIT} characters at a time.`,
    inputSchema: {
      type: "object",
      properties: {
        path,
        offset: { type: "number", description: "Start at this character. Omit for the start." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "files_write",
    description:
      "Create a text file in the project's files, or replace a whole one. Every thread and the owner see it. Save only what the owner asked for or a later thread needs.",
    inputSchema: {
      type: "object",
      properties: { path, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

const Args = Schema.Struct({
  path: Schema.optional(Schema.String),
  folder: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Number),
  content: Schema.optional(Schema.String),
});

const ok = (text: string) => ({ text, isError: false });
const fail = (text: string) => ({ text, isError: true });

const list = (deps: Deps, folder: string, query: string) =>
  Effect.gen(function* () {
    const prefix = folder.replace(/^\/+|\/+$/g, "");
    const wanted = query.trim().toLowerCase();

    const found = (yield* deps.list).filter(
      (file) =>
        (prefix === "" || file.path.startsWith(`${prefix}/`)) &&
        file.path.toLowerCase().includes(wanted),
    );

    if (found.length === 0) return ok("No files found.");

    const more = found.length - LIST_LIMIT;

    return ok(
      [
        ...found
          .slice(0, LIST_LIMIT)
          .map(
            (file) =>
              `- ${file.path} (${file.size} bytes, ${file.contentType}${file.pinned ? ", pinned" : ""})`,
          ),
        ...(more > 0 ? [`and ${more} more: narrow it with folder or query.`] : []),
      ].join("\n"),
    );
  });

const read = (deps: Deps, target: string, offset: number) =>
  Effect.gen(function* () {
    const file = (yield* deps.list).find((item) => item.path === target);

    if (file === undefined) return fail(`The project has no file ${target}.`);

    if (!isTextFile(file.path, file.contentType))
      return fail(
        `${target} is ${file.contentType}, not text. A thread with a workspace can download it.`,
      );

    if (file.size > READ_BYTES)
      return fail(`${target} is too large to read here (${file.size} bytes).`);

    const text = yield* deps.read(target);

    if (text === null) return fail(`The project has no file ${target}.`);

    const start = Math.max(0, Math.trunc(offset));
    const end = start + READ_LIMIT;

    if (start === 0 && text.length <= end) return ok(text);

    const next = end < text.length ? ` Read on with offset ${end}.` : "";

    return ok(
      `[Characters ${start} to ${Math.min(end, text.length)} of ${text.length}.${next}]\n${text.slice(start, end)}`,
    );
  });

/** Run one tool. Errors become tool results, so the agent can read and recover. */
export const callTool = (deps: Deps, call: ToolCall) =>
  Effect.gen(function* () {
    const decoded = Schema.decodeUnknownOption(Args)(call.arguments ?? {});

    if (Option.isNone(decoded)) return fail("The arguments do not match the tool's schema.");

    const args = decoded.value;

    if (call.name === "files_list") return yield* list(deps, args.folder ?? "", args.query ?? "");

    const target = normalizeFilePath(args.path ?? "");

    if (target === null) return fail("Give a relative path, such as notes/plan.md.");

    if (call.name === "files_read") return yield* read(deps, target, args.offset ?? 0);

    if (call.name === "files_write") {
      if (args.content === undefined) return fail("Give content.");

      // Skills, hooks and settings change how agents run: not from a tool any chat has.
      if (target === ".claude" || target.startsWith(".claude/"))
        return fail("Files under .claude/ cannot be changed with this tool.");

      const refused = yield* deps.write(target, args.content);

      return refused === null ? ok(`Saved ${target}.`) : fail(refused);
    }

    return fail(`No tool named ${call.name}.`);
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
          serverInfo: { name: "farstep-files", version: "1.0.0" },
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
