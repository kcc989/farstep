import { describe, expect, it } from "vitest";
import { Entry } from "@farstep/contract/Thread";
import { askedBefore, complete, lacksLastWords, lastWordsIn, reportOf, wordsOf } from "./Report.ts";

it("asks for the summary as the last message only when the agent wrote none", () => {
  const base = { id: "1", at: 0 };
  const text = Entry.cases.Assistant.make({ ...base, text: "Both are fixed." });

  const report = Entry.cases.ToolCall.make({
    ...base,
    callId: "c",
    name: "mcp__project__work_report",
    input: "{}",
  });

  const result = Entry.cases.ToolResult.make({ ...base, callId: "c", output: "", isError: false });

  // Text of an earlier step says what comes next, not what was done.
  expect(lacksLastWords([text, result, report, result])).toBe(true);
  expect(lacksLastWords([result, text, report, result])).toBe(false);
  expect(lacksLastWords([result, report, result, text])).toBe(false);
  expect(lacksLastWords([text, result])).toBe(false);
});

it("lets a short reply stand beside the report on the work", () => {
  const last = reportOf(
    { outcome: "done", summary: "The export has all rows.", testsPassed: 4 },
    "See https://github.com/acme/app/pull/9.",
  );

  const merge = complete({ outcome: "done", reply: "It merges in a few minutes." }, last);

  expect(merge).toMatchObject({ summary: "The export has all rows.", testsPassed: 4 });
  expect(merge === null ? null : wordsOf(merge)).toBe("It merges in a few minutes.");
  // The same report again: the project chat shows no second card.
  expect(reportOf(merge, "It merges in a few minutes.")).toEqual(last);
});

it("takes the reply as the report when there is none that still holds", () => {
  const last = reportOf({ outcome: "done", summary: "The export has all rows." }, "");
  const blocked = { outcome: "blocked", reply: "Which format?" } as const;

  expect(complete(blocked, last)?.summary).toBe("Which format?");
  expect(
    complete(
      { outcome: "done", reply: "CSV it is." },
      reportOf({ ...blocked, summary: "Which format?" }, ""),
    )?.summary,
  ).toBe("CSV it is.");
  expect(complete({ outcome: "done", reply: "Fixed." }, null)?.summary).toBe("Fixed.");
  expect(complete({ outcome: "done", summary: " " }, last)).toBeNull();
});

it("finds what the agent said since the newest message", () => {
  const at = { id: "1", at: 0 };
  const old = Entry.cases.Assistant.make({ ...at, text: "The export has all rows." });
  const asked = Entry.cases.User.make({ ...at, text: "Merge it" });
  const reply = Entry.cases.Assistant.make({ ...at, text: "It merges in a few minutes." });

  expect(lastWordsIn([old, asked, reply])).toBe("It merges in a few minutes.");
  expect(lastWordsIn([old, asked])).toBeNull();
});

describe("reportOf", () => {
  it("does not take a turn with no report as done", () => {
    expect(reportOf(null, "I looked at the code.")).toMatchObject({
      outcome: "blocked",
      missing: true,
      summary: "I looked at the code.",
    });
    expect(reportOf(null, 'Done.\n```farstep-report\n{"outcome": \n```').missing).toBe(true);
  });

  it("reads the block of an agent that has the older prompt", () => {
    const report = reportOf(
      null,
      'Fixed.\n```farstep-report\n{"outcome": "done", "testsPassed": 4}\n```',
    );

    expect(report).toMatchObject({ outcome: "done", summary: "Fixed.", testsPassed: 4 });
    expect(report.missing).toBeUndefined();
  });

  it("takes the tool call first, and the pull request from the text when the call has no address", () => {
    expect(
      reportOf(
        { outcome: "failed", summary: "The build breaks.", prUrl: "farstep/fix-build" },
        "See https://github.com/acme/app/pull/9.",
      ),
    ).toMatchObject({
      outcome: "failed",
      summary: "The build breaks.",
      prUrl: "https://github.com/acme/app/pull/9",
    });
  });
});

const approval = (approvalId: string) =>
  Entry.cases.Approval.make({ id: "", at: 0, approvalId, tool: "bash", input: "{}" });

it("knows which approvals the agent asked for before it reported", () => {
  const report = Entry.cases.ToolCall.make({
    id: "",
    at: 0,
    callId: "c",
    name: "mcp__project__work_report",
    input: "{}",
  });

  expect([...askedBefore([approval("a"), report, approval("b")])]).toEqual(["a"]);
  expect(askedBefore([approval("a")]).size).toBe(0);
});
