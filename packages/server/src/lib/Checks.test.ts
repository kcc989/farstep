import type { Pipeline } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { compile } from "../ci/CiFile.ts";
import { accountFor, previewOf, uploadedWorker, wantsToken } from "./CloudflareAccount.ts";
import {
  defaultSteps,
  deployed,
  deployedTo,
  deployHow,
  endState,
  endStep,
  previewOf as previewState,
  readLabel,
  shownCommand,
  startStep,
  stepCommand,
  stepLabel,
  summaryOf,
} from "./Checks.ts";
import { pushedBranches } from "./CodeRepo.ts";

const SHA = "a".repeat(40);
const facts = { repository: "shop", branch: "main", sha: SHA };

describe("steps", () => {
  it("falls back to package.json scripts and the lockfile's package manager", () => {
    const steps = defaultSteps('{"scripts":{"lint":"oxlint","dev":"vite"}}', "bun.lock");

    expect(steps?.install?.command).toBe("bun install --frozen-lockfile");
    expect(steps?.install?.cache?.inputs).toContain("bun.lock");
    expect(steps?.checks).toEqual([{ name: "lint", command: "bun run lint" }]);
    expect(defaultSteps('{"scripts":{"dev":"vite"}}', null)).toBeNull();
    expect(defaultSteps("not json", null)).toBeNull();
  });

  it("knows how a repository deploys before the first deploy", () => {
    const ci = ".farstep/ci.ts";
    const script = '{"scripts":{"deploy":"wrangler deploy"}}';

    expect(deployHow([ci, "wrangler.toml"], { [ci]: "{ deploy: true }" })).toBe("actions");
    expect(deployHow([ci, "wrangler.toml"], { [ci]: "{ deploy: { on: 'merge' } }" })).toBe("none");
    expect(deployHow([ci], {})).toBe("unknown");
    expect(deployHow(["package.json", "wrangler.toml"], { "package.json": script })).toBe("script");
    expect(deployHow(["package.json", "wrangler.jsonc"], { "package.json": "{}" })).toBe(
      "wrangler",
    );
    expect(deployHow(["cloudflare.config.ts"], {})).toBe("cf");
    expect(deployHow(["src/wrangler.toml", "README.md"], {})).toBe("none");
  });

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

  it("keeps the kind of a step in its label", () => {
    expect(readLabel(stepLabel("check", "deploy: it"))).toEqual({
      kind: "check",
      name: "deploy: it",
    });
    expect(readLabel("lint")).toBeNull();
  });

  it("takes the types out of a CI file, and names the line it cannot read", () => {
    expect(compile("export default async (ci: Ci): Promise<void> => {};")).toBe(
      "export default async (ci) => {};",
    );
    expect(() => compile("export default async function build(ci) {\n  ci.runner(;\n}")).toThrow(
      /2:/,
    );
  });
});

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
  });
});

describe("pushedBranches", () => {
  it("names the branches a push moved, not tags or deleted branches", () => {
    expect(
      pushedBranches([
        { old: "0".repeat(40), new: SHA, ref: "refs/heads/farstep/x" },
        { old: SHA, new: "0".repeat(40), ref: "refs/heads/gone" },
        { old: SHA, new: SHA, ref: "refs/tags/v1" },
      ]),
    ).toEqual([{ branch: "farstep/x", sha: SHA }]);
  });
});

const deployOf = (packageJson: string | null, tool: "wrangler" | "cf" | null) =>
  defaultSteps(packageJson, null, { tool })?.deploy?.command;

const worker = (method: string, path: string) =>
  uploadedWorker(method, new URL(`https://api.cloudflare.com/client/v4/accounts/a${path}`));

describe("a preview", () => {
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

  it("knows which request uploads a Worker", () => {
    expect(worker("PUT", "/workers/scripts/shop")).toBe("shop");
    expect(worker("POST", "/workers/scripts/shop/versions")).toBe("shop");
    expect(worker("GET", "/workers/scripts/shop")).toBeNull();
    expect(worker("PUT", "/workers/scripts/shop/subdomain")).toBeNull();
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

  it("without a CI file, uses the deploy script, else the tool with a file, else nothing", () => {
    expect(deployOf('{"scripts":{"deploy":"alchemy deploy"}}', "wrangler")).toBe("npm run deploy");
    expect(deployOf("{}", "wrangler")).toBe("npx --yes wrangler deploy");
    expect(deployOf("{}", "cf")).toBe("npx --yes cf deploy");
    expect(deployOf("{}", null)).toBeUndefined();
    // Plain files with a Wrangler file: nothing to install.
    expect(defaultSteps(null, null, { tool: "wrangler" })?.install).toBeNull();
    expect(defaultSteps('{"scripts":{"deploy":"x","test":"y"}}', null)?.deploy).toBeNull();
  });

  it("reads where it is live from Wrangler's output", () => {
    const log = [
      "Deployed shop triggers (0.48 sec)",
      "  https://shop.acme.workers.dev",
      "  shop.example.com (custom domain)",
      "|    www.example.com/* (zone name: example.com)",
      "See https://developers.cloudflare.com/workers for help",
    ].join("\n");

    expect(deployedTo(log)).toEqual([
      "https://shop.example.com",
      "https://www.example.com",
      "https://shop.acme.workers.dev",
    ]);
    expect(deployedTo("https://shop.workers.dev.evil.com/")).toEqual([]);
  });

  it("puts the token only on a request with the placeholder", () => {
    expect(wantsToken("Bearer farstep-egress")).toBe(true);
    expect(wantsToken("Bearer an-upload-token")).toBe(false);
    expect(wantsToken(null)).toBe(false);
  });
});
