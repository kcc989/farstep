import { Entry, type McpAppView, type McpInputAnswer } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import { McpSchema } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { MCP_HOST } from "./Box.ts";
import type * as Kv from "./Kv.ts";
import * as Mcp from "./Mcp.ts";
import * as Modern from "./McpModern.ts";

/**
 * A thread's MCP features beyond plain tool calls, for Mode A threads:
 * elicitation (multi round-trip input), long-running tasks, MCP Apps,
 * resources and templates, prompts, completion, logging, roots, sampling and
 * list_changed.
 * Every request goes through the project's gateway, so no token is here.
 *
 * Nothing blocks on the owner. A call that needs input stores what it needs,
 * shows a form in the transcript and tells the model; the answer retries the
 * call and sends the result to the agent as a new turn. Tasks are polled by a
 * durable callback and their results arrive the same way.
 */

const Json = Schema.JsonObject;

/** A tool as both client paths see it. */
const ToolInfo = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  inputSchema: Schema.optionalKey(Json),
  _meta: Schema.optionalKey(Json),
  /** Hints such as readOnlyHint; plan mode keeps only read-only tools. */
  annotations: Schema.optionalKey(Json),
});

type ToolInfo = typeof ToolInfo.Type;

export type McpTool = ToolInfo;

const ReadOnlyHints = Schema.Struct({ readOnlyHint: Schema.Literal(true) });

/** Whether the server says the tool changes nothing. */
export const isReadOnly = (tool: ToolInfo) =>
  Option.isSome(Schema.decodeUnknownOption(ReadOnlyHints)(tool.annotations));

const PendingInput = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  tool: ToolInfo,
  args: Json,
  /** call: retry tools/call with the answers. task: send them with tasks/update. */
  kind: Schema.Literals(["call", "task"]),
  requestState: Schema.NullOr(Schema.String),
  taskId: Schema.NullOr(Schema.String),
  keys: Schema.Array(Schema.String),
  rounds: Schema.Number,
  /** Answers given without the owner (roots/list), sent with the owner's. */
  presets: Schema.optionalKey(Schema.Record(Schema.String, Json)),
  /** The sampling/createMessage params per key, run once the owner approves. */
  sampling: Schema.optionalKey(Schema.Record(Schema.String, Json)),
});

type PendingInput = typeof PendingInput.Type;

const TrackedTask = Schema.Struct({
  taskId: Schema.String,
  server: Schema.String,
  tool: ToolInfo,
  args: Json,
  /** The status the owner last heard about, so input is asked once per round. */
  seen: Schema.String,
  startedAt: Schema.Number,
});

type TrackedTask = typeof TrackedTask.Type;

const StoredApp = Schema.Struct({
  appId: Schema.String,
  server: Schema.String,
  tool: ToolInfo,
  html: Schema.String,
  csp: Schema.Struct({
    connectDomains: Schema.Array(Schema.String),
    resourceDomains: Schema.Array(Schema.String),
    frameDomains: Schema.Array(Schema.String),
    baseUriDomains: Schema.Array(Schema.String),
  }),
  prefersBorder: Schema.Boolean,
  args: Json,
  result: Json,
});

