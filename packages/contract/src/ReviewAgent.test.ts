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

  it("does not call a result good that is about an older commit", () => {
    const old = review("Old", { proof: [proof("passed")], proofHead: "before" });

    expect(worst(good, old)).toMatchObject({ label: "1 passed, older commit", good: false });
  });
});

describe("the runs in a reviewer's chat", () => {
  // The first run is from before runs were kept, so only its commit tells which change it read.
});
