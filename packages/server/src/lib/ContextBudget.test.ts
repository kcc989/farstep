import { describe, expect, it } from "vitest";
import { compactAt, compactionFor, RESERVE_TOKENS, type ThreadKind } from "./ContextBudget.ts";

/** Window, kind of thread, and the size at which it compacts. */

/** The settings for a window, which must exist. */
const settingsOf = (window: number, kind: ThreadKind) => {
  const settings = compactionFor(window, kind);

  if (settings === null) throw new Error(`no settings for ${window}`);

  return settings;
};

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
