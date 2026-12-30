import type { Pipeline } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { accountFor, previewOf, wantsToken } from "./CloudflareAccount.ts";
import {
  cacheScopes,
  deployed,
  endState,
  endStep,
  newestCommit,
  previewOf as previewState,
  shownCommand,
  startStep,
  stepCommand,
  summaryOf,
} from "./Checks.ts";
import { ofPipeline } from "./Events.ts";

const SHA = "a".repeat(40);
const facts = { repository: "shop", branch: "main", sha: SHA };

describe("steps", () => {
  it("puts values in front of the command, and the token's placeholder only in a deploy", () => {
    const check = stepCommand({ name: "a", command: "npm test", env: { MARK: "it's" } }, facts);

    expect(check).toContain("export FARSTEP_BRANCH='main'");
    expect(check).toContain(`export MARK='it'"'"'s'`);
    expect(check).not.toContain("CLOUDFLARE_API_TOKEN");
    expect(shownCommand(check)).toBe("npm test");

    expect(stepCommand({ name: "a", command: "b", deploy: true }, facts)).toContain(
      "CLOUDFLARE_API_TOKEN",
    );
    // The command is part of the cache key: a new commit must not change it.
    expect(stepCommand({ name: "a", command: "b", cache: { inputs: ["x"] } }, facts)).not.toContain(
      SHA,
    );
  });
});

const scopesOf = (store: string, branch: string, fork: string | null) =>
  cacheScopes({ run: { store, id: "a", key: "b" }, branch, defaultBranch: "main", fork });

describe("the cache", () => {
  it("keeps repositories apart, and the default branch away from what a change saved", () => {
    const shop = scopesOf("p1--shop", "main", null);
    const change = scopesOf("p1--shop", "main", "thr_1");

    expect(scopesOf("p2--blog", "main", null).own).not.toBe(shop.own);
    expect(shop.main).toBe(shop.own);
    expect(change.main).toBe(shop.own);
    // Also a copy whose branch has the name of the default branch.
    expect(change.own).not.toBe(shop.own);
    // No name can be written so that it reads as another one.
    expect(scopesOf("a", "x/branch/main", null).own).not.toBe(
      scopesOf("a/branch/x", "main", null).own,
    );
  });
});

const ship = (name: string, success: boolean) =>
  endStep(
    startStep([], { name, kind: "deploy", command: "d" }, 1),
    { name, success, exitCode: null },
    2,
  );

describe("a pipeline as it runs", () => {
  it("adds steps as they start, takes a second try as the same step, and gives the commit its checks", () => {
    const lint = { name: "lint", kind: "check", command: "a" } as const;
    let steps = startStep([], lint, 1000);

    steps = startStep(steps, { ...lint, name: "test" }, 1000);
    steps = startStep(steps, lint, 2000);
    steps = endStep(steps, { name: "lint", success: true, exitCode: 0 }, 5000);

    expect(steps).toHaveLength(2);
    expect(endState(steps, null)).toBe("success");

    steps = endStep(steps, { name: "test", success: false, exitCode: 1 }, 6000);

    expect(endState(steps, null)).toBe("failure");

    const pipeline: Pipeline = {
      id: "000000001-aaaaaaa",
      repository: "shop",
      sha: SHA,
      branch: "main",
      trigger: "push",
      state: "failure",
      steps,
      note: null,
      createdAt: 1,
      startedAt: 2,
      endedAt: 3,
    };

    expect(summaryOf(pipeline)).toMatchObject({
      state: "failure",
      checks: [
        { name: "lint", state: "success", seconds: 3 },
        { name: "test", state: "failure", seconds: 5 },
      ],
    });
    expect(summaryOf({ ...pipeline, state: "success", steps: [] }).state).toBe("none");

    // Checks that failed are no failed deploy, but a Deploy that never got to its step is one.
    expect(deployed(pipeline)).toBeNull();
    expect(deployed({ ...pipeline, action: "deploy" })).toBe(false);

    // One of two deploy steps failed, in either order.
    for (const both of [
      [...ship("web", true), ...ship("api", false)],
      [...ship("web", false), ...ship("api", true)],
    ]) {
      const failed = { ...pipeline, steps: both };

      expect(deployed(failed)).toBe(false);
      expect(
        ofPipeline({ pipeline: failed, defaultBranch: "main", fork: null, output: "" }, null),
      ).toMatchObject([{ name: "deploy.failed" }]);
    }
  });
});

