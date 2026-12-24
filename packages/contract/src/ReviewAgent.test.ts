import { describe, expect, it } from "vitest";
import { ThreadId } from "./Ids.ts";
import { type Proof, type Review, worstResult } from "./ReviewAgent.ts";

const review = (agentName: string, over: Partial<Review>): Review => ({
  id: agentName,
  agentId: agentName,
  agentName,
  threadId: ThreadId.make("t"),
  reviewerId: ThreadId.make("r"),
  repository: "a/b",
  head: "new",
  state: "done",
  summary: "",
  problem: null,
  findings: [],
  rounds: 1,
  startedAt: 0,
  endedAt: 1,
  ...over,
});

const proof = (result: Proof["result"]): Proof => ({
  id: result,
  title: "",
  text: "",
  source: "task",
  result,
  notes: "",
  output: "",
  shots: [],
});

const worst = (...reviews: ReadonlyArray<Review>) => worstResult(reviews, () => "new", 2);

describe("worstResult", () => {
  const good = review("Good", {});
  const stopped = review("Stopped", { state: "failed" });
  const bad = review("Bad", { proof: [proof("failed")], proofHead: "new" });

  it("puts a problem before a review with no result, and that before a good one", () => {
    expect(worst(good, stopped, bad)).toEqual({
      name: "Bad",
      label: "1 of 1 failed",
      good: false,
      more: 2,
    });
    expect(worst(good, stopped)?.name).toBe("Stopped");
    expect(worst(good)?.good).toBe(true);
  });

  it("does not call a result good that is about an older commit", () => {
    const old = review("Old", { proof: [proof("passed")], proofHead: "before" });

    expect(worst(good, old)).toMatchObject({ label: "1 passed, older commit", good: false });
  });

  it("says nothing before a review ended", () => {
    expect(
      worst(review("Now", { state: "running" }), review("No", { state: "skipped" })),
    ).toBeNull();
  });
});
