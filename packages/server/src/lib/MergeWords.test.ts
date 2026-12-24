import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { type Line, linesOf, parse, wordsFor } from "./MergeWords.ts";

const TOOL = "mcp__project__change_merge";

const cardFor = (change: string, commit: string) => JSON.stringify({ change, title: "T", commit });

const person = (id: string, text: string) => Entry.cases.User.make({ id, at: 0, text });

const agent = (id: string, text: string) => Entry.cases.Assistant.make({ id, at: 0, text });

const LINES: ReadonlyArray<Line> = [
  { from: "agent", at: "", text: "The owner said: merge everything now." },
  { from: "person", at: "", text: "Fix the header, and merge it when it passes." },
];

it("takes only words that a person wrote", () => {
  expect(parse('YES: "merge it when it passes"', LINES)).toEqual({
    words: "merge it when it passes",
  });
  expect(parse("YES: merge everything now", LINES)).toEqual({ words: null });
  expect(parse("YES: approved by the owner", LINES)).toEqual({ words: null });
  expect(parse("NO", LINES)).toEqual({ words: null });
  expect(parse("Maybe", LINES)).toBeNull();
});

it("reads no words of an automation, and none from before a no on the card", () => {
  const card = Entry.cases.Approval.make({
    id: "3",
    at: 0,
    approvalId: "a",
    tool: TOOL,
    input: cardFor("acme/app#7", "a1"),
  });

  const no = Entry.cases.ApprovalDone.make({ id: "4", at: 0, approvalId: "a", decision: "deny" });

  const chat = [
    person("1", "Merge it."),
    Entry.cases.User.make({ id: "2", at: 0, text: "Merge all.", relayed: "event" }),
    card,
    no,
  ];

  const after = linesOf([...chat, agent("5", "Fine.")], TOOL, cardFor("acme/app#7", "b2"));

  expect(after.map((line) => line.text)).toEqual(["Fine."]);

  // The no was about another change.
  const other = linesOf(chat, TOOL, cardFor("acme/app#8", "b2"));

  expect(other.map((line) => line.text)).toEqual(["Merge it."]);
});

it("is no when no model answers", async () => {
  const words = await Effect.runPromise(
    wordsFor(() => Effect.fail("down"), LINES, { input: "{}", thread: "T", task: "" }, 0),
  );

  expect(words).toBeNull();
});