const started = (name: string) => startStep([], { name, kind: "check", command: "x" }, 1);

describe("a preview", () => {
  it("has all steps of its own, and is never called a deploy", () => {
    const pipeline = {
      id: "p",
      repository: "shop",
      sha: SHA,
      branch: "farstep/x",
      trigger: "push",
      state: "running",
      steps: [...started("checks / test"), ...started("deploy / install")],
      note: null,
      createdAt: 1,
      startedAt: 1,
      endedAt: null,
    } satisfies Pipeline;

    expect(summaryOf({ ...pipeline, preview: true }).checks).toMatchObject([
      { name: "checks / test" },
      { name: "preview / install", preview: true },
    ]);
    // After the merge it is a deploy.
    expect(summaryOf(pipeline).checks[1]).toEqual({
      name: "deploy / install",
      state: "pending",
      seconds: null,
      startedAt: 1,
    });
  });

  const farstep = { slug: "shop", defaultBranch: "main", host: "farstep" } as const;
  const github = { slug: "acme/shop", defaultBranch: "main", host: "github" } as const;
  const change = { deploys: true, repository: farstep, branch: "farstep/x", fork: "thr_1" };

  it("belongs to a change, never to the default branch or a project without deploys", () => {
    expect(previewOf(change)).toBe("thr_1");
    expect(previewOf({ ...change, repository: github, fork: null })).toBe("farstep/x");
    expect(previewOf({ ...change, fork: null })).toBeNull();
    expect(previewOf({ ...change, branch: "main" })).toBeNull();
    expect(previewOf({ ...change, deploys: false })).toBeNull();
  });

  it("is ready only while it serves the newest commit", () => {
    const step = { name: "deploy", kind: "preview", command: "wrangler deploy" } as const;
    const running = startStep([], step, 1);
    const served = { sha: SHA, addresses: ["https://a.workers.dev"], left: [] };

    const newest = (over: Partial<Pipeline>): Pipeline => ({
      id: "p",
      repository: "shop",
      sha: SHA,
      branch: "farstep/x",
      trigger: "push",
      state: "running",
      steps: running,
      note: null,
      createdAt: 1,
      startedAt: 1,
      endedAt: null,
      ...over,
    });

    const steps = endStep(running, { name: "deploy", success: true, exitCode: 0 }, 2);

    expect(previewState(newest({}), served).state).toBe("building");
    expect(previewState(newest({ state: "success", steps }), served).state).toBe("ready");
    expect(previewState(newest({ state: "success", steps, sha: "b" }), served).state).toBe("none");
  });

  it("knows the newest commit when the thread hears late of a push, and when an old one runs again", () => {
    expect(newestCommit({ sha: "a", sure: false }, ["b", "a"])).toBe("b");
    expect(newestCommit({ sha: "b", sure: false }, ["a", "b", "a"])).toBe("b");
    // A push that started no pipeline.
    expect(newestCommit({ sha: "c", sure: false }, ["b", "a"])).toBe("c");
    expect(newestCommit({ sha: null, sure: false }, ["b", "a"])).toBe("b");
    expect(newestCommit({ sha: "a", sure: true }, ["b", "a"])).toBe("a");
  });
});

describe("a deploy", () => {
  const repository = { slug: "shop", defaultBranch: "main" };

  const account = (over: Partial<Parameters<typeof accountFor>[0]>) =>
    accountFor({
      deploys: true,
      accountId: "acc",
      repository,
      branch: "main",
      fork: null,
      ...over,
    });

  it("uses the account only on the default branch of a project that has deploys on", () => {
    expect(account({})).toBe("acc");
    expect(account({ branch: "fix" })).toBeNull();
    expect(account({ fork: "thr_1" })).toBeNull();
    expect(account({ deploys: undefined })).toBeNull();
  });

  it("puts the token only on a request with the placeholder", () => {
    expect(wantsToken("Bearer farstep-egress")).toBe(true);
    expect(wantsToken("Bearer an-upload-token")).toBe(false);
    expect(wantsToken(null)).toBe(false);
  });
});
