import { describe, expect, it } from "vitest";
import { replaceToken, rowsOf, tokenOf } from "./Slash.ts";

const catalog = [
  {
    server: "linear",
    prompts: [{ name: "triage", title: null, description: "Sort issues", arguments: [] }],
    resources: [{ uri: "linear://issue/1", name: "Issue 1", description: null, mimeType: null }],
    templates: [],
  },
];

describe("composer menus", () => {
  it("finds the token and replaces it", () => {
    expect(tokenOf("/tri")).toEqual({ kind: "slash", query: "tri", start: 0 });
    expect(tokenOf("see @iss")).toEqual({ kind: "at", query: "iss", start: 4 });
    expect(tokenOf("use /rel")).toEqual({ kind: "slash", query: "rel", start: 4 });
    expect(tokenOf("plain text")).toBeNull();
    expect(tokenOf("see src/app/")).toBeNull();
    expect(replaceToken("see @iss", "@linear:linear://issue/1 ")).toBe(
      "see @linear:linear://issue/1 ",
    );
  });

  it("lists MCP prompts as commands and resources under @", () => {
    expect(rowsOf("/tri", catalog, [], false).map((row) => row.label)).toEqual([
      "/mcp__linear__triage",
    ]);
    expect(rowsOf("@iss", catalog, [], false).map((row) => row.label)).toEqual(["Issue 1"]);
  });
});
