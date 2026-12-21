import { formatSearch, isKnownWebHost, linkedHosts, sourcesOf } from "@farstep/contract/Web";
import { describe, expect, it } from "vitest";
import { htmlToText } from "./Web.ts";

describe("web tools", () => {
  it("reads back the sources a search wrote, and Claude Code's format", () => {
    const sources = [{ title: "Effect", url: "https://effect.website/docs" }];

    expect(sourcesOf(formatSearch("effect", sources, "Summary [x](https://other.dev)"))).toEqual(
      sources,
    );
  });

  it("turns HTML into text with links and no scripts", () => {
    const text = htmlToText(
      '<html><head><title>A &amp; B</title><script>x()</script></head><body><h2>Hi</h2><p>See <a href="https://a.dev">this</a>.</p></body></html>',
    );

    expect(text).toBe("# A & B\n\n## Hi\n\nSee [this](https://a.dev).");
  });

  it("knows the hosts a search named, with or without www", () => {
    const known = linkedHosts(
      formatSearch("nba", [{ title: "Standings", url: "https://www.espn.com/nba/standings" }], ""),
    );

    expect(known).toEqual(["espn.com"]);
    expect(isKnownWebHost(known, "www.espn.com")).toBe(true);
    expect(isKnownWebHost(known, "evil.example")).toBe(false);
  });
});
