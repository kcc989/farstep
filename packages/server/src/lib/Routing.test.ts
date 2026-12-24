import { describe, expect, it } from "vitest";
import {
  forwardedText,
  noteProblem,
  onlyAnswered,
  parseMessageBlocks,
  questionsIn,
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
