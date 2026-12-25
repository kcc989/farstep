import { describe, expect, it } from "vitest";
import { type Left, leftAfter, mayTell, staysFor } from "./BackgroundWork.ts";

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

const hours = (busy: boolean, waits: boolean, awaited: boolean) =>
  staysFor({ busy, waits, awaited }) / 3_600_000;

describe("staysFor", () => {
  it("keeps the workspace for what the agent waits for, busy or not", () => {
    expect(hours(false, true, true)).toBe(6);
    expect(hours(true, true, true)).toBe(6);
  });

  it("stops sooner when nobody waits for what runs", () => {
    expect(hours(true, true, false)).toBe(2);
    expect(hours(true, false, false)).toBe(2);
    expect(hours(false, true, false)).toBe(0.5);
    expect(hours(false, false, false)).toBe(0);
  });
});
