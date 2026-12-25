import { ThreadId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";
import {
  forwardedText,
  noteProblem,
  NOTE_LIMIT,
  onlyAnswered,
  parseMessageBlocks,
  questionsIn,
  threadPage,
} from "./Routing.ts";

describe("parseMessageBlocks", () => {
  it("reads several messages in one fence", () => {
    const text = `\`\`\`farstep-message\n{"to": "thr_a", "text": "x"}\n{"to": "thr_b", "text": "y"}\n\`\`\``;

    expect(parseMessageBlocks(text).map((m) => m.to)).toEqual(["thr_a", "thr_b"]);
  });
});

it("passes a person's words on unchanged, and holds the note short", () => {
  expect(forwardedText("Fix the header", { note: "" })).toBe("Fix the header");
  expect(forwardedText("Yes", { note: "They mean PR 12." })).toMatch(/^Yes\n\n<project-chat-note>/);
  expect(noteProblem("", true)).toBeNull();
  expect(noteProblem("They mean the second of the two asks.", true)).toBeNull();
  expect(noteProblem("x".repeat(NOTE_LIMIT + 1), true)).toContain("one short sentence");
  // A thread's question is answered in the note alone, which can be long.
  expect(noteProblem("x".repeat(2000), false)).toBeNull();
  expect(noteProblem("", false)).not.toBeNull();
});

it("tells a thread how to answer a question, whatever its prompt says", () => {
  expect(forwardedText("How is it going?", { note: "", question: true })).toMatch(
    /^How is it going\?\n\n<project-chat-question>[^]*chat_answer/,
  );
});

const ask = (requestId: string) => ({ requestId, forwarded: { note: "", question: true } });

it("needs no report from a turn that was only answered questions", () => {
  const work = { requestId: "work", forwarded: { note: "" } };

  expect(questionsIn([work, ask("a"), ask("b")], ["a"])).toEqual(["b"]);
  expect(onlyAnswered([ask("a"), ask("b")], ["a"])).toBe(false);
  expect(onlyAnswered([ask("a"), ask("b")], ["a", "b"])).toBe(true);
  expect(onlyAnswered([work, ask("a")], ["a"])).toBe(false);
});

const many = Array.from({ length: 500 }, (_, index) => ({
  id: ThreadId.make(`thr_${index}`),
  title: `Task ${index}`,
  state: index === 0 ? ("Idle" as const) : ("Resolved" as const),
  prUrl: null,
  branch: null,
  updatedAt: index,
  report: {
    outcome: "done" as const,
    summary: `Report ${index}. ${"x".repeat(600)}`,
    prUrl: null,
    branch: null,
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  },
}));

const idsOf = (page: string) => page.match(/(?<=^- )thr_\d+/gm);

it("finds an old thread by words of its title or report", () => {
  const named = many.map((thread, index) => {
    if (index === 7) return { ...thread, title: "Add CSV export" };

    return index === 9
      ? { ...thread, report: { ...thread.report, summary: "Export writes a CSV file." } }
      : thread;
  });

  expect(idsOf(threadPage(named, "export csv", 1))).toEqual(["thr_7", "thr_9"]);
  expect(idsOf(threadPage(named, "CSV export semicolon", 1))).toEqual(["thr_7", "thr_9"]);
  expect(threadPage(named, "CSV export semicolon", 1)).toContain("these have 2 of 3");
  expect(threadPage(named, "zebra", 1)).toContain("No thread has these words.");
});
