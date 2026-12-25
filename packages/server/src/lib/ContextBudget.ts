import type { CompactionSettings } from "@earendil-works/pi-durable";
import type { SessionContext } from "../adapter/Adapter.ts";

/**
 * When a Mode A conversation compacts (docs/architecture.md). Pi Durable compacts on its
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
 * compacts: its cap, or the window less the reserve when that is smaller.
 */
export const compactAt = (window: number, kind: ThreadKind): number =>
  Math.max(
    0,
    Math.min(kind === "orchestrator" ? ORCHESTRATOR_CAP : WORKER_CAP, window - RESERVE_TOKENS),
  );

/**
 * Pi Durable's compaction settings for one conversation, from `compactAt`. Null when the window is
 * not known: the harness then keeps its own default.
 */
export const compactionFor = (
  window: number | null,
  kind: ThreadKind,
): CompactionSettings | null => {
  if (window === null || !Number.isFinite(window) || window <= 0) return null;

  const at = Math.floor(compactAt(window, kind));

  if (at <= 0) return null;

  return {
    enabled: true,
    reserveTokens: Math.floor(window) - at,
    keepRecentTokens: Math.min(KEEP_RECENT_TOKENS, Math.floor(at / 4)),
    backgroundTokens: Math.min(BACKGROUND_TOKENS, Math.floor(at / 8)),
  };
};
