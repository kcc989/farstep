import { CLOUDFLARE_RETURN_URL, signInState } from "@farstep/contract/CloudflareReturn";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as CloudflareSignIn from "./CloudflareSignIn.ts";

const NONCE = "0123456789abcdef0123456789abcdef";

afterEach(() => vi.unstubAllGlobals());

/** Answers every call to Cloudflare, and keeps the forms it got. */
const answer = (status: number, body: Readonly<Record<string, string | number>>) => {
  const forms: Array<URLSearchParams> = [];

  vi.stubGlobal("fetch", (_url: string, init: { readonly body: URLSearchParams }) => {
    forms.push(init.body);

    return Promise.resolve(Response.json(body, { status }));
  });

  return forms;
};

describe("the way back to a Farstep", () => {
  it("names the Farstep that started the sign-in", () => {
    const state = signInState(NONCE, "https://api.example.com");

    expect(CloudflareSignIn.nonceOf(state)).toBe(NONCE);
    expect(CloudflareSignIn.originOf(state)).toBe("https://api.example.com");
  });

  it("refuses all that is not a plain origin", () => {
    for (const target of [
      "http://example.com",
      "https://example.com/path",
      "https://farstep.dev@evil.example",
      "javascript:alert(1)",
      "",
    ])
      expect(CloudflareSignIn.originOf(signInState(NONCE, target))).toBeNull();

    expect(CloudflareSignIn.originOf(NONCE)).toBeNull();
  });
});

describe("tokens", () => {
  it("asks with PKCE and the page of the docs site", async () => {
    const url = new URL(
      await Effect.runPromise(
        CloudflareSignIn.authorizeUrl({
          clientId: "client",
          nonce: NONCE,
          // The example of RFC 7636, appendix B.
          verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
          origin: "https://api.example.com",
        }),
      ),
    );

    expect(url.searchParams.get("redirect_uri")).toBe(CLOUDFLARE_RETURN_URL);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it("keeps only what the person allowed", async () => {
    const forms = answer(200, {
      access_token: "a",
      refresh_token: "r",
      expires_in: 3600,
      scope: "account-settings.read account-analytics.read offline_access",
    });

    const tokens = await Effect.runPromise(CloudflareSignIn.exchange("client", "code", "v", 1000));

    expect(forms[0]?.get("code_verifier")).toBe("v");
    expect(tokens.expiresAt).toBe(3_601_000);
    expect(CloudflareSignIn.allows(tokens.scopes)).toEqual({ deploys: false, usage: true });
  });

  it("keeps the scopes when a refresh names none, and says when the connection has ended", async () => {
    answer(200, { access_token: "b" });

    const fresh = await Effect.runPromise(
      CloudflareSignIn.refresh("client", "r", ["workers-scripts.write"], 0),
    );

    expect(fresh.scopes).toEqual(["workers-scripts.write"]);

    answer(400, { error: "invalid_grant" });

    const error = await Effect.runPromise(
      Effect.flip(CloudflareSignIn.refresh("client", "r", [], 0)),
    );

    expect(error.message).toBe(CloudflareSignIn.ended.message);
  });
});
