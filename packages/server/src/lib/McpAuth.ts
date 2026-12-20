import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * OAuth for remote MCP servers, as the MCP authorization spec defines it:
 * protected resource metadata, authorization server metadata, dynamic client
 * registration, PKCE and refresh. Only the Project DO calls this, so one
 * component holds and refreshes each connection's tokens.
 */

export class McpAuthError extends Schema.TaggedError<McpAuthError>()("McpAuthError", {
  message: Schema.String,
}) {}

const ResourceMetadata = Schema.Struct({
  authorization_servers: Schema.optional(Schema.Array(Schema.String)),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
});

const ServerMetadata = Schema.Struct({
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.optional(Schema.String),
});

const Registration = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optional(Schema.String),
});

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});

/** What the token endpoint needs to refresh, kept with the tokens. */
export const OAuthClient = Schema.Struct({
  tokenEndpoint: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.NullOr(Schema.String),
  resource: Schema.String,
});

export type OAuthClient = typeof OAuthClient.Type;

export const OAuthTokens = Schema.Struct({
  access: Schema.String,
  refresh: Schema.NullOr(Schema.String),
  /** Epoch ms, or null when the server gave no lifetime. */
  expires: Schema.NullOr(Schema.Number),
});

export type OAuthTokens = typeof OAuthTokens.Type;

/** A sign-in in progress: kept until the callback or for 15 minutes. */
export const PendingSignIn = Schema.Struct({
  connectionId: Schema.String,
  client: OAuthClient,
  verifier: Schema.String,
  redirectUri: Schema.String,
  at: Schema.Number,
});

export type PendingSignIn = typeof PendingSignIn.Type;

const fail = (message: string) => new McpAuthError({ message });

const request = (url: string, init?: RequestInit) =>
  Effect.tryPromise({
    try: () => fetch(url, init),
    catch: () => fail(`could not reach ${new URL(url).host}`),
  });

const json = <S extends Schema.Codec<unknown, unknown>>(schema: S, response: Response) =>
  Effect.tryPromise({ try: () => response.json(), catch: () => fail("bad JSON") }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() => fail(`unexpected answer from ${new URL(response.url).host}`)),
  );

/** GET the first URL that answers 200 with a body that fits the schema. */
const firstOf = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  urls: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    for (const url of urls) {
      const response = yield* request(url, { headers: { accept: "application/json" } }).pipe(
        Effect.option,
      );

      if (Option.isNone(response) || !response.value.ok) continue;

      const value = yield* json(schema, response.value).pipe(Effect.option);

      if (Option.isSome(value)) return Option.some<S["Type"]>(value.value);
    }

    return Option.none<S["Type"]>();
  });

/** Well-known URLs for a path-scoped issuer or resource, path first. */
const wellKnown = (base: string, suffix: string) => {
  const url = new URL(base);
  const path = url.pathname.replace(/\/$/, "");
  const urls = [`${url.origin}/.well-known/${suffix}${path}`];

  if (path !== "") urls.push(`${url.origin}/.well-known/${suffix}`);

  return urls;
};

/** The resource_metadata URL from a 401's WWW-Authenticate header, if any. */
const resourceMetadataUrl = (header: string | null) =>
  header?.match(/resource_metadata="([^"]+)"/)?.[1] ?? null;

/**
 * POST an MCP initialize with an optional bearer token. Returns the HTTP
 * status and the WWW-Authenticate header: enough to tell "works", "needs
 * sign-in" and "token rejected" apart before a real session.
 */
export const probe = (url: string, token: string | null) =>
  Effect.gen(function* () {
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    });

    if (token !== null && token !== "") headers.set("authorization", `Bearer ${token}`);

    const response = yield* request(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "Farstep", version: "0.1.0" },
        },
      }),
    });

    yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());

    return { status: response.status, challenge: response.headers.get("www-authenticate") };
  });

const randomToken = (bytes: number) =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(bytes)));

const challengeOf = (verifier: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).pipe(
    Effect.map((digest) => Base64Url.encode(new Uint8Array(digest))),
  );

/**
 * Discover the server's authorization server, register Farstep as a client
 * and build the authorize URL. The caller stores the pending sign-in under
 * `state` and sends the owner to `url`.
 */
export const begin = (resource: string, redirectUri: string, state: string) =>
  Effect.gen(function* () {
    const first = yield* probe(resource, null);
    const hinted = resourceMetadataUrl(first.challenge);

    const metadata = yield* firstOf(ResourceMetadata, [
      ...(hinted === null ? [] : [hinted]),
      ...wellKnown(resource, "oauth-protected-resource"),
    ]);

    // Servers from before protected resource metadata act as their own authorization server.
    const issuer = Option.match(metadata, {
      onNone: () => new URL(resource).origin,
      onSome: (value) => value.authorization_servers?.[0] ?? new URL(resource).origin,
    });

    const server = yield* firstOf(ServerMetadata, [
      ...wellKnown(issuer, "oauth-authorization-server"),
      ...wellKnown(issuer, "openid-configuration"),
    ]).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(fail(`${new URL(issuer).host} has no OAuth metadata`)),
          onSome: Effect.succeed,
        }),
      ),
    );

    if (server.registration_endpoint === undefined) {
      return yield* fail(
        `${new URL(issuer).host} does not let new clients register. Use a token instead.`,
      );
    }

    const registered = yield* request(server.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "Farstep",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    }).pipe(
      Effect.filterOrFail(
        (response) => response.ok,
        (response) => fail(`client registration failed (${response.status})`),
      ),
      Effect.flatMap((response) => json(Registration, response)),
    );

    const verifier = randomToken(48);
    const url = new URL(server.authorization_endpoint);
    const scopes = Option.getOrUndefined(metadata)?.scopes_supported ?? [];

    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", registered.client_id);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", yield* challengeOf(verifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("resource", resource);

    if (scopes.length > 0) url.searchParams.set("scope", scopes.join(" "));

    const client: OAuthClient = {
      tokenEndpoint: server.token_endpoint,
      clientId: registered.client_id,
      clientSecret: registered.client_secret ?? null,
      resource,
    };

    return { url: url.toString(), client, verifier };
  });

const tokenRequest = (client: OAuthClient, fields: Record<string, string>) =>
  Effect.gen(function* () {
    const body = new URLSearchParams({ ...fields, client_id: client.clientId });

    body.set("resource", client.resource);

    if (client.clientSecret !== null) body.set("client_secret", client.clientSecret);

    const response = yield* request(client.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
    });

    if (!response.ok) return yield* fail(`token endpoint answered ${response.status}`);

    const tokens = yield* json(TokenResponse, response);

    return {
      access: tokens.access_token,
      refresh: tokens.refresh_token ?? null,
      expires: tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000,
    } satisfies OAuthTokens;
  });

export const exchange = (pending: PendingSignIn, code: string) =>
  tokenRequest(pending.client, {
    grant_type: "authorization_code",
    code,
    redirect_uri: pending.redirectUri,
    code_verifier: pending.verifier,
  });

/** A new token set. Keeps the old refresh token when the server does not rotate it. */
export const refresh = (client: OAuthClient, refreshToken: string) =>
  tokenRequest(client, { grant_type: "refresh_token", refresh_token: refreshToken }).pipe(
    Effect.map((tokens) => ({ ...tokens, refresh: tokens.refresh ?? refreshToken })),
  );
