import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * OAuth for remote MCP servers, as the MCP authorization spec defines it:
 * protected resource metadata, authorization server metadata, client metadata
 * documents, dynamic client registration, PKCE and refresh. It also covers the
 * client credentials extension (an app that signs in as itself). Only the Project DO calls this, so one
 * component holds and refreshes each connection's tokens.
 */

export class McpAuthError extends Schema.TaggedError<McpAuthError>()("McpAuthError", {
  message: Schema.String,
  /** The provider refused the sign-in itself: only a new one helps. After other failures, try again. */
  refused: Schema.optionalKey(Schema.Boolean),
}) {}

const ResourceMetadata = Schema.Struct({
  resource: Schema.optional(Schema.String),
  authorization_servers: Schema.optional(Schema.Array(Schema.String)),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
});

const ServerMetadata = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.optional(Schema.String),
  token_endpoint: Schema.String,
  registration_endpoint: Schema.optional(Schema.String),
  scopes_supported: Schema.optional(Schema.Array(Schema.String)),
  code_challenge_methods_supported: Schema.optional(Schema.Array(Schema.String)),
  token_endpoint_auth_methods_supported: Schema.optional(Schema.Array(Schema.String)),
  client_id_metadata_document_supported: Schema.optional(Schema.Boolean),
  authorization_response_iss_parameter_supported: Schema.optional(Schema.Boolean),
});

type ServerMetadata = typeof ServerMetadata.Type;

const Registration = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optional(Schema.String),
  token_endpoint_auth_method: Schema.optional(Schema.String),
});

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});

const TokenRefusal = Schema.fromJsonString(Schema.Struct({ error: Schema.String }));

/** Errors of OAuth that no later try changes, whatever status they come with. */
const REFUSALS = new Set(["invalid_grant", "invalid_client", "unauthorized_client"]);

/** Errors that pass, also when they come with a status that says otherwise. */
const PASSING = new Set(["temporarily_unavailable", "server_error", "internal_error", "slow_down"]);

/** Also for reading the body. A provider that hangs must not hold up the other connections. */
const TOKEN_MS = 10_000;

