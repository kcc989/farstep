import { describe, expect, it } from "vitest";
import { sandboxDocument } from "@farstep/contract/Artifact";
import { editPage } from "./Artifacts.ts";

const page = "<!DOCTYPE html>\n<p>Hi</p>\n<script>const a = `x`;</script>";

describe("artifacts", () => {
  it("gives the bridge only to a page that loads from no other host", () => {
    const bridged = sandboxDocument("<script>farstep.data.get('a')</script>");

    expect(bridged).toContain('"farstep", { value');
    expect(bridged).toContain("img-src data: blob:;");
    expect(sandboxDocument(page)).not.toContain('"farstep", { value');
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
