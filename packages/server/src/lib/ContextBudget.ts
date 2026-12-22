import type { CompactionSettings } from "@earendil-works/pi-durable";
import type { SessionContext } from "../adapter/Adapter.ts";

/**
 * When a Mode A conversation compacts (docs/context-management.md). Pi Durable compacts on its
 * own; by default only when the context is a few thousand tokens short of the model's window. On a
 * 1M-token model that means every call near the end sends close to a million tokens. Claude Code
 * compacts such models near 400K instead, and keeps its project coordinator small: it works from
 * recent messages, threads and memory, not its whole history. These numbers do the same here.
 */

export type ThreadKind = SessionContext["kind"];

/** Room kept free for the answer and the summary: Pi's own default. */
export const RESERVE_TOKENS = 16_384;

/** A worker or reviewer compacts by this size at the latest, however large the window. */
export const WORKER_CAP = 400_000;

/**
 * The orchestrator compacts sooner: it reads reports, not transcripts, and each prompt brings the
 * thread list, memory index and project context again, so an old turn is rarely worth its cost.
 */
export const ORCHESTRATOR_CAP = 150_000;

/** About how much of the newest context a summary keeps word for word. */
const KEEP_RECENT_TOKENS = 20_000;

/** How far below the compaction size Pi starts summarizing in the background. */
const BACKGROUND_TOKENS = 32_768;

/**
 * The context size, in tokens, at which a conversation of this kind on a model with this window
 * compacts.
 *
 * TODO(owner): this is the rule to write. It must return:
 * - for a worker or reviewer: the smaller of `WORKER_CAP` and `window - RESERVE_TOKENS`;
 * - for the orchestrator: the smaller of `ORCHESTRATOR_CAP` and `window - RESERVE_TOKENS`;
 * - never less than 0, so a window smaller than the reserve gives 0.
 * Examples: (1_000_000, "worker") → 400_000; (1_000_000, "orchestrator") → 150_000;
 * (200_000, "worker") → 183_616; (32_768, "orchestrator") → 16_384.
 * `RULE` in ContextBudget.test.ts lists these cases. Add this test under "compactAt" there, then
 * run `bunx vitest run packages/server/src/lib/ContextBudget.test.ts`:
 *
 *     it("compacts at the size in each row of RULE", () => {
 *       for (const [window, kind, size] of RULE) expect(compactAt(window, kind)).toBe(size);
 *     });
 *
 * Until then it keeps today's behavior, Pi's default: compact just short of the full window.
 */
export const compactAt = (window: number, _kind: ThreadKind): number =>
  Math.max(0, window - RESERVE_TOKENS);

/**
 * Pi Durable's compaction settings for one conversation, from `compactAt`. Null when the window is
 * not known: the harness then keeps its own default.
 */
export const compactionFor = (
  window: number | null,
  kind: ThreadKind,
): CompactionSettings | null => {
  if (window === null || !Number.isFinite(window) || window <= 0) return null;

  // Whatever the rule says, leave room for the answer and do not go past the window.
  const at = Math.floor(Math.min(Math.max(compactAt(window, kind), 0), window - RESERVE_TOKENS));

  if (at <= 0) return null;

  return {
    enabled: true,
    reserveTokens: Math.floor(window) - at,
    keepRecentTokens: Math.min(KEEP_RECENT_TOKENS, Math.floor(at / 4)),
    backgroundTokens: Math.min(BACKGROUND_TOKENS, Math.floor(at / 8)),
  };
};
