import { describe, expect, it } from "vitest";
import { isAuthFailure, unansweredMessage } from "./Pi.ts";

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
