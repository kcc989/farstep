import type { UsageWindow } from "@farstep/contract/Usage";

/**
 * A plan's usage limit ended the turn. The provider says when it resets, so the thread can go on
 * by itself then (`Thread.goOn`). A short rate limit is not one: the adapters try that again.
 */

const MINUTE_MS = 60_000;

/** The longest window of a plan is a week. A later time is a mistake in the reading. */
const LONGEST_MS = 8 * 24 * 60 * MINUTE_MS;

/** The provider's clock and Farstep's are not the same. */
export const SPARE_MS = MINUTE_MS;

/** Times in a row that a thread goes on after a limit with no turn that ended well between. */
export const GO_ON_LIMIT = 20;

/** From here a window counts as used up: a reading is from just before the refusal. */
const FULL_PERCENT = 99;

/** "Server is temporarily limiting requests (not your usage limit)" is Anthropic's own load. */
const NOT_ONE = /not your usage limit/i;

const USED_UP =
  /usage[ _]limit|\b(?:hit|reached) your (?:[\w-]+ )?limit|\b(?:5-hour|session|weekly|opus|sonnet) limit reached|\bindividual quota reached/i;

export const isUsageLimit = (error: string) => USED_UP.test(error) && !NOT_ONE.test(error);

/** A window for one model family counts only for that family. */
const countsFor = (window: UsageWindow, model: string) => {
  const family = /, (opus|sonnet)$/i.exec(window.label)?.[1];

  return family === undefined || model.toLowerCase().includes(family.toLowerCase());
};

/** The window that the error names, when no reading says which one is used up. */
const namedIn = (error: string) => {
  if (/\b(?:session|5-hour)\b/i.test(error)) return "5-hour";

  return /\bweekly\b/i.test(error) ? "Weekly" : null;
};

/** Antigravity: "Resets in 3h41m2s." */
const resetsIn = (error: string) => {
  const [, days = 0, hours = 0, minutes = 0, seconds = 0] =
    /resets in (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i.exec(error) ?? [];

  return (
    ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * MINUTE_MS +
    Number(seconds) * 1000
  );
};

/** When the plan can be used again, or null when nobody said it. */
export const resetOf = (
  error: string,
  windows: ReadonlyArray<UsageWindow>,
  model: string,
  now: number,
): number | null => {
  const inTime = (at: number) => at > now && at - now <= LONGEST_MS;

  // Claude Code: "usage limit reached|1766600000". ChatGPT: "Try again in ~95 min."
  const stamp = Number(/\|(\d{10})\b/.exec(error)?.[1] ?? 0) * 1000;
  const minutes = Number(/try again in ~?(\d+) min/i.exec(error)?.[1] ?? 0);
  const said = stamp > 0 ? stamp : now + (minutes * MINUTE_MS || resetsIn(error));

  if (inTime(said)) return said;

  const named = namedIn(error);

  const open = windows.flatMap((window) =>
    window.resetsAt !== null && inTime(window.resetsAt) && countsFor(window, model)
      ? [{ ...window, resetsAt: window.resetsAt }]
      : [],
  );

  const full = open.filter(({ usedPercent }) => usedPercent >= FULL_PERCENT);
  const used = full.length > 0 ? full : open.filter(({ label }) => label === named);

  // Every window that is used up must reset before the plan works again.
  return used.length === 0 ? null : Math.max(...used.map(({ resetsAt }) => resetsAt));
};
