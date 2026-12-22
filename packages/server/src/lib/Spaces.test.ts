import { describe, expect, it } from "vitest";
import { isInstanceMethod } from "./Spaces.ts";

describe("isInstanceMethod", () => {
  it("keeps System One records in the space of the person they are about", () => {
    for (const method of ["trial", "setTrial", "recordShadow", "shadowRecords", "labelShadow"])
      expect(isInstanceMethod(method)).toBe(false);

    expect(isInstanceMethod("shareByToken")).toBe(true);
  });
});
