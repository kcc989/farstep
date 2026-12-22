import { describe, expect, it } from "vitest";
import { sandboxDocument } from "@farstep/contract/Artifact";
import { withTab } from "@farstep/contract/Project";
import { parseArtifactBlocks, refusal, tabRefusal, withoutArtifactBlocks } from "./Artifacts.ts";

const page = "<!DOCTYPE html>\n<p>Hi</p>\n<script>const a = `x`;</script>";

const tab = (artifactId: string) => ({ artifactId, name: artifactId, icon: "book" as const });

describe("artifacts", () => {
  it("reads artifact blocks and strips them from the reply", () => {
    const text = [
      "Here is the chart.",
      '```farstep-artifact id="sales" title="Sales by month"',
      page,
      "```",
      '```farstep-artifact title="No id"',
      "<p>skipped</p>",
      "```",
    ].join("\n");

    expect(parseArtifactBlocks(text)).toEqual([
      { id: "sales", title: "Sales by month", html: page, format: "html", tools: [] },
    ]);
    expect(withoutArtifactBlocks(text)).toBe("Here is the chart.");
  });

  it("reads the tools a page declares", () => {
    const [block] = parseArtifactBlocks(
      '```farstep-artifact id="a" title="A" tools="linear-2/list_issues, bad sentry/get sentry/get"\n<p>x</p>\n```',
    );

    expect(block?.tools).toEqual([
      { server: "linear-2", tool: "list_issues" },
      { server: "sentry", tool: "get" },
    ]);
  });

  it("reads the tab of a page, with a chart for an icon it does not have", () => {
    const [plain, odd] = parseArtifactBlocks(
      [
        '```farstep-artifact id="a" title="A" tab="  Release " icon="rocket"\n<p>x</p>\n```',
        '```farstep-artifact id="b" title="B" tab="Release" icon="sparkle"\n<p>x</p>\n```',
      ].join("\n"),
    );

    expect(plain?.tab).toEqual({ name: "Release", icon: "rocket" });
    expect(odd?.tab?.icon).toBe("chart");
  });

  it("keeps a tab's place when it changes, and stops at the limit", () => {
    const full = ["a", "b", "c", "d", "e"].map(tab);

    expect(withTab(full, "b", { name: "New", icon: "star" })[1]).toEqual({
      artifactId: "b",
      name: "New",
      icon: "star",
    });
    expect(withTab(full, "b", null)).toHaveLength(4);
    expect(tabRefusal(full, "b")).toBeNull();
    expect(tabRefusal(full, "f")).toContain("Remove one first");
  });

  it("gives the bridge only to a page that loads from no other host", () => {
    const bridged = sandboxDocument("<script>farstep.data.get('a')</script>");

    expect(bridged).toContain('"farstep", { value');
    expect(bridged).toContain("img-src data: blob:;");
    expect(sandboxDocument(page)).not.toContain("farstep");
  });

  it("puts the shared stylesheet in a page that asks for it, with no bridge", () => {
    const styled = sandboxDocument('<link rel="stylesheet" href="farstep.css"><p>Hi</p>', "dark");

    expect(styled).toContain("@layer farstep{");
    expect(styled).toContain("color-scheme:dark");
    expect(styled).not.toContain("farstep.css");
    expect(styled).not.toContain('"farstep", { value');
  });

  it("refuses bad ids and empty pages", () => {
    const block = { id: "ok", title: "x", html: "<p>x</p>", format: "html" as const, tools: [] };

    expect(refusal([], { ...block, id: "Bad Id" })).toContain("not an artifact id");
    expect(refusal([], { ...block, html: " " })).toContain("no HTML");
    expect(refusal([], { ...block, html: " ", format: "markdown" })).toContain("no text");
    expect(refusal([], block)).toBeNull();
  });

  it("reads a document in four backticks, with its own code blocks", () => {
    const body = ["# Plan", "", "```ts", "const a = 1;", "```", "", "Done."].join("\n");

    const text = [
      "Here is the plan.",
      '````farstep-artifact id="plan" title="Plan" format="markdown" tools="a/b"',
      body,
      "````",
    ].join("\n");

    expect(parseArtifactBlocks(text)).toEqual([
      { id: "plan", title: "Plan", html: body, format: "markdown", tools: [] },
    ]);
    expect(withoutArtifactBlocks(text)).toBe("Here is the plan.");
  });

  it("closes a three-backtick block only at three backticks", () => {
    const [block] = parseArtifactBlocks(
      '```farstep-artifact id="a" format="md"\n# A\n````\nstill in\n```\nafter',
    );

    expect(block?.html).toBe("# A\n````\nstill in");
    expect(block?.format).toBe("markdown");
  });

  it("puts the content policy before the page", () => {
    expect(sandboxDocument(page)).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'[^"]*"><style>[^<]*<\/style>\n<p>Hi<\/p>/,
    );
  });
});
