import { describe, expect, it } from "vitest";
import { slugIn } from "./GitHub.ts";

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
