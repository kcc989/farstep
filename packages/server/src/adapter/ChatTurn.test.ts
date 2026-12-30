import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { agentUse } from "../lib/Box.ts";
import { AgentEvent } from "./Adapter.ts";
import { eventsOfLine, findWork } from "./Cli.ts";

/*
 * `chat-turn` with a CLI that acts like Claude Code: it works for a moment on a message,
 * reads the messages that came meanwhile after its step, and starts on a later one by itself.
 */
const FAKE = `
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const text = (line) => line.message.content[0].text;
const waiting = [];
let busy = false;
const start = (line) => say({ type: "command_lifecycle", state: "started", command_uuid: line.uuid });
const next = () => {
  const line = waiting.shift();
  if (line === undefined) return;
  busy = true;
  start(line);
  const read = [text(line)];
  setTimeout(() => {
    for (const more of waiting.splice(0)) { start(more); read.push(text(more)); }
    setTimeout(() => {
      say({ type: "result", result: read.join("+") });
      busy = false;
      next();
    }, 700);
  }, 700);
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  const line = JSON.parse(raw);
  say({ type: "command_lifecycle", state: "queued", command_uuid: line.uuid });
  waiting.push(line);
  if (!busy) next();
});
`;

const dir = mkdtempSync(join(tmpdir(), "farstep-turn-"));
const script = join(dir, "chat-turn");
const cli = join(dir, "cli.cjs");
const env = { ...process.env, FARSTEP_TURN_DIR: dir };

// Outside the package, as in the image: here Node reads a file with no extension as a module.
copyFileSync(new URL("../../workspace/bin/chat-turn", import.meta.url), script);

chmodSync(script, 0o755);

writeFileSync(cli, FAKE);

const run = (...args: ReadonlyArray<string>) =>
  spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterAll(() => {
  execFileSync(process.execPath, [script, "--end"], { env });
});

