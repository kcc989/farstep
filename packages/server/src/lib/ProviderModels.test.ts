import { describe, expect, it } from "vitest";
import { parseAgyModels } from "./ProviderModels.ts";

const ids = (output: string) => parseAgyModels(output).map((model) => model.id);

describe("parseAgyModels", () => {
  it("reads the JSON envelope agy uses", () => {
    const output = `Checking for updates…\n{"status":"ok","command":{"name":"models","data":{"models":[{"slug":"Gemini 3.1 Pro (High)","displayName":"Gemini 3.1 Pro"},"Claude Sonnet 4.6 (Thinking)"]}}}`;

    expect(ids(output)).toEqual(["Gemini 3.1 Pro (High)", "Claude Sonnet 4.6 (Thinking)"]);
  });

  it("reads a plain list and skips headers", () => {
    const output =
      "Available models:\n  - Gemini 3.5 Flash\n  * Gemini 3.1 Pro (Low)  (default)\n\n";

    expect(ids(output)).toEqual(["Gemini 3.5 Flash", "Gemini 3.1 Pro (Low)"]);
  });
});
