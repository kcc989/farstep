import { describe, expect, it } from "vitest";
import { afterStop, isAuthFailure, unansweredMessage } from "./Pi.ts";

describe("a run that ends without an answer", () => {
  it("shows the provider's error text, not only that it failed", () => {
    expect(unansweredMessage("model_error", "429 rate limit reached")).toBe(
      "The model call failed: 429 rate limit reached",
    );
    expect(unansweredMessage("no_model", "gpt-0")).toContain("gpt-0");
    expect(unansweredMessage("model_error", { code: 500 })).toContain('{"code":500}');
  });

  it("reads a refused credential from the error text only", () => {
    expect(isAuthFailure(unansweredMessage("model_error", "401 Unauthorized"))).toBe(true);
    expect(isAuthFailure(unansweredMessage("model_error", "429 rate limit reached"))).toBe(false);
    expect(isAuthFailure(unansweredMessage("turn_limit", undefined))).toBe(false);
  });
});

it("tells the model of a stopped answer, with its end and the new message last", () => {
  const long = `${"a".repeat(9000)}The end.`;
  const told = afterStop("Say ready.", long);

  expect(told).toContain("The person stopped your work");
  expect(told).toContain("The end.\n</stopped>");
  expect(told.length).toBeLessThan(6500);
  expect(told.endsWith("\n\nSay ready.")).toBe(true);
  // Stopped before a word was written.
  expect(afterStop("Say ready.", " ")).not.toContain("had written");
});
