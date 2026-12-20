import { describe, expect, it } from "vitest";
import { sandboxDocument } from "@farstep/contract/Artifact";
import { parseArtifactBlocks, refusal, withoutArtifactBlocks } from "./Artifacts.ts";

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
      { id: "sales", title: "Sales by month", html: page },
    ]);
    expect(withoutArtifactBlocks(text)).toBe("Here is the chart.");
  });

  it("refuses bad ids and empty pages", () => {
    expect(refusal([], { id: "Bad Id", title: "x", html: "<p>x</p>" })).toContain(
      "not an artifact id",
    );
    expect(refusal([], { id: "ok", title: "x", html: " " })).toContain("no HTML");
    expect(refusal([], { id: "ok", title: "x", html: "<p>x</p>" })).toBeNull();
  });

  it("puts the content policy before the page", () => {
    expect(sandboxDocument(page)).toMatch(
      /^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'[^"]*"><style>[^<]*<\/style>\n<p>Hi<\/p>/,
    );
  });
});
