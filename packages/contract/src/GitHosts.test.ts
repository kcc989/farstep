import { describe, expect, it } from "vitest";
import { addressIn, addressProblem } from "./GitHosts.ts";

describe("Git hosts", () => {
  it("takes a public host name only", () => {
    expect(addressIn(" https://GitLab.example.com/group/app ")).toBe("gitlab.example.com");
    expect(addressProblem("gitlab.example.com")).toBeNull();

    for (const bad of [
      "localhost",
      "10.0.0.1",
      "git.example.com:8443",
      "api.github.com",
      "a.internal",
    ])
      expect(addressProblem(bad)).not.toBeNull();
  });
});