/** What the token endpoint needs to refresh, kept with the tokens. */
export const OAuthClient = Schema.Struct({
  tokenEndpoint: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.NullOr(Schema.String),
  resource: Schema.String,
  /** Send the client secret in the Authorization header, not in the body. */
  basic: Schema.optionalKey(Schema.Boolean),
  /** The authorization server that this client belongs to. */
  issuer: Schema.optionalKey(Schema.String),
  /** The scopes last asked for, so that a request for more keeps them. */
  scopes: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type OAuthClient = typeof OAuthClient.Type;

export const OAuthTokens = Schema.Struct({
  access: Schema.String,
  refresh: Schema.NullOr(Schema.String),
  /** Epoch ms, or null when the server gave no lifetime. */
  expires: Schema.NullOr(Schema.Number),
});

export type OAuthTokens = typeof OAuthTokens.Type;

/** A client that the owner registered with the server's provider. */
export const OwnClient = Schema.Struct({
  clientId: Schema.String,
  clientSecret: Schema.NullOr(Schema.String),
  /** person: the owner signs in. app: the client signs in as itself (client credentials). */
  signIn: Schema.Literals(["person", "app"]),
  /** The provider that it was first used with. It is never sent to another one. */
  issuer: Schema.NullOr(Schema.String),
});

export type OwnClient = typeof OwnClient.Type;

/** A sign-in in progress: kept until the callback or for 15 minutes. */
export const PendingSignIn = Schema.Struct({
  connectionId: Schema.String,
  client: OAuthClient,
  verifier: Schema.String,
  redirectUri: Schema.String,
  /** The provider says that it always names itself (`iss`) in its redirect. */
  issRequired: Schema.optionalKey(Schema.Boolean),
  /** The address of the connection that this sign-in is for. */
  url: Schema.optionalKey(Schema.String),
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

/** GET the first URL that answers 200 with a body that fits the schema and passes `valid`. */
const firstOf = <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  urls: ReadonlyArray<string>,
  valid: (value: S["Type"]) => boolean = () => true,
) =>
  Effect.gen(function* () {
    for (const url of urls) {
      const response = yield* request(url, { headers: { accept: "application/json" } }).pipe(
        Effect.option,
      );

      if (Option.isNone(response) || !response.value.ok) continue;

      const value = yield* json(schema, response.value).pipe(Effect.option);

      if (Option.isSome(value) && valid(value.value)) return Option.some<S["Type"]>(value.value);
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

/** One parameter of a WWW-Authenticate header, quoted or not. */
const challengeParam = (header: string | null, name: string) => {
  const match = new RegExp(`(?:^|[\\s,])${name}=(?:"([^"]*)"|([^\\s,"]+))`, "i").exec(header ?? "");

  return match?.[1] ?? match?.[2] ?? null;
};

const scopesIn = (text: string | null) => (text ?? "").split(/\s+/).filter((scope) => scope !== "");

/** The scopes that a 403 says are missing, or null when it is about something else. */
export const missingScopes = (challenge: string | null) =>
  challengeParam(challenge, "error") === "insufficient_scope"
    ? scopesIn(challengeParam(challenge, "scope"))
    : null;

/** Equal but for a slash at the end, which providers often write in one place only. */
const sameIssuer = (left: string, right: string) =>
  left.replace(/\/$/, "") === right.replace(/\/$/, "");

/** Whether metadata for `described` may stand for the server at `url`: same origin, path above it. */
const covers = (described: string, url: string) => {
  if (!URL.canParse(described)) return false;

  const left = new URL(described);
  const right = new URL(url);
  const path = left.pathname.replace(/\/$/, "");

  return left.origin === right.origin && `${right.pathname}/`.startsWith(`${path}/`);
};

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

/** The server's provider: its metadata, the resource to name in requests, and the scopes to ask for. */
const discover = (resource: string) =>
  Effect.gen(function* () {
    const first = yield* probe(resource, null);
    const hinted = challengeParam(first.challenge, "resource_metadata");

    const metadata = Option.getOrNull(
      yield* firstOf(
        ResourceMetadata,
        [...(hinted === null ? [] : [hinted]), ...wellKnown(resource, "oauth-protected-resource")],
        // A document about another server must not choose where the owner signs in.
        (value) => value.resource === undefined || covers(value.resource, resource),
      ),
    );

    // Servers from before protected resource metadata act as their own authorization server.
    const issuer = metadata?.authorization_servers?.[0] ?? new URL(resource).origin;

    const server = yield* firstOf(
      ServerMetadata,
      [
        ...wellKnown(issuer, "oauth-authorization-server"),
        ...wellKnown(issuer, "openid-configuration"),
        // OpenID providers with a path put it before the well-known part.
        ...(new URL(issuer).pathname === "/"
          ? []
          : [`${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`]),
      ],
      (value) => sameIssuer(value.issuer, issuer),
    ).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(fail(`${new URL(issuer).host} has no valid OAuth metadata`)),
          onSome: Effect.succeed,
        }),
      ),
    );

    const challenged = scopesIn(challengeParam(first.challenge, "scope"));

    return {
      server,
      resource: metadata?.resource ?? resource,
      scopes: challenged.length > 0 ? challenged : (metadata?.scopes_supported ?? []),
    };
  });

/** Whether to send a secret in the header: only when the provider does not take it in the body. */
const wantsBasic = (server: ServerMetadata) =>
  !(server.token_endpoint_auth_methods_supported ?? ["client_secret_basic"]).includes(
    "client_secret_post",
  );

/** The owner's own client, unless it belongs to another provider than the server now names. */
const ownFor = (own: OwnClient, server: ServerMetadata) =>
  own.issuer !== null && own.issuer !== server.issuer
    ? Effect.fail(
        fail(
          `the server now signs in through ${server.issuer}, but this client ID is for ${own.issuer}. Add the connection again with a client ID for the new one.`,
        ),
      )
    : Effect.succeed({
        id: own.clientId,
        secret: own.clientSecret,
        basic: own.clientSecret !== null && wantsBasic(server),
      });

/** Register with a provider that has no client metadata documents. */
const register = (endpoint: string, redirectUri: string) =>
  request(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Farstep",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: isLocal(redirectUri) ? "native" : "web",
    }),
  }).pipe(
    Effect.flatMap((response) =>
      response.ok
        ? json(Registration, response)
        : Effect.promise(() => response.text().catch(() => "")).pipe(
            Effect.flatMap((text) =>
              Effect.fail(
                fail(`client registration failed (${response.status}): ${text.slice(0, 200)}`),
              ),
            ),
          ),
    ),
    Effect.map((registered) => ({
      id: registered.client_id,
      secret: registered.client_secret ?? null,
      basic: registered.token_endpoint_auth_method === "client_secret_basic",
    })),
  );

const isLocal = (url: string) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(url).hostname);

/** Farstep's client metadata document. Its address, `url`, is the client ID. */
export const clientDocument = (url: string, redirectUri: string) => ({
  client_id: url,
  client_name: "Farstep",
  client_uri: new URL(url).origin,
  redirect_uris: [redirectUri],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
  application_type: "web",
});

export interface BeginOptions {
  readonly redirectUri: string;
  /** Where this deployment serves its client metadata document. */
  readonly documentUrl: string;
  readonly state: string;
  readonly own: OwnClient | null;
  /** Scopes to ask for on top of the server's own list. */
  readonly extraScopes: ReadonlyArray<string>;
}

/**
 * Discover the server's authorization server, choose the client (the owner's own, the
 * client metadata document, or a new registration, in the order of the spec) and build
 * the authorize URL. The caller stores the pending sign-in under `state` and sends the
 * owner to `url`.
 */
