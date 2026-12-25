import { describe, expect, it } from "vitest";
import { titleCandidates } from "./ChatTitle.ts";

describe("titleCandidates", () => {
  const owned = [
    { id: "c", provider: "claude-subscription" as const },
    { id: "a", provider: "anthropic-key" as const },
    { id: "o", provider: "openrouter-key" as const },
    { id: "x", provider: "codex-subscription" as const },
  ];

  const ids = (chosen: string | null, list = owned) =>
    titleCandidates(chosen, list).map((item) => item.id);

  it("never uses a Mode B credential", () => {
    expect(ids("c")).toEqual(["x", "o", "a"]);
    expect(ids(null, owned.slice(0, 1))).toEqual([]);
  });
});
