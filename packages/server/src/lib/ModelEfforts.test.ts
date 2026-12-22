import { describe, expect, it } from "vitest";
import { effortsOf } from "./ModelEfforts.ts";

describe("effortsOf", () => {
  it("gives the levels the model has", () => {
    expect(effortsOf("anthropic-key", "claude-opus-5-5")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);

    expect(effortsOf("anthropic-key", "claude-haiku-4-5")).toEqual([
      "off",
      "low",
      "medium",
      "high",
    ]);
  });

  // A Claude model the bundled catalog lacks gets the three common levels, and chats on it fail.
  it.each(["claude-opus-5-6", "claude-sonnet-5-6"])("knows %s", (model) => {
    expect(effortsOf("anthropic-key", model)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("leaves out off for Claude Code, which has none", () => {
    expect(effortsOf("claude-subscription", "claude-haiku-4-5")).toEqual(["low", "medium", "high"]);
  });

  it("offers nothing where effort has no effect, and the common levels for an unknown model", () => {
    expect(effortsOf("antigravity-subscription", "gemini-3-pro")).toEqual([]);
    expect(effortsOf("openrouter-key", "someone/new-model")).toEqual(["low", "medium", "high"]);
  });
});
