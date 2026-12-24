import { expect, it } from "vitest";
import { openDraft } from "./DocumentDrafts.ts";

it("keeps what the person wrote until the server has it, and then follows the server", () => {
  const written = { markdown: "mine\n", base: 3, saved: null };

  // The agent saved version 4 in the meantime: the draft stays.
  expect(openDraft(written, { version: 4, markdown: "agent" })).toBe(written);

  const saved = { markdown: "mine\n", base: 4, saved: "mine\n" };

  expect(openDraft(saved, { version: 3, markdown: "old" })).toBe(saved);
  expect(openDraft(saved, { version: 4, markdown: "mine" })).toBeNull();
  expect(openDraft(saved, { version: 5, markdown: "agent" })).toBeNull();

  // More was typed while the save ran.
  const more = { markdown: "mine, longer", base: 4, saved: "mine" };

  expect(openDraft(more, { version: 4, markdown: "mine" })).toBe(more);
});
