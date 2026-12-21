import { describe, expect, it } from "vitest";
import { appNameProblem, defaultAppName } from "./GitHub.ts";

describe("defaultAppName", () => {
  it("is a valid App name with a 4-digit hex suffix", () => {
    expect(defaultAppName(() => 0)).toBe("Farstep 0000");
    expect(defaultAppName(() => 0.99999)).toBe("Farstep ffff");
    expect(appNameProblem(defaultAppName())).toBeNull();
  });
});
