import type { PendingMemory } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as AgentMemory from "./AgentMemory.ts";
import type * as Git from "./Git.ts";
import * as Memory from "./Memory.ts";
import type * as MemoryRepo from "./MemoryRepo.ts";

/**
 * The built-in `memory` MCP server. Every thread reaches it like any MCP server
 * (Mode A through the gateway loopback, Mode B at mcp.farstep.internal/memory), so
 * agents read and change memory on demand instead of only through the prompt.
 * It speaks the stateless JSON form of MCP's streamable HTTP transport.
 */

/** Who is calling: the thread behind the MCP request. */
export interface Caller {
  readonly projectId: string;
  readonly threadId: string;
  readonly threadTitle: string;
  /** Worker changes to general memory wait for the owner. */
  readonly worker: boolean;
}

export interface Deps {
  readonly caller: Caller;
  /** The scopes this thread has. A shared project has no general memory: that is one person's. */
  readonly scopes: ReadonlyArray<Memory.MemoryScope>;
  readonly open: (
    scope: Memory.MemoryScope,
  ) => Effect.Effect<MemoryRepo.Repo, MemoryRepo.MemoryError, RuntimeContext>;
  readonly author: MemoryRepo.Author;
  readonly propose: (change: PendingMemory) => Effect.Effect<void, never, RuntimeContext>;
  /** Agent Memory's answer from one scope's profile; null when it is off or has nothing. */
  readonly recall: (
    scope: Memory.MemoryScope,
    query: string,
  ) => Effect.Effect<AgentMemory.RecallResult | null>;
}

const scopeProperty: PropertySchema = {
  type: "string",
  enum: ["general", "project"],
  description:
    "general: about the owner, shared by every project and chat. project: this project only.",
};

const pathProperty: PropertySchema = {
  type: "string",
  description: "Relative Markdown path, such as MEMORY.md or people/casey.md.",
};

interface PropertySchema {
  readonly type: "string";
  readonly description?: string;
  readonly enum?: ReadonlyArray<string>;
}

const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, PropertySchema>>,
  required: ReadonlyArray<string>,
  readOnly: boolean,
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: readOnly, destructiveHint: name === "memory_delete" },
});

export const TOOLS = [
  tool(
    "memory_view",
    "List the files of one memory scope with a summary of each, or show one file with line numbers.",
    { scope: scopeProperty, path: { ...pathProperty, description: "Omit to list the files." } },
    ["scope"],
    true,
  ),
  tool(
    "memory_search",
    "Find lines in memory that contain every word of the query. Searches both scopes unless one is named.",
    {
      query: { type: "string" },
      scope: { ...scopeProperty, description: "Omit to search both." },
    },
    ["query"],
    true,
  ),
  tool(
    "memory_recall",
    'Ask memory a question in plain language, such as "how does the owner want pull requests?". Answers from what earlier threads learned, then from the files.',
    {
      query: { type: "string" },
      scope: { ...scopeProperty, description: "Omit to ask both." },
    },
    ["query"],
    true,
  ),
  tool(
    "memory_create",
    "Create a file, or replace a whole file. Prefer memory_str_replace or memory_append for small changes.",
    { scope: scopeProperty, path: pathProperty, content: { type: "string" } },
    ["scope", "path", "content"],
    false,
  ),
  tool(
    "memory_str_replace",
    "Replace one exact passage of a file. old_str must occur exactly once.",
    {
      scope: scopeProperty,
      path: pathProperty,
      old_str: { type: "string" },
      new_str: { type: "string" },
    },
    ["scope", "path", "old_str", "new_str"],
    false,
  ),
  tool(
    "memory_append",
    "Add text at the end of a file, on a new line. Creates the file if it is missing.",
    { scope: scopeProperty, path: pathProperty, text: { type: "string" } },
    ["scope", "path", "text"],
    false,
  ),
  tool(
    "memory_delete",
    "Delete a file that is wrong or no longer useful. Remove its line from MEMORY.md too.",
    { scope: scopeProperty, path: pathProperty },
    ["scope", "path"],
    false,
  ),
  tool(
    "memory_history",
    "Show recent changes to one file, or to the whole scope: when, by whom, and what.",
    { scope: scopeProperty, path: { ...pathProperty, description: "Omit for the whole scope." } },
    ["scope"],
    true,
  ),
];

const Args = Schema.Struct({
  scope: Schema.optional(Memory.MemoryScope),
  path: Schema.optional(Schema.String),
  query: Schema.optional(Schema.String),
  content: Schema.optional(Schema.String),
  old_str: Schema.optional(Schema.String),
  new_str: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
});

type Args = typeof Args.Type;

interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}

