import { describe, expect, it } from "vitest";
import { forwardedText, noteProblem, parseMessageBlocks } from "./Routing.ts";

describe("parseMessageBlocks", () => {
  it("reads several messages in one fence", () => {
    const text = `\`\`\`farstep-message\n{"to": "thr_a", "text": "x"}\n{"to": "thr_b", "text": "y"}\n\`\`\``;

    expect(parseMessageBlocks(text).map((m) => m.to)).toEqual(["thr_a", "thr_b"]);
  });
});

it("passes a person's words on unchanged, and holds the note short", () => {
  expect(forwardedText("Fix the header", "")).toBe("Fix the header");
  expect(forwardedText("Yes", "They mean PR 12.")).toMatch(/^Yes\n\n<project-chat-note>/);
  expect(noteProblem("", true)).toBeNull();
  expect(noteProblem("x".repeat(2000), true)).toContain("plan");
  // A thread's question is answered in the note alone, which can be long.
  expect(noteProblem("x".repeat(2000), false)).toBeNull();
  expect(noteProblem("", false)).not.toBeNull();
});
