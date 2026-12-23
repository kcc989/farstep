import { describe, expect, it } from "vitest";
import { addressIn, addressProblem, repositoriesIn, repositoriesProblem } from "./GitHosts.ts";
import { GITHUB, type GitServer } from "./Project.ts";

const lab: GitServer = { kind: "gitlab", address: "gitlab.example.com" };
const ghe: GitServer = { kind: "github", address: "git.example.com" };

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

  it("finds the repository in an address, with the groups of GitLab", () => {
    const at = (text: string) => repositoriesIn(text, [lab, ghe]);

    expect(at("https://gitlab.example.com/group/sub/app/-/merge_requests/3")).toEqual([
      { server: lab, slug: "group/sub/app" },
    ]);
    expect(at("git@git.example.com:acme/app.git")).toEqual([{ server: ghe, slug: "acme/app" }]);
    expect(at("https://github.com/acme/app/pull/3")).toEqual([
      { server: GITHUB, slug: "acme/app" },
    ]);
    expect(at("https://elsewhere.example.org/acme/app")).toEqual([]);
    expect(at("acme/app").map(({ server }) => server)).toEqual([GITHUB, lab, ghe]);
    expect(at("group/sub/app")).toEqual([{ server: lab, slug: "group/sub/app" }]);
  });

  it("refuses the same name on two hosts", () => {
    const repo = { slug: "acme/app", defaultBranch: "main" };

    expect(repositoriesProblem([repo, { ...repo, server: lab }])).toContain("acme/app");
    expect(repositoriesProblem([repo, { ...repo, slug: "acme/web", server: lab }])).toBeNull();
    expect(repositoriesProblem([{ ...repo, slug: "../app", server: lab }])).not.toBeNull();
  });
});
