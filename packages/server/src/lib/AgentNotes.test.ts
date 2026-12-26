import { Entry } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { isAgentNote } from "./AgentNotes.ts";

it("never hides what a person or the agent wrote", () => {
  const said = { id: "1", at: 0, text: "Reminder: call Sam" };

  expect(isAgentNote(Entry.cases.User.make(said))).toBe(false);
  expect(isAgentNote(Entry.cases.Assistant.make(said))).toBe(false);
});
