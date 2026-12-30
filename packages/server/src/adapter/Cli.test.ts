import type * as Schema from "effect/Schema";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentEvent } from "./Adapter.ts";
import {
  COPY,
  eventsOfLine,
  findAgyTalk,
  exitMessage,
  findTalk,
  isAuthError,
  parseTurnRead,
  textAfterRestart,
  turnCost,
  turnReader,
} from "./Cli.ts";

describe("turn log reads", () => {
  it("keeps a line that is still being written for the next read", () => {
    expect(parseTurnRead('{"a":1}\n{"b":')).toEqual({ lines: ['{"a":1}'], exit: null });
    expect(parseTurnRead("")).toEqual({ lines: [], exit: null });
  });

  it("ends with the exit line, which is not a log line", () => {
    expect(parseTurnRead('{"a":1}\n\n{"type":"farstep_exit","code":0}\n')).toEqual({
      lines: ['{"a":1}'],
      exit: '{"type":"farstep_exit","code":0}',
    });
  });
});

describe("the Antigravity CLI's named result line", () => {
  it("gives the answer, the conversation and the end of the turn", () => {
    const line = JSON.stringify({
      event: "result",
      result: {
        conversation_id: "c1",
        status: "OK",
        response: "Hello",
        usage: { input_tokens: 3 },
      },
    });

    expect(eventsOfLine(line)).toMatchObject([
      { sessionId: "c1" },
      { text: "Hello" },
      { inputTokens: 3 },
      { stopReason: "end" },
    ]);
  });

  it("ends the turn with the CLI's error", () => {
    const line = JSON.stringify({
      event: "result",
      result: { conversation_id: "none", status: "ERROR", error: "conversation not found" },
    });

    expect(eventsOfLine(line).at(-1)).toMatchObject({ stopReason: "error" });
  });
});

/** Lines as version 1.6.4 of the Antigravity CLI writes them. */
const step = (index: number, state: string, more: Schema.JsonObject) =>
  JSON.stringify({
    event: "step_update",
    step_update: { conversation_id: "c1", step_index: index, state, ...more },
  });

const says = (index: number, state: string, text: string) =>
  step(index, state, { step_type: "agent_response", text_delta: text });

const runs = (index: number, state: string, output?: string) =>
  step(index, state, {
    step_type: "tool",
    tool_name: "run_command",
    tool_info: {
      name: "run_command",
      parameters: { CommandLine: "bun test" },
      output: output ?? "",
    },
  });

const ended = JSON.stringify({
  event: "result",
  result: { conversation_id: "c1", status: "SUCCESS", response: "Let me look.\nDone.\nMore.\n" },
});

const total = (turns: number) =>
  JSON.stringify({
    event: "result",
    result: { status: "SUCCESS", num_turns: turns, usage: { input_tokens: 110 } },
  });

const used = (...lines: ReadonlyArray<string>) =>
  lines
    .flatMap(turnReader(true).read)
    .filter(AgentEvent.guards.Usage)
    .map(({ inputTokens }) => inputTokens);

describe("the steps of the Antigravity CLI", () => {
  const { Session, Text, TextDelta, ToolCall, ToolResult } = AgentEvent.cases;

  it("shows the text and the calls as they come, and keeps each answer once", () => {
    const reader = turnReader(true);

    const seen = [
      JSON.stringify({ event: "init", conversation_id: "c1", init: { model: "m" } }),
      says(1, "ACTIVE", "Let me "),
      says(1, "DONE", "look.\n"),
      runs(2, "ACTIVE"),
      runs(2, "DONE", "Command exited with code 3.\n\nCommand output:\nbad\r\n"),
      says(3, "DONE", "Done.\n"),
      says(4, "DONE", "More.\n"),
      ended,
    ].flatMap(reader.read);

    expect(seen.slice(0, -2)).toEqual([
      Session.make({ sessionId: "c1" }),
      TextDelta.make({ text: "Let me " }),
      TextDelta.make({ text: "look.\n" }),
      Text.make({ text: "Let me look.\n" }),
      ToolCall.make({ callId: "c1:2", name: "bash", input: '{"command":"bun test"}' }),
      ToolResult.make({ callId: "c1:2", output: "exit 3\nbad\n", isError: false }),
      TextDelta.make({ text: "Done.\n" }),
      Text.make({ text: "Done.\n" }),
      TextDelta.make({ text: "More.\n" }),
      Text.make({ text: "More.\n" }),
      Session.make({ sessionId: "c1" }),
    ]);
    expect(seen.slice(-2).map(({ _tag }) => _tag)).toEqual(["Usage", "TurnEnded"]);
  });

  it("counts what each model call used, not the total of the conversation", () => {
    const call = step(1, "DONE", { step_type: "agent_response", usage: { input_tokens: 10 } });

    expect(used(call, call, total(2))).toEqual([10, 10]);
    expect(used(call, total(1))).toEqual([10]);
    // The model was not reached: nothing of the earlier turns counts again.
    expect(used(total(2))).toEqual([]);
    expect(used(total(1))).toEqual([110]);
  });

  it("does not let a new reader start in the middle of an answer", () => {
    const reader = turnReader(true);

    reader.read(says(1, "ACTIVE", "Let me "));
    expect(reader.midway()).toBe(true);
    reader.read(says(1, "DONE", "look.\n"));
    expect(reader.midway()).toBe(false);
  });

  it("says why a call failed", () => {
    const line = step(2, "ERROR", {
      tool_name: "read_file",
      tool_info: { parameters: { Path: "/a" }, error: { message: "file does not exist" } },
    });

    expect(eventsOfLine(line)).toEqual([
      ToolResult.make({ callId: "c1:2", output: "file does not exist", isError: true }),
    ]);
  });

  it("ends a command that still ran when the turn ended", () => {
    const reader = turnReader(true);

    reader.read(runs(2, "ACTIVE"));

    expect(reader.read(ended).filter(AgentEvent.guards.ToolResult)).toMatchObject([
      { callId: "c1:2", isError: false },
    ]);
  });
});

