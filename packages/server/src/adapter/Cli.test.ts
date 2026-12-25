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
  exitMessage,
  findTalk,
  isAuthError,
  parseTurnRead,
  textAfterRestart,
  turnCost,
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

describe("a CLI that stops without a result", () => {
  it("says the exit and the last of stderr", () => {
    expect(exitMessage("exit 1", "")).toBe("The agent's CLI stopped (exit 1).");
    expect(exitMessage("exit 1", "unknown model")).toContain("unknown model");
  });

  it("does not blame the credential for a refused argument", () => {
    expect(isAuthError("401 Unauthorized")).toBe(true);
    expect(isAuthError("Available subcommands:\n  login  Sign in\n  logout")).toBe(false);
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

    expect(textAfterRestart({ text, newContext: true }, "s1")).toContain(text);
    expect(textAfterRestart({ text, newContext: false }, "s1")).not.toContain(text);
    expect(textAfterRestart({ text, newContext: true }, null)).toBe(text);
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
