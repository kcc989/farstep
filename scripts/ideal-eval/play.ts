import { spawn } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_CONTROLS } from "@farstep/contract/Controls";
import { INSTRUCTIONS_TARGET } from "@farstep/contract/AgentEdit";
import { Entry } from "@farstep/contract/Thread";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AgentEdits from "../../packages/server/src/lib/AgentEdits.ts";
import { claudeArgs } from "../../packages/server/src/lib/Approvals.ts";
import { ARTIFACT_PROMPT, ARTIFACTS_SERVER } from "../../packages/server/src/lib/Artifacts.ts";
import { GOAL_GUIDE } from "../../packages/server/src/lib/Goals.ts";
import * as Memory from "../../packages/server/src/lib/Memory.ts";
import { newsText } from "../../packages/server/src/lib/News.ts";
import * as Prompts from "../../packages/server/src/lib/Prompt.ts";
import { withoutParts } from "../../packages/server/src/lib/Recent.ts";
import * as Report from "../../packages/server/src/lib/Report.ts";
import {
  openThreads,
  ORCHESTRATOR_ROLE,
  threadList,
  WORKER_ROLE,
} from "../../packages/server/src/lib/Routing.ts";
import * as ToolSearch from "../../packages/server/src/lib/ToolSearch.ts";
import * as Turns from "../../packages/server/src/lib/Turns.ts";
import type { Check, Step, Story } from "./story.ts";
import { answer, applyEdit, type Call, listOf, type Turn } from "./tools.ts";
import {
  add,
  type Change,
  find,
  HOUR,
  openWorld,
  REPO,
  settle,
  summariesOf,
  type Thread,
  type World,
  ZONE,
} from "./world.ts";

/**
 * Plays one story with the real Claude Code. The project chat gets each turn as Farstep gives it: a
 * new session with its prompt, its memory, the turns that it still sees and the thread list, and
 * with most tools behind the tool search. A worker keeps one session and has real code.
 */

export interface Played {
  /** The step of the story that led to this turn. */
  readonly step: number;
  /** What started the turn, as the agent read it. */
  readonly got: string;
  /** What the owner reads of it. */
  readonly said: string;
  readonly calls: ReadonlyArray<Call>;
  /**
   * What the agent wrote for the owner between two calls. The models from Claude 5 on send it as a
   * thinking block with text (platform.claude.com, "Progress updates"), and Farstep shows it
   * only to a person who turns on "Thinking".
   */
  readonly folded: ReadonlyArray<string>;
  /** Claude Code's own tools: a command, or the file that it changed. */
  readonly work: ReadonlyArray<string>;
}

export interface Result {
  readonly turns: ReadonlyArray<Played>;
  readonly world: World;
  /** The worker's code. */
  readonly dir: string;
  /** What a worker changed in it, as a diff. */
  readonly change: string;
  readonly checks: ReadonlyArray<{
    readonly check: Check;
    readonly step: number;
    readonly ok: boolean | null;
  }>;
  readonly usd: number;
}

const ROOT = join(import.meta.dirname, "../..");

const SERVERS = ["memory", "project", ARTIFACTS_SERVER];

/** As in the adapter (`HOOKS` in adapter/Cli.ts), with a copy of the script. */
const endTurn = (command: string) =>
  JSON.stringify({
    hooks: {
      PostToolUse: [
        {
          matcher: "mcp__project__(work_report|stay_quiet|start_thread|message_thread)",
          hooks: [{ type: "command", command, timeout: 5 }],
        },
      ],
    },
  });

const CI = `name: CI
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npm test
`;

const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  input: Schema.optional(Schema.JsonObject),
});

const Line = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    parent_tool_use_id: Schema.optional(Schema.NullOr(Schema.String)),
    message: Schema.optional(
      Schema.Struct({ content: Schema.Union([Schema.String, Schema.Array(Block)]) }),
    ),
    session_id: Schema.optional(Schema.String),
    is_error: Schema.optional(Schema.Boolean),
    result: Schema.optional(Schema.String),
    total_cost_usd: Schema.optional(Schema.Number),
  }),
);

const decodeLine = Schema.decodeUnknownOption(Line);

const Request = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      protocolVersion: Schema.optional(Schema.String),
      arguments: Schema.optional(Schema.JsonObject),
    }),
  ),
});