describe("a CLI that stops without a result", () => {
  it("says the exit and the last of stderr", () => {
    expect(exitMessage("exit 1", "")).toBe("The agent's CLI stopped (exit 1).");
    expect(exitMessage("exit 1", "unknown model")).toContain("unknown model");
  });

  it("blames the credential only when the provider refused it", () => {
    const refused = [
      "401 Unauthorized",
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"x"}}',
      'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"x"}}',
      "Failed to authenticate. API Error: 401 Invalid authentication credentials",
      "Failed to authenticate: OAuth session expired and could not be refreshed",
      "Invalid API key · Fix external API key",
      "Not logged in · Please run /login",
      "Login expired · Please run /login",
      "OAuth token revoked · Please run /login",
      "Your organization does not have access to Claude. Please login again.",
      "The agent's CLI stopped (exit 1): Error: authentication required. Run 'agy' to log in.",
      "authentication expired; please sign in again",
      "You are not logged into Antigravity.",
      "OAuth session expired or revoked",
      'oauth2: "invalid_grant" "Token has been expired or revoked."',
      "rpc error: code = Unauthenticated desc = x",
      "googleapi: Error 403: Permission denied, forbidden",
      '{"error":{"code":401,"status":"UNAUTHENTICATED"}}',
    ];

    const other = [
      "Available subcommands:\n  login  Sign in\n  logout",
      "ENOENT: no such file or directory, open '/home/author/x'",
      "API Error: 400 messages.403.content: Input should be a valid list",
      "src/login/oauth.ts:401:12 - error: 403 | const auth = credential;",
      "The cache expired after 401 ms",
      "fatal: Authentication failed for 'https://github.com/a/b.git/'",
      "You are not logged into any GitHub hosts. To log in, run: gh auth login",
      "Proxy Authentication Required",
      "Cannot find module './unauthorized.ts'",
    ];

    expect(refused.filter((error) => !isAuthError(error))).toEqual([]);
    expect(other.filter(isAuthError)).toEqual([]);
  });
});

const partialLine = (parent: string | null, delta: Readonly<Record<string, string>>) =>
  JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta },
    session_id: "s",
    parent_tool_use_id: parent,
  });

describe("partial text from Claude Code", () => {
  it("gives the text of the main conversation only", () => {
    expect(eventsOfLine(partialLine(null, { type: "text_delta", text: "Hel" }))).toEqual([
      AgentEvent.cases.TextDelta.make({ text: "Hel" }),
    ]);
    expect(eventsOfLine(partialLine("toolu_1", { type: "text_delta", text: "Hel" }))).toEqual([]);
    expect(
      eventsOfLine(partialLine(null, { type: "input_json_delta", partial_json: "{" })),
    ).toEqual([]);
  });
});

/** A Claude Code `user` line that the CLI wrote itself. */
const user = (content: ReadonlyArray<unknown>) =>
  JSON.stringify({ type: "user", message: { role: "user", content }, isSynthetic: true });

