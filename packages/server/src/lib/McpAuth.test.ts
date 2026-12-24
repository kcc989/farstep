import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as McpAuth from "./McpAuth.ts";
import { headerParams } from "./McpClient.ts";

const SERVER = "https://mcp.example.com/mcp";
const ISSUER = "https://auth.example.com";

/** A server and its provider. `metadata` changes what the provider says about itself. */
const provider = (
  metadata: Partial<Record<string, string | boolean | Array<string> | undefined>>,
) => {
  const sent: Array<{ readonly url: string; readonly body: string }> = [];

  vi.stubGlobal("fetch", async (address: string | URL, init?: RequestInit) => {
    const input = String(address);

    sent.push({ url: input, body: String(init?.body ?? "") });

    if (input === SERVER)
      return new Response(null, {
        status: 401,
        headers: { "www-authenticate": 'Bearer scope="files:read"' },
      });

    if (input === "https://mcp.example.com/.well-known/oauth-protected-resource/mcp")
      return Response.json({ resource: SERVER, authorization_servers: [ISSUER] });

    if (input === `${ISSUER}/.well-known/oauth-authorization-server`)
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        ...metadata,
      });

    if (input === `${ISSUER}/register`) return Response.json({ client_id: "registered" });

    if (input === `${ISSUER}/token`) return Response.json({ access_token: "t", expires_in: 60 });

    return new Response(null, { status: 404 });
  });

  return sent;
};

const begin = (own: McpAuth.OwnClient | null = null) =>
  Effect.runPromise(
    McpAuth.begin(SERVER, {
      redirectUri: "https://api.example.dev/mcp/callback",
      documentUrl: "https://api.example.dev/mcp/client.json",
      state: "s",
      own,
      extraScopes: [],
    }),
  );

const clientOf = async (own: McpAuth.OwnClient | null = null) =>
  new URL((await begin(own)).url).searchParams.get("client_id");

const mine: McpAuth.OwnClient = {
  clientId: "mine",
  clientSecret: "secret",
  signIn: "person",
  issuer: null,
};

afterEach(() => vi.unstubAllGlobals());

describe("the client of a sign-in", () => {
  it("is the owner's own, else the metadata document, else a registration", async () => {
    const both = {
      client_id_metadata_document_supported: true,
      registration_endpoint: `${ISSUER}/register`,
    };

    provider(both);
    expect(await clientOf(mine)).toBe("mine");
    expect(await clientOf()).toBe("https://api.example.dev/mcp/client.json");

    const sent = provider({ registration_endpoint: `${ISSUER}/register` });

    expect(await clientOf()).toBe("registered");
    expect(sent.at(-1)?.body).toContain('"application_type":"web"');
  });

  it("is never sent to another provider than its own", async () => {
    provider({});
    await expect(begin({ ...mine, issuer: "https://other.example.com" })).rejects.toThrow(
      "this client ID is for https://other.example.com",
    );
  });
});

describe("a sign-in", () => {
  it("asks for the scopes of the challenge", async () => {
    provider({ client_id_metadata_document_supported: true });
    expect(new URL((await begin()).url).searchParams.get("scope")).toBe("files:read");
  });

  it("stops without PKCE, or when the metadata is for another issuer", async () => {
    provider({ code_challenge_methods_supported: undefined });
    await expect(begin()).rejects.toThrow("PKCE");

    provider({ issuer: "https://evil.example.com" });
    await expect(begin()).rejects.toThrow("issuer mismatch");
  });

  it("accepts a redirect from the provider that it began with only", async () => {
    provider({
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });

    const begun = await begin();
    const pending = { ...begun, connectionId: "c", redirectUri: "r", at: 0 };

    expect(McpAuth.fromIssuer(pending, ISSUER)).toBe(true);
    expect(McpAuth.fromIssuer(pending, `${ISSUER}/`)).toBe(false);
    expect(McpAuth.fromIssuer(pending, null)).toBe(false);
    expect(McpAuth.fromIssuer({ ...pending, issRequired: false }, null)).toBe(true);
  });

  it("of an app sends its own credentials and nobody signs in", async () => {
    const sent = provider({ token_endpoint_auth_methods_supported: ["client_secret_post"] });

    const { tokens } = await Effect.runPromise(
      McpAuth.signInAsApp(SERVER, { ...mine, signIn: "app" }, []),
    );

    expect(tokens.access).toBe("t");
    expect(Object.fromEntries(new URLSearchParams(sent.at(-1)?.body))).toEqual({
      grant_type: "client_credentials",
      scope: "files:read",
      resource: SERVER,
      client_id: "mine",
      client_secret: "secret",
    });
  });
});

describe("x-mcp-header marks", () => {
  const mark = { type: "string", "x-mcp-header": "Region" };

  it("count at any depth of properties", () => {
    const nested = { type: "object", properties: { region: mark } };

    expect(headerParams({ type: "object", properties: { place: nested } })).toEqual([
      { path: ["place", "region"], header: "Region" },
    ]);
  });

  it("make a tool invalid in a list, on a number, or twice", () => {
    const list = { type: "array", items: { type: "object", properties: { region: mark } } };

    expect(headerParams({ properties: { list } })).toBeNull();
    expect(headerParams({ properties: { n: { ...mark, type: "number" } } })).toBeNull();
    expect(headerParams({ properties: { a: mark, b: mark } })).toBeNull();
  });
});
