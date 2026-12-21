import { describe, expect, it } from "vitest";
import { cleanTitle, pickTitleCredential } from "./ChatTitle.ts";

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

describe("pickTitleCredential", () => {
  const owned = [
    { id: "c", provider: "claude-subscription" as const },
    { id: "o", provider: "openrouter-key" as const },
    { id: "x", provider: "codex-subscription" as const },
  ];

  it("uses the chat's own credential when it can write titles", () => {
    expect(pickTitleCredential("o", owned)?.id).toBe("o");
  });

  it("never uses a Mode B credential, and prefers Codex", () => {
    expect(pickTitleCredential("c", owned)?.id).toBe("x");
    expect(pickTitleCredential(null, owned.slice(0, 1))).toBeNull();
  });
});