describe("a user message in the output of Claude Code", () => {
  it("is never the agent's text, but still gives the tool's result", () => {
    const note = { type: "text", text: "[Image: original 2560x1640, displayed at 2000x1281.]" };
    const result = { type: "tool_result", tool_use_id: "t1", content: "ok" };

    expect(eventsOfLine(user([note]))).toEqual([]);
    expect(eventsOfLine(user([result, note]))).toEqual([
      AgentEvent.cases.ToolResult.make({ callId: "t1", output: "ok", isError: false }),
    ]);
  });
});

const outputOf = (content: ReadonlyArray<unknown>) =>
  eventsOfLine(user([{ type: "tool_result", tool_use_id: "t1", content }])).flatMap((event) =>
    AgentEvent.guards.ToolResult(event) ? [event.output] : [],
  )[0] ?? "";

describe("a long tool result in blocks", () => {
  const picture = { type: "image", source: { type: "base64", data: "A".repeat(50_000) } };

  it("keeps its last words when a picture follows them", () => {
    const text = `exit 1\n${"x".repeat(40_000)}\n3 tests failed`;
    const output = outputOf([{ type: "text", text }, picture]);

    expect(output.length).toBeLessThanOrEqual(20_000);
    expect(output.startsWith("exit 1\n")).toBe(true);
    expect(output.endsWith("3 tests failed\n[The model got the picture.]")).toBe(true);
  });

  it("stays as it was when it is short", () => {
    const blocks = [{ type: "text", text: "ok" }];

    expect(outputOf(blocks)).toBe(JSON.stringify(blocks));
  });
});

describe("the cost of a turn from a running total", () => {
  it("is what the conversation's total grew by", () => {
    expect(turnCost(undefined, "s1", 0.5)).toBe(0.5);
    expect(turnCost({ sessionId: "s1", totalUsd: 0.5 }, "s1", 0.75)).toBe(0.25);
    // Another conversation, or a count that started again, has no earlier part.
    expect(turnCost({ sessionId: "s1", totalUsd: 0.5 }, "s2", 0.25)).toBe(0.25);
    expect(turnCost({ sessionId: "s1", totalUsd: 0.5 }, "s1", 0.125)).toBe(0.125);
    // The total of a copy has what the first one cost.
    expect(turnCost({ sessionId: COPY, totalUsd: 0.5 }, "s2", 0.75)).toBe(0.25);
  });
});

/** A Claude Code `compact_boundary` line. */
const boundary = (trigger: string) =>
  JSON.stringify({
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger, pre_tokens: 380_000, post_tokens: 24_000 },
  });

describe("Claude Code's compact boundary", () => {
  it("says whether the CLI compacted by itself, and the new context size", () => {
    expect(eventsOfLine(boundary("auto"))).toEqual([
      AgentEvent.cases.Compacted.make({ auto: true }),
      AgentEvent.cases.Context.make({ usedTokens: 24_000, windowTokens: null }),
    ]);
    expect(eventsOfLine(boundary("manual"))[0]).toEqual(
      AgentEvent.cases.Compacted.make({ auto: false }),
    );
  });
});

describe("a turn whose container restarted", () => {
  it("gets its whole message again when it has a context of its own", () => {
    const text = "<recent-conversation>…</recent-conversation>\n\nStart the search work.";

    expect(textAfterRestart({ text, newContext: true }, "s1", true)).toContain(text);
    expect(textAfterRestart({ text, newContext: false }, "s1", true)).not.toContain(text);
    expect(textAfterRestart({ text, newContext: true }, null, true)).toBe(text);
  });

  it("gets its whole message again when the save is older than the message", () => {
    expect(textAfterRestart({ text: "Fix the export.", newContext: false }, "s1", false)).toContain(
      "Fix the export.",
    );
  });
});

/** An assistant line of the main conversation, or of a subagent. */
const answerLine = (parent: string | null) =>
  JSON.stringify({
    type: "assistant",
    uuid: "u1",
    session_id: "s1",
    parent_tool_use_id: parent,
    message: { role: "assistant", content: [{ type: "text", text: "Hi" }] },
  });

describe("the place in a conversation of Claude Code", () => {
  it("is the last message of the main conversation, not one of a subagent", () => {
    expect(eventsOfLine(answerLine(null)).filter(AgentEvent.guards.Session)).toEqual([
      AgentEvent.cases.Session.make({ sessionId: "s1", at: "u1" }),
    ]);
    expect(eventsOfLine(answerLine("toolu_1")).filter(AgentEvent.guards.Session)).toEqual([]);
  });
});

/** A line of a subagent that the call `t1` started. */
const inside = (type: "assistant" | "user", block: Schema.JsonObject) =>
  JSON.stringify({ type, parent_tool_use_id: "t1", message: { role: type, content: [block] } });

