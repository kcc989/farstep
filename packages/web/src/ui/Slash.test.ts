import { describe, expect, it } from "vitest";
import { newChatRows, NO_MENTIONS, replaceToken, rowsOf, SlashItem, tokenOf } from "./Slash.ts";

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

it("offers /goal only where something can work toward one", () => {
  const [row] = rowsOf("/goa", [], [], true, NO_MENTIONS, "/goal ");

  expect(row?.item).toEqual(SlashItem.cases.Insert.make({ text: "/goal " }));
  expect(rowsOf("/goa", [], [], true)).toEqual([]);
});

it("does not offer /compact in a project chat", () => {
  expect(rowsOf("/comp", [], [], false)).toHaveLength(1);
  expect(rowsOf("/comp", [], [], false, NO_MENTIONS, null, false)).toEqual([]);
});

it("lists a person's skills and commands before the chat exists", () => {
  const own = (["skill", "command", "agent"] as const).map((kind) => ({
    kind,
    name: `my-${kind}`,
    description: "",
    argumentHint: null,
  }));

  const labels = (draft: string) => newChatRows(draft, own).map((row) => row.label);

  expect(labels("/")).toEqual(["/my-skill", "/my-command"]);
  // Inside a message only a skill has a meaning.
  expect(labels("please /my")).toEqual(["/my-skill"]);
  expect(labels("@my")).toEqual([]);
});
