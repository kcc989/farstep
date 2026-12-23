import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * The Linear side of the Linear integration: the OAuth app sign-in (actor=app),
 * token refresh, GraphQL calls, webhook signatures, agent session events, and
 * which Linear calls change something. Plain fetch and WebCrypto.
 */

export class LinearError extends Schema.TaggedError<LinearError>()("LinearError", {
  message: Schema.String,
}) {}

export const API_HOST = "api.linear.app";
const API = `https://${API_HOST}`;

/** Linear's official MCP server. It takes an OAuth access token as a Bearer token. */
export const MCP_URL = "https://mcp.linear.app/mcp";

/** Paths under the Api that Linear reaches. Access lets /linear/* through. */
export const PATHS = {
  /** GET: the OAuth redirect after the owner approves the app. */
  callback: "/linear/callback",
  /** POST: webhook deliveries (agent sessions, app revoked). */
  webhook: "/linear/webhook",
} as const;

/**
 * read and write for the agents' work; app:assignable and app:mentionable let
 * people delegate issues to the app and mention it, which start threads.
 */
export const SCOPES = ["read", "write", "app:assignable", "app:mentionable"] as const;

/** What gh-style CLIs and curl in a container send; Egress puts the real token in its place. */
export const PLACEHOLDER = "farstep-egress";

export const authorizeUrl = (clientId: string, redirectUri: string, state: string) => {
  const url = new URL("https://linear.app/oauth/authorize");

  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES.join(","));
  url.searchParams.set("state", state);
  url.searchParams.set("actor", "app");
  url.searchParams.set("prompt", "consent");

  return url.toString();
};

