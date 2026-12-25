import { describe, expect, it } from "vitest";
import { marked } from "./RareTools.ts";
import { alwaysLoaded } from "./ToolSearch.ts";

describe("tool search", () => {
  it("keeps the tools that a kind of thread works with, and defers them for the others", () => {
    const tools = [{ name: "ci_status" }, { name: "issue_create" }];

    const loaded = (kind: "orchestrator" | "reviewer" | "worker") =>
      marked("project", tools, kind).flatMap((tool) => ("_meta" in tool ? [tool.name] : []));

    expect(loaded("worker")).toEqual([]);
    expect(loaded("reviewer")).toEqual(["ci_status", "issue_create"]);
    expect(alwaysLoaded("cards", "worker")).toBe(false);
    expect(alwaysLoaded("cards", "orchestrator")).toBe(true);
  });
});
