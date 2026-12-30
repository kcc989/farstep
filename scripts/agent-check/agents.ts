/**
 * The four sign-ins on this machine: Farstep's own adapter for each, its container scripts, its
 * approvals, and its CLI. Stand-ins: the model (`model.ts`), the workspace's shell, and the storage.
 */
import { Database } from "bun:sqlite";
import { DEFAULT_CONTROLS, type EffectiveControls } from "@farstep/contract/Controls";
import { Entry } from "@farstep/contract/Thread";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Adapter } from "../../packages/server/src/adapter/Adapter.ts";
import {
  antigravityAdapter,
  claudeAdapter,
  type CliHost,
  type CostSeen,
} from "../../packages/server/src/adapter/Cli.ts";
import {
  codexProvider,
  piAdapter,
  type PiEntryId,
  type PiHost,
  type StoppedAnswer,
} from "../../packages/server/src/adapter/Pi.ts";
import type { MovedCommand } from "../../packages/server/src/adapter/PiCommands.ts";
import * as AgyHook from "../../packages/server/src/lib/AgyHook.ts";
import * as Approvals from "../../packages/server/src/lib/Approvals.ts";
import { MCP_HOST } from "../../packages/server/src/lib/Box.ts";
import * as McpServer from "../../packages/server/src/lib/McpServer.ts";
import { partsCounted } from "../../packages/server/src/lib/Inspect.ts";
import * as PermitMcp from "../../packages/server/src/lib/PermitMcp.ts";
import { AccessGrant } from "../../packages/server/src/lib/Secrets.ts";
import type { Model } from "./model.ts";

export const AGENTS = ["claude", "chatgpt", "antigravity", "openrouter"] as const;

export type AgentName = (typeof AGENTS)[number];

export const WORKSPACE = "/workspace";

export const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  // SAFETY: the runtime context is for calls to Cloudflare, and nothing here makes one.
  Effect.runPromise(effect as Effect.Effect<A, E>);

/** What the checks set for a chat, and what the owner got. */
export interface Owner {
  controls: EffectiveControls;
  /** What auto mode thinks of a call that is not plainly safe. */
  opinion: "run" | "stop";
  /** The calls that auto mode was asked about. */
  readonly judged: Array<string>;
  /** The questions that the owner has. */
  readonly asked: Array<typeof Entry.cases.Approval.Type>;
}

const approvalsOf = (owner: Owner) => {
  const rows = new Map<string, string>();
  let grants: Approvals.Grants = { always: [], once: [] };

  const kv: Approvals.Deps["kv"] = {
    get: (schema, key) =>
      Effect.sync(() =>
        Option.flatMap(Option.fromUndefinedOr(rows.get(key)), (raw) =>
          Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw),
        ),
      ),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => void rows.set(key, raw)),
        Effect.orDie,
      ),
    list: (schema, prefix) =>
      Effect.sync(() =>
        rows
          .entries()
          .filter(([key]) => key.startsWith(prefix))
          .map(
            ([key, raw]) =>
              [key, Schema.decodeUnknownSync(Schema.fromJsonString(schema))(raw)] as const,
          )
          .toArray(),
      ),
    remove: (key) => Effect.sync(() => void rows.delete(key)),
    // SAFETY: approvals use the four functions above only.
    state: undefined as never,
  };

  return Approvals.make({
    kv,
    controls: Effect.sync(() => owner.controls),
    grants: Effect.sync(() => grants),
    saveGrants: (next) =>
      Effect.sync(() => {
        grants = next;
      }),
    unattended: Effect.succeed(false),
    judge: (_tool, input) =>
      Effect.sync(() => {
        owner.judged.push(input);

        return owner.opinion === "run"
          ? { kind: "run" as const }
          : { kind: "stop" as const, reason: "The check said no." };
      }),
    append: (entry) =>
      Effect.sync(() => {
        if (Entry.guards.Approval(entry)) owner.asked.push(entry);
      }),
    enqueue: () => Effect.void,
  });
};

type Approver = ReturnType<typeof approvalsOf>;

/** As `permit` of Thread.ts, for a chat with no connected servers. */
const permit = (approvals: Approver) => (tool: string, input: string) => {
  if (!tool.startsWith(AgyHook.PREFIX)) return approvals.gate(Approvals.claudeKey(tool), input);

  const call = AgyHook.callOf(tool.slice(AgyHook.PREFIX.length), input);

  return call.tool === null
    ? Effect.succeed({ ok: true } as const)
    : approvals.gate(call.tool, call.input);
};

const noPrograms: PermitMcp.Programs = {
  servers: Effect.succeed([]),
  run: () => Effect.succeed({ text: "", isError: true }),
};