const linearFetch = (path: string, init: RequestInit) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${API}${path}`, init);

      return { status: response.status, text: await response.text() };
    },
    catch: (cause) => new LinearError({ message: `Linear: ${String(cause)}` }),
  }).pipe(
    Effect.flatMap(({ status, text }) =>
      status >= 200 && status < 300
        ? Effect.succeed(text)
        : Effect.fail(new LinearError({ message: `Linear ${status}: ${text.slice(0, 300)}` })),
    ),
  );

const decodeJson = <S extends Schema.Top>(schema: S) =>
  Effect.flatMap((text: string) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text).pipe(
      Effect.mapError(() => new LinearError({ message: "Linear sent an answer we cannot read." })),
    ),
  );

/* ---------- tokens ---------- */

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
  expires_in: Schema.optional(Schema.NullOr(Schema.Number)),
  scope: Schema.optional(Schema.String),
});

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  /** Null: Linear did not say (older apps had long-lived tokens). */
  readonly expiresAt: number | null;
  readonly scopes: ReadonlyArray<string>;
}

const tokenSet = (body: typeof TokenResponse.Type): TokenSet => ({
  accessToken: body.access_token,
  refreshToken: body.refresh_token ?? null,
  expiresAt:
    body.expires_in === undefined || body.expires_in === null
      ? null
      : Date.now() + body.expires_in * 1000,
  scopes: (body.scope ?? "").split(/[ ,]+/).filter((part) => part !== ""),
});

const tokenRequest = (form: Record<string, string>) =>
  linearFetch("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  }).pipe(decodeJson(TokenResponse), Effect.map(tokenSet));

export interface AppKeys {
  readonly clientId: string;
  readonly clientSecret: string;
}

/** Trade the authorization code for tokens. */
export const exchange = (app: AppKeys, code: string, redirectUri: string) =>
  tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: app.clientId,
    client_secret: app.clientSecret,
  });

/** A new access and refresh token pair. Linear allows a 30 minute grace for retries. */
export const refresh = (app: AppKeys, refreshToken: string) =>
  tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: app.clientId,
    client_secret: app.clientSecret,
  });

/** Does the token need a refresh? Five minutes early, so a long call does not fail mid-way. */
export const stale = (expiresAt: number | null, now = Date.now()) =>
  expiresAt !== null && expiresAt - now < 5 * 60 * 1000;

export const revoke = (token: string) =>
  linearFetch("/oauth/revoke", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  }).pipe(Effect.asVoid);

/* ---------- GraphQL ---------- */

const GraphqlReply = Schema.Struct({
  data: Schema.optional(Schema.NullOr(Schema.Unknown)),
  errors: Schema.optional(Schema.Array(Schema.Struct({ message: Schema.String }))),
});

export const graphql = <S extends Schema.Top>(
  token: string,
  query: string,
  variables: Schema.JsonObject,
  schema: S,
) =>
  linearFetch("/graphql", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  }).pipe(
    decodeJson(GraphqlReply),
    Effect.flatMap((reply) =>
      reply.errors !== undefined && reply.errors.length > 0
        ? Effect.fail(
            new LinearError({ message: reply.errors.map((error) => error.message).join("; ") }),
          )
        : Schema.decodeUnknownEffect(schema)(reply.data).pipe(
            Effect.mapError(() => new LinearError({ message: "Linear sent data we cannot read." })),
          ),
    ),
  );

const WhoAmI = Schema.Struct({
  viewer: Schema.Struct({ id: Schema.String, name: Schema.String }),
  organization: Schema.Struct({ id: Schema.String, name: Schema.String, urlKey: Schema.String }),
});

/** The app's own user and the workspace the token belongs to. */
export const whoAmI = (token: string) =>
  graphql(token, "query { viewer { id name } organization { id name urlKey } }", {}, WhoAmI);

/** One agent activity on a session: a thought, a response, an error, or a question. */
export type ActivityType = "thought" | "response" | "error" | "elicitation";

const ActivityResult = Schema.Struct({
  agentActivityCreate: Schema.Struct({ success: Schema.Boolean }),
});

export const activity = (token: string, sessionId: string, type: ActivityType, body: string) =>
  graphql(
    token,
    "mutation Activity($input: AgentActivityCreateInput!) { agentActivityCreate(input: $input) { success } }",
    { input: { agentSessionId: sessionId, content: { type, body: body.slice(0, 60_000) } } },
    ActivityResult,
  ).pipe(Effect.asVoid);

const SessionResult = Schema.Struct({
  agentSessionUpdate: Schema.Struct({ success: Schema.Boolean }),
});

/** Link the session to its Farstep thread, so Linear shows where the work happens. */
export const linkSession = (token: string, sessionId: string, url: string) =>
  graphql(
    token,
    "mutation Link($id: String!, $input: AgentSessionUpdateInput!) { agentSessionUpdate(id: $id, input: $input) { success } }",
    { id: sessionId, input: { externalUrls: [{ label: "Farstep thread", url }] } },
    SessionResult,
  ).pipe(Effect.asVoid);

/* ---------- webhooks ---------- */

/** Linear signs the raw body: hex HMAC-SHA256 in the Linear-Signature header. */
export const signatureValid = (secret: string, body: string, header: string | null) =>
  Effect.gen(function* () {
    if (secret === "" || header === null) return false;

    const given = Result.getOrNull(Hex.decode(header.trim()));

    if (given === null) return false;

    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"],
      ),
    );

    return yield* Effect.promise(() =>
      crypto.subtle.verify("HMAC", key, Uint8Array.from(given), new TextEncoder().encode(body)),
    );
  });

/** Deliveries older than a minute are replays. */
export const timestampFresh = (webhookTimestamp: number | undefined, now = Date.now()) =>
  webhookTimestamp !== undefined && Math.abs(now - webhookTimestamp) < 60_000;

const Issue = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  url: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
});

export const WebhookBody = Schema.Struct({
  type: Schema.String,
  action: Schema.optional(Schema.String),
  webhookTimestamp: Schema.optional(Schema.Number),
  agentSession: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      issue: Schema.optional(Schema.NullOr(Issue)),
      comment: Schema.optional(
        Schema.NullOr(Schema.Struct({ body: Schema.optional(Schema.String) })),
      ),
      creator: Schema.optional(
        Schema.NullOr(
          Schema.Struct({
            name: Schema.optional(Schema.String),
            email: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
  ),
  agentActivity: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        signal: Schema.optional(Schema.NullOr(Schema.String)),
        content: Schema.optional(
          Schema.NullOr(Schema.Struct({ body: Schema.optional(Schema.NullOr(Schema.String)) })),
        ),
      }),
    ),
  ),
  promptContext: Schema.optional(Schema.NullOr(Schema.String)),
});

export type WebhookBody = typeof WebhookBody.Type;

export const parseWebhook = (body: string) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(WebhookBody))(body).pipe(Option.getOrNull);

/** What a webhook asks for. */
export type WebhookAction = Data.TaggedEnum<{
  Start: {
    readonly sessionId: string;
    readonly title: string;
    readonly task: string;
    /** The Linear email of who asked, to find them on this Farstep. */
    readonly email: string | null;
  };
  Prompt: { readonly sessionId: string; readonly text: string };
  Stop: { readonly sessionId: string };
  Revoked: {};
  Other: {};
}>;

export const WebhookAction = Data.taggedEnum<WebhookAction>();

export const actionOf = (body: WebhookBody): WebhookAction => {
  if (body.type === "OAuthApp" && body.action === "revoked") return WebhookAction.Revoked();

  const session = body.agentSession;

  if (body.type !== "AgentSessionEvent" || session === undefined) return WebhookAction.Other();

  if (body.action === "created") {
    const issue = session.issue ?? null;
    const title = issue === null ? "Linear request" : `${issue.identifier} ${issue.title}`;

    return WebhookAction.Start({
      sessionId: session.id,
      title: title.slice(0, 200),
      task: taskText(body),
      email: session.creator?.email ?? null,
    });
  }

  if (body.action === "prompted") {
    if (body.agentActivity?.signal === "stop") return WebhookAction.Stop({ sessionId: session.id });

    const text = body.agentActivity?.content?.body ?? "";

    return text.trim() === ""
      ? WebhookAction.Other()
      : WebhookAction.Prompt({ sessionId: session.id, text: `From Linear:\n\n${text}` });
  }

  return WebhookAction.Other();
};

/** The first message of a thread that a Linear mention or delegation started. */
export const taskText = (body: WebhookBody) => {
  const session = body.agentSession;
  const issue = session?.issue ?? null;
  const who = session?.creator?.name ?? "Someone";

  const context =
    body.promptContext !== undefined && body.promptContext !== null && body.promptContext !== ""
      ? body.promptContext
      : [
          issue === null ? "" : `Issue ${issue.identifier}: ${issue.title}`,
          issue?.url ?? "",
          issue?.description ?? "",
          session?.comment?.body ?? "",
        ]
          .filter((part) => part !== "")
          .join("\n\n");

  return [
    `${who} asked you for help in Linear${issue === null ? "" : ` on ${issue.identifier}`}.`,
    context,
    "Use the `linear` MCP tools to read more of the issue and its comments. Your final report is posted back to the Linear session for you; comment on the issue yourself only when that helps.",
  ].join("\n\n");
};

/* ---------- which Linear calls change something ---------- */

const READ_TOOL = /^(get|list|search|fetch|read|find)_/;

/** Linear MCP tool names: get_*, list_*, search_* read; everything else changes something. */
export const toolWrites = (name: string) => !READ_TOOL.test(name);

const ToolCall = Schema.Struct({
  method: Schema.String,
  params: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
});

/** The tools a JSON-RPC message (or batch) calls. */
export const calledTools = (body: string): ReadonlyArray<string> => {
  const parsed = Schema.decodeUnknownOption(
    Schema.fromJsonString(Schema.Union([ToolCall, Schema.Array(ToolCall)])),
  )(body).pipe(Option.getOrNull);

  if (parsed === null) return [];

  const messages = Array.isArray(parsed) ? parsed : [parsed];

  return messages
    .filter((message) => message.method === "tools/call")
    .map((message) => message.params?.name ?? "");
};

const MUTATION = /^\s*(?:#[^\n]*\n\s*)*mutation\b/;

/** Agents report on their own session through these; they never change the owner's data. */
const SESSION_FIELDS = /\b(agentActivityCreate|agentSessionUpdate)\b/;

/** Does a GraphQL query change something? A session report does not count. */
export const graphqlWrites = (query: string | null) => {
  if (query === null) return true;

  if (!MUTATION.test(query)) return false;

  const fields = [...query.matchAll(/\b([a-z][A-Za-z]+)\s*\(/g)].flatMap((match) =>
    match[1] === undefined || match[1] === "mutation" ? [] : [match[1]],
  );

  return fields.length === 0 || !fields.every((field) => SESSION_FIELDS.test(field));
};

/* ---------- the current access token ---------- */

/** Where the token lives and how to unseal it: the Owner DO and the data key. */
export interface TokenStore<R = never> {
  readonly auth: Effect.Effect<
    {
      readonly accessToken: string;
      readonly refreshToken: string | null;
      readonly expiresAt: number | null;
    } | null,
    never,
    R
  >;
  readonly app: Effect.Effect<
    { readonly clientId: string; readonly clientSecret: string } | null,
    never,
    R
  >;
  readonly unseal: (sealed: string) => Effect.Effect<string | null, never, R>;
  readonly seal: (plain: string) => Effect.Effect<string, never, R>;
  readonly save: (tokens: {
    readonly accessToken: string;
    readonly refreshToken: string | null;
    readonly expiresAt: number | null;
  }) => Effect.Effect<void, never, R>;
}

/**
 * A working access token, refreshed when it is about to expire, or null when
 * Linear is not connected. Two callers may refresh at once: Linear's 30 minute
 * grace on the old refresh token keeps that safe.
 */
export const accessToken = <R>(store: TokenStore<R>) =>
  Effect.gen(function* () {
    const auth = yield* store.auth;

    if (auth === null) return null;

    const access = yield* store.unseal(auth.accessToken);

    if (access === null) return null;

    if (!stale(auth.expiresAt) || auth.refreshToken === null) {
      return { token: access, expiresAt: auth.expiresAt };
    }

    const app = yield* store.app;
    const refreshToken = yield* store.unseal(auth.refreshToken);

    if (app === null || refreshToken === null) return null;

    const clientSecret = yield* store.unseal(app.clientSecret);

    if (clientSecret === null) return null;

    const fresh = yield* refresh({ clientId: app.clientId, clientSecret }, refreshToken);

    yield* store.save({
      accessToken: yield* store.seal(fresh.accessToken),
      refreshToken:
        fresh.refreshToken === null ? auth.refreshToken : yield* store.seal(fresh.refreshToken),
      expiresAt: fresh.expiresAt,
    });

    return { token: fresh.accessToken, expiresAt: fresh.expiresAt };
  });
