import { describe, expect, it } from "vitest";
import { sandboxDocument } from "@farstep/contract/Artifact";
import { withTab } from "@farstep/contract/Project";
import {
  editPage,
  parseArtifactBlocks,
  refusal,
  tabRefusal,
  withoutArtifactBlocks,
} from "./Artifacts.ts";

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
      { id: "sales", title: "Sales by month", html: page, tools: [] },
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
    expect(sandboxDocument(page)).not.toContain('"farstep", { value');
  });

  it("puts the shared stylesheet in a page that asks for it, with no bridge", () => {
    const styled = sandboxDocument('<link rel="stylesheet" href="farstep.css"><p>Hi</p>', "dark");

    expect(styled).toContain("@layer farstep{");
    expect(styled).toContain("color-scheme:dark");
    expect(styled).not.toContain("farstep.css");
    expect(styled).not.toContain('"farstep", { value');
  });

  it("never shows a page that has no end, and saves one that lost only its fence", () => {
    const open = 'Here it is.\n```farstep-artifact id="a" title="A"\n<html><p>x</p>';

    expect(withoutArtifactBlocks(open)).toBe("Here it is.");
    expect(parseArtifactBlocks(open)).toEqual([
      { id: "a", title: "A", html: "", tools: [], cut: true },
    ]);
    expect(refusal([], { id: "a", title: "A", html: "", tools: [], cut: true })).toContain("ended");

    const whole = `${open}</html>\`\`\`\nDone.`;

    expect(withoutArtifactBlocks(whole)).toBe("Here it is.\n\nDone.");
    expect(parseArtifactBlocks(whole)[0]?.html).toBe("<html><p>x</p></html>");
  });

  it("edits a page only when each text is there once", () => {
    const html = "<b>1</b><b>2</b>";

    expect(editPage(html, [{ find: "1", replace: "$&" }])).toEqual({ html: "<b>$&</b><b>2</b>" });
    expect(editPage(html, [{ find: "<b>", replace: "<i>" }])).toMatchObject({
      error: expect.stringContaining("2 times"),
    });
    expect(editPage(html, [{ find: "<b>", replace: "<i>", all: true }])).toEqual({
      html: "<i>1</b><i>2</b>",
    });
    expect(editPage(html, [{ find: "3", replace: "4" }])).toHaveProperty("error");
  });

  it("refuses bad ids and empty pages", () => {
    expect(refusal([], { id: "Bad Id", title: "x", html: "<p>x</p>", tools: [] })).toContain(
      "not an artifact id",
    );
    expect(refusal([], { id: "ok", title: "x", html: " ", tools: [] })).toContain("no HTML");
    expect(refusal([], { id: "ok", title: "x", html: "<p>x</p>", tools: [] })).toBeNull();
  });

  it("puts the content policy before the page", () => {
    expect(sandboxDocument(page)).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'[^"]*"><style>[^<]*<\/style><script>[^<]*<\/script>\n<p>Hi<\/p>/,
    );
  });
});
