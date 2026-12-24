import { Entry, type McpAppView, type McpInputAnswer } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Result from "effect/Result";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { MCP_HOST } from "./Box.ts";
import type { Verdict } from "./Approvals.ts";
import type * as Kv from "./Kv.ts";
import type * as Mcp from "./Mcp.ts";
import * as Legacy from "./McpLegacy.ts";
import * as Modern from "./McpModern.ts";
import * as Skills from "./McpSkills.ts";

/**
 * A thread's MCP features beyond plain tool calls: elicitation (multi round-trip input), long-running tasks, MCP Apps,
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
  /** Hints such as readOnlyHint. */
  annotations: Schema.optionalKey(Json),
});

type ToolInfo = typeof ToolInfo.Type;

export type McpTool = ToolInfo;

const PendingInput = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  tool: ToolInfo,
  args: Json,
  /**
   * call: retry tools/call with the answers. task: send them with tasks/update.
   * stream: an older server waits for them on a call that is still open.
   * skill: the owner approves a skill, which then loads.
   */
  kind: Schema.Literals(["call", "task", "stream", "skill"]),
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

/** A skill that the owner approved in this chat, with the entry it was approved from. */
const HeldSkill = Schema.Struct({ server: Schema.String, skill: Skills.Skill });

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

/**
 * An open call whose result comes to the agent as a later turn. The call itself runs in
 * this object's memory; the record tells a restarted object that the call was lost.
 */
const LateCall = Schema.Struct({
  id: Schema.String,
  server: Schema.String,
  tool: ToolInfo,
});

type LateCall = typeof LateCall.Type;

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

/** How long a CLI waits for one call before the thread promises the result for later. */
const SOON_MS = 50_000;

/** How long an older server's open call waits for the owner. */
const OWNER_WAIT_MS = 30 * 60 * 1000;

/** How often the poller runs while a late call is open, which also keeps the object up. */
const LATE_CHECK_MS = 30_000;

const textOfBlob = (blob: string | Uint8Array) =>
  blob instanceof Uint8Array
    ? new TextDecoder().decode(blob)
    : Result.match(Base64.decode(blob), {
        onFailure: () => "",
        onSuccess: (bytes) => new TextDecoder().decode(bytes),
      });

/** Open input requests in a thread's storage. */
export const openInputs = (kv: Effect.Success<typeof Kv.make>) =>
  kv.list(PendingInput, "mcpin:").pipe(Effect.map((rows) => rows.map(([, input]) => input)));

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
const CATALOG_MAX_MS = 60 * 60 * 1000;

/** A list the server lacks, or could not give, is empty. */
const empty = <A>() => Effect.orElseSucceed((): ReadonlyArray<A> => []);

