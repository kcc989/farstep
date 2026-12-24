import { Entry } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { isAgentNote } from "./AgentNotes.ts";

const notice = (text: string) => Entry.cases.Notice.make({ id: "1", at: 0, text });

it.each([
  "Reminder: Read ci_status for acme/app#9. If the",
  "Saved to project memory: Owner correction: use tabs.",
  "Saved to your memory: Likes short answers.",
  "Linear finished create_issue. Sent the result to the agent.",
  "The page has an error: x is not defined\n    at main The agent corrects it.",
  "Page not saved: a has no HTML. The agent corrects it.",
])("leaves out of old chats: %s", (text) => {
  expect(isAgentNote(notice(text))).toBe(true);
});

it.each([
  "Merged.",
  "CI of acme/app#9: passed.",
  "The page has an error: x is not defined",
  "Your answer: Saved to project memory: no",
])("still shows: %s", (text) => {
  expect(isAgentNote(notice(text))).toBe(false);
});

it("never hides what a person or the agent wrote", () => {
  const said = { id: "1", at: 0, text: "Reminder: call Sam" };

  expect(isAgentNote(Entry.cases.User.make(said))).toBe(false);
  expect(isAgentNote(Entry.cases.Assistant.make(said))).toBe(false);
});