/** The environment of the workspace's processes. No key of this machine is in it. */
const boxEnv = (cli: string) => ({
  PATH: `/opt/farstep/bin:${cli}:${process.env["PATH"] ?? ""}`,
  HOME: "/root",
  LANG: "C.UTF-8",
  ANTHROPIC_BASE_URL: "http://127.0.0.1",
  CLAUDE_CONFIG_DIR: "/root/.claude",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
  GEMINI_API_KEY: "none",
  GOOGLE_GEMINI_BASE_URL: "http://127.0.0.1",
});

/** One command in the workspace, as `Box.sh` runs it. It goes on when its caller goes away. */
const shell =
  (env: Readonly<Record<string, string>>) =>
  (script: string, more: Readonly<Record<string, string>> = {}) =>
    Effect.promise(async () => {
      const child = Bun.spawn(["sh", "-c", script], {
        cwd: WORKSPACE,
        env: { ...env, ...more },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });

      const [out, err] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);

      return { exitCode: await child.exited, output: `${out}${err}` };
    });

/** The storage of a Durable Object, on SQLite in memory. */
const storageOf = (): PiHost["storage"] => {
  const db = new Database(":memory:");

  return {
    sql: {
      exec: (query, ...bindings) => {
        const values = bindings.map((value) =>
          value instanceof ArrayBuffer ? new Uint8Array(value) : value,
        );

        // Only the harness's own schema has several statements in one text, and it has no values.
        if (values.length === 0 && !/^\s*(select|with)\b/i.test(query)) {
          db.exec(query);

          return { next: () => ({ done: true }), toArray: () => [] };
        }

        const rows = db
          .query<Record<string, string | number | null>, typeof values>(query)
          .all(...values);

        return {
          next: () => {
            const value = rows.shift();

            return value === undefined ? { done: true } : { value };
          },
          toArray: () => rows,
        };
      },
    },
    transaction: async (closure) => {
      db.exec("BEGIN");

      try {
        const result = await closure();

        db.exec("COMMIT");

        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
};

const cliHost = (grant: AccessGrant, sh: ReturnType<typeof shell>): CliHost => {
  const offsets = new Map<string, number>();
  let costSeen: CostSeen | undefined;

  return {
    grant: Effect.succeed(grant),
    ensureContainer: Effect.succeed(false),
    sh,
    offset: (id) => Effect.sync(() => offsets.get(id) ?? 1),
    saveOffset: (id, line) => Effect.sync(() => void offsets.set(id, line)),
    costSeen: Effect.sync(() => costSeen),
    saveCostSeen: (seen) =>
      Effect.sync(() => {
        costSeen = seen;
      }),
    earlier: () => Effect.succeed(""),
  };
};

/** A subagent that the project defines. */
const HELPER = "---\nname: helper\ndescription: Helps.\n---\nYou help.";

const piHost = (grant: AccessGrant, sh: ReturnType<typeof shell>, approvals: Approver): PiHost => {
  const cursors = new Map<string, PiEntryId | null>();
  let stopped: StoppedAnswer | undefined;
  let moved: ReadonlyArray<MovedCommand> = [];

  return {
    readsCode: false,
    conversations: { get: () => Effect.succeed(undefined), put: () => Effect.void },
    earlier: () => Effect.succeed(""),
    cursor: {
      get: (turn) => Effect.sync(() => cursors.get(turn)),
      put: (turn, entry) => Effect.sync(() => void cursors.set(turn, entry)),
    },
    followed: { get: () => Effect.succeed([]), put: () => Effect.void },
    stopped: {
      get: Effect.sync(() => stopped),
      put: (answer) =>
        Effect.sync(() => {
          stopped = answer ?? undefined;
        }),
    },
    moved: {
      get: Effect.sync(() => moved),
      put: (commands) =>
        Effect.sync(() => {
          moved = commands;
        }),
    },
    storage: storageOf(),
    grant: Effect.succeed(grant),
    code: () => Effect.succeed(null),
    sh: (script) => sh(script),
    gate: approvals.gate,
    threadId: "thr_check",
    hooks: [],
    agents: [{ name: "helper", description: "Helps.", path: ".claude/agents/helper.md" }],
    mcp: {
      servers: [],
      list: () => Effect.succeed([]),
      call: () => Effect.succeed(""),
      resources: Effect.succeed(""),
      read: () => Effect.succeed(""),
      expand: (text) => Effect.succeed(text),
    },
    // SAFETY: a chat with no connected servers has no code mode, so nothing uses it.
    sandbox: undefined as never,
    web: { search: () => Effect.succeed(""), fetch: () => Effect.succeed("") },
    runPromise: run,
    readFile: () => Effect.succeed(new TextEncoder().encode(HELPER)),
  };
};

/** No real token, but in its form: pi-ai reads the account from the token itself. */
const CODEX_TOKEN = [{}, { "https://api.openai.com/auth": { chatgpt_account_id: "account" } }, {}]
  .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
  .join(".");

interface Offered {
  readonly id: string;
  readonly api: string;
  readonly cost: { readonly input: number };
}

/** The first model of this API with a price, so that a cost of zero is Farstep's fault. */
const priced = (models: ReadonlyArray<Offered>, api: string) =>
  models.find((model) => model.api === api && model.cost.input > 0)?.id ?? "";

/** A chat of its own for each check, with nothing of an earlier one. */
export const chat = async (name: AgentName, cli: string) => {
  const owner: Owner = { controls: DEFAULT_CONTROLS, opinion: "run", judged: [], asked: [] };
  const approvals = approvalsOf(owner);
  const sh = shell(boxEnv(cli));
  const { AgyCache, ApiKey, Bearer, ClaudeToken } = AccessGrant.cases;

  const agents: Record<AgentName, () => Promise<{ adapter: Adapter; model: string }>> = {
    claude: async () => {
      // Another chat has another container, so its open process is not there.
      await run(sh("/opt/farstep/bin/chat-turn --end"));

      const server = { type: "http", url: `http://${MCP_HOST}/${PermitMcp.SERVER}` };

      await Bun.write(
        "/var/farstep/mcp.json",
        JSON.stringify({ mcpServers: { [PermitMcp.SERVER]: server } }),
      );

      return {
        adapter: claudeAdapter(cliHost(ClaudeToken.make({ token: "none" }), sh)),
        model: "claude-sonnet-5-6",
      };
    },
    antigravity: async () => {
      // With this setting the CLI asks a Gemini address in place of a Google sign-in.
      await Bun.write(
        "/root/.gemini/antigravity-cli/settings.json",
        JSON.stringify({ modelProvider: "gemini" }),
      );

      // An empty archive: there are no sign-in files.
      const none = await run(sh("tar czf - -T /dev/null | base64 -w0"));
      const models = await run(sh("agy models 2>/dev/null"));

      return {
        adapter: antigravityAdapter(cliHost(AgyCache.make({ tarBase64: none.output }), sh)),
        model: /^\S+(?=\t)/m.exec(models.output)?.[0] ?? "",
      };
    },
    chatgpt: async () => ({
      adapter: piAdapter(
        "codex-subscription",
        piHost(
          Bearer.make({
            token: CODEX_TOKEN,
            expires: Date.now() + 3_600_000,
            accountId: "account",
          }),
          sh,
          approvals,
        ),
      ),
      model: priced(codexProvider().getModels(), "openai-codex-responses"),
    }),
    openrouter: async () => ({
      adapter: piAdapter("openrouter-key", piHost(ApiKey.make({ key: "none" }), sh, approvals)),
      model: priced(openrouterProvider().getModels(), "openai-completions"),
    }),
  };

  const { adapter, model } = await agents[name]();

  /** As Thread.ts: a session has the controls of its time, so a change opens it again. */
  const open = (sessionId: string | null) =>
    run(
      adapter.open({
        threadId: "thr_check",
        kind: "worker",
        runs: false,
        model,
        credentialId: "credential",
        systemPrompt: "Synthetic.",
        sessionId,
        generation: 0,
        from: null,
        controls: owner.controls,
        servers: [],
      }),
    );

  /** As Thread.ts, for whoever looks at the session inspector. */
  const countContext = async () => {
    const { exitCode, output } = await run(sh("/opt/farstep/bin/chat-turn --context"));

    return exitCode === 0 ? partsCounted(output) : null;
  };

  return { approvals, countContext, open, owner };
};

/** Answers the CLIs' permission questions, and passes all else to the model. */
export const serve = (model: Model, approver: () => Approver) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 80,
    idleTimeout: 255,
    fetch: async (request) => {
      if (new URL(request.url).hostname !== MCP_HOST) return model.respond(request);

      if (request.method !== "POST") return new Response(null, { status: 405 });

      const body = Schema.decodeUnknownSync(McpServer.BodyText)(await request.text());

      // No thread is here to follow work between two turns.
      const reply = await run(
        PermitMcp.handle(permit(approver()), noPrograms, () => Effect.succeed(false), body),
      );

      return reply === null ? new Response(null, { status: 202 }) : Response.json(reply);
    },
  });
