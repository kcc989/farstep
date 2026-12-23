import { createHmac, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appJwt,
  classify,
  findRepository,
  listRepositories,
  mergeOf,
  projectToken,
  pullEventOf,
  signatureValid,
} from "./GitHubApp.ts";

const at = (method: string, url: string, query: string | null = null) =>
  classify(method, new URL(url), query);

describe("classify", () => {
  it("finds the owner and whether a request writes", () => {
    expect(at("GET", "https://api.github.com/repos/acme/app/issues")).toEqual({
      owner: "acme",
      write: false,
    });
    expect(at("POST", "https://api.github.com/repos/acme/app/issues/1/comments")?.write).toBe(true);
    expect(at("POST", "https://github.com/acme/app.git/git-receive-pack")).toEqual({
      owner: "acme",
      write: true,
    });
    expect(at("POST", "https://github.com/acme/app.git/git-upload-pack")?.write).toBe(false);
    expect(
      at("POST", "https://api.github.com/graphql", "query A { x } mutation B { y }")?.write,
    ).toBe(true);
    expect(at("POST", "https://api.github.com/graphql", "query { viewer { login } }")?.write).toBe(
      false,
    );
    expect(at("POST", "https://api.github.com/graphql", "mutation { x }")?.write).toBe(true);
    expect(at("GET", "https://example.com/acme")).toBeNull();
  });
});

describe("App auth", () => {
  it("signs an RS256 JWT with GitHub's PKCS#1 key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs1", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    const jwt = await Effect.runPromise(appJwt(privateKey, 42, 1_800_000_000_000));
    const [head = "", claims = "", signature = ""] = jwt.split(".");

    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({ iss: "42" });
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        createPublicKey(privateKey),
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });

  it("checks webhook signatures", async () => {
    const body = '{"action":"created"}';
    const good = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;

    expect(await Effect.runPromise(signatureValid("s3cret", body, good))).toBe(true);
    expect(await Effect.runPromise(signatureValid("other", body, good))).toBe(false);
    expect(await Effect.runPromise(signatureValid("s3cret", body, null))).toBe(false);
  });
});

const repoAnswer = (index: number) => ({
  full_name: `acme/r${index}`,
  default_branch: "trunk",
  private: true,
  description: null,
  pushed_at: "2026-12-01T00:00:00Z",
  archived: index === 0,
});

describe("repositories", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads every page, without archived repositories", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      const count = page === 3 ? 50 : 100;

      return Response.json({
        total_count: 250,
        repositories: Array.from({ length: count }, (_, index) =>
          repoAnswer((page - 1) * 100 + index),
        ),
      });
    });

    const { repositories, truncated } = await Effect.runPromise(listRepositories("t"));

    expect(repositories).toHaveLength(249);
    expect(repositories.at(-1)).toMatchObject({ slug: "acme/r249", defaultBranch: "trunk" });
    expect(truncated).toBe(false);
  });

  it("answers null for a repository GitHub does not show", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));

    expect(await Effect.runPromise(findRepository(null, "acme/none"))).toBeNull();
  });
});

const mergeBody = (merged: boolean) =>
  JSON.stringify({
    action: "closed",
    pull_request: { merged, base: { ref: "main" } },
    repository: { full_name: "acme/shop" },
  });

/** A GitHub whose installation 7 has `acme/app` (id 1), once called `acme/old`. */
const github = () => {
  const minted: Array<unknown> = [];

  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;

    if (path === "/app/installations/7")
      return Response.json({ permissions: { contents: "write", workflows: "write" } });

    if (path === "/app/installations/7/access_tokens") {
      const limits = init.body == null ? null : JSON.parse(String(init.body));

      if (limits?.repositories?.some((name: string) => name !== "app"))
        return new Response("{}", { status: 422 });

      minted.push(limits);

      return Response.json({ token: `t${minted.length}`, expires_at: "2027-01-01T00:00:00Z" });
    }

    if (path === "/repos/acme/old/installation") return Response.json({ id: 7 });

    if (path === "/repos/acme/old") return Response.json({ id: 1 });

    return new Response("{}", { status: 404 });
  });

  return minted;
};

describe("projectToken", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reaches the project's repositories, without workflow files for an agent", async () => {
    const minted = github();

    await Effect.runPromise(projectToken("jwt", 7, ["acme/app"], false));
    await Effect.runPromise(projectToken("jwt", 7, ["acme/app"], true));

    expect(minted).toEqual([
      { repositories: ["app"], permissions: { contents: "write" } },
      { repositories: ["app"], permissions: { contents: "write", workflows: "write" } },
    ]);
  });

  it("leaves out a repository that the App does not reach, and follows a new name", async () => {
    const minted = github();

    await Effect.runPromise(projectToken("jwt", 7, ["acme/old", "acme/gone"], false));

    expect(minted.at(-1)).toEqual({ repository_ids: [1], permissions: { contents: "write" } });
    expect(await Effect.runPromise(projectToken("jwt", 7, ["acme/gone"], false))).toBeNull();
  });
});

describe("mergeOf", () => {
  it("names the repository and branch of a merged pull request only", () => {
    expect(mergeOf("pull_request", mergeBody(true))).toEqual({
      slug: "acme/shop",
      branch: "main",
    });
    expect(mergeOf("pull_request", mergeBody(false))).toBeNull();
    expect(mergeOf("issues", mergeBody(true))).toBeNull();
  });
});

const pullBody = (action: string, from: string | null) =>
  JSON.stringify({
    action,
    pull_request: {
      head: { ref: "x", sha: "abc", repo: from === null ? null : { full_name: from } },
    },
    repository: { full_name: "acme/shop" },
  });

describe("pullEventOf", () => {
  it("tells of commits and the end of the repository's own pull requests, never a fork's", () => {
    const pull = { slug: "acme/shop", branch: "x", sha: "abc", open: true };

    expect(pullEventOf("pull_request", pullBody("synchronize", "acme/shop"))).toEqual(pull);
    expect(pullEventOf("pull_request", pullBody("closed", "acme/shop"))?.open).toBe(false);
    expect(pullEventOf("pull_request", pullBody("opened", "mallory/shop"))).toBeNull();
    expect(pullEventOf("pull_request", pullBody("opened", null))).toBeNull();
    expect(pullEventOf("pull_request", pullBody("labeled", "acme/shop"))).toBeNull();
  });
});
