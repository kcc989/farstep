import type { Pipeline, PipelineStep } from "@farstep/contract/Checks";
import { describe, expect, it } from "vitest";
import { Decision, fresh, MAX_CI_ROUNDS } from "./AutoFix.ts";
import { deployNotice, type Ended, forThread, helpTask } from "./Lifecycle.ts";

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

describe("help with a deploy", () => {
  it("gives the agent the failure when there is one", () => {
    expect(helpTask("shop", null)).toContain("Nothing on its default branch says how");

    const failed = helpTask("shop", ended({ steps: [step("ship", "deploy", "failure")] }));

    expect(failed).toContain("Failed step: ship");
    expect(failed).toContain("expected 1 to be 2");
  });
});

describe("the end of a pipeline", () => {
  it("wakes the thread once for each failed commit, and stops after the limit", () => {
    const failed = forThread(ended({}), { head: SHA, seen });

    expect(Decision.$is("Fix")(failed)).toBe(true);
    expect(failed).toMatchObject({ seen: { failedSha: SHA, rounds: 1 } });
    expect(JSON.stringify(failed)).toContain("expected 1 to be 2");

    const again = { ...seen, failedSha: SHA };
    const tired = { ...seen, rounds: MAX_CI_ROUNDS };

    expect(forThread(ended({}), { head: SHA, seen: again })).toEqual(
      Decision.Wait({ seen: again }),
    );
    // An older commit: the newer one has its own pipeline.
    expect(forThread(ended({}), { head: "b".repeat(40), seen })).toEqual(Decision.Wait({ seen }));
    expect(forThread(ended({}), { head: SHA, seen: tired })).toEqual(
      Decision.GiveUp({ seen: { ...tired, failedSha: SHA } }),
    );
    // The count of fixes starts again.
    expect(forThread(ended({ state: "success" }), { head: SHA, seen: tired })).toEqual(
      Decision.Wait({ seen }),
    );
    expect(forThread(ended({ state: "cancelled" }), { head: SHA, seen: tired })).toEqual(
      Decision.Wait({ seen: tired }),
    );
  });

  it("shows where a deploy is live, and says nothing of other ends", () => {
    const deployed = ended({
      state: "success",
      steps: [step("deploy / ship", "deploy", "success")],
      addresses: ["https://shop.acme.workers.dev"],
    });

    expect(deployNotice(deployed)).toBe(
      "Deployed shop at aaaaaaa. Live at https://shop.acme.workers.dev",
    );
    expect(deployNotice(ended({ state: "success" }))).toBe(null);
    expect(deployNotice(ended({}))).toBe(null);
  });
});
