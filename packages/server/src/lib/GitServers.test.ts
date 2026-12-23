import type { GitServer } from "@farstep/contract/Project";
import { describe, expect, it } from "vitest";
import * as GitServers from "./GitServers.ts";

const lab: GitServer = { kind: "gitlab", address: "gitlab.example.com" };
const ghe: GitServer = { kind: "github", address: "git.example.com" };

const on =
  (server: GitServer, slug: string) =>
  (method: string, path: string, mutation = false) =>
    GitServers.classify(
      server,
      [slug],
      method,
      new URL(`https://${server.address}${path}`),
      mutation,
    );

const none = () => {
  throw new Error("no request");
};

describe("requests to a connected Git host", () => {
  it("signs git for the project's repositories only", () => {
    const git = on(lab, "group/sub/app");

    expect(git("GET", "/group/sub/app.git/info/refs?service=git-upload-pack")).toEqual({
      write: false,
      auth: "basic",
    });

    expect(git("GET", "/group/sub/app.git/info/refs?service=git-receive-pack").write).toBe(true);
    expect(git("POST", "/group/sub/app.git/git-receive-pack").write).toBe(true);
    expect(git("POST", "/group/sub/app/git-upload-pack")).toEqual({ write: false, auth: "basic" });
    expect(git("POST", "/group/other.git/git-upload-pack").auth).toBeNull();
  });

  it("keeps the token from what could give an agent more access on GitLab", () => {
    const api = on(lab, "group/app");
    const root = "/api/v4/projects/group%2Fapp";

    expect(api("GET", `${root}/merge_requests/3`)).toEqual({ write: false, auth: "bearer" });
    expect(api("POST", `${root}/issues`)).toEqual({ write: true, auth: "bearer" });

    for (const path of [
      root,
      `${root}/access_tokens`,
      `${root}/variables`,
      `${root}/hooks`,
      "/api/v4/projects/group%2Fother/issues",
      "/api/v4/projects/12/issues",
      "/api/v4/personal_access_tokens",
      "/api/graphql",
      `${root}/repository/../access_tokens`,
      `${root}/repository/%2e%2e/access_tokens`,
    ])
      expect(api("POST", path)).toEqual({ write: true, auth: null });
  });

  it("signs the REST and GraphQL calls of gh on GitHub Enterprise", () => {
    const api = on(ghe, "acme/app");

    expect(api("GET", "/api/v3/repos/acme/app/pulls").auth).toBe("bearer");
    expect(api("PUT", "/api/v3/repos/acme/app/pulls/3/merge")).toEqual({
      write: true,
      auth: "bearer",
    });
    expect(api("POST", "/api/graphql")).toEqual({ write: false, auth: "bearer" });
    expect(api("POST", "/api/graphql", true).write).toBe(true);

    for (const path of [
      "/api/v3/repos/acme/app/actions/secrets/public-key",
      "/api/v3/repos/acme/app/hooks",
      "/api/v3/repos/acme/web/pulls",
      "/api/v3/admin/users",
    ])
      expect(api("GET", path).auth).toBeNull();
  });

  it("knows each host's addresses", () => {
    expect(GitServers.apiUrl(ghe, "/graphql")).toBe("https://git.example.com/api/graphql");
    expect(GitServers.apiUrl(ghe, "/repos/a/b")).toBe("https://git.example.com/api/v3/repos/a/b");
    expect(GitServers.apiUrl(lab, "/user")).toBe("https://gitlab.example.com/api/v4/user");

    const host = GitServers.hostOf(lab, none);

    expect(host.parse(host.urlOf("group/sub/app", 4))).toEqual({
      slug: "group/sub/app",
      number: 4,
    });
    expect(host.parse("https://gitlab.example.com.evil.org/a/b/-/merge_requests/1")).toBeNull();
    expect(GitServers.hostOf(ghe, none).parse("https://git.example.com/acme/app/pull/7")).toEqual({
      slug: "acme/app",
      number: 7,
    });
  });
});
