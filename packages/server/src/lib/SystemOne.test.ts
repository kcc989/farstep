import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import * as SystemOne from "./SystemOne.ts";

const threads = [
  { id: "thr_a", title: "Search box", state: "Working", summary: "" },
  { id: "thr_b", title: "Old work", state: "Resolved", summary: "" },
];

const sure = {
  change: 0.98,
  question: 0.01,
  several: 0.02,
  whole: 0.01,
  unclear: 0.01,
  chat: 0.01,
  fresh: 0.01,
};

const asked = (likely: Partial<typeof sure>, choice = "thr_a", confidence = 0.97) =>
  Effect.runPromise(
    SystemOne.route(
      () =>
        Effect.succeed({
          answers: {
            ...Object.fromEntries(
              Object.entries({ ...sure, ...likely }).map(([name, noul]) => [name, { noul }]),
            ),
            thread: { choice, confidence },
          },
        }),
      "Make it blue",
      threads,
      [],
    ),
  );

describe("where a small model sends a message", () => {
  it("sends work to a thread, passes a question on, and starts new work", async () => {
    expect(await asked({})).toEqual({ action: "followup", threadId: "thr_a" });
    expect(await asked({ change: 0.02, question: 0.98 })).toEqual({
      action: "ask",
      threadId: "thr_a",
    });
    expect(await asked({ fresh: 0.95, whole: 0.8 }, "none")).toEqual({
      action: "new",
      threadId: null,
    });
  });

  it("leaves a message to the project chat when one answer is not sure", async () => {
    for (const likely of [
      { several: 0.6 },
      { unclear: 0.5 },
      { chat: 0.7 },
      { whole: 0.6 },
      { change: 0.6 },
      { fresh: 0.4 },
    ])
      expect(await asked(likely)).toBeNull();

    expect(await asked({}, "thr_a", 0.6)).toBeNull();
  });

  it("leaves it to the project chat when the model fails", async () => {
    const failed = SystemOne.route(() => Effect.fail("busy"), "Make it blue", threads, []);

    expect(await Effect.runPromise(failed)).toBeNull();
  });
});
