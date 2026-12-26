import { expect, it } from "vitest";
import { isUsageLimit, resetOf } from "./UsageLimit.ts";

const HOUR = 3_600_000;
const NOW = 1_766_600_000_000;

const ANTIGRAVITY =
  "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h41m2s. (response may be truncated).";

const window = (label: string, usedPercent: number, hours: number) => ({
  label,
  usedPercent,
  resetsAt: NOW + hours * HOUR,
});

it.each([
  ["You've hit your session limit · resets 3:45pm", true],
  ["You've hit your limit · resets 3pm (UTC)", true],
  ["Claude AI usage limit reached|1766610000", true],
  [
    "The model call failed: You have hit your ChatGPT usage limit (plus plan). Try again in ~95 min.",
    true,
  ],
  [ANTIGRAVITY, true],
  [
    "API Error: Server is temporarily limiting requests (not your usage limit) · Rate limited",
    false,
  ],
  ["The model call failed: 429 rate limit reached", false],
  ["The agent reached its limit of tool rounds for one message.", false],
])("tells a used-up plan from other errors: %s", (error, limited) => {
  expect(isUsageLimit(error)).toBe(limited);
});

it("waits for the last of the used-up windows that count for the model", () => {
  const windows = [
    window("5-hour", 100, 2),
    window("Weekly", 100, 30),
    window("Weekly, Opus", 100, 90),
  ];

  const error = "You've hit your limit · resets 3pm";

  expect(resetOf(error, windows, "claude-sonnet-5-6", NOW)).toBe(NOW + 30 * HOUR);
  expect(resetOf(error, windows, "claude-opus-5-6", NOW)).toBe(NOW + 90 * HOUR);
});

it("reads the time that Antigravity says", () => {
  expect(resetOf(ANTIGRAVITY, [], "gemini", NOW)).toBe(NOW + 3 * HOUR + 41 * 60_000 + 2_000);
});

it("knows no time from a reading that is over, so nothing starts at once", () => {
  expect(resetOf("You've hit your limit", [window("5-hour", 100, -1)], "claude", NOW)).toBeNull();
});