const ok = (text: string): ToolResult => ({ text, isError: false });
const fail = (text: string): ToolResult => ({ text, isError: true });

const SEARCH_LIMIT = 40;

const view = (deps: Deps, scope: Memory.MemoryScope, path: string | undefined) =>
  Effect.gen(function* () {
    const repo = yield* deps.open(scope);

    if (path !== undefined && path !== "") {
      const content = yield* repo.read(path);

      if (content === null) return fail(`${scope} memory has no file ${path}.`);

      return ok(`${scope} memory ${path}:\n${Memory.numbered(content)}`);
    }

    const files = yield* repo.files;

    if (files.length === 0) return ok(`${scope} memory is empty.`);

    return ok(
      [
        `${scope} memory, ${files.length} files:`,
        ...files.map(
          (file) =>
            `- ${file.path} (${file.content.length} chars): ${Memory.summaryOf(file.content)}`,
        ),
      ].join("\n"),
    );
  });

const searchAll = (deps: Deps, query: string, only: Memory.MemoryScope | undefined) =>
  Effect.gen(function* () {
    const scopes: ReadonlyArray<Memory.MemoryScope> = only === undefined ? deps.scopes : [only];

    const hits: Array<Memory.SearchHit> = [];

    for (const scope of scopes) {
      const repo = yield* deps.open(scope);

      hits.push(...Memory.search(scope, yield* repo.files, query, SEARCH_LIMIT - hits.length));
    }

    if (hits.length === 0) return ok(`No memory line matches "${query}".`);

    return ok(hits.map((hit) => `${hit.scope}/${hit.path}:${hit.line}: ${hit.text}`).join("\n"));
  });

/**
 * One change to one file: check it, then commit it, or for a worker in general
 * memory, queue it for the owner.
 */
