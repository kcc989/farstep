/** What is the same on all sides. */
import type { Controls } from "@farstep/contract/Controls";

/** The meter knows the prices of this model only. */
export const MODEL = "claude-sonnet-5-6";

/** No web on any side: the answers of the public tasks are there. */
export const CONTROLS = {
  effort: "medium",
  webSearch: false,
  rules: { web_search: "deny", web_fetch: "deny", mcp__project__web_fetch: "deny" },
} as const satisfies Controls;

/**
 * The ten tasks of Terminal-Bench 4.1 with the shortest time for an expert, of those that need at
 * most 4 GB and 4 cores, one container, root, and a small image with Python. They were chosen before
 * the first run.
 */
export const TASKS = [
  "photonic-waveguide-routing",
  "music-harmony",
  "bun-sourcemap-leak",
  "foodstuff-beta-activity",
  "interleaved-vigenere",
  "cargo-flight-dispatch",
  "production-planning",
  "sound-change-cascade",
  "wal-recovery-ordering",
  "session-window-debug",
] as const;

export const SIDES = { native: "Native", claude: "FarstepClaude", own: "FarstepOwn" } as const;
