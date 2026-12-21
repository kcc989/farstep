import { describe, expect, it } from "vitest";
import { cleanTitle, titleCandidates } from "./ChatTitle.ts";

describe("cleanTitle", () => {
  it("strips quotes, labels and the ending period", () => {
    expect(cleanTitle('"Fix Safari export button."')).toBe("Fix Safari export button");
    expect(cleanTitle("Title: **Plan a Tokyo trip**\n")).toBe("Plan a Tokyo trip");
  });

  it("keeps only the first line and cuts long answers", () => {
    expect(cleanTitle("\nWrite chat titles\nmore text")).toBe("Write chat titles");
    expect(cleanTitle("a".repeat(80))?.length).toBe(60);
  });

  it("gives null for an empty answer", () => {
    expect(cleanTitle("  \n ")).toBeNull();
  });
});

describe("titleCandidates", () => {
  const owned = [
    { id: "c", provider: "claude-subscription" as const },
    { id: "a", provider: "anthropic-key" as const },
    { id: "o", provider: "openrouter-key" as const },
    { id: "x", provider: "codex-subscription" as const },
  ];

  const ids = (chosen: string | null, list = owned) =>
    titleCandidates(chosen, list).map((item) => item.id);

  it("puts the chat's own credential first, then the rest in order", () => {
    expect(ids("o")).toEqual(["o", "x", "a"]);
  });

  it("never uses a Mode B credential", () => {
    expect(ids("c")).toEqual(["x", "o", "a"]);
    expect(ids(null, owned.slice(0, 1))).toEqual([]);
  });
});
