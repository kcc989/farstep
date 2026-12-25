/**
 * Farstep without its deployment, for one task: the tree's own `claudeAdapter` on a local shell,
 * its container scripts, prompts, tool lists and message texts. The services behind the tools
 * answer as for a new project. What the `Thread` and `Project` objects do between turns is written
 * here again in a few lines, because those objects need Cloudflare: see `promptOf`, `turn` and `ask`.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { BROWSER_PROMPT } from "@farstep/contract/Browser";
import { DEFAULT_CONTROLS, type EffectiveControls } from "@farstep/contract/Controls";
import { ThreadId } from "@farstep/contract/Ids";
import { Entry, type WorkerReport } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  type Adapter,
  AgentEvent,
  type AgentSession,
} from "../../packages/server/src/adapter/Adapter.ts";
import type { CliHost, CostSeen } from "../../packages/server/src/adapter/Cli.ts";
import type { McpTool } from "../../packages/server/src/lib/McpThread.ts";
import type { Section } from "../../packages/server/src/lib/Prompt.ts";
import * as Report from "../../packages/server/src/lib/Report.ts";

/** `worker`: the owner writes to the thread. `flow`: to the project chat, which starts threads. */
export type Side = "worker" | "flow";

/** A workspace that is not this machine: the container of a benchmark's task. */
export interface Box {
  /** The command that runs a script there. */
  readonly argv: (script: string, env: Readonly<Record<string, string>>) => ReadonlyArray<string>;
  /** This machine's address there. */
  readonly address: string;
}

/** What Farstep's own agent gets from the stand-ins. */
export interface PiDeps {
  readonly sh: CliHost["sh"];
  readonly servers: ReadonlyArray<string>;
  readonly list: (server: string) => Promise<ReadonlyArray<McpTool>>;
  readonly call: (server: string, name: string, args: Schema.Json) => Promise<string>;
}

interface Options {
  readonly side: Side;
  readonly tree: string;
  readonly dir: string;
  readonly out: string;
  readonly env: Readonly<Record<string, string>>;
  readonly model: string;
  /** Null: a project with no repository. */
  readonly slug: string | null;
  readonly box?: Box;
  readonly controls?: EffectiveControls;
  /** Farstep's own agent in place of Claude Code. */
  readonly pi?: ((deps: PiDeps) => Adapter) | undefined;
}

interface Chat {
  readonly id: string;
  readonly kind: "orchestrator" | "worker";
  title: string;
  readonly entries: Array<Entry>;
  session: AgentSession | null;
  told: { readonly first: ReadonlyArray<Section>; readonly now: ReadonlyArray<Section> };
  report: WorkerReport | null;
  /** What the last report says in the chat itself. */
  words: string;
  tools: Array<string>;
  turns: number;
  asked: string;
}

const box = process.env["EVAL_BOX"];

/** Puts a shell and what it starts in the small workspace of the run, when it has one. */
export const enter =
  box === undefined
    ? ""
    : `for c in cpu memory; do echo $$ > /sys/fs/cgroup/$c/${box}/cgroup.procs; done; `;

const sh = (command: string) =>
  execFileSync("sh", ["-ec", command], { encoding: "utf8", maxBuffer: 1e8 });

/**
 * Ends what the agent left open, such as a test server: another container would not see it. The
 * run has its own process namespace, where 1 is its `timeout`.
 */
const endOthers = () => {
  if (process.env["EVAL_ALONE"] !== "1") return;

  for (const name of readdirSync("/proc")) {
    const pid = Number(name);

    if (Number.isInteger(pid) && pid !== 1 && pid !== process.pid)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
  }
};

const OldArtifacts = Schema.Struct({
  ARTIFACT_GUIDE: Schema.String,
  ARTIFACT_TAB_GUIDE: Schema.String,
});

/** The arguments that the stand-ins look at, of all tools. */
const Args = Schema.Struct({
  title: Schema.optional(Schema.String),
  task: Schema.optional(Schema.String),
  note: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  change: Schema.optional(Schema.Number),
  to: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Json),
});

