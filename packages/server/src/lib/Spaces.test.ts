import { describe, expect, it } from "vitest";
import { isInstanceMethod } from "./Spaces.ts";

describe("isInstanceMethod", () => {
  it("keeps the switches of System One in the space of the person who set them", () => {
    for (const method of ["fastDecisions", "setFastDecision"])
      expect(isInstanceMethod(method)).toBe(false);

    expect(isInstanceMethod("shareByToken")).toBe(true);
  });
});
