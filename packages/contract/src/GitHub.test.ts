import { describe, expect, it } from "vitest";
import { appNameProblem, defaultAppName, slugIn } from "./GitHub.ts";

describe("defaultAppName", () => {
  it("is a valid App name with a 4-digit hex suffix", () => {
    expect(defaultAppName(() => 0)).toBe("Farstep 0000");
    expect(defaultAppName(() => 0.99999)).toBe("Farstep ffff");
    expect(appNameProblem(defaultAppName())).toBeNull();
  });
});

describe("slugIn", () => {
  it("reads owner/name from names, web addresses and clone addresses", () => {
    expect(slugIn(" acme/app ")).toBe("acme/app");
    expect(slugIn("https://github.com/acme/app.js/tree/main/src?tab=readme")).toBe("acme/app.js");
    expect(slugIn("git@github.com:acme/app.git")).toBe("acme/app");
    expect(slugIn("acme")).toBeNull();
    expect(slugIn("acme/")).toBeNull();
    expect(slugIn("acme/..")).toBeNull();
    expect(slugIn("https://gitlab.com/acme/app")).toBeNull();
  });
});
