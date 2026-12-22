import { describe, expect, it } from "vitest";
import { fromStored } from "./Preferences.ts";

describe("fromStored", () => {
  it("keeps the instructions when the saved style no longer exists", () => {
    expect(fromStored({ instructions: "Use simple English.", style: "learning" })).toEqual({
      instructions: "Use simple English.",
      style: "normal",
    });
  });

  it("keeps a style that exists", () => {
    expect(fromStored({ instructions: "", style: "concise" }).style).toBe("concise");
  });
});
