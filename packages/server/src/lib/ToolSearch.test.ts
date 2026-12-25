import { describe, expect, it } from "vitest";
import { toolsFor } from "./ProjectMcp.ts";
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
      deferredTools(groups, window, "chat").map((group) => group.server);

    expect(waiting(small, 200_000)).toEqual([]);
    expect(waiting(large, 200_000)).toEqual(["linear", "billing"]);
    // A small window fills sooner.
    expect(waiting(small, 4000)).toEqual(["linear"]);
  });

  it("defers Farstep's own rare tools, and marks the others for Claude Code", () => {
    const tools = [{ name: "thread_read" }, { name: "automation_create" }];

    expect(deferredTools([{ server: "project", tools }], 200_000, "worker")).toEqual([
      { server: "project", tools: [{ name: "automation_create" }] },
    ]);
    expect(marked("project", tools, "worker")).toEqual([
      { name: "thread_read", _meta: { "anthropic/alwaysLoad": true } },
      { name: "automation_create" },
    ]);
    // `alwaysLoad` on the whole server would load the rare ones too.
    expect(alwaysLoaded("project", "worker")).toBe(false);
    expect(alwaysLoaded("files", "worker")).toBe(true);
  });

  it("keeps the tools that a kind of thread works with, and defers them for the others", () => {
    const tools = [{ name: "ci_status" }, { name: "issue_create" }];

    const loaded = (kind: "orchestrator" | "reviewer" | "worker") =>
      marked("project", tools, kind).flatMap((tool) => ("_meta" in tool ? [tool.name] : []));

    expect(loaded("worker")).toEqual([]);
    expect(loaded("reviewer")).toEqual(["ci_status", "issue_create"]);
    expect(alwaysLoaded("cards", "worker")).toBe(false);
    expect(alwaysLoaded("cards", "orchestrator")).toBe(true);
  });

  it("starts the project chat with five of the project's tools", () => {
    const tools = toolsFor({ threadId: "thr_chat", kind: "orchestrator" });

    const first = marked("project", tools, "orchestrator").flatMap((tool) =>
      "_meta" in tool ? [tool.name] : [],
    );

    expect(first.toSorted()).toEqual([
      "message_thread",
      "remember",
      "search_history",
      "start_thread",
      "stop_thread",
    ]);
  });

  it("names the servers and tools to look for", () => {
    const prompt = deferredPrompt([server("billing", 42, 1)]);

    expect(prompt).toMatch(/^- billing: tool_0, .*tool_39, and 2 more$/);
  });
});
