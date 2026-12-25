import { formatSearch, sourcesOf } from "@farstep/contract/Web";
import * as Effect from "effect/Effect";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "vitest";
import { named } from "./Box.ts";
import { fetchPage, htmlToText, type Proxy, withoutMark } from "./Web.ts";

const serving = (html: string, init: ResponseInit = {}): Proxy => ({
  fetch: (request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(html, { ...init, headers: { "content-type": "text/html", ...init.headers } }),
      ),
    ),
});

/** How a page was refused, or null when it was read. */
const refused = (proxy: Proxy) =>
  Effect.runPromise(
    fetchPage(proxy, "https://a.dev/").pipe(
      Effect.match({ onFailure: (error) => error.refused, onSuccess: () => null }),
    ),
  );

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

    expect((await Effect.runPromise(fetchPage(proxy, "https://a.dev/"))).text).toContain("text");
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

    expect(text).toBe("# A & B\n\n## Hi\n\nSee [this](https://a.dev/).");
  });

  it("gives the full address of a page's relative links", () => {
    const text = htmlToText(
      `<p><a href='/docs?a=1&amp;b=2'>Docs</a> <a href="#top">Top</a> <a href="mailto:a@b.dev">Mail</a></p>`,
      "https://a.dev/start/",
    );

    expect(text).toBe("[Docs](https://a.dev/docs?a=1&b=2) Top Mail");
  });

  it("keeps the cells of a table apart, one row a line", () => {
    const text = htmlToText(
      `<table>
        <tr><th>Team</th><th>W</th><th>L</th></tr>
        <tr>
          <td><div><a href="https://a.dev/bos">Boston</a></div>
          <div>Celtics</div></td>
          <td>22</td><td><p>8</p></td>
        </tr>
      </table><p>After</p>`,
    );

    expect(text).toBe("| Team | W | L\n| [Boston](https://a.dev/bos) Celtics | 22 | 8\n\nAfter");
  });

  it("takes OpenAI's mark off the addresses it cites, and nothing else", () => {
    expect(withoutMark("([a](https://a.dev/x?utm_source=openai))")).toBe("([a](https://a.dev/x))");
    expect(withoutMark("https://a.dev/x?utm_source=openai&b=1")).toBe("https://a.dev/x?b=1");
    expect(withoutMark("https://a.dev/x?b=1&utm_source=openai#top")).toBe(
      "https://a.dev/x?b=1#top",
    );
    expect(withoutMark("https://a.dev/x?utm_source=openai-blog")).toBe(
      "https://a.dev/x?utm_source=openai-blog",
    );
  });

  it("says at once that a site refuses it, and does not render the check for robots", async () => {
    let renders = 0;

    const render = () =>
      Effect.sync(() => {
        renders += 1;

        return "# Rendered";
      });

    const read = (init: ResponseInit) =>
      Effect.runPromise(
        fetchPage(serving("<script></script>", init), "https://a.dev/", render).pipe(
          Effect.match({ onFailure: (error) => error.message, onSuccess: (page) => page.text }),
        ),
      );

    expect(await read({ status: 202 })).toContain("does not let automated readers in");
    expect(await read({ status: 403 })).toContain("status 403");
    expect(await read({ headers: { "cf-mitigated": "challenge" } })).toContain("another site");
    expect(renders).toBe(0);

    const words = serving("<title>Just a moment...</title><p>Verify you are human</p>");
    const article = serving(`<p>How a captcha works. ${"word ".repeat(400)}</p>`);

    expect(await refused(words)).toEqual({ url: "https://a.dev/", robots: true });
    expect(await refused(article)).toBeNull();
    expect(await read({})).toBe("# Rendered");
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

    expect(thin.text).toContain("# Rendered");
    expect(full.text).not.toContain("# Rendered");
    expect(rendered).toEqual(["https://app.dev/"]);
  });
});