const UiMeta = Schema.Struct({
  ui: Schema.optionalKey(
    Schema.Struct({
      csp: Schema.optionalKey(
        Schema.Struct({
          connectDomains: Schema.optionalKey(Schema.Array(Schema.String)),
          resourceDomains: Schema.optionalKey(Schema.Array(Schema.String)),
          frameDomains: Schema.optionalKey(Schema.Array(Schema.String)),
          baseUriDomains: Schema.optionalKey(Schema.Array(Schema.String)),
        }),
      ),
      prefersBorder: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

const ElicitForm = Schema.Struct({
  mode: Schema.optionalKey(Schema.Literal("form")),
  message: Schema.String,
  requestedSchema: Json,
});

const ElicitUrl = Schema.Struct({
  mode: Schema.Literal("url"),
  message: Schema.String,
  url: Schema.String,
});

/** Inline polling budget for a new task before it moves to the background. */
const INLINE_TASK_MS = 20_000;
const POLL_MS = 15_000;
const TASK_LIMIT_MS = 24 * 60 * 60 * 1000;
const MAX_INPUT_ROUNDS = 5;

const textOfBlob = (blob: string | Uint8Array) =>
  blob instanceof Uint8Array
    ? new TextDecoder().decode(blob)
    : Result.match(Base64.decode(blob), {
        onFailure: () => "",
        onSuccess: (bytes) => new TextDecoder().decode(bytes),
      });

/** Arguments as the Effect client's JSON type. Anything not JSON is dropped. */
const jsonArgs = (args: Modern.JsonObject) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.JsonObject)(args), () => ({}));

/** Open input requests in a thread's storage. */
export const openInputs = (kv: Effect.Success<typeof Kv.make>) =>
  kv.list(PendingInput, "mcpin:").pipe(Effect.map((rows) => rows.length));

export class McpThreadError extends Schema.TaggedError<McpThreadError>()("McpThreadError", {
  message: Schema.String,
}) {}

const fail = (message: string) => new McpThreadError({ message });

const newId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** One server's prompts, resources and templates, for the composer. */
export interface Catalog {
  readonly server: string;
  readonly prompts: ReadonlyArray<Modern.Prompt>;
  readonly resources: ReadonlyArray<Modern.Resource>;
  readonly templates: ReadonlyArray<Modern.ResourceTemplate>;
}

/** `@server:uri` mentions of the given servers in a message, at most 5. */
export const mentionsOf = (text: string, servers: ReadonlyArray<string>) => {
  const found: Array<{ readonly server: string; readonly uri: string }> = [];

  for (const match of text.matchAll(/(?:^|\s)@([\w.-]+):(\S+)/g)) {
    const [, server = "", uri = ""] = match;

    if (!servers.includes(server) || found.some((item) => item.uri === uri)) continue;

    found.push({ server, uri: uri.replace(/[.,;:!?)]+$/, "") });

    if (found.length === 5) break;
  }

  return found;
};

const LOUD = new Set<Modern.LogLevel>(["warning", "error", "critical", "alert", "emergency"]);

const CATALOG_MS = 60_000;

/** A list the server lacks, or could not give, is empty. */
const empty = <A>() => Effect.orElseSucceed((): ReadonlyArray<A> => []);

/** SDK values as this client's plain shapes; undefined fields drop out on the way. */
const plain = <S extends Schema.Codec<unknown, unknown>, A extends object>(schema: S) =>
  Effect.flatMap((value: ReadonlyArray<A>) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(JSON.stringify(value)),
  );

export interface Host<R> {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly fetcher: Effect.Effect<Mcp.GatewayFetcher, Mcp.McpError, R>;
  readonly append: (entry: Entry) => Effect.Effect<unknown, never, R>;
  /** Queue a turn for the agent with `text`, shown in the transcript as `shown`. */
  readonly enqueue: (
    requestId: string,
    text: string,
    shown: Entry,
  ) => Effect.Effect<void, never, R>;
  /** Run `pollTasks` again after a delay. */
  readonly schedulePoll: (afterMs: number) => Effect.Effect<void, never, R>;
  /** The thread's roots: its /workspace repositories, as file:// URIs. */
  readonly roots: Effect.Effect<
    ReadonlyArray<{ readonly uri: string; readonly name: string }>,
    never,
    R
  >;
  /** Run an approved sampling request on the thread's own credential and model. */
  readonly sample: (
    request: Modern.SamplingRequest,
  ) => Effect.Effect<{ readonly text: string; readonly model: string }, McpThreadError, R>;
  /** A server's tool list changed: the next turn should list tools again. */
  readonly toolsChanged: Effect.Effect<void, never, R>;
}

/** Characters of a result the model reads, and that a program (code mode) can work through. */
const RESULT_LIMIT = 60_000;

const PROGRAM_RESULT_LIMIT = 400_000;

const resultText = (name: string, tool: ToolInfo, result: Modern.JsonObject, program: boolean) => {
  const { isError, text } = Modern.textOfResult(result);

  if (program) return `${isError ? "error: " : ""}${text.slice(0, PROGRAM_RESULT_LIMIT)}`;

  return `${isError ? "error: " : ""}${text.slice(0, RESULT_LIMIT)}${Modern.appResourceOf(tool["_meta"]) === null ? "" : `\n(The ${name} app for this result is shown to the owner.)`}`;
};

const waitingText = (name: string, tool: ToolInfo) =>
  `The ${name} server needs input from the owner before ${tool.name} can finish. The owner has been asked in the thread. The result will arrive as a later message: do not call this tool again for the same request.`;

/** A note in place of a result that comes later. A program has no data to go on with: an error there. */
const later = (note: string, program: boolean) => (program ? `error: ${note}` : note);

/** A stored tool in the shape the Effect client wants back. */
const asLegacyTool = (tool: ToolInfo) =>
  Schema.decodeUnknownEffect(McpSchema.Tool)({ inputSchema: { type: "object" }, ...tool }).pipe(
    Effect.mapError(() => fail("bad tool")),
  );

export const make = <R>(host: Host<R>) => {
  const { kv } = host;

  /** Discovery result per server for this DO's lifetime. null: an older server. */
  const modernCache = new Map<string, boolean>();

  /** Prompts and resources per server, until a list_changed or a minute passes. */
  const catalogCache = new Map<string, { readonly at: number; readonly value: Catalog }>();

  /** Notices streamed during a request, handled by `flush` once it ends. */
  const notices: Array<{ readonly server: string; readonly notice: Modern.Notice }> = [];

  const shownLogs: Array<string> = [];

  const serverOf = (name: string) =>
    host.fetcher.pipe(
      Effect.map((fetcher): Modern.Server => ({
        client: HttpClient.make((request) => fetcher.fetch(request)),
        url: `http://${MCP_HOST}/${encodeURIComponent(name)}`,
        onNotice: (notice) => Effect.sync(() => notices.push({ server: name, notice })),
      })),
      Effect.mapError((cause) => fail(cause.message)),
    );

  /** Act on streamed notices: loud logs go in the transcript, list changes drop caches. */
  const flush = Effect.gen(function* () {
    const batch = notices.splice(0);
    let tools = false;

    for (const { server, notice } of batch) {
      if (notice.kind === "changed") {
        if (notice.list === "tools") tools = true;
        else catalogCache.delete(server);

        continue;
      }

      const line = `${server} (${notice.level}): ${notice.text}`;

      if (!LOUD.has(notice.level) || shownLogs.includes(line)) continue;

      shownLogs.push(line);

      if (shownLogs.length > 20) shownLogs.shift();

      yield* host.append(Entry.cases.Notice.make({ id: "", at: 0, text: line }));
    }

    if (tools) yield* host.toolsChanged;
  });

  const isModern = (name: string) =>
    Effect.gen(function* () {
      const cached = modernCache.get(name);

      if (cached !== undefined) return cached;

      const found = (yield* Modern.discover(yield* serverOf(name))) !== null;

      modernCache.set(name, found);

      return found;
    });

  /** Tools of one server, from whichever protocol it speaks. */
  const listTools = (name: string) =>
    Effect.gen(function* () {
      if (yield* isModern(name)) {
        const tools = yield* Modern.listTools(yield* serverOf(name)).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );

        return tools.map((tool): ToolInfo => tool);
      }

      const fetcher = yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message)));

      const tools = yield* Mcp.listTools(fetcher, name).pipe(
        Effect.mapError((cause) => fail(cause.message)),
      );

      return tools.flatMap((tool) => Option.toArray(Schema.decodeUnknownOption(ToolInfo)(tool)));
    });

  /** Fetch and keep an App's page, and show it in the transcript. */
  const showApp = (
    name: string,
    tool: ToolInfo,
    args: Modern.JsonObject,
    result: Modern.JsonObject,
  ) =>
    Effect.gen(function* () {
      const uri = Modern.appResourceOf(tool["_meta"]);

      if (uri === null || !uri.startsWith("ui://")) return;

      const contents = (yield* isModern(name))
        ? (yield* Modern.readResource(yield* serverOf(name), uri).pipe(
            Effect.mapError((cause) => fail(cause.message)),
          )).contents
        : (yield* Mcp.readResource(
            yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message))),
            name,
            uri,
          ).pipe(
            Effect.flatMap(Modern.decodeReadResult),
            Effect.mapError((cause) => fail(cause.message)),
          )).contents;

      const page = contents.find((item) => item.uri === uri) ?? contents[0];

      if (page === undefined) return;

      const html =
        "text" in page && page.text !== undefined
          ? page.text
          : "blob" in page && page.blob !== undefined
            ? textOfBlob(page.blob)
            : "";

      if (html === "") return;

      const ui = Option.getOrUndefined(Schema.decodeUnknownOption(UiMeta)(page["_meta"]))?.ui;
      const appId = newId("app");

      yield* kv.put(StoredApp, `mcpapp:${appId}`, {
        appId,
        server: name,
        tool,
        html: html.slice(0, 2_000_000),
        csp: {
          connectDomains: ui?.csp?.connectDomains ?? [],
          resourceDomains: ui?.csp?.resourceDomains ?? [],
          frameDomains: ui?.csp?.frameDomains ?? [],
          baseUriDomains: ui?.csp?.baseUriDomains ?? [],
        },
        prefersBorder: ui?.prefersBorder ?? true,
        args,
        result,
      });

      yield* host.append(
        Entry.cases.McpApp.make({ id: "", at: 0, appId, server: name, tool: tool.name }),
      );
    }).pipe(Effect.ignore);

  /**
   * Show the owner a form for the server's input requests. roots/list is
   * answered here without the owner. `asked` is false when nothing needs the
   * owner; `presets` then holds the answers to send at once.
   */
  const askOwner = (pending: PendingInput, requests: Modern.InputRequests) =>
    Effect.gen(function* () {
      const shown: Array<(typeof Entry.cases.McpInput.Type)["requests"][number]> = [];
      const presets: Record<string, Modern.JsonObject> = {};
      const sampling: Record<string, Modern.JsonObject> = {};

      for (const [key, request] of Object.entries(requests)) {
        if (request.method === "roots/list") {
          const roots = yield* host.roots;

          presets[key] = { roots: roots.map((root) => ({ uri: root.uri, name: root.name })) };
          continue;
        }

        if (request.method === "sampling/createMessage") {
          const params = Schema.decodeUnknownOption(Modern.SamplingRequest)(request.params);

          if (Option.isNone(params) || request.params === undefined) continue;

          const last = params.value.messages.at(-1);

          sampling[key] = request.params;
          shown.push({
            key,
            mode: "sampling",
            message: `${pending.server} asks to run a prompt on this thread's model (up to ${params.value.maxTokens ?? 1024} tokens): ${last === undefined ? "" : Modern.textOfSamplingContent(last.content).slice(0, 600)}`,
            url: null,
            schema: null,
          });
          continue;
        }

        if (request.method !== "elicitation/create") continue;

        const url = Schema.decodeUnknownOption(ElicitUrl)(request.params);

        if (Option.isSome(url)) {
          shown.push({
            key,
            mode: "url",
            message: url.value.message,
            url: url.value.url,
            schema: null,
          });
          continue;
        }

        const form = Schema.decodeUnknownOption(ElicitForm)(request.params);

        if (Option.isSome(form)) {
          shown.push({
            key,
            mode: "form",
            message: form.value.message,
            url: null,
            schema: JSON.stringify(form.value.requestedSchema),
          });
        }
      }

      if (shown.length === 0) return { asked: false, presets };

      yield* kv.put(PendingInput, `mcpin:${pending.id}`, {
        ...pending,
        keys: shown.map((item) => item.key),
        presets,
        sampling,
      });

      yield* host.append(
        Entry.cases.McpInput.make({
          id: "",
          at: 0,
          inputId: pending.id,
          server: pending.server,
          tool: pending.tool.name,
          requests: shown,
        }),
      );

      return { asked: true, presets };
    });

  const track = (name: string, tool: ToolInfo, args: Modern.JsonObject, task: Modern.Task) =>
    Effect.gen(function* () {
      yield* kv.put(TrackedTask, `mcptask:${task.taskId}`, {
        taskId: task.taskId,
        server: name,
        tool,
        args,
        seen: task.status,
        startedAt: Date.now(),
      });

      yield* host.schedulePoll(Math.max(5_000, task.pollIntervalMs ?? POLL_MS));
    });

  /** What a modern call came back as, turned into text for the model now. */
  const settle = (
    name: string,
    tool: ToolInfo,
    args: Modern.JsonObject,
    outcome: Modern.CallOutcome,
    rounds: number,
    program: boolean,
  ): Effect.Effect<string, McpThreadError, R | RuntimeContext> =>
    Effect.gen(function* () {
      if (outcome.kind === "complete") {
        if (!program) yield* showApp(name, tool, args, outcome.result);

        return resultText(name, tool, outcome.result, program);
      }

      if (outcome.kind === "input_required") {
        if (Object.keys(outcome.inputRequests).length === 0) {
          // State only: the server asks for an immediate retry.
          if (rounds >= MAX_INPUT_ROUNDS) return `error: ${name} kept asking for a retry.`;

          const retried = yield* Modern.callTool(yield* serverOf(name), tool, args, {
            inputResponses: {},
            requestState: outcome.requestState,
          }).pipe(Effect.mapError((cause) => fail(cause.message)));

          return yield* settle(name, tool, args, retried, rounds + 1, program);
        }

        const asked = yield* askOwner(
          {
            id: newId("in"),
            server: name,
            tool,
            args,
            kind: "call",
            requestState: outcome.requestState,
            taskId: null,
            keys: [],
            rounds,
          },
          outcome.inputRequests,
        );

        if (asked.asked) return later(waitingText(name, tool), program);

        if (Object.keys(asked.presets).length === 0)
          return `error: ${name} asked for a kind of input this client does not support.`;

        if (rounds >= MAX_INPUT_ROUNDS) return `error: ${name} kept asking for input.`;

        const answered = yield* Modern.callTool(yield* serverOf(name), tool, args, {
          inputResponses: asked.presets,
          requestState: outcome.requestState,
        }).pipe(Effect.mapError((cause) => fail(cause.message)));

        return yield* settle(name, tool, args, answered, rounds + 1, program);
      }

      // A task: poll briefly in place, then hand it to the background poller.
      const server = yield* serverOf(name);
      const deadline = Date.now() + INLINE_TASK_MS;
      let task = outcome.task;

      while (task.status === "working" && Date.now() < deadline) {
        yield* Effect.sleep(Math.min(Math.max(task.pollIntervalMs ?? 2_000, 1_000), 5_000));
        task = yield* Modern.getTask(server, task.taskId).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );
      }

      if (task.status === "completed") {
        const result = task.result ?? {};

        if (!program) yield* showApp(name, tool, args, result);

        return resultText(name, tool, result, program);
      }

      if (task.status === "failed") return `error: ${task.error?.message ?? "the task failed"}`;

      if (task.status === "cancelled") return "error: the task was cancelled";

      yield* track(name, tool, args, task);

      if (task.status === "input_required") {
        const asked = yield* askOwner(
          {
            id: newId("in"),
            server: name,
            tool,
            args,
            kind: "task",
            requestState: null,
            taskId: task.taskId,
            keys: [],
            rounds,
          },
          task.inputRequests ?? {},
        );

        if (asked.asked) return later(waitingText(name, tool), program);

        yield* Modern.updateTask(server, task.taskId, asked.presets).pipe(Effect.ignore);
        yield* kv.put(TrackedTask, `mcptask:${task.taskId}`, {
          taskId: task.taskId,
          server: name,
          tool,
          args,
          seen: "working",
          startedAt: Date.now(),
        });
      }

      return later(
        `${name} is running ${tool.name} as a long task (${task.taskId}${task.statusMessage === undefined ? "" : `: ${task.statusMessage}`}). Its result will arrive as a later message. Go on with other work, or end your turn.`,
        program,
      );
    });

  /**
   * One tool call from the model, or from a program it wrote. Always text: errors are text too.
   * A program gets the whole result, and its calls show no app pages: it may make many.
   */
  const call = (name: string, tool: ToolInfo, args: Modern.JsonObject, program: boolean) =>
    Effect.gen(function* () {
      if (yield* isModern(name)) {
        const outcome = yield* Modern.callTool(yield* serverOf(name), tool, args).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );

        return yield* settle(name, tool, args, outcome, 0, program);
      }

      const fetcher = yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message)));
      const legacyTool = yield* asLegacyTool(tool);

      const result = yield* Mcp.callToolRaw(fetcher, name, legacyTool, jsonArgs(args)).pipe(
        Effect.mapError((cause) => fail(cause.message)),
      );

      if (!program) yield* showApp(name, tool, args, result);

      return resultText(name, tool, result, program);
    }).pipe(Effect.catch((error) => Effect.succeed(`error: ${error.message}`)));

  /** Send a late result to the agent as a new turn. */
  const deliver = (requestId: string, name: string, tool: ToolInfo, text: string) =>
    host.enqueue(
      requestId,
      `Result of the ${name} tool ${tool.name}, which was waiting:\n${text}`,
      Entry.cases.Notice.make({
        id: "",
        at: 0,
        text: `${name} finished ${tool.name}. Sent the result to the agent.`,
      }),
    );

  /** A CreateMessageResult once the owner approved, else an error the server can read. */
  const samplingResponse = (action: string, params: Modern.JsonObject) =>
    Effect.gen(function* () {
      const declined: Modern.JsonObject = {
        error: { code: -1, message: "The owner declined the sampling request." },
      };

      if (action !== "accept") return declined;

      const request = Schema.decodeUnknownOption(Modern.SamplingRequest)(params);

      if (Option.isNone(request)) return declined;

      const sampled = yield* host.sample(request.value).pipe(Effect.result);

      if (Result.isFailure(sampled)) {
        const failed: Modern.JsonObject = {
          error: { code: -32603, message: sampled.failure.message },
        };

        return failed;
      }

      const result: Modern.JsonObject = {
        role: "assistant",
        content: { type: "text", text: sampled.success.text },
        model: sampled.success.model,
        stopReason: "endTurn",
      };

      return result;
    });

  /** One server's prompts, resources and templates. A list the server lacks is empty. */
  const serverCatalog = (name: string) =>
    Effect.gen(function* () {
      const cached = catalogCache.get(name);

      if (cached !== undefined && Date.now() - cached.at < CATALOG_MS) return cached.value;

      let value: Catalog;

      if (yield* isModern(name)) {
        const server = yield* serverOf(name);

        const [prompts, resources, templates] = yield* Effect.all(
          [
            Modern.listPrompts(server).pipe(empty<Modern.Prompt>()),
            Modern.listResources(server).pipe(empty<Modern.Resource>()),
            Modern.listResourceTemplates(server).pipe(empty<Modern.ResourceTemplate>()),
          ],
          { concurrency: 3 },
        );

        value = { server: name, prompts, resources, templates };
      } else {
        const fetcher = yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message)));

        const [prompts, resources] = yield* Effect.all(
          [
            Mcp.listPrompts(fetcher, name).pipe(
              plain(Schema.Array(Modern.Prompt)),
              empty<Modern.Prompt>(),
            ),
            Mcp.listResources(fetcher, name).pipe(
              plain(Schema.Array(Modern.Resource)),
              empty<Modern.Resource>(),
            ),
          ],
          { concurrency: 2 },
        );

        value = { server: name, prompts, resources, templates: [] };
      }

      catalogCache.set(name, { at: Date.now(), value });

      return value;
    });

  /** Prompts and resources of each server, for the composer's / and @ menus. */
  const catalog = (servers: ReadonlyArray<string>) =>
    Effect.forEach(
      servers,
      (name) =>
        serverCatalog(name).pipe(
          Effect.orElseSucceed((): Catalog => ({
            server: name,
            prompts: [],
            resources: [],
            templates: [],
          })),
        ),
      { concurrency: 4 },
    ).pipe(Effect.tap(() => flush));

  /** A prompt's messages as text, to put in the composer. */
  const prompt = (name: string, promptName: string, args: Readonly<Record<string, string>>) =>
    Effect.gen(function* () {
      if (yield* isModern(name)) {
        const result = yield* Modern.getPrompt(yield* serverOf(name), promptName, args).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );

        return Modern.textOfPrompt(result);
      }

      const fetcher = yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message)));

      const result = yield* Mcp.getPrompt(fetcher, name, promptName, args).pipe(
        Effect.flatMap(Modern.decodePromptResult),
        Effect.mapError((cause) => fail(cause.message)),
      );

      return Modern.textOfPrompt(result);
    }).pipe(Effect.tap(() => flush));

  /** Suggestions for a prompt argument or template variable. Older servers have none. */
  const complete = (
    name: string,
    ref: Modern.CompletionRef,
    argument: { readonly name: string; readonly value: string },
    context: Readonly<Record<string, string>>,
  ) =>
    Effect.gen(function* () {
      if (!(yield* isModern(name))) return [];

      return yield* Modern.complete(yield* serverOf(name), ref, argument, context);
    }).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.tap(() => flush),
    );

  /** A resource's contents as text for the model. */
  const read = (name: string, uri: string) =>
    Effect.gen(function* () {
      const contents = (yield* isModern(name))
        ? (yield* Modern.readResource(yield* serverOf(name), uri).pipe(
            Effect.mapError((cause) => fail(cause.message)),
          )).contents
        : (yield* Mcp.readResource(
            yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message))),
            name,
            uri,
          ).pipe(
            Effect.flatMap(Modern.decodeReadResult),
            Effect.mapError((cause) => fail(cause.message)),
          )).contents;

      return contents
        .map((item) =>
          item.text !== undefined
            ? item.text
            : `[${item.mimeType ?? "binary"} content at ${item.uri}, ${item.blob?.length ?? 0} base64 chars]`,
        )
        .join("\n")
        .slice(0, 60_000);
    }).pipe(Effect.tap(() => flush));

  /** The resources of every server, as text for the model's list tool. */
  const describeResources = (servers: ReadonlyArray<string>) =>
    catalog(servers).pipe(
      Effect.map((all) =>
        all
          .flatMap((item) => [
            ...item.resources.map(
              (resource) =>
                `${item.server}\t${resource.uri}\t${resource.title ?? resource.name}${resource.description === undefined ? "" : ` - ${resource.description}`}`,
            ),
            ...item.templates.map(
              (template) =>
                `${item.server}\t${template.uriTemplate}\t(template) ${template.title ?? template.name}${template.description === undefined ? "" : ` - ${template.description}`}`,
            ),
          ])
          .join("\n"),
      ),
      Effect.map((text) => (text === "" ? "No resources." : `server\turi\tname\n${text}`)),
    );

  /** A message with the resources it mentions as `@server:uri` added below it. */
  const expand = (text: string, servers: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const mentions = mentionsOf(text, servers);

      if (mentions.length === 0) return text;

      const blocks = yield* Effect.forEach(
        mentions,
        (mention) =>
          read(mention.server, mention.uri).pipe(
            Effect.map(
              (body) =>
                `<resource server="${mention.server}" uri="${mention.uri}">\n${body}\n</resource>`,
            ),
            Effect.catch((error) =>
              Effect.succeed(
                `<resource server="${mention.server}" uri="${mention.uri}" error="${error.message.replaceAll('"', "'")}" />`,
              ),
            ),
          ),
        { concurrency: 3 },
      );

      return `${text}\n\n${blocks.join("\n\n")}`;
    });

  /** The owner answered an McpInput. */
  const answer = (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(PendingInput, `mcpin:${inputId}`);

      if (Option.isNone(stored)) return yield* fail("This request was already answered.");

      const pending = stored.value;

      yield* kv.remove(`mcpin:${inputId}`);

      const actions = pending.keys.map((key) => answers[key]?.action ?? "cancel");
      const declined = actions.every((action) => action !== "accept");

      yield* host.append(
        Entry.cases.McpInputDone.make({
          id: "",
          at: 0,
          inputId,
          action: declined ? (actions[0] ?? "cancel") : "accept",
        }),
      );

      const given = yield* Effect.forEach(pending.keys, (key) =>
        Effect.gen(function* () {
          const reply = answers[key] ?? { action: "cancel" as const };
          const sampling = pending.sampling?.[key];

          if (sampling !== undefined)
            return [key, yield* samplingResponse(reply.action, sampling)] as const;

          const elicit: Modern.JsonObject =
            reply.content === undefined
              ? { action: reply.action }
              : { action: reply.action, content: reply.content };

          return [key, elicit] as const;
        }),
      );

      const responses: Modern.JsonObject = { ...pending.presets, ...Object.fromEntries(given) };

      const server = yield* serverOf(pending.server);

      if (pending.kind === "task" && pending.taskId !== null) {
        yield* Modern.updateTask(server, pending.taskId, responses).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );

        const task = yield* kv.get(TrackedTask, `mcptask:${pending.taskId}`);

        if (Option.isSome(task)) {
          yield* kv.put(TrackedTask, `mcptask:${pending.taskId}`, {
            ...task.value,
            seen: "working",
          });
        }

        yield* host.schedulePoll(2_000);

        return;
      }

      const outcome = yield* Modern.callTool(server, pending.tool, pending.args, {
        inputResponses: responses,
        requestState: pending.requestState,
      }).pipe(Effect.result);

      const text = Result.isFailure(outcome)
        ? `error: ${outcome.failure.message}`
        : pending.rounds >= MAX_INPUT_ROUNDS && outcome.success.kind === "input_required"
          ? `error: ${pending.server} kept asking for input.`
          : yield* settle(
              pending.server,
              pending.tool,
              pending.args,
              outcome.success,
              pending.rounds + 1,
              false,
            );

      // A new question or a background task: the agent hears about it when that settles.
      if (text === waitingText(pending.server, pending.tool) || text.includes("as a long task"))
        return;

      yield* deliver(`mcp:${inputId}`, pending.server, pending.tool, text);
    });

  /** Poll every tracked task once. Reschedules while any remain. */
  const pollTasks = Effect.gen(function* () {
    const tasks = yield* kv.list(TrackedTask, "mcptask:");
    let next = Number.POSITIVE_INFINITY;

    for (const [key, tracked] of tasks) {
      const outcome = yield* serverOf(tracked.server).pipe(
        Effect.flatMap((server) =>
          Modern.getTask(server, tracked.taskId).pipe(
            Effect.mapError((cause) => fail(cause.message)),
          ),
        ),
        Effect.result,
      );

      if (Result.isFailure(outcome)) {
        if (Date.now() - tracked.startedAt > TASK_LIMIT_MS) {
          yield* kv.remove(key);
          yield* deliver(
            `mcptask:${tracked.taskId}`,
            tracked.server,
            tracked.tool,
            `error: ${outcome.failure.message}`,
          );
        } else next = Math.min(next, POLL_MS * 4);

        continue;
      }

      const task = outcome.success;

      if (task.status === "completed" || task.status === "failed" || task.status === "cancelled") {
        yield* kv.remove(key);

        const text =
          task.status === "completed"
            ? resultText(tracked.server, tracked.tool, task.result ?? {}, false)
            : `error: ${task.error?.message ?? `the task was ${task.status}`}`;

        if (task.status === "completed")
          yield* showApp(tracked.server, tracked.tool, tracked.args, task.result ?? {});

        yield* deliver(`mcptask:${tracked.taskId}`, tracked.server, tracked.tool, text);
        continue;
      }

      if (task.status === "input_required" && tracked.seen !== "input_required") {
        yield* kv.put(TrackedTask, key, { ...tracked, seen: "input_required" });

        const asked = yield* askOwner(
          {
            id: newId("in"),
            server: tracked.server,
            tool: tracked.tool,
            args: tracked.args,
            kind: "task",
            requestState: null,
            taskId: tracked.taskId,
            keys: [],
            rounds: 0,
          },
          task.inputRequests ?? {},
        );

        if (!asked.asked) {
          yield* serverOf(tracked.server).pipe(
            Effect.flatMap((server) =>
              Modern.updateTask(server, tracked.taskId, asked.presets).pipe(
                Effect.mapError((cause) => fail(cause.message)),
              ),
            ),
            Effect.ignore,
          );
          yield* kv.put(TrackedTask, key, { ...tracked, seen: "working" });
          next = Math.min(next, 5_000);
        }
      }

      if (task.status === "working")
        next = Math.min(next, Math.max(5_000, task.pollIntervalMs ?? POLL_MS));
      else next = Math.min(next, POLL_MS * 4);
    }

    if (Number.isFinite(next)) yield* host.schedulePoll(next);
  });

  const app = (appId: string) =>
    kv.get(StoredApp, `mcpapp:${appId}`).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(fail("no such app")),
          onSome: (stored) =>
            Effect.succeed<McpAppView>({
              appId: stored.appId,
              server: stored.server,
              tool: stored.tool.name,
              html: stored.html,
              csp: stored.csp,
              prefersBorder: stored.prefersBorder,
              toolJson: JSON.stringify(stored.tool),
              inputJson: JSON.stringify(stored.args),
              resultJson: JSON.stringify(stored.result),
            }),
        }),
      ),
    );

  /** A request from an App to its own server: tools/call or resources/read. */
  const appRequest = (
    appId: string,
    method: "tools/call" | "resources/read",
    params: Modern.JsonObject,
  ) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(StoredApp, `mcpapp:${appId}`);

      if (Option.isNone(stored)) return yield* fail("no such app");

      const name = stored.value.server;
      const modern = yield* isModern(name);

      if (method === "resources/read") {
        const uri = Predicate.isString(params["uri"]) ? params["uri"] : "";

        if (modern) {
          return yield* Modern.readResource(yield* serverOf(name), uri).pipe(
            Effect.map((result): Modern.JsonObject => ({ contents: result.contents })),
            Effect.mapError((cause) => fail(cause.message)),
          );
        }

        return yield* Mcp.readResource(
          yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message))),
          name,
          uri,
        ).pipe(Effect.mapError((cause) => fail(cause.message)));
      }

      const toolName = Predicate.isString(params["name"]) ? params["name"] : "";

      const args = Option.getOrElse(
        Schema.decodeUnknownOption(Json)(params["arguments"]),
        () => ({}),
      );

      const tools = yield* listTools(name);
      const tool = tools.find((item) => item.name === toolName);

      if (tool === undefined) return yield* fail(`${name} has no tool ${toolName}`);

      if (!modern) {
        return yield* Mcp.callToolRaw(
          yield* host.fetcher.pipe(Effect.mapError((cause) => fail(cause.message))),
          name,
          yield* asLegacyTool(tool),
          jsonArgs(args),
        ).pipe(Effect.mapError((cause) => fail(cause.message)));
      }

      const outcome = yield* Modern.callTool(yield* serverOf(name), tool, args).pipe(
        Effect.mapError((cause) => fail(cause.message)),
      );

      // Apps get plain results only: input and tasks go through the agent's own calls.
      if (outcome.kind !== "complete") {
        return {
          content: [{ type: "text", text: `${toolName} needs the agent; ask in the thread.` }],
          isError: true,
        } satisfies Modern.JsonObject;
      }

      return outcome.result;
    });

  return {
    listTools,
    call: (name: string, tool: ToolInfo, args: Modern.JsonObject, program = false) =>
      call(name, tool, args, program).pipe(Effect.tap(() => flush)),
    answer: (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
      answer(inputId, answers).pipe(Effect.ensuring(flush)),
    pollTasks: pollTasks.pipe(Effect.ensuring(flush)),
    openInputs: openInputs(kv),
    app,
    appRequest,
    catalog,
    prompt,
    complete,
    read,
    describeResources,
    expand,
  };
};
