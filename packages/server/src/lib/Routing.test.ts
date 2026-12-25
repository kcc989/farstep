import { expect, it } from "vitest";
import { forwardedText, noteProblem, NOTE_LIMIT } from "./Routing.ts";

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