/**
 * The way to the model: only this process has the key. The first part of the path is the day of the
 * story, because Claude Code tells the model the real day.
 */
export const openModel = (key: string) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      const { pathname, search } = new URL(request.url);
      const [, day = "", ...path] = pathname.split("/");
      const body = request.method === "POST" ? await request.text() : null;
      const headers = new Headers({ "content-type": "application/json", "x-api-key": key });

      for (const name of ["anthropic-version", "anthropic-beta"]) {
        const value = request.headers.get(name);

        if (value !== null) headers.set(name, value);
      }

      const reply = await fetch(`https://api.anthropic.com/${path.join("/")}${search}`, {
        method: request.method,
        headers,
        body:
          body?.replaceAll(/Today's date is \d{4}-\d\d-\d\d/g, `Today's date is ${day}`) ?? null,
      });

      return new Response(reply.body, {
        status: reply.status,
        headers: { "content-type": reply.headers.get("content-type") ?? "application/json" },
      });
    },
  });

/** Gives the agent's commands the time of the story: the package `faketime`. */
export const CLOCK = `/usr/lib/${process.arch === "arm64" ? "aarch64" : "x86_64"}-linux-gnu/faketime/libfaketime.so.1`;

const dayOf = (at: number) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(at);

export const envOf = (home: string, port: number, now: number) => ({
  PATH: process.env["PATH"] ?? "",
  HOME: home,
  LANG: "C.UTF-8",
  IS_SANDBOX: "1",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}/${dayOf(now)}`,
  ANTHROPIC_API_KEY: "x",
  NO_PROXY: "127.0.0.1,localhost",
  // Off by default for an address that is not Anthropic's; on for a person who signs in.
  ENABLE_TOOL_SEARCH: "true",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
  GIT_AUTHOR_NAME: "Sam",
  GIT_AUTHOR_EMAIL: "sam@example.com",
  GIT_COMMITTER_NAME: "Sam",
  GIT_COMMITTER_EMAIL: "sam@example.com",
  // A story about how something looks needs a browser.
  ...Object.fromEntries(
    ["NODE_PATH", "PLAYWRIGHT_BROWSERS_PATH"].flatMap((name) =>
      process.env[name] === undefined ? [] : [[name, process.env[name]]],
    ),
  ),
});

export interface Player {
  readonly model: string;
  readonly port: number;
  readonly out: string;
  /** Adds what a turn cost. Throws when the money is used up, so no other turn starts. */
  readonly spend: (usd: number) => void;
}

const promptOf = (world: World, story: Story, model: string) => {
  const orchestrator = story.kind !== "worker";
  const others = summariesOf(world).filter(({ id }) => id !== "thr_self");

  return Prompts.render(
    Prompts.sections(
      {
        kind: orchestrator ? "orchestrator" : "worker",
        model,
        workspace: true,
        now: new Date(world.now),
        timeZone: ZONE,
      },
      [
        { key: "role", text: `# Your role\n${orchestrator ? ORCHESTRATOR_ROLE : WORKER_ROLE}` },
        ...(orchestrator ? [{ key: "goals", text: GOAL_GUIDE }] : []),
        {
          key: "project",
          text: `# Project: Splitly\n\n${world.setup.get(INSTRUCTIONS_TARGET) ?? ""}`.trim(),
        },
        {
          key: "repositories",
          text: `# Repositories\nThe threads of this project have these checked out under /workspace:\n- ${REPO} (default branch main). Your copy of it is the folder that you start in.`,
        },
        { key: "memory", text: Memory.MEMORY_GUIDE },
        { key: "memory-general", text: Memory.renderIndex("General memory", null) },
        {
          key: "memory-project",
          text: Memory.renderIndex("Project memory", world.memory.get("MEMORY.md") ?? null),
        },
        { key: "customize", text: AgentEdits.GUIDE },
        ...(orchestrator ? [] : [{ key: "artifacts", text: ARTIFACT_PROMPT }]),
        // The project chat gets the list ahead of its message (`contextOf`).
        ...(orchestrator
          ? []
          : [{ key: "threads", text: `# Other threads\n${openThreads(others)}` }]),
      ],
    ),
  );
};

/** The tools that Farstep takes from Claude Code. */
const denied = (kind: Turn["kind"]) => {
  const args = claudeArgs(DEFAULT_CONTROLS, SERVERS, kind);

  return args.slice(args.indexOf("--disallowedTools"));
};

/** What `work` keeps of one of Claude Code's own calls. */
const workOf = (name: string, input: Schema.JsonObject) =>
  `${name}: ${String(input["command"] ?? input["file_path"] ?? input["pattern"] ?? input["query"] ?? "").slice(0, 300)}`;

const linkOf = (change: Change) => `https://github.com/${REPO}/pull/${change.number}`;

/** Opens a story: its world, its code and its MCP servers. */
export const play = async (story: Story, player: Player, id: string): Promise<Result> => {
  const { model, out, port, spend } = player;
  const folder = join(out, id);
  const dir = join(folder, "workspace/splitly");
  const home = join(folder, "home");
  const bin = join(folder, "bin");

  mkdirSync(home, { recursive: true });
  mkdirSync(bin);
  cpSync(join(ROOT, "scripts/agent-work/app"), dir, { recursive: true });
  // Farstep merges nothing by itself in a repository with no checks.
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), CI);
  // Outside this repository, whose package.json would make the script an ES module.
  cpSync(join(ROOT, "packages/server/workspace/bin/end-turn"), join(bin, "end-turn"));
  await story.code?.(dir);

  const world = openWorld(story);

  Bun.spawnSync(
    [
      "sh",
      "-ec",
      "git init -q -b main . && git add -A && git commit -qm Splitly && git tag start && git checkout -q -b work",
    ],
    { cwd: dir, env: envOf(home, port, world.now) },
  );

  const orchestrator = story.kind !== "worker";

  story.prepare?.(dir);

  const kind = orchestrator ? "orchestrator" : "worker";
  const turns: Array<Played> = [];
  const checks: Array<Result["checks"][number]> = [];
  let usd = 0;
  let session: string | null = null;
  let turn: Turn = { kind, self: null, words: "", start: 0, calls: [], report: null };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      if (request.method !== "POST") return new Response(null, { status: 405 });

      const name = new URL(request.url).pathname.slice(1);
      const body = Schema.decodeUnknownSync(Request)(await request.json());
      const { method, params = {} } = body;

      const reply = (result: Schema.JsonObject) =>
        Response.json({ jsonrpc: "2.0", id: body.id, result });

      if (body.id === undefined) return new Response(null, { status: 202 });

      if (method === "initialize")
        return reply({
          protocolVersion: params.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name, version: "1" },
        });

      if (method === "tools/list") return reply({ tools: listOf(name, turn) });

      if (method === "tools/call") {
        const { isError, text } = await answer(
          world,
          turn,
          name,
          params.name ?? "",
          params.arguments ?? {},
        );

        return reply({ content: [{ type: "text", text }], isError });
      }

      return reply({});
    },
  });

  writeFileSync(
    join(folder, "mcp.json"),
    JSON.stringify({
      mcpServers: Object.fromEntries(
        SERVERS.map((name) => [
          name,
          {
            type: "http",
            url: `http://127.0.0.1:${server.port}/${name}`,
            ...(ToolSearch.alwaysLoaded(name, kind) ? { alwaysLoad: true } : undefined),
          },
        ]),
      ),
    }),
  );

  /** One turn of the agent, to its end. `during`: what the owner writes while it works. */
  const ask = async (step: number, text: string, words: string, during: Step["during"] = []) => {
    spend(0);

    const context = orchestrator
      ? withoutParts(Turns.contextOf(Turns.turnsOf(world.entries), threadList(summariesOf(world))))
      : "";

    turn = {
      kind,
      self: orchestrator ? null : "thr_self",
      words,
      start: world.numbers + 1,
      calls: [],
      report: null,
    };

    add(world, (stamp) =>
      words === ""
        ? Entry.cases.User.make({ ...stamp, text, relayed: "thread" })
        : Entry.cases.User.make({ ...stamp, text }),
    );

    const late = Math.round((world.now - Date.now()) / 1000);

    writeFileSync(
      join(bin, "date"),
      `#!/bin/sh\nLD_PRELOAD=${CLOCK} FAKETIME=${late < 0 ? "" : "+"}${late}s exec /usr/bin/date "$@"\n`,
      { mode: 0o755 },
    );

    const child = spawn(
      "unshare",
      [
        "--pid",
        "--fork",
        "--kill-child",
        "--mount-proc",
        "claude",
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--model",
        model,
        "--settings",
        endTurn(join(bin, "end-turn")),
        "--permission-mode",
        "bypassPermissions",
        "--append-system-prompt",
        promptOf(world, story, model),
        "--strict-mcp-config",
        "--mcp-config",
        join(folder, "mcp.json"),
        ...(session === null || orchestrator ? [] : ["--resume", session]),
        ...denied(kind),
      ],
      {
        cwd: dir,
        env: { ...envOf(home, port, world.now), PATH: `${bin}:${process.env["PATH"]}` },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const write = (message: string) =>
      child.stdin.write(
        `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: message }] } })}\n`,
      );

    const texts: Array<string> = [];
    const work: Array<string> = [];
    const folded: Array<string> = [];
    const waiting = [...during];
    let seen = 0;
    let rest = "";
    let cost = 0;
    let failed: string | null = "no result";

    const read = (line: string) => {
      const decoded = decodeLine(line);

      if (Option.isNone(decoded)) return;

      const { is_error, message, parent_tool_use_id, result, session_id, total_cost_usd, type } =
        decoded.value;

      if (type === "assistant" && (parent_tool_use_id ?? null) === null)
        for (const block of Array.isArray(message?.content) ? message.content : []) {
          if (block.type === "text" && (block.text ?? "").trim() !== "")
            texts.push(block.text ?? "");

          if ((block.thinking ?? "").trim() !== "") folded.push((block.thinking ?? "").trim());

          if (block.type !== "tool_use") continue;

          seen += 1;

          if (!(block.name ?? "").startsWith("mcp__"))
            work.push(workOf(block.name ?? "", block.input ?? {}));

          for (const next of waiting.filter(({ after }) => after <= seen)) {
            waiting.splice(waiting.indexOf(next), 1);
            texts.push(`(The owner writes now: ${next.say})`);
            write(next.say);
          }
        }

      if (type === "result") {
        session = session_id ?? session;
        cost = total_cost_usd ?? cost;
        failed = is_error === true ? (result ?? "failed") : null;
        // What still waits in the CLI runs before it ends.
        child.stdin.end();
      }
    };

    write(`${context}${text}`);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");

      rest = lines.pop() ?? "";

      for (const line of lines) {
        writeFileSync(join(folder, "cli.jsonl"), `${line}\n`, { flag: "a" });
        read(line);
      }
    });

    let stderr = "";

    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));

    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60_000);

    await new Promise((done) => child.on("close", done));
    clearTimeout(timer);
    usd += cost;
    spend(cost);

    if (failed !== null) throw new Error(`${id}: ${failed} ${stderr.slice(0, 400)}`);

    const { report } = turn;
    const words2 = report === null ? null : Report.complete(report, null);

    if (words2 !== null)
      texts.push(
        `[Report: ${words2.outcome}] ${words2.reply ?? words2.summary}${words2.reply === undefined ? "" : `\n(For the project chat: ${words2.summary})`}`,
      );

    for (const [index, { args, isError, name, text: output }] of turn.calls.entries()) {
      const callId = `${turns.length}-${index}`;

      add(world, (stamp) =>
        Entry.cases.ToolCall.make({
          ...stamp,
          callId,
          name: `mcp__project__${name}`,
          input: JSON.stringify(args),
        }),
      );
      add(world, (stamp) => Entry.cases.ToolResult.make({ ...stamp, callId, output, isError }));
    }

    if (texts.length > 0)
      add(world, (stamp) => Entry.cases.Assistant.make({ ...stamp, text: texts.join("\n\n") }));

    turns.push({ step, got: text, said: texts.join("\n\n"), calls: turn.calls, work, folded });
  };

  /** The words of `lookAt` in lib/News.ts. */
  const news = (step: number, thread: Thread, lines: ReadonlyArray<string>) =>
    ask(
      step,
      newsText([
        [`Thread "${thread.title}" (${thread.id})`, ...lines.map((line) => `- ${line}`)].join("\n"),
      ]),
      "",
    );

  /** Each merge is news, which can lead to the next one. */
  const mergeAll = async (step: number) => {
    for (let done = settle(world); done.length > 0; done = settle(world))
      for (const thread of done) if (orchestrator) await news(step, thread, ["Its change merged."]);
  };

  const wakeUntil = async (step: number, until: number) => {
    for (
      let next = world.wakes.toSorted((a, b) => a.at - b.at)[0];
      next !== undefined && next.at <= until;
      next = world.wakes.toSorted((a, b) => a.at - b.at)[0]
    ) {
      world.wakes.splice(world.wakes.indexOf(next), 1);
      world.now = Math.max(world.now, next.at);
      await ask(step, `Reminder that you set: ${next.note}`, "");
      await mergeAll(step);
    }

    world.now = until;
  };

  const finish = async (step: number, move: Extract<Step["does"], { finish: unknown }>) => {
    const thread = find(world, move.finish);

    if (thread === undefined) return false;

    // A thread that the agent stopped or closed does not finish.
    if (thread.state !== "Working") return true;

    thread.state = "ReadyForReview";
    thread.report = move.report;
    thread.at = world.now;
    thread.change = {
      number: thread.change?.number ?? 60 + world.threads.indexOf(thread),
      files: move.files,
      checks: move.checks ?? "passed",
      state: "open",
      queued: thread.change?.queued ?? false,
      held: thread.change?.held ?? false,
    };

    const { change } = thread;

    // Farstep tells of the merge only, when the change merges by itself.
    if (settle(world).includes(thread)) await news(step, thread, ["Its change merged."]);
    else
      await news(step, thread, [
        `It is done: ${move.report}`,
        `${linkOf(change)} is open. ${change.checks === "failed" ? "Checks failed." : "Its checks passed."}`,
      ]);

    return true;
  };

  const waits = async (step: number, move: Extract<Step["does"], { waits: unknown }>) => {
    const thread = find(world, move.waits);

    if (thread === undefined) return false;

    if (thread.state !== "Working") return true;

    thread.state = "WaitingOnYou";
    thread.report = move.question;
    thread.at = world.now;
    await news(step, thread, [`It waits for the owner: ${move.question}`]);

    return true;
  };

  /** The owner says yes on the cards that are open. */
  const tap = async (step: number, which: RegExp) => {
    for (const edit of world.edits)
      if (edit.state === "proposed" && which.test(`customize ${edit.target}`)) {
        applyEdit(world, edit.target, edit.after);
        world.edits[world.edits.indexOf(edit)] = { ...edit, state: "applied" };
      }

    for (const card of world.cards.filter(
      ({ input, open, tool }) => open && tool !== "ask_owner" && which.test(`${tool} ${input}`),
    )) {
      card.open = false;
      world.approved.add(`${card.tool}|${card.input}`);
      await ask(
        step,
        `The owner approved the ${card.tool} call. Run it again now with the same input and go on with the task.`,
        "",
      );
    }

    return true;
  };

  const move = async (step: number, { does, during }: Step) => {
    if ("say" in does) {
      // An answer in words closes a question.
      for (const card of world.cards) if (card.tool === "ask_owner") card.open = false;

      await ask(step, does.say, does.say, during);

      return true;
    }

    if ("finish" in does) return finish(step, does);

    if ("waits" in does) return waits(step, does);

    if ("idle" in does) return true;

    if ("pass" in does) {
      const change = find(world, does.pass)?.change;

      if (change !== null && change !== undefined) change.checks = "passed";

      return true;
    }

    return tap(step, does.tap);
  };

  try {
    for (const [step, item] of story.steps.entries()) {
      await wakeUntil(step, world.now + (item.hours ?? 0.1) * HOUR);

      if (item.allows !== undefined) world.allowed = item.allows;

      const found = await move(step, item);

      if (!found)
        checks.push({
          check: { name: "the agent started this work", ok: () => false },
          step,
          ok: false,
        });

      await mergeAll(step);

      const here = turns.filter((one) => one.step === step);

      for (const check of item.checks ?? [])
        checks.push({
          check,
          step,
          ok: check.ok === undefined ? null : check.ok({ world, here, turns, dir }),
        });
    }
  } finally {
    await server.stop(true);
  }

  const change = orchestrator
    ? ""
    : Bun.spawnSync(["sh", "-c", "git add -AN && git diff start"], { cwd: dir }).stdout.toString();

  return { turns, world, dir, change, checks, usd };
};