/** The lines of a turn's log that the CLI wrote, without those of `chat-turn` itself. */
const linesOf = (id: string) =>
  readFileSync(join(dir, `turn-${id}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .filter((line) => !line.startsWith('{"type":"farstep_'));

it("gives a running turn each message once, and ends it after the last answer", async () => {
  run("t1", "first", "", process.execPath, cli);
  await sleep(200);

  expect(run("--join", "t1", "m1", "during").status).toBe(0);
  expect(run("--join", "t1", "m1", "during").status).toBe(0);
  await sleep(700);
  expect(run("--join", "t1", "m2", "late").status).toBe(0);

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t1.exit")); tries++)
    await sleep(100);

  expect(run("--join", "t1", "m3", "too late").status).toBe(1);

  const lines = linesOf("t1");

  expect(lines.map((line) => JSON.parse(line).result)).toEqual(["first+during", "late"]);
  // The first answer is not the end of the turn.
  expect(lines.map((line) => eventsOfLine(line).length)).toEqual([0, 1]);
}, 20_000);

/** It works on a command for ever, and reads a message only when the command goes to the background. */
const STUCK = `
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
let asked = 0;
let message = null;
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  const line = JSON.parse(raw);
  if (line.type === "control_request") {
    asked += 1;
    say({ type: "control_response", response: { subtype: "success", request_id: line.request_id } });
    // Claude Code knows a command only some seconds after its start.
    if (asked === 2) {
      say({ type: "command_lifecycle", state: "started", command_uuid: message });
      setTimeout(() => say({ type: "result", result: line.request.subtype }), 3000);
      setInterval(() => {}, 1000);
    }
    if (asked > 2) say({ type: "result", result: "asked again" });
    return;
  }
  if (message === null) say({ type: "command_lifecycle", state: "started", command_uuid: line.uuid });
  message = line.uuid;
});
`;

it("asks for the background until the CLI reads the message, and not after it", async () => {
  const stuck = join(dir, "stuck.cjs");

  writeFileSync(stuck, STUCK);
  run("t5", "first", "", process.execPath, stuck);
  await sleep(200);
  expect(run("--join", "t5", "m5", "hello", "0").status).toBe(0);

  for (let tries = 0; tries < 100 && !existsSync(join(dir, "turn-t5.exit")); tries++)
    await sleep(100);

  expect(linesOf("t5").map((line) => JSON.parse(line).result)).toEqual(["background_tasks"]);
}, 20_000);

/** It reads the first message that joins, not the second, and then the kernel kills it. */
const KILLED = `
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
let count = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  const line = JSON.parse(raw);
  count += 1;
  if (count < 3) say({ type: "command_lifecycle", state: "started", command_uuid: line.uuid });
  else setTimeout(() => process.kill(process.pid, "SIGKILL"), 300);
});
`;

it("says which messages the CLI had not read when it was killed", async () => {
  const killed = join(dir, "killed.cjs");
  const held = join(dir, "turn-t6.held");

  writeFileSync(killed, KILLED);
  run("t6", "first", "", process.execPath, killed);
  await sleep(200);
  expect(run("--join", "t6", "read", "one").status).toBe(0);
  await sleep(200);
  expect(existsSync(held)).toBe(false);
  expect(run("--join", "t6", "a/b", "two").status).toBe(0);

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t6.exit")); tries++)
    await sleep(100);

  expect(readFileSync(join(dir, "turn-t6.exit"), "utf8").trim()).toBe("137");
  expect(JSON.parse(readFileSync(held, "utf8"))).toEqual(["a/b"]);
}, 20_000);

it("takes a prompt from stdin that is too long for an argument", async () => {
  const long = "x".repeat(200_000);

  spawnSync(process.execPath, [script, "--stdin", "t2", "", process.execPath, cli], {
    env,
    encoding: "utf8",
    input: long,
  });

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t2.exit")); tries++)
    await sleep(100);

  const [line = ""] = linesOf("t2");

  expect(JSON.parse(line).result).toBe(long);
}, 20_000);

it("sends the turns of a project chat as blocks, and marks the last one for the cache", async () => {
  const echo = join(dir, "echo.cjs");

  writeFileSync(
    echo,
    `process.stdin.once("data", (line) => console.log(JSON.stringify({ type: "result", result: JSON.parse(line).message.content })))`,
  );

  spawnSync(process.execPath, [script, "t4", "one\u001Etwo\u001Enow", "", process.execPath, echo], {
    env: { ...env, CLAUDE_CODE_PROMPT_CACHE_TTL: "1h" },
  });

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t4.exit")); tries++)
    await sleep(100);

  const [line = ""] = linesOf("t4");

  expect(JSON.parse(line).result).toEqual([
    { type: "text", text: "one" },
    { type: "text", text: "two", cache_control: { type: "ephemeral", ttl: "1h" } },
    { type: "text", text: "now" },
  ]);
}, 20_000);

it("goes on in a copy of a conversation that ends at a message", async () => {
  const says = `process.stdin.once("data", () => console.log(JSON.stringify({ type: "result", result: process.argv.slice(2).join(" ") })))`;
  const args = join(dir, "args.cjs");

  writeFileSync(args, says);
  run("t3", "go", "s1@u1", process.execPath, args);

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t3.exit")); tries++)
    await sleep(100);

  const [line = ""] = linesOf("t3");

  expect(JSON.parse(line).result).toBe("--resume s1 --fork-session --resume-session-at u1");
}, 20_000);

/*
 * A CLI that acts like Claude Code after a turn left a command in the background: the command ends
 * 300 ms after the first answer, and the CLI goes on by itself for a second. A message that comes
 * meanwhile starts after that. "cut" is a conversation whose command the stop of a workspace ended.
 */
const LEAVES = `
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const life = (line, state) => say({ type: "command_lifecycle", state, command_uuid: line.uuid });
const spoke = (text) => say({ type: "assistant", session_id: "s1", message: { content: [{ type: "text", text }] } });
const origin = { kind: "task-notification" };
const waiting = [];
let busy = false;
let left = false;
const next = () => {
  if (busy || waiting.length === 0) return;
  const line = waiting.shift();
  life(line, "started");
  say({ type: "result", num_turns: 1, result: line.message.content[0].text });
  if (left) return;
  left = true;
  say({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b1" }] });
  setTimeout(() => {
    busy = true;
    say({ type: "system", subtype: "background_tasks_changed", tasks: [] });
    say({ type: "system", subtype: "task_notification", summary: "The build ended" });
    say({ type: "system", subtype: "init", session_id: "s1" });
    spoke("I go on");
    setTimeout(() => {
      spoke("All done");
      say({ type: "result", num_turns: 2, origin, result: "All done" });
      busy = false;
      next();
    }, 1000);
  }, 300);
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  const line = JSON.parse(raw);
  life(line, "queued");
  if (line.message.content[0].text === "cut") say({ type: "result", num_turns: 0, origin, result: "" });
  waiting.push(line);
  next();
});
`;

/** Stands in for Claude Code with a subagent that works on after the turn, and then answers. */
const HELPS = `
const say = (line) => process.stdout.write(JSON.stringify({ session_id: "s1", ...line }) + "\\n");
const system = (subtype, more) => say({ type: "system", subtype, ...more });
const said = (block, parent) => say({ type: "assistant", parent_tool_use_id: parent, message: { content: [block] } });
const task = { task_id: "a1", task_type: "local_agent", description: "Look around", start_time: 5 };
require("node:readline").createInterface({ input: process.stdin }).on("line", () => {
  said({ type: "tool_use", id: "t1", name: "Agent", input: {} }, null);
  system("background_tasks_changed", { tasks: [task, { ...task, task_id: "w1", ambient: true }] });
  system("task_started", { task_id: "a1", tool_use_id: "t1" });
  say({ type: "result", num_turns: 1, result: "" });
  setTimeout(() => {
    said({ type: "tool_use", id: "t2", name: "Read", input: {} }, "t1");
    system("task_notification", { task_id: "a1", tool_use_id: "t1", status: "completed", summary: "Found it" });
    system("background_tasks_changed", { tasks: [] });
    said({ type: "text", text: "It is there" }, null);
    say({ type: "result", num_turns: 2, result: "It is there" });
  }, 300);
});
`;

/** A folder of its own with a CLI, and the thread that `chat-turn` tells of the work. */
const leaver = async (source = LEAVES) => {
  const root = join(dir, crypto.randomUUID());
  const program = join(root, "leaves.cjs");

  const told: Array<{ name: string; arguments: { id: string; session: string; text: string } }> =
    [];

  const thread = createServer((request, response) => {
    let body = "";

    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      told.push(JSON.parse(body).params);
      response.end(JSON.stringify({ result: { content: [{ text: '{"taken":true}' }] } }));
    });
  });

  await new Promise<void>((resolve) => thread.listen(0, "127.0.0.1", resolve));

  // SAFETY: a server that listens on a port has an address with that port.
  const { port } = thread.address() as AddressInfo;

  mkdirSync(root);
  writeFileSync(program, source);
  writeFileSync(
    join(root, "mcp.json"),
    JSON.stringify({ mcpServers: { farstep: { url: `http://127.0.0.1:${port}/farstep` } } }),
  );

  const own = { ...env, FARSTEP_TURN_DIR: root };
  const call = (...args: ReadonlyArray<string>) => execFileSync(script, args, { env: own });

  return {
    root,
    told,
    send: (id: string, text: string) => call(id, text, "", process.execPath, program),
    events: (id: string) =>
      readFileSync(join(root, `turn-${id}.jsonl`), "utf8")
        .split("\n")
        .flatMap((line) => eventsOfLine(line))
        .filter(AgentEvent.isAnyOf(["ToolCall", "ToolResult", "Background", "Text"])),
    said: (id: string) =>
      readFileSync(join(root, `turn-${id}.jsonl`), "utf8")
        .trim()
        .split("\n")
        .flatMap((line) => eventsOfLine(line))
        .filter(AgentEvent.guards.Text)
        .map((event) => event.text),
    results: (id: string) =>
      readFileSync(join(root, `turn-${id}.jsonl`), "utf8")
        .split("\n")
        .filter((line) => line.includes('"type":"result"'))
        .map((line) => JSON.parse(line).result),
    ended: async (id: string) => {
      for (let tries = 0; tries < 80 && !existsSync(join(root, `turn-${id}.exit`)); tries++)
        await sleep(100);
    },
    find: (id: string) =>
      execFileSync("sh", ["-c", findWork(id, root)], { encoding: "utf8" }).trim(),
    close: () => {
      call("--end");
      thread.close();
    },
  };
};

