import { ThreadId } from "@farstep/contract/Ids";
import { describe, expect, it } from "vitest";
import {
  forwardedText,
  noteProblem,
  onlyAnswered,
  parseMessageBlocks,
  questionsIn,
  threadLine,
  threadList,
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
  expect(noteProblem("x".repeat(2000), true)).toContain("plan");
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

it("keeps the report of open threads and of the newest resolved ones, and every title", () => {
  const threads = Array.from({ length: 500 }, (_, index) => ({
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

  const list = threadList(threads);

  expect(list).toContain("Report 0.");
  expect(list).toContain("Report 499.");
  expect(list).toContain("Report 490.");
  expect(list).not.toContain("Report 489.");
  expect(list).toContain('- thr_1 "Task 1" [Resolved]\n');
  // Claude Code gets the prompt as one argument, and Linux takes 128 KiB in one.
  expect(list.length).toBeLessThan(40_000);
  expect(threadList(threads.slice(0, 11))).toBe(threads.slice(0, 11).map(threadLine).join("\n"));
});
