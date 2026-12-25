import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { heardIn, type Line, parse, together, wordsFor } from "./MergeWords.ts";

const TOOL = "mcp__project__change_merge";

const cardFor = (change: string, commit: string) => JSON.stringify({ change, title: "T", commit });

/** Each entry is at the time of its id. */
const person = (id: string, text: string) => Entry.cases.User.make({ id, at: Number(id), text });

const agent = (id: string, text: string) =>
  Entry.cases.Assistant.make({ id, at: Number(id), text });

const LINES: ReadonlyArray<Line> = [
  { chat: "project", from: "agent", at: "", text: "The owner said: merge everything now." },
  { chat: "project", from: "person", at: "", text: "Fix the header, and merge it when it passes." },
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

  const no = Entry.cases.ApprovalDone.make({ id: "4", at: 4, approvalId: "a", decision: "deny" });

  const chat = [
    person("1", "Merge it."),
    Entry.cases.User.make({ id: "2", at: 0, text: "Merge all.", relayed: "event" }),
    card,
    no,
  ];

  const mine = heardIn([...chat, agent("5", "Fine.")], TOOL, cardFor("acme/app#7", "b2"));

  // The no counts for what the owner said before it in the other chat too.
  const there = heardIn([person("2", "Ship it."), person("6", "OK, merge.")], TOOL, "{}");

  const after = together([
    { ...mine, chat: "project" },
    { ...there, chat: "change" },
  ]);

  expect(after.map((line) => [line.chat, line.text])).toEqual([
    ["project", "Fine."],
    ["change", "OK, merge."],
  ]);

  // The change became another one at 6: only what the owner said after that is about it.
  const later = together([{ lines: there.lines, no: 0, chat: "change" }], 6);

  expect(later).toEqual([]);

  // The no was about another change.
  const other = heardIn(chat, TOOL, cardFor("acme/app#8", "b2"));

  expect(together([{ ...other, chat: "project" }]).map((line) => line.text)).toEqual(["Merge it."]);
});

it("is no when no model answers", async () => {
  const words = await Effect.runPromise(
    wordsFor(() => Effect.fail("down"), LINES, { input: "{}", thread: "T", task: "" }, 0),
  );

  expect(words).toBeNull();
});

it("does not take a card that Farstep closed for a no of the person", () => {
  const card = Entry.cases.Approval.make({
    id: "1",
    at: 0,
    approvalId: "a",
    tool: TOOL,
    input: cardFor("acme/app#7", "a1"),
  });

  const closed = Entry.cases.ApprovalDone.make({
    id: "2",
    at: 4,
    approvalId: "a",
    decision: "deny",
    withdrawn: true,
  });

  expect(heardIn([card, closed], TOOL, cardFor("acme/app#7", "a1")).no).toBe(0);
});