it("gives work that the CLI does by itself a log of its own, and tells the thread", async () => {
  const talk = await leaver();

  talk.send("w1", "first");
  await talk.ended("w1");
  expect(readFileSync(join(talk.root, "chat/background"), "utf8")).toBe("1\n");
  await sleep(600);

  const [work] = talk.told;
  const id = work?.arguments.id ?? "";

  expect(work).toEqual({
    name: "background",
    arguments: { id, session: "s1", text: "The build ended" },
  });
  expect(existsSync(join(talk.root, "chat/background"))).toBe(false);
  expect(talk.find(id)).toBe("here");

  await talk.ended(id);
  expect(talk.said(id)).toEqual(["I go on", "All done"]);
  expect(talk.results("w1")).toEqual(["first"]);
  expect(talk.find("bg:other")).toBe("gone");
  talk.close();
}, 20_000);

it("gives a message its own answer when it comes during such work", async () => {
  const talk = await leaver();

  talk.send("w1", "first");
  await talk.ended("w1");
  await sleep(700);
  talk.send("w2", "second");
  await talk.ended("w2");

  expect(talk.said("w2")).toEqual(["I go on", "All done"]);
  expect(talk.results("w2")).toEqual(["All done", "second"]);
  expect(talk.find(talk.told[0]?.arguments.id ?? "")).toBe("joined");
  expect(readdirSync(talk.root).filter((name) => /^turn-bg.*jsonl$/.test(name))).toEqual([]);
  talk.close();
}, 20_000);

