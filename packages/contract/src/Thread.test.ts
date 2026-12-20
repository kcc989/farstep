import { describe, expect, it } from "vitest";
import { compactCommand, Entry, SharedEntry, sharedEntriesOf } from "./Thread.ts";
import { transcriptFileName, transcriptMarkdown } from "./Export.ts";

describe("shared links", () => {
  it("show messages and tool names, never tool data or thinking", () => {
    const shared = sharedEntriesOf([
      Entry.cases.User.make({ id: "1", at: 0, text: "Fix the build" }),
      Entry.cases.Thinking.make({ id: "2", at: 0, text: "secret plan" }),
      Entry.cases.ToolCall.make({ id: "3", at: 0, callId: "c", name: "bash", input: "cat .env" }),
      Entry.cases.ToolResult.make({ id: "4", at: 0, callId: "c", output: "KEY=x", isError: false }),
      Entry.cases.Assistant.make({ id: "5", at: 0, text: "Done" }),
    ]);

    expect(shared.map((entry) => SharedEntry.guards.Tool(entry))).toEqual([false, true, false]);
    expect(JSON.stringify(shared)).not.toMatch(/secret|\.env|KEY=/);
  });
});

describe("/compact", () => {
  it("takes optional instructions and nothing else", () => {
    expect(compactCommand("/compact")).toEqual({ instructions: null });
    expect(compactCommand(" /compact keep the API notes ")).toEqual({
      instructions: "keep the API notes",
    });
    expect(compactCommand("/compacted")).toBeNull();
    expect(compactCommand("please /compact")).toBeNull();
  });
});

describe("export", () => {
  const entries = [
    Entry.cases.User.make({ id: "1", at: 0, text: "Fix the build" }),
    Entry.cases.ToolCall.make({ id: "2", at: 0, callId: "c", name: "bash", input: "echo ```" }),
    Entry.cases.Assistant.make({ id: "3", at: 0, text: "Done" }),
  ];

  it("keeps tool calls only in a full export, fenced past any backticks", () => {
    const short = transcriptMarkdown({ title: "T", exportedAt: 0, entries, detail: "messages" });
    const full = transcriptMarkdown({ title: "T", exportedAt: 0, entries, detail: "full" });

    expect(short).toContain("Fix the build");
    expect(short).not.toContain("bash");
    expect(full).toContain("````\necho ```\n````");
    expect(transcriptFileName("Fix: the build!", "md")).toBe("fix-the-build.md");
  });
});
