import { GITHUB, type GitServer } from "@farstep/contract/Project";
import { expect, it } from "vitest";
import { apiPath, apiProblem, pushedRepo, pushProblem } from "./MergeGuard.ts";

const main = (slug: string) => (slug.toLowerCase() === "acme/app" ? "main" : undefined);

const askAt =
  (server: GitServer, root: string) =>
  (method: string, path: string, more: { query?: string; body?: string } = {}) => {
    const url = new URL(root + path);
    const api = apiPath(server, url);

    if (api === null) return null;

    return apiProblem(
      {
        kind: server.kind,
        method,
        path: api,
        search: url.searchParams,
        query: more.query ?? null,
        body: more.body ?? null,
      },
      main,
    );
  };

const ask = askAt(GITHUB, "https://api.github.com");

const enterprise = askAt({ kind: "github", address: "git.example.com" }, "https://git.example.com");
const lab = askAt({ kind: "gitlab", address: "lab.example.com" }, "https://lab.example.com/api/v4");

it("refuses each way to change the default branch from a workspace", () => {
  const refused = [
    ask("PUT", "/repos/acme/app/pulls/12/merge"),
    ask("PUT", "/repos/other/repo/pulls/12/merge/"),
    ask("POST", "/repos/acme/app/merges"),
    ask("PATCH", "/repos/acme/app/git/refs/heads/main"),
    ask("PATCH", "/repos/acme/app/git/refs/heads%2Fmain"),
    ask("PUT", "/repos/acme/app/contents/a.txt", { body: "{}" }),
    ask("PUT", "/repos/acme/app/contents/a.txt", { body: '{"branch":"main"}' }),
    ask("POST", "/graphql", { query: "mutation { mergePullRequest(input: {}) { x } }" }),
    ask("POST", "/graphql"),
  ];

  expect(refused.every((problem) => problem !== null)).toBe(true);
});

it("lets an agent work on its own branch", () => {
  const allowed = [
    ask("GET", "/repos/acme/app/pulls/12/merge"),
    ask("POST", "/repos/acme/app/pulls"),
    ask("PATCH", "/repos/acme/app/git/refs/heads/fix"),
    ask("PUT", "/repos/acme/app/contents/a.txt", { body: '{"branch":"fix"}' }),
    ask("POST", "/graphql", { query: "mutation { addComment(input: {}) { x } }" }),
  ];

  expect(allowed).toEqual(allowed.map(() => null));
});

it("reads which branch a push moves", () => {
  const commit = "a".repeat(40);

  const push = (ref: string, old: string) =>
    pushProblem({ updates: [{ old, new: commit, ref }], complete: true }, "main");

  expect(push("refs/heads/main", commit)).not.toBeNull();
  expect(push("refs/heads/main", "0".repeat(40))).toBeNull();
  expect(push("refs/heads/fix", commit)).toBeNull();
  expect(pushedRepo("POST", new URL("https://github.com/acme/app.git/git-receive-pack"))).toBe(
    "acme/app",
  );
});

it("guards GitHub Enterprise and GitLab the same way", () => {
  const app = "/projects/acme%2Fapp";

  const refused = [
    enterprise("PUT", "/api/v3/repos/acme/app/pulls/12/merge"),
    enterprise("PUT", "/api/v3//repos/acme/app/pulls/12/merge"),
    enterprise("PATCH", "/api/v3/repos/acme/app/git/refs/heads/main"),
    enterprise("POST", "/api/graphql", { query: "mutation { mergePullRequest(input: {}) { x } }" }),
    lab("PUT", `${app}/merge_requests/7/merge`),
    lab("POST", `${app}/merge_requests/7/notes`, { body: '{"body":"Done.\\n/merge"}' }),
    lab("POST", `${app}/merge_requests/7/notes`, { body: "body=%2Fmerge" }),
    lab("POST", `${app}/merge_requests/7/notes?body=%2Fmerge`),
    lab("POST", `${app}/repository/commits`, { body: '{"branch":"main"}' }),
    lab("POST", `${app}/repository/commits?branch=main`, { body: '{"branch":"fix"}' }),
    lab("POST", `${app}/repository/commits/abc/cherry_pick`, { body: "branch=main" }),
    lab("PUT", `${app}/repository/files/a.txt`, { body: "{}" }),
    lab("PUT", `${app}/repository/files/a.txt`, { body: "--x\r\nbranch\r\n" }),
    lab("DELETE", `${app}/repository/branches/main`),
    lab("POST", "/projects/12/repository/commits", { body: '{"branch":"main"}' }),
  ];

  expect(refused.map((problem) => problem !== null)).toEqual(refused.map(() => true));

  const allowed = [
    enterprise("POST", "/api/v3/repos/acme/app/pulls"),
    lab("GET", `${app}/merge_requests/7/merge`),
    lab("POST", `${app}/merge_requests`, { body: '{"title":"Fix the /merge page"}' }),
    lab("PUT", `${app}/repository/files/a.txt`, { body: '{"branch":"fix"}' }),
    lab("POST", `${app}/repository/commits/abc/comments`, { body: '{"note":"Good"}' }),
    lab("POST", `${app}/issues`, { body: '{"title":"A"}' }),
  ];

  expect(allowed).toEqual(allowed.map(() => null));

  expect(
    pushedRepo("POST", new URL("https://lab.example.com/acme/tools/app.git/git-receive-pack")),
  ).toBe("acme/tools/app");

  const push = { updates: [], complete: true, options: true };

  expect(pushProblem(push, "main", "gitlab")).not.toBeNull();
  expect(pushProblem(push, "main")).toBeNull();
});
