import { describe, expect, it } from "vitest";
import { effortsOf } from "./ModelEfforts.ts";

describe("effortsOf", () => {
  // A Claude model the bundled catalog lacks gets the three common levels, and chats on it fail.
  it.each(["claude-opus-5-6", "claude-sonnet-5-6"])("knows %s", (model) => {
    expect(effortsOf("anthropic-key", model)).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  it("leaves out off for Claude Code, which has none", () => {
    expect(effortsOf("claude-subscription", "claude-haiku-4-5")).toEqual(["low", "medium", "high"]);
  });
});
