import { describe, expect, it } from "vitest";
import { shown } from "./Draft.ts";
import {
  hasRouteBlock,
  parseMessageBlocks,
  parseRouteBlocks,
  ROUTE_LIMIT,
  routeProblem,
  withoutRouteBlock,
} from "./Routing.ts";
import { baselineReport } from "./SystemOne.ts";

const fence = (body: string) => `\`\`\`farstep-route\n${body}\n\`\`\``;

const route = (action: string, threadId: string | null, task: string) =>
  JSON.stringify({ action, threadId, title: threadId === null ? "Do a thing" : null, task });

describe("parseRouteBlocks", () => {
  it("reads one route per fence, in order, and drops answers", () => {
    const text = `Two things.\n${fence(route("new", null, "a"))}\n${fence(route("answer", null, ""))}\n${fence(route("followup", "thr_x", "b"))}`;

    expect(parseRouteBlocks(text).map((r) => r.action)).toEqual(["new", "followup"]);
  });

  it("reads several objects in one fence", () => {
    const text = fence(`${route("followup", "thr_x", "a")}\n${route("new", null, "b {not json}")}`);

    expect(parseRouteBlocks(text).map((r) => r.task)).toEqual(["a", "b {not json}"]);
  });

  it("joins follow-ups to one thread and stops at the limit", () => {
    const same = fence(`${route("followup", "thr_x", "a")}${route("followup", "thr_x", "b")}`);

    expect(parseRouteBlocks(same)).toMatchObject([{ threadId: "thr_x", task: "a\n\nb" }]);

    const many = fence(Array.from({ length: 6 }, (_, i) => route("new", null, `${i}`)).join("\n"));

    expect(parseRouteBlocks(many)).toHaveLength(ROUTE_LIMIT);
  });

  it("tells an answer-only reply from one with no block", () => {
    expect(hasRouteBlock(fence(route("answer", null, "")))).toBe(true);
    expect(hasRouteBlock("just text")).toBe(false);
  });
});

describe("parseMessageBlocks", () => {
  it("reads several messages in one fence", () => {
    const text = `\`\`\`farstep-message\n{"to": "thr_a", "text": "x"}\n{"to": "thr_b", "text": "y"}\n\`\`\``;

    expect(parseMessageBlocks(text).map((m) => m.to)).toEqual(["thr_a", "thr_b"]);
  });
});

describe("fences whose JSON holds backticks", () => {
  // The task quotes a route fence: a block that ended at the first three backticks left
  // the JSON's tail in the chat and started no thread.
  const task = "Find where blocks are parsed (```farstep-route``` with action new) and fix it.";
  const text = `Starting a thread.\n\n${fence(route("new", null, task))}`;

  it("reads the route and hides all of it", () => {
    expect(parseRouteBlocks(text).map((r) => r.task)).toEqual([task]);
    expect(withoutRouteBlock(text)).toBe("Starting a thread.");
    expect(shown(text)).toBe("Starting a thread.");
    expect(routeProblem(text)).toBeNull();
  });

  it("reads a route on one line and a longer fence", () => {
    const json = route("new", null, "a ``` b");

    expect(parseRouteBlocks(`\`\`\`farstep-route ${json}\`\`\``).map((r) => r.task)).toEqual([
      "a ``` b",
    ]);
    expect(parseRouteBlocks(`\`\`\`\`farstep-route\n${json}\n\`\`\`\``)).toHaveLength(1);
  });

  it("reads a message and a report whose text holds a fence", () => {
    const message = `\`\`\`farstep-message\n${JSON.stringify({ to: "thr_a", text: "run ```ts x```" })}\n\`\`\``;
    const report = `Done.\n\`\`\`farstep-report\n${JSON.stringify({ outcome: "done", summary: "See ```code```." })}\n\`\`\``;

    expect(parseMessageBlocks(message).map((m) => m.text)).toEqual(["run ```ts x```"]);
    expect(shown(message)).toBe("");
    expect(baselineReport(report).summary).toBe("See ```code```.");
    expect(shown(report)).toBe("Done.");
  });

  it("names a block that is not closed or not valid, and still hides it", () => {
    const open = `Starting.\n\`\`\`farstep-route\n{"action": "new", "task": "a`;

    expect(routeProblem(open)).toBe("a farstep-route block was not closed");
    expect(shown(open)).toBe("Starting.");
    expect(routeProblem(fence('{"action": "go"}'))).toMatch(/not valid/);
    expect(routeProblem(fence("nothing"))).toMatch(/no JSON object/);
    expect(routeProblem("no block at all")).toBeNull();
  });
});