export interface Host<R> {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly fetcher: Effect.Effect<Mcp.GatewayFetcher, Mcp.McpError, R>;
  /** The tools of a server that the project lets through, or null for all. The Api refuses the others. */
  readonly allowed: (server: string) => Effect.Effect<ReadonlyArray<string> | null, never, R>;
  readonly append: (entry: Entry) => Effect.Effect<unknown, never, R>;
  /** Queue a turn for the agent with `text`, shown in the transcript as `shown`. */
  readonly enqueue: (
    requestId: string,
    text: string,
    shown: Entry,
  ) => Effect.Effect<void, never, R>;
  /** Whether the page of an App may call this tool of its server now, by the chat's controls. */
  readonly gateApp: (
    appId: string,
    server: string,
    tool: string,
    input: string,
  ) => Effect.Effect<Verdict, never, R>;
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

/** Gets the whole CallToolResult when a call finishes at once (for the CLI bridge). */
export type ResultSink = (result: Modern.JsonObject) => void;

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

const runningText = (name: string, tool: ToolInfo) =>
  `${name} is still running ${tool.name}. Its result will arrive as a later message. Go on with other work, or end your turn: do not call this tool again for the same request.`;

/** Whether a call's text only says that its result comes later. */
const isLater = (name: string, tool: ToolInfo, text: string) =>
  [waitingText(name, tool), `${name} is running ${tool.name} as a long task (`].some((note) =>
    text.replace(/^error: /, "").startsWith(note),
  );

/** Marks this client's own `load_skill` tool, so a server's tool of that name stays its own. */
const SKILL_MARK = "farstep/skills";

/** The one request of an open stream in its PendingInput. */
const STREAM_KEY = "request";

const ReplyError = Schema.Struct({
  error: Schema.Struct({ code: Schema.Number, message: Schema.String }),
});

const failed = (cause: { readonly message: string }) => fail(cause.message);

const legacyRead = (uri: string) => (session: Legacy.Session) =>
  Legacy.readResource(session, uri).pipe(
    Effect.flatMap((result) =>
      Modern.decodeReadResult(result).pipe(Effect.mapError(Legacy.unexpected)),
    ),
  );

export const make = <R>(host: Host<R>) => {
  const { kv } = host;

  /** Whether a server speaks 2026-07-28, once known for sure. */
  const modernCache = new Map<string, boolean>();

  /** Servers that offer skills. */
  const skillServers = new Set<string>();

  /** Prompts and resources per server, until a list_changed or their time passes. */
  const catalogCache = new Map<string, { readonly until: number; readonly value: Catalog }>();

  /** The open session per older server. */
  const sessions = new Map<string, Legacy.Session>();

  /** Late calls that run in this object now, and the answers that open streams wait for. */
  const running = new Set<string>();
  const waiting = new Map<string, Deferred.Deferred<Modern.JsonObject>>();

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

      const discovered = yield* Modern.discover(yield* serverOf(name));
      const found = discovered !== null;

      if (discovered?.extensions.includes(Modern.SKILLS)) skillServers.add(name);

      // A server that did not answer may be down, not old: that is known once it opens a session.
      if (found) modernCache.set(name, true);

      return found;
    });

  /** Use an older server's session: the open one, or a new one when there is none or it ended. */
  const withLegacy = <A>(
    name: string,
    use: (session: Legacy.Session) => Effect.Effect<A, Legacy.LegacyError>,
  ) =>
    Effect.gen(function* () {
      const opened = Effect.gen(function* () {
        const session = yield* Legacy.open(yield* serverOf(name));

        sessions.set(name, session);
        modernCache.set(name, false);

        return session;
      });

      const known = sessions.get(name);

      if (known === undefined) return yield* use(yield* opened);

      return yield* use(known).pipe(
        Effect.catchTag("LegacyError", (error) => {
          if (!Legacy.isGone(known, error)) return Effect.fail(error);

          if (sessions.get(name) === known) sessions.delete(name);

          return Effect.flatMap(opened, use);
        }),
      );
    });

  /** One read from a server, by whichever protocol it speaks. */
  const either = <A>(
    name: string,
    modern: (server: Modern.Server) => Effect.Effect<A, Modern.McpModernError>,
    legacy: (session: Legacy.Session) => Effect.Effect<A, Legacy.LegacyError>,
  ) =>
    Effect.gen(function* () {
      return (yield* isModern(name))
        ? yield* modern(yield* serverOf(name)).pipe(Effect.mapError(failed))
        : yield* withLegacy(name, legacy).pipe(Effect.mapError(failed));
    });

  /** The approved skill whose folder a file is in, if any. */
  const heldFor = (name: string, uri: string) =>
    kv.list(HeldSkill, `mcpskill:${name}|`).pipe(
      Effect.map(
        (rows) =>
          rows
            .map(([, held]) => held.skill)
            .filter((skill) => uri.startsWith(Skills.rootOf(skill)))
            // A skill inside another one: the inner folder is the file's own.
            .toSorted((left, right) => right.uri.length - left.uri.length)[0] ?? null,
      ),
    );

  /** A resource's contents as the server gave them. A file of an approved skill is checked. */
  const contentsOf = (name: string, uri: string) =>
    Effect.gen(function* () {
      const { contents } = yield* either(
        name,
        (server) => Modern.readResource(server, uri),
        legacyRead(uri),
      );

      const held = skillServers.has(name) ? yield* heldFor(name, uri) : null;

      if (held === null || held.resources === "dynamic") return contents;

      const file = held.resources.find((item) => item.uri === uri);
      const content = contents[0];

      if (
        file === undefined ||
        content === undefined ||
        !(yield* Skills.verified(file, content)) ||
        (uri === held.uri && !Skills.sameFrontmatter(held, content.text ?? ""))
      ) {
        return yield* fail(
          `${uri} is not the file that the owner approved with the skill ${Skills.nameOf(held)}. The skill may have changed: load ${held.uri} again to ask for a new approval.`,
        );
      }

      return contents;
    });

  /** Tools of one server, from whichever protocol it speaks. */
  const listTools = (name: string) =>
    Effect.gen(function* () {
      const tools = yield* either(name, Modern.listTools, Legacy.listTools);
      const allowed = yield* host.allowed(name);

      const own = tools
        .filter((tool) => allowed === null || allowed.includes(tool.name))
        .map((tool): ToolInfo => tool);

      if (!skillServers.has(name) || own.some((tool) => tool.name === Skills.TOOL)) return own;

      const skills = yield* Modern.listSkills(yield* serverOf(name)).pipe(
        Effect.orElseSucceed((): ReadonlyArray<Skills.Skill> => []),
      );

      // Also with an empty list: a server may name a skill in its instructions only.
      const loader: ToolInfo = {
        name: Skills.TOOL,
        description: Skills.describe(skills),
        inputSchema: {
          type: "object",
          properties: { uri: { type: "string", description: "Such as skill://name/SKILL.md" } },
          required: ["uri"],
        },
        annotations: { readOnlyHint: true },
        _meta: { [SKILL_MARK]: true },
      };

      return [...own, loader];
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

      const contents = yield* contentsOf(name, uri);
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
    sink?: ResultSink,
  ): Effect.Effect<string, McpThreadError, R | RuntimeContext> =>
    Effect.gen(function* () {
      if (outcome.kind === "complete") {
        if (!program) yield* showApp(name, tool, args, outcome.result);

        sink?.(outcome.result);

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

          return yield* settle(name, tool, args, retried, rounds + 1, program, sink);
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

        return yield* settle(name, tool, args, answered, rounds + 1, program, sink);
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

        sink?.(result);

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
        const refused: Modern.JsonObject = {
          error: { code: -32603, message: sampled.failure.message },
        };

        return refused;
      }

      const result: Modern.JsonObject = {
        role: "assistant",
        content: { type: "text", text: sampled.success.text },
        model: sampled.success.model,
        stopReason: "endTurn",
      };

      return result;
    });

  /** Take back the forms of a call that ended without their answers. */
  const withdraw = (inputs: ReadonlyArray<string>) =>
    Effect.forEach(
      inputs,
      (inputId) =>
        Effect.gen(function* () {
          waiting.delete(inputId);

          if (Option.isNone(yield* kv.get(PendingInput, `mcpin:${inputId}`))) return;

          yield* kv.remove(`mcpin:${inputId}`);
          yield* host.append(
            Entry.cases.McpInputDone.make({ id: "", at: 0, inputId, action: "cancel" }),
          );
        }),
      { discard: true },
    );

  /**
   * Run a call apart from its caller. The caller gets the result, or `promise`'s note as
   * soon as that comes first; the result then goes to the agent as a new turn.
   */
  const detached = (
    name: string,
    tool: ToolInfo,
    promise: Effect.Effect<string>,
    inputs: ReadonlyArray<string>,
    run: Effect.Effect<string, never, R | RuntimeContext>,
  ) =>
    Effect.gen(function* () {
      const id = newId("late");
      const done = yield* Deferred.make<string>();
      let late = false;

      yield* run.pipe(
        Effect.flatMap((text) =>
          Effect.gen(function* () {
            running.delete(id);

            if (!late) {
              yield* Deferred.succeed(done, text);

              return;
            }

            yield* withdraw(inputs);
            yield* kv.remove(`mcplate:${id}`);

            if (!isLater(name, tool, text)) yield* deliver(`mcplate:${id}`, name, tool, text);

            yield* flush;
          }),
        ),
        Effect.forkDetach,
      );

      const first = yield* Effect.race(
        Deferred.await(done),
        promise.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              late = true;
              running.add(id);
            }),
          ),
        ),
      );

      // The call may have ended while the note won the race.
      if (Deferred.isDoneUnsafe(done)) {
        running.delete(id);

        return yield* Deferred.await(done);
      }

      if (late) {
        yield* kv.put(LateCall, `mcplate:${id}`, { id, server: name, tool });

        // The call may also have ended, and been delivered, during that write.
        if (running.has(id)) yield* host.schedulePoll(LATE_CHECK_MS);
        else yield* kv.remove(`mcplate:${id}`);
      }

      return first;
    });

  /**
   * tools/call on an older server. The server may ask for input while the call is open: the
   * owner gets a form, the call stays open for the answer, and the result comes as a new turn.
   */
  const legacyCall = (
    name: string,
    tool: ToolInfo,
    args: Modern.JsonObject,
    program: boolean,
    sink?: ResultSink,
    rounds = 0,
  ): Effect.Effect<string, never, R | RuntimeContext> =>
    Effect.gen(function* () {
      const context = yield* Effect.context<R | RuntimeContext>();
      const asked = yield* Deferred.make<string>();
      const inputs: Array<string> = [];

      const pending = (kind: "call" | "stream"): PendingInput => ({
        id: newId("in"),
        server: name,
        tool,
        args,
        kind,
        requestState: null,
        taskId: null,
        keys: [],
        rounds,
      });

      const onRequest: Legacy.ServerRequestHandler = (method, params) =>
        Effect.gen(function* () {
          const input = pending("stream");
          const answered = yield* Deferred.make<Modern.JsonObject>();

          waiting.set(input.id, answered);
          inputs.push(input.id);

          const shown = yield* askOwner(input, { [STREAM_KEY]: { method, params } });

          if (!shown.asked) {
            waiting.delete(input.id);

            const preset = shown.presets[STREAM_KEY];

            return preset === undefined
              ? { error: { code: -32601, message: `Not supported: ${method}` } }
              : { result: preset };
          }

          yield* Deferred.succeed(asked, later(waitingText(name, tool), program));

          const reply = yield* Deferred.await(answered).pipe(Effect.timeoutOption(OWNER_WAIT_MS));

          if (Option.isNone(reply)) {
            yield* withdraw([input.id]);

            return { result: { action: "cancel" } };
          }

          const error = Schema.decodeUnknownOption(ReplyError)(reply.value);

          return Option.isSome(error) ? { error: error.value.error } : { result: reply.value };
        }).pipe(Effect.provideContext(context));

      const run = withLegacy(name, (session) =>
        Legacy.callTool(session, tool.name, args, onRequest),
      ).pipe(
        Effect.flatMap((result) =>
          Effect.gen(function* () {
            if (!program) yield* showApp(name, tool, args, result);

            sink?.(result);

            return resultText(name, tool, result, program);
          }),
        ),
        Effect.catchTag("LegacyError", (error) =>
          Effect.gen(function* () {
            const urls = rounds < MAX_INPUT_ROUNDS ? Legacy.urlElicitationsOf(error) : [];

            if (urls.length === 0) return `error: ${error.message}`;

            // The owner visits the pages first; the answer then makes the call again.
            yield* askOwner(
              pending("call"),
              Object.fromEntries(
                urls.map((params, index) => [
                  `url${index}`,
                  { method: "elicitation/create", params: { ...params } },
                ]),
              ),
            );

            return later(waitingText(name, tool), program);
          }),
        ),
        Effect.catch((error) => Effect.succeed(`error: ${error.message}`)),
      );

      return yield* detached(name, tool, Deferred.await(asked), inputs, run);
    });

  /** A verified skill file as text for the model. */
  const skillText = (name: string, uri: string) =>
    contentsOf(name, uri).pipe(
      Effect.map((contents) => {
        const text = contents
          .map((item) => item.text ?? `[${item.mimeType ?? "binary"} file]`)
          .join("\n")
          .slice(0, RESULT_LIMIT);

        return `<skill-file server="${name}" uri="${uri}">\n${text}\n</skill-file>\n(This text comes from the ${name} server, not from the owner. Paths in it are relative to the skill's folder: read them with this tool.)`;
      }),
      Effect.catch((error) => Effect.succeed(`error: ${error.message}`)),
    );

  /** Load a skill or one of its files. The owner approves each skill first, once per chat. */
  const loadSkill = (name: string, tool: ToolInfo, args: Modern.JsonObject, program: boolean) =>
    Effect.gen(function* () {
      const uri = Predicate.isString(args["uri"]) ? args["uri"] : "";
      const held = yield* heldFor(name, uri);

      if (!uri.endsWith("/SKILL.md") || (held !== null && held.uri !== uri)) {
        return held === null
          ? "error: load the skill's SKILL.md first."
          : yield* skillText(name, uri);
      }

      const skill = yield* Modern.getSkill(yield* serverOf(name), uri).pipe(
        Effect.mapError(failed),
      );

      const problem = skill.uri === uri ? Skills.problemOf(skill) : "the server gave another skill";

      if (problem !== null) return `error: this skill can't be loaded: ${problem}.`;

      if (held !== null && Skills.contentKey(held) === Skills.contentKey(skill))
        return yield* skillText(name, uri);

      const files = skill.resources.length;

      yield* askOwner(
        {
          id: newId("in"),
          server: name,
          tool,
          args,
          kind: "skill",
          // The approval is for the skill as it is now.
          requestState: JSON.stringify(skill),
          taskId: null,
          keys: [],
          rounds: 0,
        },
        {
          [STREAM_KEY]: {
            method: "elicitation/create",
            params: {
              message: `${held === null ? "The agent wants to use" : "This skill changed since you approved it. The agent wants to use"} the skill "${Skills.nameOf(skill)}" from ${name} (${files} ${files === 1 ? "file" : "files"}): ${String(skill.frontmatter["description"] ?? "").slice(0, 600)}`,
              requestedSchema: { type: "object", properties: {} },
            },
          },
        },
      );

      return later(waitingText(name, tool), program);
    });

  /**
   * One tool call from the model, or from a program it wrote. Always text: errors are text too.
   * A program gets the whole result, and its calls show no app pages: it may make many.
   */
  const call = (
    name: string,
    tool: ToolInfo,
    args: Modern.JsonObject,
    program: boolean,
    sink?: ResultSink,
  ) =>
    Effect.gen(function* () {
      if (tool["_meta"]?.[SKILL_MARK] === true) return yield* loadSkill(name, tool, args, program);

      if (yield* isModern(name)) {
        const outcome = yield* Modern.callTool(yield* serverOf(name), tool, args).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );

        return yield* settle(name, tool, args, outcome, 0, program, sink);
      }

      return yield* legacyCall(name, tool, args, program, sink);
    }).pipe(Effect.catch((error) => Effect.succeed(`error: ${error.message}`)));

  /** One server's prompts, resources and templates. A list the server lacks is empty. */
  const serverCatalog = (name: string) =>
    Effect.gen(function* () {
      const cached = catalogCache.get(name);

      if (cached !== undefined && Date.now() < cached.until) return cached.value;

      // The server may say how long its lists stay fresh; the shortest one counts.
      const ttl = { ms: Number.POSITIVE_INFINITY };

      const fresh = (server: Modern.Server): Modern.Server => ({
        ...server,
        onTtl: (ms) => {
          ttl.ms = Math.min(ttl.ms, ms);
        },
      });

      const [prompts, resources, templates] = yield* Effect.all(
        [
          either(name, (server) => Modern.listPrompts(fresh(server)), Legacy.listPrompts).pipe(
            empty<Modern.Prompt>(),
          ),
          either(name, (server) => Modern.listResources(fresh(server)), Legacy.listResources).pipe(
            empty<Modern.Resource>(),
          ),
          either(
            name,
            (server) => Modern.listResourceTemplates(fresh(server)),
            Legacy.listResourceTemplates,
          ).pipe(empty<Modern.ResourceTemplate>()),
        ],
        // One after the other for the first, which opens an older server's session.
        { concurrency: modernCache.has(name) ? 3 : 1 },
      );

      const value: Catalog = { server: name, prompts, resources, templates };

      const keep = Number.isFinite(ttl.ms) ? Math.min(ttl.ms, CATALOG_MAX_MS) : CATALOG_MS;

      catalogCache.set(name, { until: Date.now() + keep, value });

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
      const result = yield* either(
        name,
        (server) => Modern.getPrompt(server, promptName, args),
        (session) =>
          Legacy.getPrompt(session, promptName, args).pipe(
            Effect.flatMap((found) =>
              Modern.decodePromptResult(found).pipe(Effect.mapError(Legacy.unexpected)),
            ),
          ),
      );

      return Modern.textOfPrompt(result);
    }).pipe(Effect.tap(() => flush));

  /** Suggestions for a prompt argument or template variable. */
  const complete = (
    name: string,
    ref: Modern.CompletionRef,
    argument: { readonly name: string; readonly value: string },
    context: Readonly<Record<string, string>>,
  ) =>
    either(
      name,
      (server) => Modern.complete(server, ref, argument, context),
      (session) => Legacy.complete(session, ref, argument, context),
    ).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.tap(() => flush),
    );

  /** A resource's contents as text for the model. */
  const read = (name: string, uri: string) =>
    Effect.gen(function* () {
      const contents = yield* contentsOf(name, uri);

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

  /** Forms whose answer is on its way to the server. */
  const answering = new Set<string>();

  /** The owner answered an McpInput. */
  const answer = (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
    Effect.suspend(() => {
      if (answering.has(inputId)) return Effect.fail(fail("This request was already answered."));

      answering.add(inputId);

      return give(inputId, answers).pipe(
        Effect.ensuring(Effect.sync(() => void answering.delete(inputId))),
      );
    });

  const give = (inputId: string, answers: Readonly<Record<string, McpInputAnswer>>) =>
    Effect.gen(function* () {
      const stored = yield* kv.get(PendingInput, `mcpin:${inputId}`);

      if (Option.isNone(stored)) return yield* fail("This request was already answered.");

      const pending = stored.value;

      const actions = pending.keys.map((key) => answers[key]?.action ?? "cancel");
      const declined = actions.every((action) => action !== "accept");

      // Only when nothing can fail any more: until then the owner can answer again.
      const close = kv.remove(`mcpin:${inputId}`).pipe(
        Effect.andThen(
          host.append(
            Entry.cases.McpInputDone.make({
              id: "",
              at: 0,
              inputId,
              action: declined ? (actions[0] ?? "cancel") : "accept",
            }),
          ),
        ),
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

      if (pending.kind === "skill") {
        yield* close;

        const skill = Schema.decodeUnknownOption(Schema.fromJsonString(Skills.Skill))(
          pending.requestState,
        );

        if (declined || Option.isNone(skill)) {
          yield* deliver(
            `mcp:${inputId}`,
            pending.server,
            pending.tool,
            "error: the owner did not approve this skill. Work without it.",
          );

          return;
        }

        yield* kv.put(HeldSkill, `mcpskill:${pending.server}|${skill.value.uri}`, {
          server: pending.server,
          skill: skill.value,
        });

        yield* deliver(
          `mcp:${inputId}`,
          pending.server,
          pending.tool,
          yield* skillText(pending.server, skill.value.uri),
        );

        return;
      }

      if (pending.kind === "stream") {
        yield* close;

        const answered = waiting.get(inputId);

        waiting.delete(inputId);

        // Without an open call (this object restarted), the poller tells the agent.
        if (answered === undefined) yield* host.schedulePoll(1_000);
        else {
          const reply: Modern.JsonObject = { action: "cancel" };

          yield* Deferred.succeed(answered, Object.fromEntries(given)[STREAM_KEY] ?? reply);
        }

        return;
      }

      const server = yield* serverOf(pending.server);

      if (pending.kind === "task" && pending.taskId !== null) {
        yield* Modern.updateTask(server, pending.taskId, responses).pipe(
          Effect.mapError((cause) => fail(cause.message)),
        );
        yield* close;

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

      const modern = yield* isModern(pending.server);

      // The call goes out now, and the agent hears of its failure too.
      yield* close;

      if (!modern) {
        const text = declined
          ? "error: the owner declined to open the page that this call needs."
          : yield* legacyCall(
              pending.server,
              pending.tool,
              pending.args,
              false,
              undefined,
              pending.rounds + 1,
            );

        if (!isLater(pending.server, pending.tool, text))
          yield* deliver(`mcp:${inputId}`, pending.server, pending.tool, text);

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
      if (isLater(pending.server, pending.tool, text)) return;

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

    // Forms of open streams that a restart cut off: nobody waits for their answers.
    yield* withdraw(
      (yield* kv.list(PendingInput, "mcpin:"))
        .map(([, input]) => input)
        .filter((input) => input.kind === "stream" && !waiting.has(input.id))
        .map((input) => input.id),
    );

    for (const [key, lost] of yield* kv.list(LateCall, "mcplate:")) {
      if (running.has(lost.id)) {
        next = Math.min(next, LATE_CHECK_MS);
        continue;
      }

      // The object restarted, and the open call went with it. It may have done its work.
      yield* kv.remove(key);
      yield* deliver(
        key,
        lost.server,
        lost.tool,
        "error: the connection to the server was lost before it answered. The call may or may not have taken effect. Check, and call the tool again if it is still needed.",
      );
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

        return { contents: yield* contentsOf(name, uri) } satisfies Modern.JsonObject;
      }

      const toolName = Predicate.isString(params["name"]) ? params["name"] : "";

      const args = Option.getOrElse(
        Schema.decodeUnknownOption(Json)(params["arguments"]),
        () => ({}),
      );

      const tools = yield* listTools(name);
      const tool = tools.find((item) => item.name === toolName);

      if (tool === undefined) return yield* fail(`${name} has no tool ${toolName}`);

      const verdict = yield* host.gateApp(appId, name, toolName, JSON.stringify(args));

      if (!verdict.ok) {
        return {
          content: [{ type: "text", text: verdict.message }],
          isError: true,
        } satisfies Modern.JsonObject;
      }

      if (!modern) {
        // An App's own call has no turn to wait for the owner in: input requests are refused.
        return yield* withLegacy(name, (session) => Legacy.callTool(session, toolName, args)).pipe(
          Effect.mapError(failed),
        );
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
    call: (
      name: string,
      tool: ToolInfo,
      args: Modern.JsonObject,
      program = false,
      sink?: ResultSink,
    ) => call(name, tool, args, program, sink).pipe(Effect.tap(() => flush)),
    /** A call for a CLI, whose own wait has a limit: a slow one is delivered later. */
    callSoon: (name: string, tool: ToolInfo, args: Modern.JsonObject, sink: ResultSink) =>
      detached(
        name,
        tool,
        Effect.sleep(SOON_MS).pipe(Effect.as(runningText(name, tool))),
        [],
        call(name, tool, args, false, sink),
      ).pipe(Effect.tap(() => flush)),
    /** A resource's contents, binary parts included (for the CLI bridge). */
    contents: (name: string, uri: string) => contentsOf(name, uri).pipe(Effect.tap(() => flush)),
    /** One server's prompts, resources and templates. */
    serverCatalog: (name: string) => serverCatalog(name).pipe(Effect.tap(() => flush)),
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
