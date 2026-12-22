import { describe, expect, it } from "vitest";
import { compactAt, compactionFor, RESERVE_TOKENS, type ThreadKind } from "./ContextBudget.ts";

/**
 * What `compactAt` must return once its rule is written: window, kind, size. The test of the rule
 * comes with it (see compactAt's TODO); the test below already checks the bounds on these rows.
 */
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
  it("leaves room for the answer and is never negative", () => {
    for (const [window, kind] of RULE) {
      expect(compactAt(window, kind)).toBeLessThanOrEqual(Math.max(0, window - RESERVE_TOKENS));
      expect(compactAt(window, kind)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("compactionFor", () => {
  it("keeps the harness default when the window is not known", () => {
    expect(compactionFor(null, "worker")).toBeNull();
    expect(compactionFor(0, "worker")).toBeNull();
    expect(compactionFor(Number.NaN, "orchestrator")).toBeNull();
  });

  it("makes Pi compact at compactAt's size", () => {
    for (const window of [32_768, 128_000, 200_000, 1_000_000])
      for (const kind of ["worker", "orchestrator", "reviewer"] as const) {
        const { reserveTokens = 0 } = settingsOf(window, kind);

        // Pi blocks for a compaction above `window - reserveTokens`.
        expect(window - reserveTokens).toBe(compactAt(window, kind));
        expect(reserveTokens).toBeGreaterThanOrEqual(RESERVE_TOKENS);
      }
  });

  it("keeps a recent tail and starts in the background well inside the budget", () => {
    expect(settingsOf(32_768, "worker")).toMatchObject({
      keepRecentTokens: 4_096,
      backgroundTokens: 2_048,
    });
    expect(settingsOf(1_000_000, "worker")).toMatchObject({
      keepRecentTokens: 20_000,
      backgroundTokens: 32_768,
    });
  });

  it("gives Pi whole token counts", () => {
    const settings = settingsOf(128_000.5, "worker");

    for (const value of [
      settings.reserveTokens,
      settings.keepRecentTokens,
      settings.backgroundTokens,
    ])
      expect(Number.isInteger(value)).toBe(true);
  });

  it("does nothing on a window smaller than the reserve", () => {
    expect(compactionFor(10_000, "worker")).toBeNull();
  });
});
