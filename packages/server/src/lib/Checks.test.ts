import type { Pipeline } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { plan, readStatus, summaryOf, type Prepared } from "./Checks.ts";
import { pushedBranches } from "./CodeRepo.ts";

const SHA = "a".repeat(40);

const prepared = (patch: Partial<Prepared>): Prepared => ({
  sha: SHA,
  config: null,
  packageJson: null,
  lockfiles: [],
  ...patch,
});

describe("plan", () => {
  it("reads the settings file and plans a deploy only on its branch", () => {
    const config = JSON.stringify({
      setup: "bun install",
      checks: [
        { name: "test", run: "bun test" },
        { name: "test", run: "bun test:e2e" },
      ],
      deploy: { run: "bunx wrangler deploy" },
      env: { NODE_ENV: "test", "bad name": "x" },
    });

    const onMain = plan(prepared({ config }), "main", "main");

    expect(onMain.steps.map((step) => `${step.kind}:${step.name}`)).toEqual([
      "setup:setup",
      "check:test",
      "check:test 2",
      "deploy:deploy",
    ]);
    expect(onMain.env).toEqual({ NODE_ENV: "test" });
    expect(plan(prepared({ config }), "farstep/x", "main").steps).toHaveLength(3);
  });

  it("falls back to package.json scripts, and fails on a settings file it cannot read", () => {
    const detected = plan(
      prepared({
        packageJson: '{"scripts":{"lint":"oxlint","dev":"vite"}}',
        lockfiles: ["pnpm-lock.yaml"],
      }),
      "main",
      "main",
    );

    expect(detected.steps.map((step) => step.command)).toEqual([
      "corepack enable pnpm && pnpm install --frozen-lockfile",
      "pnpm run lint",
    ]);
    expect(plan(prepared({}), "main", "main")).toMatchObject({ steps: [], invalid: false });
    expect(plan(prepared({ config: "{ checks: oops" }), "main", "main").invalid).toBe(true);
  });
});

describe("status", () => {
  it("reads the runner's files and gives the commit its checks", () => {
    const steps = plan(
      prepared({
        config: JSON.stringify({
          checks: [
            { name: "lint", run: "a" },
            { name: "test", run: "b" },
          ],
          deploy: { run: "c" },
        }),
      }),
      "main",
      "main",
    ).steps;

    const status = readStatus(
      steps,
      "step 0 1000 4000 0\nstep 1 4000 9000 1\nstep 2 - - skip\ndone\n",
    );

    expect(status.done).toBe(true);
    expect(status.steps.map((step) => step.state)).toEqual(["success", "failure", "skipped"]);

    const pipeline: Pipeline = {
      id: "000000001-aaaaaaa",
      repository: "shop",
      sha: SHA,
      branch: "main",
      trigger: "push",
      state: "failure",
      steps: status.steps,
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
        { name: "deploy", state: "neutral", seconds: null },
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
