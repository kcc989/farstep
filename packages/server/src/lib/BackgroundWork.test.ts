import { describe, expect, it } from "vitest";
import { type Left, leftAfter, mayTell } from "./BackgroundWork.ts";

const after = (requestId: string, before: Left | null = null, outcome: string | null = null) =>
  leftAfter({ requestId, before, waits: true, outcome });

describe("leftAfter", () => {
  it("waits for what still runs, but not after finished work", () => {
    expect(after("m1")).toMatchObject({ times: 0 });
    expect(after("m1", null, "blocked")).toMatchObject({ times: 0 });
    expect(after("m1", null, "done")).toBeNull();
    expect(leftAfter({ requestId: "m1", before: null, waits: false, outcome: null })).toBeNull();
  });

  it("stops after three cut-offs in a row, until another message comes", () => {
    let left = after("m1");
    let turns = 0;

    while (left !== null && mayTell(left) && turns < 10) {
      turns++;
      left = after(left.id, left);
    }

    expect(turns).toBe(3);
    expect(after("m2", left)).toMatchObject({ times: 0 });
  });

  it("keeps what it knew when one of several things ended", () => {
    const before = after("m1");

    expect(after("bg:1", before)).toEqual(before);
    // The work was reported as done before: a server is all that is left.
    expect(after("bg:1", null)).toBeNull();
  });
});