/** The result of the call that started a subagent. */
const handBack = (result: Schema.JsonObject) =>
  JSON.stringify({
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t1", content: "[Subagent hand-back] ..." }],
    },
    tool_use_result: { agentId: "a1", ...result },
  });

/** What it gives the thread. */
const gaveBack = (result: Schema.JsonObject) =>
  eventsOfLine(handBack(result)).flatMap((event) =>
    AgentEvent.guards.ToolResult(event) ? [event.output] : [],
  );

const thought = (thinking: string) =>
  eventsOfLine(
    JSON.stringify({ type: "assistant", message: { content: [{ type: "thinking", thinking }] } }),
  );

it("keeps what Claude writes to the person between two steps, and none of its reasoning", () => {
  expect(thought("The export has 3 faults.")).toEqual([
    AgentEvent.cases.Text.make({ text: "The export has 3 faults.", note: true }),
  ]);
  expect(thought("").some(AgentEvent.guards.Text)).toBe(false);
});

describe("a subagent of Claude Code", () => {
  it("keeps its steps under the call that started it, and its words out of the answer", () => {
    const call = { type: "tool_use", id: "t2", name: "Read", input: {} };

    expect(eventsOfLine(inside("assistant", call))).toEqual([
      AgentEvent.cases.ToolCall.make({ callId: "t2", name: "Read", input: "{}", parent: "t1" }),
    ]);
    expect(eventsOfLine(inside("assistant", { type: "text", text: "I found it" }))).toEqual([]);
    expect(eventsOfLine(inside("assistant", { type: "thinking", thinking: "Hm" }))).toEqual([]);
  });

  it("gives back its own words, without the notes for the model", () => {
    expect(gaveBack({ status: "completed", content: [{ type: "text", text: "Found" }] })).toEqual([
      "Found",
    ]);
    expect(gaveBack({ status: "async_launched" })).toEqual(["It works in the background."]);
  });
});

const ends = (line: Schema.JsonObject) =>
  eventsOfLine(JSON.stringify({ type: "result", ...line })).some(AgentEvent.guards.TurnEnded);

describe("the end of a turn of Claude Code", () => {
  it("is not its note of a command that the stop of the workspace cut off", () => {
    const origin = { kind: "task-notification" };

    expect(ends({ num_turns: 0, origin, result: "" })).toBe(false);
    expect(ends({ num_turns: 2, origin, result: "Done" })).toBe(true);
    expect(ends({ num_turns: 0, result: "No goal set" })).toBe(true);
  });
});

const sh = (script: string, input = "") => {
  const { status, stdout } = spawnSync("sh", ["-c", script], { encoding: "utf8", input });

  return { ok: status === 0, out: stdout.trim() };
};

describe("the file of a conversation of Claude Code", () => {
  const dir = mkdtempSync(join(tmpdir(), "farstep-talk-"));
  const [here, there] = [join(dir, "here"), join(dir, "there")];

  // Claude Code names the folder after the directory, so it starts with "-".
  mkdirSync(join(here, "-workspace-app"), { recursive: true });
  writeFileSync(
    join(here, "-workspace-app/s1.jsonl"),
    [
      '{"type":"cost-state","totalCostUSD":0.5}',
      '{"type":"assistant","uuid":"u1"}',
      '{"type":"cost-state","totalCostUSD":1.25,"modelUsage":{}}',
      "",
    ].join("\n"),
  );

  it("is found only with the message, and says what it cost", () => {
    expect(sh(findTalk("s1", "u1", here))).toEqual({ ok: true, out: "1.25" });
    expect(sh(findTalk("s1", null, here)).ok).toBe(true);
    expect(sh(findTalk("s1", "u2", here)).ok).toBe(false);
    expect(sh(findTalk("s2", null, here)).ok).toBe(false);
    expect(sh(findTalk("s1", null, there)).ok).toBe(false);
  });
});

it("finds a conversation of the Antigravity CLI only when its file is there", () => {
  const dir = mkdtempSync(join(tmpdir(), "farstep-agy-"));

  mkdirSync(join(dir, "antigravity-cli/conversations"), { recursive: true });
  writeFileSync(join(dir, "antigravity-cli/conversations/c1.db"), "");

  expect(sh(findAgyTalk("c1", null, dir)).ok).toBe(true);
  expect(sh(findAgyTalk("c2", null, dir)).ok).toBe(false);
  expect(sh(findAgyTalk("c1", null, join(dir, "none"))).ok).toBe(false);
});
