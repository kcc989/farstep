import { describe, expect, it } from "vitest";
import { draftTask, hasPrinciples, presentIn } from "./Principles.ts";

describe("Principles", () => {
  it("finds the files at the root and in docs/", () => {
    expect(presentIn(["README.md", "PRODUCT.md", "docs/DESIGN.md", "old/SECURITY.md"])).toEqual([
      "PRODUCT.md",
      "DESIGN.md",
    ]);
  });

  it("does not take SECURITY.md alone for principles", () => {
    expect(hasPrinciples(["SECURITY.md"])).toBe(false);
    expect(hasPrinciples(["SECURITY.md", "docs/PRODUCT.md"])).toBe(true);
  });

  it("asks for the missing files only", () => {
    const task = draftTask("acme/shop", ["PRODUCT.md", "DESIGN.md"]);

    expect(task).toContain("- SECURITY.md: ");
    expect(task).not.toContain("- PRODUCT.md: ");
    expect(task).toContain("has PRODUCT.md and DESIGN.md already");
  });
});
