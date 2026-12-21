import { describe, expect, it } from "vitest";
import { AgentEvent } from "./Adapter.ts";
import { eventsOfLine, exitMessage, parseTurnRead } from "./Cli.ts";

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

describe("a CLI that stops without a result", () => {
  it("says the exit and the last of stderr", () => {
    expect(exitMessage("exit 1", "")).toBe("The agent's CLI stopped (exit 1).");
    expect(exitMessage("exit 1", "unknown model")).toContain("unknown model");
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
