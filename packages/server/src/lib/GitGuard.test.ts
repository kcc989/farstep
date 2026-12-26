import { GITHUB, type Repository } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { graphqlQuery, guard } from "./GitGuard.ts";
import type { GitCaller } from "./Props.ts";

const APP: Repository = { slug: "acme/app", defaultBranch: "main" };
const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);

const agent: GitCaller = { read: true, write: "deny", step: null };
const step: GitCaller = { ...agent, step: { branch: "farstep/x", workflows: null } };

const approved: GitCaller = {
  ...agent,
  step: { branch: "farstep/x", workflows: { repository: "Acme/App", head: HEAD } },
};

const send = (caller: GitCaller | null, address: string, init: RequestInit = {}) => {
  const request = new Request(address, init);

  return Effect.runPromise(guard(caller, request, new URL(address), GITHUB, [APP]));
};

const push = (caller: GitCaller | null, slug: string, ref: string, head = HEAD) => {
  const line = `${OLD} ${head} ${ref}\0report-status`;
  const size = (line.length + 4).toString(16).padStart(4, "0");

  return send(caller, `https://github.com/${slug}.git/git-receive-pack`, {
    method: "POST",
    body: `${size}${line}0000PACK`,
  });
};

it("lets a git step push the thread's own branch only", async () => {
  expect(await push(step, "acme/app", "refs/heads/farstep/x")).toMatchObject({
    problem: null,
    own: true,
    workflows: false,
  });

  // Any other branch is the agent's push, so the chat's controls decide.
  expect(await push(step, "acme/app", "refs/heads/other")).toMatchObject({ own: false });
  expect(await push(agent, "acme/app", "refs/heads/farstep/x")).toMatchObject({ own: false });

  expect((await push(step, "acme/app", "refs/heads/main")).problem).not.toBeNull();
  expect((await push(step, "acme/other", "refs/heads/farstep/x")).problem).not.toBeNull();
});

it("gives the key of a step nothing on an API", async () => {
  const merge = await send(step, "https://api.github.com/repos/acme/app/pulls/1/merge", {
    method: "PUT",
  });

  const comment = await send(step, "https://api.github.com/repos/acme/app/issues/1/comments", {
    method: "POST",
  });

  expect(merge.problem).not.toBeNull();
  expect(comment).toMatchObject({ problem: null, own: false });
});

it("refuses a write that it cannot read as the host does", async () => {
  const api = "https://api.github.com/repos/acme/app";

  const merge = await send(agent, `${api}/pulls/1/%6Derge`, { method: "PUT" });

  const packed = await send(agent, `${api}/contents/a.txt`, {
    method: "PUT",
    headers: { "content-encoding": "gzip" },
    body: '{"branch":"farstep/x"}',
  });

  const plain = await send(agent, `${api}/contents/a%20file.txt`, {
    method: "PUT",
    body: '{"branch":"farstep/x"}',
  });

  expect(merge.problem).not.toBeNull();
  expect(packed.problem).not.toBeNull();
  expect(plain.problem).toBeNull();
});

it("lets workflow files through for the approved commit only", async () => {
  const ref = "refs/heads/farstep/x";

  expect((await push(approved, "acme/app", ref)).workflows).toBe(true);
  expect((await push(approved, "acme/app", ref, OLD)).workflows).toBe(false);
  expect((await push(approved, "acme/app", "refs/heads/other")).workflows).toBe(false);
  expect((await push(null, "acme/app", "refs/heads/main")).workflows).toBe(true);
});

it("sends on a push with every byte", async () => {
  const { body } = await push(step, "acme/app", "refs/heads/farstep/x");

  expect((await new Response(body).text()).endsWith("0000PACK")).toBe(true);
});

it("leaves the body of a GraphQL request to send on", async () => {
  const address = "https://api.github.com/graphql";
  const text = JSON.stringify({ query: "query { viewer { login } }" });

  for (const caller of [null, agent]) {
    const request = new Request(address, { method: "POST", body: text });
    const url = new URL(address);
    const { body, problem } = await Effect.runPromise(guard(caller, request, url, GITHUB, [APP]));

    // The proxy reads it once more, to pick the token.
    await Effect.runPromise(graphqlQuery(request, url));

    expect(problem).toBeNull();
    expect(await new Response(body ?? request.body).text()).toBe(text);
  }
});
