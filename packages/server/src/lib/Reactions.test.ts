import { Entry } from "@farstep/contract/Thread";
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
