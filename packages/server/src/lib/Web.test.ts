import { formatSearch, isKnownWebHost, linkedHosts, sourcesOf } from "@farstep/contract/Web";
import * as Effect from "effect/Effect";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "vitest";
import { named } from "./Box.ts";
import { fetchPage, htmlToText, type Proxy } from "./Web.ts";

const serving = (html: string): Proxy => ({
  fetch: (request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(html, { headers: { "content-type": "text/html" } }),
      ),
    ),
});

describe("web tools", () => {
  it("names the host of each page, also after a redirect", async () => {
    const hosts: Array<string | undefined> = [];

    const proxy: Proxy = {
      fetch: (request) => {
        hosts.push(named(request).headers["host"]);

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            hosts.length === 1
              ? new Response(null, { status: 302, headers: { location: "https://www.a.dev/b" } })
              : new Response("text", { headers: { "content-type": "text/plain" } }),
          ),
        );
      },
    };

    expect(await Effect.runPromise(fetchPage(proxy, "https://a.dev/"))).toContain("text");
    expect(hosts).toEqual(["a.dev", "www.a.dev"]);
  });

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

  it("renders a near-empty JavaScript shell, and leaves a full page alone", async () => {
    const shell = '<html><body><div id="root"></div><script src="/app.js"></script></body></html>';
    const rendered: Array<string> = [];

    const render = (url: string) =>
      Effect.sync(() => {
        rendered.push(url);

        return "# Rendered";
      });

    const thin = await Effect.runPromise(fetchPage(serving(shell), "https://app.dev/", render));

    const full = await Effect.runPromise(
      fetchPage(serving(`<p>${"word ".repeat(200)}</p>`), "https://docs.dev/", render),
    );

    expect(thin).toContain("# Rendered");
    expect(full).not.toContain("# Rendered");
    expect(rendered).toEqual(["https://app.dev/"]);
  });
});
