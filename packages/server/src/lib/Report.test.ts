import { describe, expect, it } from "vitest";
import { Entry } from "@farstep/contract/Thread";
import {
  askAfter,
  complete,
  lacksLastWords,
  reportOf,
  sinceText,
  unreadWords,
  withWord,
} from "./Report.ts";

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

  const note = Entry.cases.Assistant.make({ ...base, text: "Now I report.", note: true });

  expect(lacksLastWords([result, note, report, result])).toBe(true);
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

it("asks once for a missing report, also when the answer has none again", () => {
  const ask = askAfter("m1");

  expect(ask).not.toBeNull();
  expect(askAfter(ask ?? "")).toBeNull();
});

describe("reportOf", () => {
  it("does not take a turn with no report as done", () => {
    expect(reportOf(null, "I looked at the code.")).toMatchObject({
      outcome: "blocked",
      missing: true,
      summary: "I looked at the code.",
    });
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

it("keeps an answer beside the report that asked, until a report knows of it", () => {
  const report = reportOf({ outcome: "blocked", summary: "The card asks which ones." }, "");

  const ask = {
    kind: "question",
    id: "ask:1",
    text: "Which of the 30?",
    options: [],
    detail: null,
    reason: null,
    whole: true,
  } as const;

  const answer = Entry.cases.McpInputDone.make({
    id: "5",
    at: 0,
    inputId: "ask:1",
    action: "accept",
    said: "Correct all 30",
  });

  const since = withWord({ ask }, answer) ?? [];

  expect(sinceText({ report, since })).toBe(
    'After this report, the owner answered the question "Which of the 30?" with "Correct all 30".',
  );

  // Pressed while the agent still wrote its report: that report does not know of it.
  expect(unreadWords({ since }, [{ requestId: "ask:1" }])).toEqual(since);
  expect(unreadWords({ since }, [])).toEqual([]);

  // News of Farstep is no answer of the owner.
  const news = Entry.cases.User.make({ id: "6", at: 0, text: "CI passed", relayed: "checks" });

  expect(withWord({ since }, news)).toBeNull();
});
