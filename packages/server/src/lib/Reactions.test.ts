import { Entry, isEmoji } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import * as Reactions from "./Reactions.ts";

const said = (text: string) => Entry.cases.Assistant.make({ id: "7", at: 0, text });

const news = (emoji: string) => ({ entryId: "7", emoji, userId: null, name: null });

it("takes a yes or no as an answer only when the message asks something", () => {
  const question = said("The tests pass. Shall I merge it?");

  expect(Reactions.answers("👍", question)).toBe(true);
  expect(Reactions.answers("👍🏽", question)).toBe(true);
  expect(Reactions.answers("👎", question)).toBe(true);
  expect(Reactions.answers("❤️", question)).toBe(false);
  expect(Reactions.answers("👍", said("Merged."))).toBe(false);
  expect(Reactions.answers("👍", said("Fixed `a ? b : c` and https://x.dev/?q=1."))).toBe(false);
  expect(
    Reactions.answers("👍", Entry.cases.User.make({ id: "7", at: 0, text: "Is it done?" })),
  ).toBe(false);
  expect(Reactions.answerText(news("👎"), question)).toContain("a no");
});

it("keeps one emoji of each kind for each person", () => {
  const mine = { emoji: "👍", by: "person" as const };
  const agent = { emoji: "👍", by: "agent" as const };
  const ana = { ...mine, author: { userId: "u1", name: "Ana" } };
  const both = Reactions.changed(Reactions.changed([], ana, true), agent, true);

  expect(both).toEqual([ana, agent]);
  expect(Reactions.changed(both, ana, true)).toBe(both);
  expect(Reactions.changed(both, ana, false)).toEqual([agent]);
});

it("tells the agent what people put on its messages, and drops a message that is gone", () => {
  const block = Reactions.block(
    [news("🎉"), { ...news("👀"), entryId: "9" }],
    new Map([["7", said("Merged.")]]),
  );

  expect(block).toContain('- The owner put 🎉 on your message: "Merged."');
  expect(block).not.toContain("👀");
  expect(Reactions.block([], new Map())).toBe("");
});

it("knows one emoji from text", () => {
  for (const emoji of ["👍", "❤️", "👍🏽", "👩‍💻", "🇨🇭", "1️⃣"]) expect(isEmoji(emoji)).toBe(true);

  for (const text of ["", "ok", "1", "👍👍", ":+1:"]) expect(isEmoji(text)).toBe(false);
});
