import { describe, expect, it } from "vitest";
import { smokeVerdict, type SmokeRun } from "./smoke.ts";

const run = (patch: Partial<SmokeRun>): SmokeRun => ({
  provider: "openrouter-key",
  model: "m",
  word: "farstep-1",
  expectReply: true,
  working: true,
  state: "Idle",
  firstStepMs: 900,
  firstTextMs: 950,
  replyMs: 1200,
  notices: [],
  timedOut: false,
  ...patch,
});

describe("deploy check verdict", () => {
  it("fails a turn with no reply, a late end or a wrong end state", () => {
    expect(smokeVerdict(run({ replyMs: null })).pass).toBe(false);
    expect(smokeVerdict(run({ timedOut: true })).pass).toBe(false);
    expect(smokeVerdict(run({ state: "WaitingOnYou" })).pass).toBe(false);
  });
});