it("does not take a note of a command that was cut off for the answer", async () => {
  const talk = await leaver();

  talk.send("w1", "cut");
  await talk.ended("w1");

  expect(talk.results("w1")).toEqual(["", "cut"]);
  talk.close();
}, 20_000);

it("shows when a command in the background was cut off with its process", async () => {
  const talk = await leaver();

  const use = () =>
    execFileSync("sh", ["-c", agentUse(join(talk.root, "chat"))], { encoding: "utf8" }).trim();

  talk.send("w1", "first");
  await talk.ended("w1");
  expect(use()).toBe("waits");

  process.kill(-Number(readFileSync(join(talk.root, "chat/pid"), "utf8")), "SIGKILL");
  await sleep(200);
  expect(use()).toBe("gone");
  talk.close();
}, 20_000);

it("shows what runs in the background, and what a subagent did between two turns", async () => {
  const { Background, Text, ToolCall, ToolResult } = AgentEvent.cases;
  const talk = await leaver(HELPS);
  const task = { id: "a1", kind: "subagent", title: "Look around", startedAt: 5 } as const;

  talk.send("w1", "first");
  await talk.ended("w1");
  expect(talk.events("w1")).toEqual([
    Background.make({ tasks: [] }),
    ToolCall.make({ callId: "t1", name: "Agent", input: "{}" }),
    Background.make({ tasks: [task] }),
    Background.make({ tasks: [{ ...task, callId: "t1" }] }),
  ]);
  await sleep(600);

  const id = talk.told[0]?.arguments.id ?? "";

  await talk.ended(id);
  expect(talk.events(id)).toEqual([
    ToolCall.make({ callId: "t2", name: "Read", input: "{}", parent: "t1" }),
    ToolResult.make({ callId: "t1", output: "Found it", isError: false }),
    Background.make({ tasks: [] }),
    Text.make({ text: "It is there" }),
  ]);
  talk.close();
}, 20_000);