const Request = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      protocolVersion: Schema.optional(Schema.String),
      arguments: Schema.optional(Schema.Json),
    }),
  ),
});

type Params = NonNullable<(typeof Request.Type)["params"]>;

const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  // SAFETY: the runtime context is for calls to Cloudflare, and nothing here makes one.
  Effect.runPromise(effect as Effect.Effect<A, E>);

/** The median of a checked call (docs/auto-mode.md). */
const PERMIT_MS = 250;

export const openFarstep = async ({
  side,
  tree,
  dir,
  out,
  env,
  model,
  slug,
  box: away,
  controls = DEFAULT_CONTROLS,
  pi,
}: Options) => {
  const at = (file: string) => import(join(tree, "packages/server/src", file));

  // SAFETY: the tree is this repository at another commit. What differs between the two is read
  // through `OldArtifacts` below; the rest of what is used here has the same shape.
  const Cli = (await at(
    "adapter/Cli.ts",
  )) as typeof import("../../packages/server/src/adapter/Cli.ts");

  // SAFETY: as above.
  const Secrets = (await at(
    "lib/Secrets.ts",
  )) as typeof import("../../packages/server/src/lib/Secrets.ts");

  // SAFETY: as above.
  const Prompt = (await at(
    "lib/Prompt.ts",
  )) as typeof import("../../packages/server/src/lib/Prompt.ts");

  // SAFETY: as above.
  const Routing = (await at(
    "lib/Routing.ts",
  )) as typeof import("../../packages/server/src/lib/Routing.ts");

  // SAFETY: as above.
  const Artifacts = (await at(
    "lib/Artifacts.ts",
  )) as typeof import("../../packages/server/src/lib/Artifacts.ts");

  // SAFETY: as above.
  const Memory = (await at(
    "lib/Memory.ts",
  )) as typeof import("../../packages/server/src/lib/Memory.ts");

  // SAFETY: as above.
  const AgentEdits = (await at(
    "lib/AgentEdits.ts",
  )) as typeof import("../../packages/server/src/lib/AgentEdits.ts");

  // SAFETY: as above.
  const Goals = (await at(
    "lib/Goals.ts",
  )) as typeof import("../../packages/server/src/lib/Goals.ts");

  // SAFETY: as above.
  const Cards = (await at(
    "lib/Cards.ts",
  )) as typeof import("../../packages/server/src/lib/Cards.ts");

  // SAFETY: as above.
  const Recent = (await at(
    "lib/Recent.ts",
  )) as typeof import("../../packages/server/src/lib/Recent.ts");

  // SAFETY: as above.
  const ProjectMcp = (await at(
    "lib/ProjectMcp.ts",
  )) as typeof import("../../packages/server/src/lib/ProjectMcp.ts");

  // SAFETY: as above.
  const ArtifactsMcp = (await at(
    "lib/ArtifactsMcp.ts",
  )) as typeof import("../../packages/server/src/lib/ArtifactsMcp.ts");

  // SAFETY: as above.
  const MemoryMcp = (await at(
    "lib/MemoryMcp.ts",
  )) as typeof import("../../packages/server/src/lib/MemoryMcp.ts");

  // SAFETY: as above.
  const FilesMcp = (await at(
    "lib/FilesMcp.ts",
  )) as typeof import("../../packages/server/src/lib/FilesMcp.ts");

  // SAFETY: as above.
  const PermitMcp = (await at(
    "lib/PermitMcp.ts",
  )) as typeof import("../../packages/server/src/lib/PermitMcp.ts");

  // SAFETY: as above.
  const ToolSearch = (await at(
    "lib/ToolSearch.ts",
  )) as typeof import("../../packages/server/src/lib/ToolSearch.ts");

  /** Before PR 188 each project chat message started a new context, and all tools were loaded. */
  const fixed = existsSync(join(tree, "packages/server/src/lib/RareTools.ts"));

  mkdirSync("/opt/farstep/bin", { recursive: true });
  cpSync(join(tree, "packages/server/workspace/bin"), "/opt/farstep/bin", { recursive: true });
  execFileSync("sh", ["-c", "chmod +x /opt/farstep/bin/*"]);
  cpSync(join(tree, "packages/server/workspace/browser"), "/opt/farstep/browser", {
    recursive: true,
  });
  mkdirSync("/var/farstep", { recursive: true });
  writeFileSync("/var/farstep/cwd", dir);

  /** The page instructions that were in each prompt before PR 188. */
  const oldGuides = Schema.decodeUnknownSync(OldArtifacts)(
    fixed ? { ARTIFACT_GUIDE: "", ARTIFACT_TAB_GUIDE: "" } : { ...Artifacts },
  );

  const chats = new Map<string, Chat>();
  const waiting: Array<{ readonly to: string; readonly text: string }> = [];
  const changes = new Map<string, { readonly title: string; readonly body: string }>();
  const seconds = new Map<string, number>();
  /** Since the owner's message, when the project chat last gave a thread work. */
  let handedOff = 0;
  let askedAt = 0;
  const counts = { permits: 0 };
  let entryId = 0;

  const newChat = (id: string, kind: Chat["kind"], title: string): Chat => {
    const chat: Chat = {
      id,
      kind,
      title,
      entries: [],
      session: null,
      told: { first: [], now: [] },
      report: null,
      words: "",
      tools: [],
      turns: 0,
      asked: "",
    };

    chats.set(id, chat);

    return chat;
  };

  const threads = () =>
    [...chats.values()]
      .flatMap((chat) =>
        chat.kind === "worker"
          ? [
              Routing.threadLine({
                id: ThreadId.make(chat.id),
                title: chat.title,
                state: chat.report === null ? "Working" : "ReadyForReview",
                report: chat.report,
                changes: [],
                prUrl: null,
              }),
            ]
          : [],
      )
      .join("\n");

  /* ---------- The workspace of each thread ---------- */

  const boxOf = (chat: Chat) => `${out}/threads/${chat.id}`;
  let inside = "";

  /**
   * Puts the code and /tmp of one chat at their fixed paths. In Farstep each thread has its own
   * container; here they take turns in one mount namespace.
   */
  const enterBox = (chat: Chat) => {
    if (inside === chat.id) return;

    // The open process of the other chat works in the folders that go away.
    if (inside !== "") {
      spawnSync("/opt/farstep/bin/chat-turn", ["--end"], { cwd: "/" });
      endOthers();
    }

    if (chats.get(inside)?.kind === "worker" && side === "flow")
      sh(`umount -l "${dir}"; umount -l /tmp`);

    if (chat.kind === "worker" && side === "flow") {
      const folder = boxOf(chat);

      if (!existsSync(folder))
        sh(
          `mkdir -p "${folder}/tmp" "${folder}/code"; cd "${out}/start"
          tar cf - --exclude=node_modules . | tar xf - -C "${folder}/code"
          find . -name node_modules -prune | while read -r d; do cp -al "$d" "${folder}/code/$d"; done`,
        );

      sh(`mount --bind "${folder}/code" "${dir}"; mount --bind "${folder}/tmp" /tmp`);
    }

    inside = chat.id;
  };

  const numberOf = (chat: Chat) => [...changes.keys()].indexOf(chat.id) + 1;

  /** The chat whose change has this number, or the one that asks. */
  const changed = (chat: Chat, number: number | undefined) =>
    [...chats.values()].find((one) => number !== undefined && numberOf(one) === number) ?? chat;

  const diffOf = (chat: Chat) =>
    sh(`git -C "${boxOf(chat)}/code" diff start HEAD`).slice(0, 60_000) || "No changes.";

  const changeText = (chat: Chat) => {
    const change = changes.get(chat.id);

    return change === undefined
      ? "No change is open."
      : `#${numberOf(chat)} ${change.title} (open, thread ${chat.id})\n\n${change.body}`;
  };

  /** As `Project.contextFor` and `Thread.promptNow` put it together, for a project with no extras. */
  const promptOf = (chat: Chat) => {
    const orchestrator = chat.kind === "orchestrator";

    const guide = fixed
      ? [{ key: "artifacts", text: Artifacts.ARTIFACT_PROMPT }]
      : [
          { key: "artifacts", text: oldGuides.ARTIFACT_GUIDE },
          { key: "artifact-tabs", text: oldGuides.ARTIFACT_TAB_GUIDE },
        ];

    return Prompt.sections(
      {
        kind: chat.kind,
        model,
        workspace: true,
        reads: false,
        runs: false,
        now: new Date(),
        timeZone: "America/New_York",
      },
      [
        {
          key: "role",
          text: `# Your role\n${orchestrator ? Routing.ORCHESTRATOR_ROLE : Routing.WORKER_ROLE}`,
        },
        ...(orchestrator ? [{ key: "goals", text: Goals.GOAL_GUIDE }] : []),
        { key: "project", text: `# Project: ${slug?.split("/").at(-1) ?? "Tasks"}` },
        {
          key: "repositories",
          text:
            slug === null
              ? ""
              : `# Repositories\nThe threads of this project have these checked out under /workspace:\n- ${slug} in ${dir} (default branch main)`,
        },
        ...guide,
        { key: "artifact-read", text: Artifacts.ARTIFACT_READ_GUIDE, workspace: true },
        { key: "memory", text: Memory.MEMORY_GUIDE },
        { key: "memory-general", text: Memory.renderIndex("General memory", null) },
        { key: "memory-project", text: Memory.renderIndex("Project memory", null) },
        { key: "customize", text: AgentEdits.GUIDE },
        {
          key: "threads",
          text: `# ${orchestrator ? "Worker threads" : "Other threads"}\n${(orchestrator ? threads() : "") || "(none yet)"}`,
          list: true,
        },
        { key: "browser", text: orchestrator ? "" : BROWSER_PROMPT },
        { key: "cards", text: orchestrator ? Cards.CARD_GUIDE : "" },
      ],
    );
  };

  /* ---------- The MCP servers ---------- */

  const LIST = { jsonrpc: "2.0" as const, id: 1, method: "tools/list" };

  const programs = {
    servers: Effect.succeed(fixed ? ["memory", "cards", "files", "artifacts", "project"] : []),
    run: () => Effect.succeed({ text: "", isError: false }),
  };

  // SAFETY: a server uses what it depends on in calls only, and here it gets only `LIST`.
  const none = {} as never;

  // SAFETY: as above. The list of this server depends on who asks.
  const kindOnly = (chat: Chat) => ({ kind: Effect.succeed(chat.kind) }) as never;

  const listOf = async (server: string, chat: Chat) => {
    const lists = new Map<string, () => Promise<object | null>>([
      [
        "project",
        () =>
          run(
            ProjectMcp.handle(
              none,
              { kind: chat.kind, cli: pi === undefined, threadId: chat.id },
              LIST,
            ),
          ),
      ],
      ["artifacts", () => run(ArtifactsMcp.handle(kindOnly(chat), LIST))],
      ["memory", () => run(MemoryMcp.handle(none, LIST))],
      ["files", () => run(FilesMcp.handle(none, LIST))],
      ["cards", () => run(Cards.handle(LIST))],
      [
        "farstep",
        () =>
          run(
            PermitMcp.handle(
              () => Effect.succeed({ ok: true }),
              programs,
              () => Effect.succeed(false),
              LIST,
            ),
          ),
      ],
    ]);

    return { jsonrpc: "2.0", ...(await lists.get(server)?.()) };
  };

  const transcriptOf = (chat: Chat) =>
    Recent.conversationLines(chat.entries).join("\n\n").slice(-20_000);

  const call = async (server: string, chat: Chat, name: string, params: Params) => {
    if (name === "thread_start" || name === "thread_message")
      handedOff = (Date.now() - askedAt) / 1000;

    const args = Schema.decodeUnknownSync(Args)(params.arguments ?? {});
    const forwarded = Routing.forwardedText(chat.asked, { note: args.note ?? "" });

    if (server === "farstep" && name === "permit") {
      counts.permits += 1;
      await Bun.sleep(PERMIT_MS);

      return JSON.stringify({ behavior: "allow", updatedInput: args.input ?? {} });
    }

    if (server === "memory") return "No memory yet.";

    if (server !== "project") return "Nothing here yet.";

    if (name === Report.REPORT_TOOL) {
      const given = Schema.decodeUnknownOption(Report.Submitted)(params.arguments);

      if (Option.isNone(given)) return "error: the arguments do not match the tool's schema";

      const report = Report.complete(given.value, chat.report);

      if (report === null) return "error: give a reply or a summary";

      chat.report = Report.reportOf(report, "");
      chat.words = Report.wordsOf(report);

      // As the end of a turn in Thread.ts: "done" opens the change.
      if (report.outcome === "done" && !changes.has(chat.id) && fixed)
        changes.set(chat.id, {
          title: report.title ?? chat.title,
          body: report.body ?? report.summary,
        });

      return "Reported.";
    }

    if (name === "thread_start") {
      // Its thread would work in the same container at the same time.
      if (away !== undefined) return "error: no more threads can start this hour";

      const id = `thr_${chats.size}`;

      newChat(id, "worker", args.title ?? "Thread");
      waiting.push({
        to: id,
        text: chat.kind === "orchestrator" ? forwarded : (args.task ?? ""),
      });

      return `Thread ${id} "${args.title}" started.`;
    }

    if (name === "thread_message") {
      const to = args.threadId ?? args.to ?? "";

      if (!chats.has(to)) return `error: no thread ${to}`;

      waiting.push({
        to,
        text: chat.kind === "orchestrator" ? forwarded : (args.text ?? ""),
      });

      return "Sent.";
    }

    if (name === "thread_list") return threads() || "No threads yet.";

    if (name === "thread_read")
      return transcriptOf(
        chats.get(args.threadId === "project" ? "chat" : (args.threadId ?? "")) ?? chat,
      );

    if (name === "change_open") {
      changes.set(chat.id, { title: args.title ?? chat.title, body: args.body ?? "" });

      return `Opened change #${numberOf(chat)} for review.`;
    }

    if (name === "change_list")
      return [...changes.keys()]
        .flatMap((id) => chats.get(id) ?? [])
        .map((one) => changeText(one).split("\n")[0])
        .join("\n");

    if (name === "change_read") return changeText(changed(chat, args.change));

    if (name === "change_diff") return diffOf(changed(chat, args.change));

    if (name === "share_files") return "Shared.";

    if (name === "ci_wait" || name === "ci_status") return "No checks run on this change.";

    return "Nothing here yet.";
  };

  const server = Bun.serve({
    hostname: away?.address ?? "127.0.0.1",
    port: 0,
    idleTimeout: 255,
    fetch: async (request) => {
      const [, id = "", name = ""] = new URL(request.url).pathname.split("/");
      const chat = chats.get(id);

      if (request.method !== "POST" || chat === undefined)
        return new Response(null, { status: 405 });

      const {
        id: asked,
        method,
        params = {},
      } = Schema.decodeUnknownSync(Request)(await request.json());

      const head = { jsonrpc: "2.0", id: asked };

      if (asked === undefined) return new Response(null, { status: 202 });

      if (method === "initialize")
        return Response.json({
          ...head,
          result: {
            protocolVersion: params.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name, version: "1" },
          },
        });

      if (method === "tools/list") return Response.json({ ...(await listOf(name, chat)), ...head });

      if (method === "tools/call") {
        const text = await call(name, chat, params.name ?? "", params);

        writeFileSync(
          `${out}/mcp.jsonl`,
          `${JSON.stringify({ chat: id, server: name, ...params, text: text.slice(0, 500) })}\n`,
          { flag: "a" },
        );

        return Response.json({
          ...head,
          result: { content: [{ type: "text", text }], isError: text.startsWith("error: ") },
        });
      }

      return Response.json({ ...head, result: {} });
    },
  });

  /* ---------- One turn ---------- */

  const offsets = new Map<string, number>();
  let costSeen: CostSeen | undefined;

  const host: CliHost = {
    grant: Effect.succeed(Secrets.AccessGrant.cases.ClaudeToken.make({ token: "x" })),
    ensureContainer: Effect.succeed(false),
    // Not `spawnSync`: the MCP servers of the CLI answer from this process.
    sh: (script: string, extra?: Readonly<Record<string, string>>) =>
      Effect.promise(async () => {
        const { CLAUDE_CODE_OAUTH_TOKEN: _, ...more } = extra ?? {};
        const there = `cd "$(cat /var/farstep/cwd)" && ${script}`;

        const child = Bun.spawn(
          away === undefined
            ? ["sh", "-c", `${enter}${there}`]
            : [...away.argv(there, { ...env, ...more })],
          {
            env:
              away === undefined
                ? { ...env, PATH: `/opt/farstep/bin:${env["PATH"]}`, ...more }
                : process.env,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );

        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited,
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
        ]);

        return { exitCode, output: `${stdout}${stderr}` };
      }),
    offset: (id: string) => Effect.succeed(offsets.get(id) ?? 1),
    saveOffset: (id, line) =>
      Effect.sync(() => {
        offsets.set(id, line);
      }),
    costSeen: Effect.sync(() => costSeen),
    saveCostSeen: (seen) =>
      Effect.sync(() => {
        costSeen = seen;
      }),
    earlier: () => Effect.succeed(""),
  };

  const SERVERS = ["memory", "cards", "files", "artifacts", "project"];

  const main = newChat("chat", side === "flow" ? "orchestrator" : "worker", "Farstep eval");

  const adapter =
    pi?.({
      sh: host.sh,
      servers: SERVERS,
      list: async (name) => {
        const answer: object = await listOf(name, main);

        // SAFETY: the answer to `tools/list`, from this repository's own servers.
        const { result } = answer as {
          readonly result: { readonly tools: ReadonlyArray<McpTool> };
        };

        return result.tools;
      },
      call: (from, name, args) => call(from, main, name, { name, arguments: args }),
    }) ?? Cli.claudeAdapter(host);

  const stamp = () => ({ id: String(entryId++), at: Date.now() });

  /** One message to one chat, to the end of its turn: the last text that it wrote. */
  const turn = async (chat: Chat, text: string) => {
    enterBox(chat);

    const from = Date.now();
    const now = promptOf(chat);
    const fresh = !fixed && chat.kind === "orchestrator";

    if (chat.session === null) chat.told = { first: now, now };

    const session =
      chat.session ??
      (await run(
        adapter.open({
          threadId: chat.id,
          kind: chat.kind,
          runs: false,
          model,
          credentialId: "c",
          systemPrompt: Prompt.render(now),
          sessionId: null,
          generation: 0,
          from: null,
          controls,
          servers: SERVERS,
        }),
      ));

    if (chat.session === null) await run(session.start);

    chat.session = session;

    writeFileSync(
      "/var/farstep/mcp.json",
      JSON.stringify({
        mcpServers: Object.fromEntries(
          [...SERVERS, "farstep"].map((name) => [
            name,
            {
              type: "http",
              url: `http://${server.hostname}:${server.port}/${chat.id}/${name}`,
              alwaysLoad: ToolSearch.alwaysLoaded(name, chat.kind) ? true : undefined,
            },
          ]),
        ),
      }),
    );

    const update = Prompt.changes(fresh ? chat.told.first : chat.told.now, now);
    const recent = fresh ? Recent.recentOf(chat.entries) : "";

    chat.entries.push(Entry.cases.User.make({ ...stamp(), text }));
    chat.turns += 1;

    const requestId = `${chat.id}-${chat.turns}`;

    await run(
      session.send({
        text: `${update}${recent}${text}`,
        requestId,
        attachments: [],
        newContext: fresh,
      }),
    );

    let said = "";
    let failed: string | null = null;

    const record = (event: AgentEvent) => {
      if (AgentEvent.guards.Text(event)) {
        said = event.text;
        chat.entries.push(Entry.cases.Assistant.make({ ...stamp(), text: event.text }));
      }

      if (AgentEvent.guards.ToolCall(event)) {
        const { callId, name, input } = event;

        chat.tools.push(name);
        chat.entries.push(Entry.cases.ToolCall.make({ ...stamp(), callId, name, input }));
      }

      if (AgentEvent.guards.ToolResult(event)) {
        const { callId, output, isError } = event;

        chat.entries.push(Entry.cases.ToolResult.make({ ...stamp(), callId, output, isError }));
      }

      if (AgentEvent.guards.TurnEnded(event)) failed = event.error;
    };

    await run(session.stream.pipe(Stream.runForEach((event) => Effect.sync(() => record(event)))));

    // As the end of a turn in Thread.ts: the summary is the last message when there is no other.
    if (fixed && failed === null && chat.report !== null && Report.lacksLastWords(chat.entries)) {
      said = chat.words;
      chat.entries.push(Entry.cases.Assistant.make({ ...stamp(), text: said }));
    }

    seconds.set(chat.id, (seconds.get(chat.id) ?? 0) + (Date.now() - from) / 1000);
    chat.told = { ...chat.told, now };
    writeFileSync(`${out}/${chat.id}.json`, JSON.stringify(chat.entries, null, 1));

    return failed === null ? said : `ERROR ${failed}`;
  };

  return {
    ask: async (message: string) => {
      const before = [...chats.values()].reduce((sum, one) => sum + one.tools.length, 0);

      seconds.clear();
      askedAt = Date.now();
      handedOff = 0;
      main.asked = message;

      const texts = [await turn(main, message)];

      // The threads that the chat started or wrote to. Their reports come back to the chat.
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        const thread = chats.get(next.to) ?? main;

        texts.push(await turn(thread, next.text));

        if (thread !== main) {
          const report = thread.report ?? Report.reportOf(null, "");

          texts.push(`[Report] ${report.summary}`);
          main.entries.push(
            Entry.cases.Report.make({
              ...stamp(),
              threadId: ThreadId.make(thread.id),
              report,
            }),
          );
        }
      }

      const tools = [...chats.values()].flatMap((one) => one.tools).slice(before);

      // A thread works from the call that starts it, also while the chat still writes, and
      // threads work at the same time. So the longest one counts.
      const { [main.id]: own = 0, ...others } = Object.fromEntries(seconds);
      const waited = Math.max(own, handedOff + Math.max(0, ...Object.values(others)));

      return {
        text: texts.join("\n\n---\n\n"),
        tools,
        seconds: Math.round(waited * 10) / 10,
      };
    },
    end: async () => {
      writeFileSync(`${out}/counts.json`, JSON.stringify(counts));
      enterBox(main);

      if (away === undefined) spawnSync("/opt/farstep/bin/chat-turn", ["--end"]);
      else await run(host.sh("/opt/farstep/bin/chat-turn --end"));

      // What the owner has after merging each thread's change. Two changes that touch the same
      // lines are kept apart in `conflicts.txt`, and the later one wins.
      for (const chat of [...chats.values()].filter((one) => one !== main)) {
        const code = `${boxOf(chat)}/code`;

        if (existsSync(code))
          sh(
            `export HOME="${env["HOME"]}"; cd "${code}"; git add -A; git diff --cached --quiet || git commit -qm "Not committed by the thread"
            cd "${dir}"; git fetch -q "${code}" HEAD
            git merge -q --no-edit FETCH_HEAD || {
              echo "${chat.id}" >> "${out}/conflicts.txt"; git merge --abort
              git merge -q --no-edit -X theirs FETCH_HEAD; }`,
          );
      }

      await server.stop(true);
    },
  };
};
