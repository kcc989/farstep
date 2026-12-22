import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { claudeWindows, CodexUsage, codexReading, parseAgyOutput } from "./PlanUsage.ts";

describe("plan usage", () => {
  it("reads Claude's rate-limit headers", () => {
    const windows = claudeWindows(
      new Headers({
        "anthropic-ratelimit-unified-5h-utilization": "0.25",
        "anthropic-ratelimit-unified-5h-reset": "1800000000",
        "anthropic-ratelimit-unified-7d-utilization": "0.9",
      }),
    );

    expect(windows).toEqual([
      { label: "5-hour", usedPercent: 25, resetsAt: 1_800_000_000_000 },
      { label: "Weekly", usedPercent: 90, resetsAt: null },
    ]);
  });

  it("reads ChatGPT's usage and agy's report", async () => {
    const codex = Schema.decodeUnknownSync(CodexUsage)({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 40, limit_window_seconds: 18_000, reset_after_seconds: 60 },
        secondary_window: {
          used_percent: 5,
          limit_window_seconds: 604_800,
          reset_at: 1_800_000_000,
        },
      },
      credits: { has_credits: true, balance: "35533" },
    });

    expect(codexReading(codex, 0)).toEqual({
      plan: "plus",
      windows: [
        { label: "5-hour", usedPercent: 40, resetsAt: 60_000 },
        { label: "Weekly", usedPercent: 5, resetsAt: 1_800_000_000_000 },
      ],
      balance: null,
      credits: 35_533,
    });

    const agy = await Effect.runPromise(
      parseAgyOutput(
        'note\n{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"display_name":"Gemini Models","buckets":[{"bucket_id":"g5","display_name":"Five Hour Limit Remaining","remaining_fraction":0.75,"reset_time":"2027-01-01T00:00:00Z"}]}]}}}',
      ),
    );

    expect(agy.windows).toEqual([
      { label: "Gemini, 5-hour", usedPercent: 25, resetsAt: Date.parse("2027-01-01T00:00:00Z") },
    ]);
  });
});
