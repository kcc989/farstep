import { describe, expect, it } from "vitest";
import { hasRouteBlock, parseMessageBlocks, parseRouteBlocks, ROUTE_LIMIT } from "./Routing.ts";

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