export const begin = (target: string, options: BeginOptions) =>
  Effect.gen(function* () {
    const { own, redirectUri, state } = options;
    const found = yield* discover(target);
    const { server } = found;

    if (server.authorization_endpoint === undefined)
      return yield* fail(`${new URL(server.issuer).host} has no sign-in page`);

    // Without PKCE, a stolen code is enough to take the account.
    if (!(server.code_challenge_methods_supported ?? []).includes("S256"))
      return yield* fail(
        `${new URL(server.issuer).host} does not say that it supports PKCE, so the sign-in would not be safe. Use a token instead.`,
      );

    const chosen =
      own !== null
        ? yield* ownFor(own, server)
        : server.client_id_metadata_document_supported === true && !isLocal(options.documentUrl)
          ? { id: options.documentUrl, secret: null, basic: false }
          : server.registration_endpoint !== undefined
            ? yield* register(server.registration_endpoint, redirectUri)
            : yield* fail(
                `${new URL(server.issuer).host} does not let new clients register. Create an OAuth app there with the redirect address ${redirectUri}, then add the connection again with its client ID.`,
              );

    const scopes = [...new Set([...found.scopes, ...options.extraScopes])];

    // A refresh token needs this scope at providers that list it.
    if (scopes.length > 0 && server.scopes_supported?.includes("offline_access"))
      scopes.push(...(scopes.includes("offline_access") ? [] : ["offline_access"]));

    const verifier = randomToken(48);
    const url = new URL(server.authorization_endpoint);

    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", chosen.id);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", yield* challengeOf(verifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("resource", found.resource);

    if (scopes.length > 0) url.searchParams.set("scope", scopes.join(" "));

    const client: OAuthClient = {
      tokenEndpoint: server.token_endpoint,
      clientId: chosen.id,
      clientSecret: chosen.secret,
      resource: found.resource,
      basic: chosen.basic,
      issuer: server.issuer,
      scopes,
    };

    return {
      url: url.toString(),
      client,
      verifier,
      issRequired: server.authorization_response_iss_parameter_supported === true,
    };
  });

/** Sign in as the app itself (client credentials): no owner, no refresh token. */
export const signInAsApp = (target: string, own: OwnClient, extraScopes: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { resource, scopes, server } = yield* discover(target);
    const chosen = yield* ownFor(own, server);

    const client: OAuthClient = {
      tokenEndpoint: server.token_endpoint,
      clientId: chosen.id,
      clientSecret: chosen.secret,
      resource,
      basic: chosen.basic,
      issuer: server.issuer,
      scopes: [...new Set([...scopes, ...extraScopes])],
    };

    return { client, tokens: yield* appTokens(client) };
  });

/** A new token for an app's own client. */
export const appTokens = (client: OAuthClient) =>
  tokenRequest(
    client,
    client.scopes === undefined || client.scopes.length === 0
      ? { grant_type: "client_credentials" }
      : { grant_type: "client_credentials", scope: client.scopes.join(" ") },
  );

/**
 * Whether a redirect came from the provider that the sign-in began with (RFC 9207). `iss`
 * is compared as it is, and its absence counts when the provider promised it.
 */
export const fromIssuer = (pending: PendingSignIn, iss: string | null) =>
  iss === null
    ? pending.issRequired !== true
    : pending.client.issuer === undefined || iss === pending.client.issuer;

/**
 * Whether a token endpoint refused, and is not only out of order. OAuth answers 400 or 401 with
 * an error code. Some providers send the code with 200, and a busy server or a proxy sends the rest.
 */
const isRefusal = (response: Response, body: string) => {
  const code = Option.getOrNull(Schema.decodeUnknownOption(TokenRefusal)(body))?.error;

  if (code !== undefined && REFUSALS.has(code)) return true;

  if (code !== undefined && PASSING.has(code)) return false;

  return response.status === 400 || response.status === 401 || (response.ok && code !== undefined);
};

const formEncode = (text: string) => new URLSearchParams({ v: text }).toString().slice(2);

const tokenRequest = (client: OAuthClient, fields: Record<string, string>) =>
  Effect.gen(function* () {
    const body = new URLSearchParams(fields);

    body.set("resource", client.resource);

    const headers = new Headers({
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    });

    if (client.basic === true && client.clientSecret !== null) {
      const pair = `${formEncode(client.clientId)}:${formEncode(client.clientSecret)}`;

      headers.set("authorization", `Basic ${Base64.encode(new TextEncoder().encode(pair))}`);
    } else {
      body.set("client_id", client.clientId);

      if (client.clientSecret !== null) body.set("client_secret", client.clientSecret);
    }

    const response = yield* request(client.tokenEndpoint, {
      method: "POST",
      headers,
      body: body.toString(),
      signal: AbortSignal.timeout(TOKEN_MS),
    });

    const { host } = new URL(client.tokenEndpoint);

    const answer = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => fail(`could not reach ${host}`),
    });

    if (isRefusal(response, answer))
      return yield* new McpAuthError({
        message: `token endpoint refused (${response.status})`,
        refused: true,
      });

    if (!response.ok) return yield* fail(`token endpoint answered ${response.status}`);

    const tokens = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TokenResponse))(
      answer,
    ).pipe(Effect.mapError(() => fail(`unexpected answer from ${host}`)));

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
