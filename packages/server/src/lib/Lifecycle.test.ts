import type { Pipeline, PipelineStep } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { fresh, MAX_CI_ROUNDS } from "./AutoFix.ts";
import { type Ended, forProject, forThread, ProjectStep, ThreadStep } from "./Lifecycle.ts";

const SHA = "a".repeat(40);
const seen = fresh(0);

const step = (name: string, kind: PipelineStep["kind"], state: PipelineStep["state"]) => ({
  name,
  kind,
  state,
  command: `run ${name}`,
  startedAt: 1,
  endedAt: 2,
  exitCode: state === "failure" ? 1 : 0,
});

const ended = (over: Partial<Pipeline>): Ended => ({
  pipeline: {
    id: "p1",
    repository: "shop",
    sha: SHA,
    branch: "main",
    trigger: "merge",
    state: "failure",
    steps: [step("checks / test", "check", "failure")],
    note: null,
    createdAt: 0,
    startedAt: 1,
    endedAt: 2,
    ...over,
  },
  defaultBranch: "main",
  fork: null,
  output: "expected 1 to be 2",
});

describe("the end of a pipeline", () => {
  it("wakes the thread once for each failed commit, and stops after the limit", () => {
    const { guards } = ThreadStep;
    const failed = forThread(ended({}), { head: SHA, seen });

    expect(guards.Fix(failed)).toBe(true);
    expect(JSON.stringify(failed)).toContain("expected 1 to be 2");

    const again = { ...seen, failedSha: SHA };
    const tired = { ...seen, rounds: MAX_CI_ROUNDS };

    expect(guards.Wait(forThread(ended({}), { head: SHA, seen: again }))).toBe(true);
    // An older commit: the newer one has its own pipeline.
    expect(guards.Wait(forThread(ended({}), { head: "b".repeat(40), seen }))).toBe(true);
    expect(guards.GiveUp(forThread(ended({}), { head: SHA, seen: tired }))).toBe(true);
    expect(guards.Passed(forThread(ended({ state: "success" }), { head: SHA, seen }))).toBe(true);
    expect(guards.Wait(forThread(ended({ state: "cancelled" }), { head: SHA, seen }))).toBe(true);
  });

  it("wakes the project chat for a failed merge, and only notes a deploy", () => {
    const { guards, cases } = ProjectStep;
    const failed = forProject(ended({}));

    expect(guards.Wake(failed)).toBe(true);
    expect(failed).toMatchObject({
      notice: "The actions of shop failed after a merge (checks / test).",
    });

    const deployed = ended({
      state: "success",
      steps: [step("deploy / ship", "deploy", "success")],
      addresses: ["https://shop.acme.workers.dev"],
    });

    expect(forProject(deployed)).toEqual(
      cases.Note.make({
        notice: "Deployed shop at aaaaaaa. Live at https://shop.acme.workers.dev",
      }),
    );
    expect(guards.Wait(forProject(ended({ state: "success" })))).toBe(true);
    expect(guards.Wait(forProject(ended({ trigger: "manual" })))).toBe(true);
  });
});
