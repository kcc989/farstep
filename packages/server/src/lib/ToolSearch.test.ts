import { describe, expect, it } from "vitest";
import { deferredPrompt, deferredServers } from "./ToolSearch.ts";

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

    expect(deferredServers(small, 200_000).size).toBe(0);
    expect([...deferredServers(large, 200_000)]).toEqual(["linear", "billing"]);
    // A small window fills sooner.
    expect([...deferredServers(small, 4000)]).toEqual(["linear"]);
  });

  it("names the servers and tools to look for", () => {
    const groups = [server("memory", 1, 1), server("billing", 42, 1)];
    const prompt = deferredPrompt(groups, new Set(["billing"]));

    expect(prompt).toMatch(/^- billing: tool_0, .*tool_39, and 2 more$/);
  });
});
