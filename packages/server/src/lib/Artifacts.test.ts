import { describe, expect, it } from "vitest";
import { sandboxDocument } from "@farstep/contract/Artifact";
import { editPage, parseArtifactBlocks, refusal, withoutArtifactBlocks } from "./Artifacts.ts";

const page = "<!DOCTYPE html>\n<p>Hi</p>\n<script>const a = `x`;</script>";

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

  it("gives the bridge only to a page that loads from no other host", () => {
    const bridged = sandboxDocument("<script>farstep.data.get('a')</script>");

    expect(bridged).toContain('"farstep", { value');
    expect(bridged).toContain("img-src data: blob:;");
    expect(sandboxDocument(page)).not.toContain('"farstep", { value');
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

  it("puts the content policy before the page", () => {
    expect(sandboxDocument(page)).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'[^"]*"><style>[^<]*<\/style><script>[^<]*<\/script>\n<p>Hi<\/p>/,
    );
  });
});
