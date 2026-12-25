import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { Controls, decide, patchControls, resolveControls, webPatch } from "./Controls.ts";
import { normalizeFilePath } from "./Project.ts";

describe("project file paths", () => {
  it("refuses paths that leave the project or are empty", () => {
    expect(normalizeFilePath("../secrets")).toBeNull();
    expect(normalizeFilePath("a//b")).toBeNull();
    expect(normalizeFilePath("a\\b")).toBeNull();
    expect(normalizeFilePath("  ")).toBeNull();
  });
});

describe("agent controls", () => {
  it("runs every tool, except where a rule says ask or deny", () => {
    const controls = resolveControls({ rules: { mcp__github: "deny", bash: "ask" } });

    expect(decide(controls, "edit")).toBe("allow");
    expect(decide(controls, "bash")).toBe("ask");
    expect(decide(controls, "mcp__github__create_issue")).toBe("deny");
    expect(decide(resolveControls({ webSearch: false }), "web_search")).toBe("deny");
  });

  it("lets the nearest layer win for the web, however each layer says it", () => {
    const off = patchControls({}, webPatch("deny"));

    for (const on of [patchControls({}, webPatch("allow")), { webSearch: true }]) {
      expect(decide(resolveControls(off, on), "web_search")).toBe("allow");
      expect(decide(resolveControls(on, off), "web_fetch")).toBe("deny");
    }

    expect(decide(resolveControls(off, patchControls({}, webPatch("ask"))), "web_fetch")).toBe(
      "ask",
    );
    expect(patchControls(off, webPatch(null))).toEqual({});
  });

  it("ignores a permission mode that was saved before modes were removed", () => {
    const saved = Schema.decodeUnknownSync(Controls)({ mode: "plan", webSearch: false });

    expect(saved).toEqual({ webSearch: false });
    expect(decide(resolveControls(saved), "edit")).toBe("allow");
  });
});
