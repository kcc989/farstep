import type { Pipeline } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { compile } from "../ci/CiFile.ts";
import { deployPlan, wantsToken } from "./CloudflareAccount.ts";
import {
  defaultSteps,
  deployedTo,
  endState,
  endStep,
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

const deployOf = (packageJson: string | null, wrangler: boolean) =>
  defaultSteps(packageJson, null, { wrangler })?.deploy?.command;

describe("a deploy", () => {
  const repository = { slug: "shop", defaultBranch: "main" };

  const plan = (over: Partial<Parameters<typeof deployPlan>[0]>) =>
    deployPlan({
      mode: "merge",
      accountId: "acc",
      repository,
      branch: "main",
      fork: null,
      asked: false,
      ...over,
    });

  it("happens on the default branch only, when the project is set to it or a person asks", () => {
    const yes = { accountId: "acc", skipDeploy: false };
    const no = { accountId: null, skipDeploy: true };

    expect(plan({})).toEqual(yes);
    expect(plan({ mode: "manual" })).toEqual(no);
    expect(plan({ mode: "manual", asked: true })).toEqual(yes);
    expect(plan({ asked: true, branch: "fix" })).toEqual(no);
    expect(plan({ asked: true, fork: "thr_1" })).toEqual(no);
    // A project that never chose keeps its CI file's own deploy steps.
    expect(plan({ mode: undefined })).toEqual({ accountId: null, skipDeploy: false });
  });

  it("without a CI file, uses the deploy script, else Wrangler, else nothing", () => {
    expect(deployOf('{"scripts":{"deploy":"alchemy deploy"}}', true)).toBe("npm run deploy");
    expect(deployOf("{}", true)).toBe("npx --yes wrangler deploy");
    expect(deployOf("{}", false)).toBeUndefined();
    // Plain files with a Wrangler file: nothing to install.
    expect(defaultSteps(null, null, { wrangler: true })?.install).toBeNull();
    expect(defaultSteps('{"scripts":{"deploy":"x","test":"y"}}', null)?.deploy).toBeNull();
  });

  it("reads where it is live from Wrangler's output", () => {
    const log = [
      "Deployed shop triggers (0.48 sec)",
      "  https://shop.acme.workers.dev",
      "  shop.example.com (custom domain)",
      "  www.example.com/* (zone name: example.com)",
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
