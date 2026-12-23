import { describe, expect, it } from "vitest";
import { commitAuthor, DEFAULT_COMMIT, fromStored, preferencesProblem } from "./Preferences.ts";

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

describe("time zone and commit author", () => {
  const base = { instructions: "", style: "normal" } as const;

  it("refuses what an agent's workspace could not use", () => {
    expect(preferencesProblem({ ...base, timeZone: "Europe/London" })).toBeNull();
    expect(preferencesProblem({ ...base, timeZone: "Mars/Base" })).toContain("Mars/Base");
    expect(preferencesProblem({ ...base, commitName: "A <b>" })).not.toBeNull();
    expect(preferencesProblem({ ...base, commitEmail: "nobody" })).not.toBeNull();
  });

  it("falls back to Farstep for each part that is empty", () => {
    expect(commitAuthor({ ...base, commitName: "Ada", commitEmail: "" })).toEqual({
      name: "Ada",
      email: DEFAULT_COMMIT.email,
    });
  });
});
