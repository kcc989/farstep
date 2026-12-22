import { describe, expect, it } from "vitest";
import { defaultModels } from "./DefaultModels.ts";

describe("the default models", () => {
  it("takes the newest of each kind that the provider offers", () => {
    const offered = [
      "claude-haiku-4-5-20251001",
      "claude-opus-4-8",
      "claude-opus-5",
      "claude-opus-5-5",
      "claude-sonnet-5",
    ];

    expect(defaultModels("claude-subscription", offered)).toEqual([
      "claude-opus-5-5",
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-haiku-4-5",
    ]);
    expect(defaultModels("claude-subscription", [...offered, "claude-opus-5-6"])[0]).toBe(
      "claude-opus-5-6",
    );
  });

  it("leaves out a model that this version cannot run", () => {
    expect(defaultModels("anthropic-key", ["claude-opus-99", "claude-opus-5-6"])).toEqual([
      "claude-opus-5-6",
    ]);
  });

  it("takes one model of each tier, and none that is cut down or in a batch", () => {
    expect(
      defaultModels("openrouter-key", [
        "openai/gpt-6.2-astra",
        "openai/gpt-6.3-astra:batch",
        "openai/gpt-6.3-astra",
        "openai/gpt-6.2-sol-pro",
        "openai/gpt-6.2-sol",
      ]),
    ).toEqual(["openai/gpt-6.3-astra", "openai/gpt-6.2-sol"]);
  });

  it("reads the names of the Antigravity CLI, and has defaults with no list", () => {
    expect(
      defaultModels("antigravity-subscription", ["Gemini 3.8 Flash", "Gemini 9 Argon"]),
    ).toEqual(["Gemini 9 Argon", "Gemini 3.8 Flash"]);
    expect(defaultModels("claude-subscription", [])[0]).toMatch(/^claude-opus-/);
  });
});
