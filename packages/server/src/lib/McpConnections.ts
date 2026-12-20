import { McpConnectionId } from "@farstep/contract/Ids";
import type { McpConnection, Project } from "@farstep/contract/Project";
import type { Notification } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Crypto from "./Crypto.ts";
import type * as Kv from "./Kv.ts";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import { listToolNamesDirect } from "./Mcp.ts";
import type * as Modern from "./McpModern.ts";
import * as McpAuth from "./McpAuth.ts";

/**
 * A project's MCP connections and their tokens. The Project DO is the one
 * component that reads, refreshes or replaces a connection's token: the
 * gateway asks it for a fresh one per request, and threads never see one.
 */

/** Legacy shape for a bearer token: the plain token, sealed. */
const SealedToken = Schema.Struct({ sealed: Schema.String });

const OAuthSecret = Schema.Struct({ client: McpAuth.OAuthClient, tokens: McpAuth.OAuthTokens });

type OAuthSecret = typeof OAuthSecret.Type;

const REFRESH_MARGIN = 60_000;
const PENDING_TTL = 15 * 60_000;

export class McpConnectionError extends Schema.TaggedError<McpConnectionError>()(
  "McpConnectionError",
  { message: Schema.String },
) {}

const newId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

const authOf = (connection: McpConnection) => connection.auth ?? "token";

export interface Host<R> {
  readonly kv: Effect.Success<typeof Kv.make>;
  readonly dataKey: () => Redacted.Redacted<string>;
  readonly info: Effect.Effect<Project, never, R>;
  readonly saveInfo: (next: Project) => Effect.Effect<Project, never, R>;
  readonly notify: (notification: Notification) => Effect.Effect<void, never, R>;
}

