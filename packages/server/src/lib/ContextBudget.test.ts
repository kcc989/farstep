import { describe, expect, it } from "vitest";
import { compactAt, compactionFor, RESERVE_TOKENS, type ThreadKind } from "./ContextBudget.ts";

/** Window, kind of thread, and the size at which it compacts. */
const RULE: ReadonlyArray<readonly [number, ThreadKind, number]> = [
  // A worker on a 1M model compacts near 400K, as Claude Code does.
  [1_000_000, "worker", 400_000],
  [1_000_000, "reviewer", 400_000],
  // The orchestrator compacts sooner.
  [1_000_000, "orchestrator", 150_000],
  [400_000, "orchestrator", 150_000],
  // Below the cap: the window less the reserve.
  [200_000, "worker", 183_616],
  [32_768, "orchestrator", 16_384],
  // A window smaller than the reserve.
  [8_000, "worker", 0],
];

/** The settings for a window, which must exist. */
const settingsOf = (window: number, kind: ThreadKind) => {
  const settings = compactionFor(window, kind);

  if (settings === null) throw new Error(`no settings for ${window}`);

  return settings;
};

describe("compactAt", () => {
  it("is the cap of the kind, or the window less the reserve", () => {
    for (const [window, kind, size] of RULE) expect(compactAt(window, kind)).toBe(size);
  });
});

describe("compactionFor", () => {
  it("makes Pi compact at compactAt's size", () => {
    for (const window of [32_768, 128_000, 200_000, 1_000_000])
      for (const kind of ["worker", "orchestrator", "reviewer"] as const) {
        const { reserveTokens = 0 } = settingsOf(window, kind);

        // Pi blocks for a compaction above `window - reserveTokens`.
        expect(window - reserveTokens).toBe(compactAt(window, kind));
        expect(reserveTokens).toBeGreaterThanOrEqual(RESERVE_TOKENS);
      }
  });
});
