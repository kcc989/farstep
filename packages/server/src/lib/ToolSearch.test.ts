import { describe, expect, it } from "vitest";
import { marked } from "./RareTools.ts";
import { alwaysLoaded, deferredPrompt, deferredTools } from "./ToolSearch.ts";

const server = (name: string, count: number, size: number) => ({
  server: name,
  tools: Array.from({ length: count }, (_, index) => ({
    name: `tool_${index}`,
    description: "x".repeat(size),
  })),
});

describe("tool search", () => {
  it("defers connected servers once their definitions are large, never Farstep's own", () => {
    const small = [server("memory", 8, 9000), server("linear", 5, 400)];
    const large = [...small, server("billing", 60, 1000)];

    const waiting = (groups: typeof small, window: number) =>
      deferredTools(groups, window).map((group) => group.server);

    expect(waiting(small, 200_000)).toEqual([]);
    expect(waiting(large, 200_000)).toEqual(["linear", "billing"]);
    // A small window fills sooner.
    expect(waiting(small, 4000)).toEqual(["linear"]);
  });

  it("defers Farstep's own rare tools, and marks the others for Claude Code", () => {
    const tools = [{ name: "thread_read" }, { name: "automation_create" }];

    expect(deferredTools([{ server: "project", tools }], 200_000)).toEqual([
      { server: "project", tools: [{ name: "automation_create" }] },
    ]);
    expect(marked("project", tools)).toEqual([
      { name: "thread_read", _meta: { "anthropic/alwaysLoad": true } },
      { name: "automation_create" },
    ]);
    // `alwaysLoad` on the whole server would load the rare ones too.
    expect(alwaysLoaded("project")).toBe(false);
    expect(alwaysLoaded("files")).toBe(true);
  });

  it("names the servers and tools to look for", () => {
    const prompt = deferredPrompt([server("billing", 42, 1)]);

    expect(prompt).toMatch(/^- billing: tool_0, .*tool_39, and 2 more$/);
  });
});
