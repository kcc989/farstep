import * as Effect from "effect/Effect";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { describe, expect, it } from "vitest";
import { named } from "./Box.ts";
import { fetchPage, type Proxy } from "./Web.ts";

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
});