export const make = <R>(host: Host<R>) =>
  Effect.gen(function* () {
    const { kv } = host;

    // One refresh at a time: parallel threads never refresh the same token.
    const lock = yield* Semaphore.make(1);

    const seal = (plain: string) => Crypto.encrypt(host.dataKey(), plain).pipe(Effect.orDie);

    const unseal = (sealed: string) =>
      Crypto.decrypt(host.dataKey(), sealed).pipe(
        Effect.map(Redacted.value),
        Effect.orElseSucceed(() => null),
      );

    const loadOAuth = (id: string) =>
      Effect.gen(function* () {
        const stored = yield* kv.get(SealedToken, `mcpoauth:${id}`);

        if (Option.isNone(stored)) return null;

        const plain = yield* unseal(stored.value.sealed);

        if (plain === null) return null;

        return Option.getOrNull(
          Schema.decodeUnknownOption(Schema.fromJsonString(OAuthSecret))(plain),
        );
      });

    const saveOAuth = (id: string, secret: OAuthSecret) =>
      Schema.encodeEffect(Schema.fromJsonString(OAuthSecret))(secret).pipe(
        Effect.orDie,
        Effect.flatMap(seal),
        Effect.flatMap((sealed) => kv.put(SealedToken, `mcpoauth:${id}`, { sealed })),
      );

    const update = (id: string, patch: Partial<McpConnection>) =>
      Effect.gen(function* () {
        const project = yield* host.info;

        return yield* host.saveInfo({
          ...project,
          mcp: project.mcp.map((item) => (item.id === id ? { ...item, ...patch } : item)),
        });
      });

    const byId = (id: string) =>
      host.info.pipe(
        Effect.flatMap((project) => {
          const connection = project.mcp.find((item) => item.id === id);

          return connection === undefined
            ? Effect.fail(new McpConnectionError({ message: "no such connection" }))
            : Effect.succeed(connection);
        }),
      );

    /** The token to send now, refreshed when it is close to expiry. null: send none. */
    const accessToken = (connection: McpConnection) =>
      Effect.gen(function* () {
        if (authOf(connection) === "none") return null;

        if (authOf(connection) === "token") {
          const stored = yield* kv.get(SealedToken, `mcptoken:${connection.id}`);

          if (Option.isNone(stored)) return null;

          return yield* unseal(stored.value.sealed);
        }

        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const secret = yield* loadOAuth(connection.id);

            if (secret === null) return null;

            const { tokens } = secret;

            if (tokens.expires === null || tokens.expires - Date.now() > REFRESH_MARGIN)
              return tokens.access;

            if (tokens.refresh === null) return null;

            const next = yield* McpAuth.refresh(secret.client, tokens.refresh).pipe(Effect.option);

            if (Option.isNone(next)) return null;

            yield* saveOAuth(connection.id, { client: secret.client, tokens: next.value });

            return next.value.access;
          }),
        );
      });

    /** The server rejected the token: pause the connection and tell the owner once. */
    const markExpired = (connection: McpConnection, reason: string) =>
      Effect.gen(function* () {
        if (connection.status === "expired") return;

        const project = yield* update(connection.id, {
          status: "expired",
          error: reason,
          checkedAt: Date.now(),
        });

        yield* host.notify({
          id: newId("ntf"),
          kind: "WaitingOnYou",
          projectId: project.id,
          threadId: project.orchestratorId,
          title: `${connection.name} needs sign-in`,
          body: `The ${connection.name} MCP server rejected its token. Threads skip its tools until you sign in again in MCP settings.`,
          at: Date.now(),
        });
      });

    /** Probe the server, then list its tools. Leaves status, tools and error up to date. */
    const check = (id: string) =>
      Effect.gen(function* () {
        const connection = yield* byId(id);
        const token = yield* accessToken(connection);

        const probed = yield* McpAuth.probe(connection.url, token).pipe(
          Effect.mapError((cause) => cause.message),
          Effect.result,
        );

        if (Result.isFailure(probed)) {
          return yield* update(id, { error: probed.failure, checkedAt: Date.now() });
        }

        if (probed.success.status === 401 || probed.success.status === 403) {
          // No token yet on a server that wants one: it needs a sign-in, not a warning.
          if (token === null) {
            return yield* update(id, {
              status: "pending",
              auth: authOf(connection) === "none" ? "oauth" : authOf(connection),
              error: null,
              checkedAt: Date.now(),
            });
          }

          yield* markExpired(connection, `rejected the token (${probed.success.status})`);

          return yield* host.info;
        }

        const tools = yield* listToolNamesDirect(connection.url, token).pipe(
          Effect.mapError((cause) => cause.message),
          Effect.result,
        );

        if (Result.isFailure(tools)) {
          return yield* update(id, { error: tools.failure.slice(0, 300), checkedAt: Date.now() });
        }

        return yield* update(id, {
          status: "active",
          tools: tools.success,
          error: null,
          checkedAt: Date.now(),
        });
      });

    return {
      /** Add or replace a connection. An empty token means no token or an OAuth sign-in. */
      add: (name: string, url: string, token: string) =>
        Effect.gen(function* () {
          const project = yield* host.info;
          const previous = project.mcp.find((item) => item.name === name);
          const id = previous?.id ?? McpConnectionId.make(newId("mcp"));

          const connection: McpConnection = {
            id,
            name,
            url,
            status: "pending",
            auth: token === "" ? "none" : "token",
            tools: [],
            error: null,
          };

          yield* kv.remove(`mcpoauth:${id}`);

          if (token === "") yield* kv.remove(`mcptoken:${id}`);
          else yield* kv.put(SealedToken, `mcptoken:${id}`, { sealed: yield* seal(token) });

          yield* host.saveInfo({
            ...project,
            mcp: [...project.mcp.filter((item) => item.name !== name), connection],
          });

          return yield* check(id);
        }),

      remove: (id: McpConnectionId) =>
        Effect.gen(function* () {
          const project = yield* host.info;

          yield* kv.remove(`mcptoken:${id}`);
          yield* kv.remove(`mcpoauth:${id}`);

          return yield* host.saveInfo({
            ...project,
            mcp: project.mcp.filter((item) => item.id !== id),
          });
        }),

      check,

      /** Begin an OAuth sign-in. Returns the authorize URL; `state` names the pending record. */
      startSignIn: (id: string, redirectUri: string) =>
        Effect.gen(function* () {
          const connection = yield* byId(id);
          const nonce = newId("st");
          const state = `${(yield* host.info).id}~${nonce}`;

          const begun = yield* McpAuth.begin(connection.url, redirectUri, state).pipe(
            Effect.mapError((cause) => new McpConnectionError({ message: cause.message })),
          );

          yield* kv.put(McpAuth.PendingSignIn, `mcppending:${nonce}`, {
            connectionId: id,
            client: begun.client,
            verifier: begun.verifier,
            redirectUri,
            at: Date.now(),
          });

          return { url: begun.url };
        }),

      /** The authorization server redirected back. Single use: the record goes either way. */
      finishSignIn: (nonce: string, code: string) =>
        Effect.gen(function* () {
          const key = `mcppending:${nonce}`;
          const pending = yield* kv.get(McpAuth.PendingSignIn, key);

          yield* kv.remove(key);

          if (Option.isNone(pending) || Date.now() - pending.value.at > PENDING_TTL) {
            return yield* new McpConnectionError({ message: "This sign-in link expired." });
          }

          const tokens = yield* McpAuth.exchange(pending.value, code).pipe(
            Effect.mapError((cause) => new McpConnectionError({ message: cause.message })),
          );

          const id = pending.value.connectionId;

          yield* saveOAuth(id, { client: pending.value.client, tokens });
          yield* kv.remove(`mcptoken:${id}`);
          yield* update(id, { auth: "oauth", status: "pending" });

          const project = yield* check(id);

          return project.mcp.find((item) => item.id === id)?.name ?? "MCP server";
        }),

      /** For the gateway: where to send a request and the token to sign it with. */
      target: (name: string) =>
        Effect.gen(function* () {
          const project = yield* host.info;
          const connection = project.mcp.find((item) => item.name === name);

          if (connection === undefined || connection.status !== "active") return null;

          return { url: connection.url, token: yield* accessToken(connection) };
        }),

      /** A signed client to one connection, for the Project DO's own calls (events). */
      signed: (id: string) =>
        Effect.gen(function* () {
          const connection = yield* byId(id);

          if (connection.status !== "active") {
            return yield* new McpConnectionError({ message: `${connection.name} needs sign-in` });
          }

          const token = yield* accessToken(connection);

          const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));

          const server: Modern.Server = {
            url: connection.url,
            client:
              token === null
                ? client
                : client.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token))),
          };

          return { connection, server };
        }),

      /** The gateway saw the server answer 401 to a signed request. */
      rejected: (name: string) =>
        Effect.gen(function* () {
          const project = yield* host.info;
          const connection = project.mcp.find((item) => item.name === name);

          if (connection !== undefined) yield* markExpired(connection, "rejected the token (401)");
        }),
    };
  });
