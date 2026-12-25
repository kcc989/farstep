import { expect, it } from "vitest";
import { DECISION, type Model, play } from "./play.ts";

/** It saves and answers only what stands in the text that it gets. */
const scripted: Model = {
  save: async ({ user }) =>
    JSON.stringify({
      changes: user.includes(DECISION) ? [{ path: "MEMORY.md", add: [DECISION] }] : [],
    }),
  answer: async (system, message, tools, call) => {
    const found = tools.length === 0 ? "" : await call("search_history", { query: "session data" });

    return [system, message, found].some((text) => text.includes(DECISION)) ? DECISION : "No idea.";
  },
};

it.each([
  { memory: false, search: false, right: false },
  { memory: true, search: false, right: true },
  { memory: false, search: true, right: true },
  { memory: true, search: true, right: true },
])(
  "knows a decision after 500 events: memory $memory, search $search",
  async ({ memory, right, search }) => {
    const played = await play(scripted, { memory, search });

    expect(played.events).toBe(502);
    expect(played.cut.after).toBeGreaterThan(2);
    expect(played.right).toBe(right);
  },
);

it("cuts nothing, and so keeps the decision, while the save fails", async () => {
  const played = await play(
    { ...scripted, save: async () => "no JSON" },
    { memory: true, search: false },
  );

  expect(played.cut).toEqual({ after: 0, saved: 0 });
  expect(played.right).toBe(true);
});