const write = (
  deps: Deps,
  scope: Memory.MemoryScope,
  path: string,
  verb: string,
  next: (current: string | null) => Memory.Resolved | { readonly ok: true; readonly content: null },
) =>
  Effect.gen(function* () {
    if (!Memory.isMemoryPath(path)) return fail(Memory.refusal([], { path, content: null }) ?? "");

    const repo = yield* deps.open(scope);
    const message = `${verb} ${path}`;

    if (scope === "general" && deps.caller.worker) {
      const current = yield* repo.read(path);
      const resolved = next(current);

      if (!resolved.ok) return fail(resolved.reason);

      const why = Memory.refusal(yield* repo.list, { path, content: resolved.content });

      if (why !== null) return fail(why);

      yield* deps.propose({
        id: `pm_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        path,
        content: resolved.content,
        previous: current,
        message,
        projectId: deps.caller.projectId,
        threadId: deps.caller.threadId,
        threadTitle: deps.caller.threadTitle,
        at: Date.now(),
      });

      return ok(
        `Queued for the owner's approval: ${message} in general memory. General memory reaches every project, so changes from worker threads wait for the owner. Carry on; do not ask again.`,
      );
    }

    let refused: string | null = null;

    const commit = yield* repo.change(
      [path],
      (current) => {
        const resolved = next(current.get(path) ?? null);

        if (!resolved.ok) {
          refused = resolved.reason;

          return Effect.succeed<ReadonlyArray<Git.FileChange>>([]);
        }

        return repo.list.pipe(
          Effect.map((all): ReadonlyArray<Git.FileChange> => {
            refused = Memory.refusal(all, { path, content: resolved.content });

            return refused === null ? [{ path, content: resolved.content }] : [];
          }),
        );
      },
      message,
      deps.author,
    );

    if (refused !== null) return fail(refused);

    if (commit === null) return ok(`No change: ${path} already says that.`);

    return ok(`Saved: ${message} in ${scope} memory (commit ${commit.slice(0, 8)}).`);
  });

const history = (deps: Deps, scope: Memory.MemoryScope, path: string | undefined) =>
  Effect.gen(function* () {
    const repo = yield* deps.open(scope);
    const versions = yield* repo.history(path === undefined || path === "" ? null : path, 20);

    if (versions.length === 0) return ok("No changes yet.");

    return ok(
      versions
        .map(
          (version) =>
            `${new Date(version.at).toISOString()} ${version.author}: ${version.message} (${version.commit.slice(0, 8)})`,
        )
        .join("\n"),
    );
  });

const missing = (field: string) => fail(`Give ${field}.`);

const RECALL_LIMIT = 12;

/** Agent Memory's answer, then the file lines that fit the question best. */
const recallAll = (deps: Deps, query: string, only: Memory.MemoryScope | undefined) =>
  Effect.gen(function* () {
    const scopes: ReadonlyArray<Memory.MemoryScope> = only === undefined ? deps.scopes : [only];

    const parts: Array<string> = [];

    for (const scope of scopes) {
      const answer = yield* deps.recall(scope, query);

      if (answer !== null && answer.answer.trim() !== "")
        parts.push(`${scope} memory recalls: ${answer.answer.trim()}`);
    }

    for (const scope of scopes) {
      const repo = yield* deps.open(scope);
      const hits = Memory.rank(scope, yield* repo.files, query, RECALL_LIMIT);

      if (hits.length > 0)
        parts.push(
          `Lines in ${scope} memory:\n${hits.map((hit) => `${hit.path}:${hit.line}: ${hit.text}`).join("\n")}`,
        );
    }

    return ok(parts.length === 0 ? "Memory has nothing on that." : parts.join("\n\n"));
  });

/** A tools/call request: the tool's name and its arguments as the model wrote them. */
export const ToolCall = Schema.Struct({
  name: Schema.String,
  arguments: Schema.optional(Schema.Unknown),
});

export type ToolCall = typeof ToolCall.Type;

/** Run one tool. Errors become tool results, so the agent can read and recover. */
export const callTool = (deps: Deps, call: ToolCall) =>
  Effect.gen(function* () {
    const name = call.name;
    const decoded = Schema.decodeUnknownOption(Args)(call.arguments ?? {});

    if (Option.isNone(decoded)) return fail("The arguments do not match the tool's schema.");

    const args: Args = decoded.value;
    const scope = args.scope;

    if (name === "memory_search")
      return args.query === undefined
        ? missing("query")
        : yield* searchAll(deps, args.query, scope);

    if (name === "memory_recall")
      return args.query === undefined
        ? missing("query")
        : yield* recallAll(deps, args.query, scope);

    if (scope === undefined) return missing("scope");

    if (name === "memory_view") return yield* view(deps, scope, args.path);

    if (name === "memory_history") return yield* history(deps, scope, args.path);

    const path = args.path ?? "";

    if (name === "memory_create") {
      const content = args.content;

      if (content === undefined) return missing("content");

      return yield* write(deps, scope, path, "write", () => ({ ok: true, content }));
    }

    if (name === "memory_str_replace") {
      const oldText = args.old_str;

      if (oldText === undefined) return missing("old_str");

      return yield* write(deps, scope, path, "edit", (current) =>
        Memory.replaceOnce(path, current, oldText, args.new_str ?? ""),
      );
    }

    if (name === "memory_append") {
      const text = args.text;

      if (text === undefined) return missing("text");

      return yield* write(deps, scope, path, "append to", (current) => ({
        ok: true,
        content: Memory.appendTo(current, text),
      }));
    }

    if (name === "memory_delete")
      return yield* write(deps, scope, path, "delete", (current) =>
        current === null
          ? { ok: false, reason: `${scope} memory has no file ${path}.` }
          : { ok: true, content: null },
      );

    return fail(`No tool named ${name}.`);
  }).pipe(Effect.catch((error) => Effect.succeed(fail(`Memory is unavailable: ${error.message}`))));

export const Request = Schema.Struct({
  jsonrpc: Schema.optional(Schema.String),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      arguments: Schema.optional(Schema.Unknown),
      protocolVersion: Schema.optional(Schema.String),
    }),
  ),
});

export type Request = typeof Request.Type;

/** A POSTed body: one message or a batch. Parse it with this before calling handle. */
export const Body = Schema.Union([Request, Schema.Array(Request)]);

export type Body = typeof Body.Type;

type Response = { readonly jsonrpc: "2.0"; readonly id: string | number | null } & (
  | { readonly result: object }
  | { readonly error: { readonly code: number; readonly message: string } }
);

const PROTOCOL = "2025-06-18";

/** The answer to a body that is not JSON-RPC. */
export const invalidRequest: Response = {
  jsonrpc: "2.0",
  id: null,
  error: { code: -32600, message: "Invalid request" },
};

/** Answer one JSON-RPC message; null for a notification, which gets no answer. */
const answer = (deps: Deps, request: Request) =>
  Effect.gen(function* () {
    const id = request.id ?? null;

    if (request.id === undefined) return null;

    if (request.method === "initialize")
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: request.params?.protocolVersion ?? PROTOCOL,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "farstep-memory", version: "1.0.0" },
          instructions: "General and project memory. View before a task; save lasting facts.",
        },
      } satisfies Response;

    if (request.method === "ping") return { jsonrpc: "2.0", id, result: {} } satisfies Response;

    if (request.method === "tools/list")
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } } satisfies Response;

    if (request.method === "tools/call") {
      const result = yield* callTool(deps, {
        name: request.params?.name ?? "",
        arguments: request.params?.arguments,
      });

      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: result.text }], isError: result.isError },
      } satisfies Response;
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    } satisfies Response;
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
