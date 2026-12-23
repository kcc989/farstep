import { expect, it } from "vitest";
import { apiProblem, pushedRepo, pushProblem } from "./MergeGuard.ts";

const main = (slug: string) => (slug.toLowerCase() === "acme/app" ? "main" : undefined);

const ask = (method: string, path: string, more: { query?: string; body?: string } = {}) =>
  apiProblem(
    {
      method,
      url: new URL(`https://api.github.com${path}`),
      query: more.query ?? null,
      body: more.body ?? null,
    },
    main,
  );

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
