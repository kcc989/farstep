import { describe, expect, it } from "vitest";
import * as Trial from "./Trial.ts";

const tried = (index: number, part: Partial<Trial.Tried>) =>
  [
    `tried:routes:${index}`,
    {
      ...Trial.example({
        part: "routes",
        at: index,
        text: "Make it blue",
        now: "Start a new thread",
        small: "Start a new thread",
        smallMs: 200,
        nowMs: 9000,
        ...part,
      }),
      right: part.right ?? null,
    },
  ] as const;

const examples = (count: number, part: Partial<Trial.Tried> = {}) =>
  Array.from({ length: count }, (_, index) => tried(index, part));

const other = { small: "Send to “Colors”" };

const passed = (records: ReadonlyArray<ReturnType<typeof tried>>) =>
  Trial.trialOf("routes", "trial", records).passed;

describe("the trial of a small model", () => {
  it("asks only about the examples where the answers differ, and keeps no text of the others", () => {
    const records = [tried(0, {}), tried(1, { small: null }), tried(2, other)];

    expect(Trial.trialOf("routes", "trial", records).open).toEqual([
      expect.objectContaining({ key: "tried:routes:2", text: "Make it blue" }),
    ]);
    expect(records.map(([, { text }]) => text)).toEqual(["", "", "Make it blue"]);
  });

  it("passes with enough examples, all judged, when the small model is right as often", () => {
    const most = examples(Trial.NEEDED - 2);
    const won = tried(300, { ...other, right: "small" });
    const lost = tried(301, { ...other, right: "now" });

    expect(passed([...most, won, lost])).toBe(true);
    expect(passed([...most, won])).toBe(false);
    expect(passed([...most, won, tried(301, other)])).toBe(false);
    expect(passed([...most, lost, tried(302, { ...other, right: "neither" })])).toBe(false);
  });

  it("does not pass when it is not faster, or never sure", () => {
    expect(passed(examples(Trial.NEEDED))).toBe(true);
    expect(passed(examples(Trial.NEEDED, { smallMs: 9001 }))).toBe(false);
    expect(passed(examples(Trial.NEEDED, { small: null }))).toBe(false);
  });

  it("does not count a test number that only one of the two gives", () => {
    const now = { outcome: "done", testsPassed: 12, testsFailed: 0 } as const;
    const said = { outcome: "done", testsPassed: null, testsFailed: 0 } as const;

    expect(Trial.wordsOfResults(now, said)).toEqual({
      now: "Done, 0 failed",
      small: "Done, 0 failed",
    });
    expect(Trial.wordsOfResults(now, { ...said, testsPassed: 11 }).small).toBe(
      "Done, 11 tests passed, 0 failed",
    );
  });
});
