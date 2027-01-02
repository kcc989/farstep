import { McpConnectionId } from "@farstep/contract/Ids";
import { McpConnection, mcpServerName } from "@farstep/contract/Project";
import type { RuntimeContext } from "alchemy";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Crypto from "./Crypto.ts";
import type * as Kv from "./Kv.ts";
import * as Client from "./McpClient.ts";
import * as McpAuth from "./McpAuth.ts";

/**
 * A person's MCP connections and their tokens. The person's Owner DO is the one
 * component that reads, refreshes or replaces a connection's token. A project asks it for
 * a fresh one per request, after its own gateway let the request through
 * (lib/McpGateway.ts), and threads never see one.
 */

/** Legacy shape for a bearer token: the plain token, sealed. */
const SealedToken = Schema.Struct({ sealed: Schema.String });

const OAuthSecret = Schema.Struct({
  client: McpAuth.OAuthClient,
  tokens: McpAuth.OAuthTokens,
  /** The client signs in as itself: a new token needs no owner and no refresh token. */
  app: Schema.optionalKey(Schema.Boolean),
  /** The address that the tokens are for. Missing in a sign-in from before this field. */
  url: Schema.optionalKey(Schema.String),
});

/** Scopes that a server said were missing, for the next sign-in. */
const WantedScopes = Schema.Struct({ scopes: Schema.Array(Schema.String) });

/** What a server says about how to use it, for the prompt of each thread. */
const About = Schema.Struct({ instructions: Schema.NullOr(Schema.String) });

/** Characters of one server's instructions that go in the prompt. */
const INSTRUCTIONS_LIMIT = 2_000;

type OAuthSecret = typeof OAuthSecret.Type;

const REFRESH_MARGIN = 60_000;
const PENDING_TTL = 15 * 60_000;

/** One per connection. Only the separate attempt ID goes to the app. */
const SignIn = Schema.Struct({
  attempt: Schema.String,
  nonce: Schema.String,
  expires: Schema.Number,
  checking: Schema.Boolean,
  done: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const expired = "This sign-in link expired. Sign in again.";
const cancelled = "Sign-in cancelled.";
const changed = "The connection or sign-in changed. Sign in again.";

export class McpConnectionError extends Schema.TaggedError<McpConnectionError>()(
  "McpConnectionError",
  { message: Schema.String },
) {}

/** The provider did not make a new token now, and the old one ended. The sign-in still stands. */
class NotRenewed extends Schema.TaggedError<NotRenewed>()("NotRenewed", {
  message: Schema.String,
}) {}

const newId = (prefix: string) =>
  `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

const isFresh = ({ expires }: McpAuth.OAuthTokens) =>
  expires === null || expires - Date.now() > REFRESH_MARGIN;

const authOf = (connection: McpConnection) => connection.auth ?? "token";

/** A server, and the token to sign each request to it with. */
export const serverWith = (url: string, token: string | null): Client.Server => ({
  url,
  fetch: (input, init) => fetch(input, init),
  headers: token === null || token === "" ? {} : { authorization: `Bearer ${token}` },
});

/** A server's tool names and instructions. */
const inspect = (url: string, token: string | null) =>
  Client.using(serverWith(url, token), (connection) =>
    Client.listTools(connection).pipe(
      Effect.map((tools) => ({
        tools: tools.map((tool) => tool.name),
        instructions: connection.client.instructions ?? null,
      })),
    ),
  );

/** The kinds of keys that hold what is secret or private of one connection. */
const KEPT = ["mcptoken", "mcpoauth", "mcpclient", "mcpscope", "mcpabout"] as const;

/** A connection with all that is kept of it, still sealed: how a project hands it over. */
export const Handover = Schema.Struct({
  connection: McpConnection,
  /** Raw stored values by kind of key. */
  kept: Schema.Record(Schema.String, Schema.String),
});

export type Handover = typeof Handover.Type;

type KvStore = Effect.Success<typeof Kv.make>;

const nameKey = (name: string) => mcpServerName(name).toLowerCase();
const Connections = Schema.Array(McpConnection);
const LIST = "mcp-connections";

/** What a project from before connections belonged to a person still holds of one. */
export const pack = (kv: KvStore, connection: McpConnection) =>
  Effect.gen(function* () {
    const kept: Record<string, string> = {};

    for (const kind of KEPT) {
      const raw = yield* kv.state.storage
        .get<string>(`${kind}:${connection.id}`)
        .pipe(Effect.orDie);

      if (raw !== undefined) kept[kind] = raw;
    }

    return { connection, kept } satisfies Handover;
  });

/** Drops what `pack` read, once the person has removed the connection. */
export const unpack = (kv: KvStore, id: string) =>
  Effect.forEach(KEPT, (kind) => kv.remove(`${kind}:${id}`), { discard: true });

export interface Host {
  readonly kv: KvStore;
  readonly dataKey: () => Redacted.Redacted<string>;
}

/** Something the person has to know, for the project whose agent ran into it. */
export interface Trouble {
  readonly title: string;
  readonly body: string;
}

/** What the person reads when the server no longer takes what the connection signs in with. */
export const lostSignIn = (connection: Pick<McpConnection, "auth" | "app">) =>
  connection.app === true
    ? "The server no longer accepts these credentials. Replace them to use its tools again."
    : connection.auth === "oauth"
      ? "Your sign-in no longer works. Sign in again to use its tools."
      : "The server no longer accepts this token. Replace it to use its tools again.";

/** What was stored for that before, such as "rejected the token (401)". */
const OLD_LOST_SIGN_IN = /^rejected the token \(\d+\)$/;

const inPlainWords = (connection: McpConnection): McpConnection =>
  OLD_LOST_SIGN_IN.test(connection.error ?? "")
    ? { ...connection, error: lostSignIn(connection) }
    : connection;

export const make = (host: Host) =>
  Effect.gen(function* () {
    const { kv } = host;

    // One refresh at a time: parallel threads never refresh the same token.
    const lock = yield* Semaphore.make(1);
    const names = yield* Semaphore.make(1);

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

    const loadOwn = (id: string) =>
      Effect.gen(function* () {
        const stored = yield* kv.get(SealedToken, `mcpclient:${id}`);

        if (Option.isNone(stored)) return null;

        const plain = yield* unseal(stored.value.sealed);

        return plain === null
          ? null
          : Option.getOrNull(
              Schema.decodeUnknownOption(Schema.fromJsonString(McpAuth.OwnClient))(plain),
            );
      });

    const sealOwn = (own: McpAuth.OwnClient) =>
      Schema.encodeEffect(Schema.fromJsonString(McpAuth.OwnClient))(own).pipe(
        Effect.orDie,
        Effect.flatMap(seal),
      );

    const wantedScopes = (id: string) =>
      kv.get(WantedScopes, `mcpscope:${id}`).pipe(
        Effect.map(
          Option.match({
            onNone: (): ReadonlyArray<string> => [],
            onSome: (value) => value.scopes,
          }),
        ),
      );

    const list = kv.get(Connections, LIST).pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<McpConnection> => [])),
      Effect.map((all) => all.map(inPlainWords)),
    );

    const save = (next: ReadonlyArray<McpConnection>) =>
      kv.put(Connections, LIST, next).pipe(Effect.as(next));

    const update = (id: string, patch: Partial<McpConnection>) =>
      Effect.flatMap(list, (all) =>
        save(all.map((item) => (item.id === id ? { ...item, ...patch } : item))),
      );

    /**
     * Whether the connection is still there with the same address. A sign-in, a refresh and a check
     * wait for other servers, and the person can replace or remove the connection in that time: what
     * belongs to one address must never go to another.
     */
    const isSame = (connection: McpConnection) =>
      Effect.map(list, (all) =>
        all.some((item) => item.id === connection.id && item.url === connection.url),
      );

    const updateSame = (connection: McpConnection, patch: Partial<McpConnection>) =>
      Effect.flatMap(isSame(connection), (same) => (same ? update(connection.id, patch) : list));

    const signInFor = (id: string) =>
      kv.get(SignIn, `mcpsignin:${id}`).pipe(Effect.map(Option.getOrNull));

    /** `replaces`: the sealed secret that must still be there. False: nothing was saved. */
    const saveOAuth = (
      connection: McpConnection,
      secret: OAuthSecret,
      own: McpAuth.OwnClient | null,
      replaces?: string,
      nonce?: string,
    ) =>
      Effect.gen(function* () {
        const key = `mcpoauth:${connection.id}`;

        const sealed = yield* Schema.encodeEffect(Schema.fromJsonString(OAuthSecret))({
          ...secret,
          url: connection.url,
        }).pipe(Effect.orDie, Effect.flatMap(seal));

        const sealedOwn = own === null ? null : yield* sealOwn(own);

        // From here on nothing comes between.
        if (!(yield* isSame(connection))) return false;

        const stored = Option.getOrNull(yield* kv.get(SealedToken, key));

        if (replaces !== undefined && stored?.sealed !== replaces) return false;

        // Cancellation or a newer sign-in can land while the provider or seal is working.
        if (nonce !== undefined) {
          const current = yield* signInFor(connection.id);

          if (current?.nonce !== nonce || current.done || Date.now() >= current.expires)
            return false;
          yield* kv.put(SignIn, `mcpsignin:${connection.id}`, { ...current, checking: true });
        }

        yield* kv.put(SealedToken, key, { sealed });

        if (sealedOwn !== null)
          yield* kv.put(SealedToken, `mcpclient:${connection.id}`, { sealed: sealedOwn });

        return true;
      });

    const byId = (id: string) =>
      list.pipe(
        Effect.flatMap((all) => {
          const connection = all.find((item) => item.id === id);

          return connection === undefined
            ? Effect.fail(new McpConnectionError({ message: "no such connection" }))
            : Effect.succeed(connection);
        }),
      );

    /**
     * The token to send now, refreshed when it is close to expiry. null: send none, because nobody
     * signed in or the provider refused. A provider that is only out of order is an error.
     */
    const accessToken = (
      connection: McpConnection,
    ): Effect.Effect<string | null, NotRenewed, RuntimeContext> =>
      Effect.gen(function* () {
        if (authOf(connection) === "none" || !(yield* isSame(connection))) return null;

        if (authOf(connection) === "token") {
          const stored = yield* kv.get(SealedToken, `mcptoken:${connection.id}`);

          if (Option.isNone(stored)) return null;

          return yield* unseal(stored.value.sealed);
        }

        return yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const stored = yield* kv.get(SealedToken, `mcpoauth:${connection.id}`);
            const secret = yield* loadOAuth(connection.id);

            if (Option.isNone(stored) || secret === null) return null;

            // The wait for the lock can be long: this can be the sign-in of another address.
            if ((secret.url ?? connection.url) !== connection.url) return null;

            if (!(yield* isSame(connection))) return null;

            const { tokens } = secret;

            if (isFresh(tokens)) return tokens.access;

            const renew =
              secret.app === true
                ? McpAuth.appTokens(secret.client)
                : tokens.refresh === null
                  ? null
                  : McpAuth.refresh(secret.client, tokens.refresh);

            if (renew === null) return null;

            const next = yield* renew.pipe(Effect.result);

            if (Result.isSuccess(next)) {
              const isKept = yield* saveOAuth(
                connection,
                { ...secret, tokens: next.success },
                null,
                stored.value.sealed,
              );

              if (isKept) return next.success.access;
            } else {
              const now = Option.getOrNull(yield* kv.get(SealedToken, `mcpoauth:${connection.id}`));

              if (now?.sealed === stored.value.sealed && (yield* isSame(connection))) {
                if (next.failure.refused === true) return null;

                yield* Effect.logWarning("MCP sign-in not renewed now", next.failure.message);

                // The renewal starts a minute early, so the token can still be good.
                if (tokens.expires !== null && tokens.expires > Date.now()) return tokens.access;

                return yield* new NotRenewed({
                  message: `The sign-in provider of ${connection.name} did not answer. Try again later.`,
                });
              }
            }

            // The person signed in again meanwhile: that sign-in counts, when it is for this address.
            const newer = yield* loadOAuth(connection.id);

            return newer !== null && newer.url === connection.url && (yield* isSame(connection))
              ? newer.tokens.access
              : null;
          }),
        );
      });

    /** The token that a request would get now with no refresh. Null: none. */
    const storedToken = (connection: McpConnection) =>
      Effect.gen(function* () {
        if (authOf(connection) === "oauth")
          return yield* Effect.map(loadOAuth(connection.id), (secret) =>
            secret !== null && isFresh(secret.tokens) ? secret.tokens.access : null,
          );

        const stored = yield* kv.get(SealedToken, `mcptoken:${connection.id}`);

        return Option.isNone(stored) ? null : yield* unseal(stored.value.sealed);
      });

    /**
     * The server rejected `token`: pause the connection. What to tell, or null when it was paused
     * already, or when the person signed in again after that request.
     */
    const markExpired = (asked: McpConnection, token: string | null) =>
      Effect.gen(function* () {
        const isOld = (yield* storedToken(asked)) !== token;
        const connection = (yield* list).find((item) => item.id === asked.id);

        if (isOld || connection?.url !== asked.url || connection.status === "expired") return null;

        yield* update(connection.id, {
          status: "expired",
          error: lostSignIn(connection),
          checkedAt: Date.now(),
        });

        const trouble: Trouble = {
          title: `${connection.name} needs sign-in`,
          body: `The ${connection.name} MCP server rejected its token. Threads skip its tools until you sign in again on the Plugins page.`,
        };

        return trouble;
      });

    /** Sign in as the app itself, for a connection whose own client does that. */
    const appSignIn = (connection: McpConnection, own: McpAuth.OwnClient) =>
      Effect.gen(function* () {
        const { client, tokens } = yield* McpAuth.signInAsApp(
          connection.url,
          own,
          yield* wantedScopes(connection.id),
        );

        yield* saveOAuth(
          connection,
          { client, tokens, app: true },
          { ...own, issuer: client.issuer ?? null },
        );
      });

    /** Probe the server, then list its tools. Leaves status, tools and error up to date. */
    const check = (id: string) =>
      Effect.gen(function* () {
        const connection = yield* byId(id);
        const own = yield* loadOwn(id);

        // An app needs nobody to sign in: a check is also a new sign-in when there is no good token.
        if (own?.signIn === "app" && connection.status !== "active") {
          const signedIn = yield* appSignIn(connection, own).pipe(Effect.result);

          if (Result.isFailure(signedIn))
            return yield* updateSame(connection, {
              error: signedIn.failure.message,
              checkedAt: Date.now(),
            });
        }

        const renewed = yield* accessToken(connection).pipe(Effect.result);

        if (Result.isFailure(renewed))
          return yield* updateSame(connection, {
            error: renewed.failure.message,
            checkedAt: Date.now(),
          });

        const token = renewed.success;

        const probed = yield* McpAuth.probe(connection.url, token).pipe(
          Effect.mapError((cause) => cause.message),
          Effect.result,
        );

        if (Result.isFailure(probed)) {
          return yield* updateSame(connection, { error: probed.failure, checkedAt: Date.now() });
        }

        if (probed.success.status === 401 || probed.success.status === 403) {
          // No token yet on a server that wants one: it needs a sign-in, not a warning.
          if (token === null) {
            return yield* updateSame(connection, {
              status: "pending",
              auth: authOf(connection) === "none" ? "oauth" : authOf(connection),
              error: null,
              checkedAt: Date.now(),
            });
          }

          yield* markExpired(connection, token);

          return yield* list;
        }

        const about = yield* inspect(connection.url, token).pipe(
          Effect.mapError((cause) => cause.message),
          Effect.result,
        );

        if (Result.isFailure(about)) {
          return yield* updateSame(connection, {
            error: about.failure.slice(0, 300),
            checkedAt: Date.now(),
          });
        }

        if (!(yield* isSame(connection))) return yield* list;

        yield* kv.put(About, `mcpabout:${id}`, {
          instructions: about.success.instructions?.slice(0, INSTRUCTIONS_LIMIT) ?? null,
        });

        return yield* update(id, {
          status: "active",
          tools: about.success.tools,
          error: null,
          checkedAt: Date.now(),
        });
      });

    /** Drop what is kept of a connection besides its token. */
    const forget = (id: string) =>
      Effect.gen(function* () {
        const current = yield* signInFor(id);

        if (current !== null) yield* kv.remove(`mcppending:${current.nonce}`);

        for (const kind of ["mcpoauth", "mcpclient", "mcpscope", "mcpabout", "mcpsignin"])
          yield* kv.remove(`${kind}:${id}`);
      });

    return {
      list,

      /** Take over a connection of a project, with its sign-in. Safe to repeat. */
      adopt: ({ connection, kept }: Handover) =>
        Effect.gen(function* () {
          const all = yield* list;

          if (all.some((item) => item.id === connection.id)) return;

          let { name } = connection;

          for (let n = 2; all.some((item) => nameKey(item.name) === nameKey(name)); n++)
            name = `${connection.name}-${n}`;

          for (const [kind, raw] of Object.entries(kept))
            yield* kv.state.storage.put(`${kind}:${connection.id}`, raw).pipe(Effect.orDie);

          // Last: a connection on the list has its sign-in.
          yield* save([...all, { ...connection, name }]);
        }).pipe(names.withPermits(1)),

      /** Add or replace a connection. An empty token means no token or an OAuth sign-in. */
      add: (name: string, url: string, token: string, own: McpAuth.OwnClient | null) =>
        Effect.gen(function* () {
          const key = nameKey(name);
          const previous = (yield* list).find((item) => nameKey(item.name) === key);

          if (previous !== undefined && previous.name !== name)
            return yield* new McpConnectionError({
              message: `This name conflicts with "${previous.name}". Choose a name that differs by more than capitalization, spaces or hyphens.`,
            });

          const id = previous?.id ?? McpConnectionId.make(newId("mcp"));

          // First, because a seal takes a moment: the address and its secrets change in one step.
          const sealedOwn = own === null ? null : yield* sealOwn(own);
          const sealedToken = token === "" ? null : yield* seal(token);

          const connection: McpConnection = {
            id,
            name,
            url,
            status: "pending",
            auth: own !== null ? "oauth" : token === "" ? "none" : "token",
            app: own?.signIn === "app",
            tools: [],
            error: null,
          };

          yield* forget(id);

          if (sealedOwn !== null)
            yield* kv.put(SealedToken, `mcpclient:${id}`, { sealed: sealedOwn });

          if (sealedToken === null) yield* kv.remove(`mcptoken:${id}`);
          else yield* kv.put(SealedToken, `mcptoken:${id}`, { sealed: sealedToken });

          yield* save([...(yield* list).filter((item) => item.id !== id), connection]);

          return id;
        }).pipe(names.withPermits(1), Effect.flatMap(check)),

      remove: (id: McpConnectionId) =>
        Effect.gen(function* () {
          yield* kv.remove(`mcptoken:${id}`);
          yield* forget(id);

          return yield* save((yield* list).filter((item) => item.id !== id));
        }),

      check,

      /** Begin an OAuth sign-in. Returns the authorize URL; `state` names the pending record. */
      startSignIn: (space: string, id: string, redirectUri: string, documentUrl: string) =>
        Effect.gen(function* () {
          const connection = yield* byId(id);
          const nonce = newId("st");
          const state = `${space}~${nonce}`;

          const own = yield* loadOwn(id);
          const wanted = yield* wantedScopes(id);
          const before = wanted.length === 0 ? null : yield* loadOAuth(id);

          const begun = yield* McpAuth.begin(connection.url, {
            redirectUri,
            documentUrl,
            state,
            own,
            // More access keeps what the owner gave before.
            extraScopes: [...(before?.client.scopes ?? []), ...wanted],
          }).pipe(Effect.mapError((cause) => new McpConnectionError({ message: cause.message })));

          if (!(yield* isSame(connection)))
            return yield* new McpConnectionError({ message: changed });
          const previous = yield* signInFor(id);

          if (previous !== null) yield* kv.remove(`mcppending:${previous.nonce}`);

          const attempt = newId("login");
          yield* kv.put(SignIn, `mcpsignin:${id}`, {
            attempt,
            nonce,
            expires: Date.now() + PENDING_TTL,
            checking: false,
            done: false,
            error: null,
          });
          yield* kv.put(McpAuth.PendingSignIn, `mcppending:${nonce}`, {
            connectionId: id,
            client: begun.client,
            verifier: begun.verifier,
            redirectUri,
            issRequired: begun.issRequired,
            url: connection.url,
            at: Date.now(),
          });

          return { url: begun.url, attempt };
        }),

      followSignIn: (id: string, attempt: string, cancel: boolean) =>
        Effect.gen(function* () {
          const current = yield* signInFor(id);

          if (current?.attempt !== attempt) return { done: true, error: changed };

          if (!current.done && (Date.now() >= current.expires || (cancel && !current.checking))) {
            yield* kv.remove(`mcppending:${current.nonce}`);
            const error = cancel ? cancelled : expired;
            yield* kv.put(SignIn, `mcpsignin:${id}`, { ...current, done: true, error });

            return { done: true, error };
          }

          return { done: current.done, error: current.error };
        }),

      /** The authorization server redirected back. Single use: the record goes either way. */
      finishSignIn: (
        nonce: string,
        answer: { code: string | null; iss: string | null; error: string | null },
      ) =>
        Effect.gen(function* () {
          const key = `mcppending:${nonce}`;
          const pending = yield* kv.get(McpAuth.PendingSignIn, key);

          yield* kv.remove(key);

          if (Option.isNone(pending)) return yield* new McpConnectionError({ message: expired });
          const id = pending.value.connectionId;
          const login = yield* signInFor(id);

          if (login?.nonce !== nonce || login.done)
            return yield* new McpConnectionError({ message: changed });

          const result = yield* Effect.gen(function* () {
            if (Date.now() >= login.expires)
              return yield* new McpConnectionError({ message: expired });

            // Before anything of the redirect is used, its error text included.
            if (!McpAuth.fromIssuer(pending.value, answer.iss)) {
              return yield* new McpConnectionError({
                message: "The answer did not come from the provider that this sign-in began with.",
              });
            }

            if (!answer.code || answer.error !== null) {
              return yield* new McpConnectionError({
                message:
                  answer.error === "access_denied"
                    ? cancelled
                    : "The provider did not approve sign-in. Try again.",
              });
            }

            const replaced = new McpConnectionError({
              message: "The connection changed after this sign-in began. Sign in again.",
            });

            const connection = (yield* list).find((item) => item.id === id);

            if (
              connection === undefined ||
              (pending.value.url ?? connection.url) !== connection.url
            )
              return yield* replaced;

            const tokens = yield* McpAuth.exchange(pending.value, answer.code).pipe(
              Effect.mapError((cause) => new McpConnectionError({ message: cause.message })),
            );

            const own = yield* loadOwn(id);

            const isKept = yield* saveOAuth(
              connection,
              { client: pending.value.client, tokens },
              own === null ? null : { ...own, issuer: pending.value.client.issuer ?? null },
              undefined,
              nonce,
            );

            if (!isKept) return yield* replaced;

            yield* kv.remove(`mcpscope:${id}`);
            yield* kv.remove(`mcptoken:${id}`);
            yield* update(id, { auth: "oauth", status: "pending" });

            const checked = (yield* check(id)).find((item) => item.id === id);

            if (checked === undefined) return yield* replaced;

            if (checked.status !== "active")
              return yield* new McpConnectionError({
                message:
                  "The sign-in finished but the server did not confirm access. Check the connection.",
              });

            return checked.name;
          }).pipe(Effect.result);

          const current = yield* signInFor(id);

          if (current?.nonce !== nonce || current.done)
            return yield* new McpConnectionError({ message: changed });
          yield* kv.put(SignIn, `mcpsignin:${id}`, {
            ...current,
            done: true,
            error: Result.isFailure(result) ? result.failure.message : null,
          });

          return Result.isFailure(result) ? yield* result.failure : result.success;
        }),

      /**
       * Where to send a request and the token to sign it with. Null: nobody signed in.
       * "unavailable": the provider makes no new token now, so try again later.
       */
      target: (id: string) =>
        Effect.gen(function* () {
          const connection = (yield* list).find((item) => item.id === id);

          if (connection === undefined || connection.status !== "active") return null;

          const token = yield* accessToken(connection).pipe(Effect.result);

          if (!(yield* isSame(connection))) return null;

          return Result.isFailure(token)
            ? ("unavailable" as const)
            : { url: connection.url, token: token.success };
        }),

      /** What these servers say about how to use them, for the prompt. */
      about: (ids: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const all = yield* Effect.forEach(ids, (id) =>
            kv.get(About, `mcpabout:${id}`).pipe(
              Effect.map((found) => ({
                id,
                instructions: (Option.getOrNull(found)?.instructions ?? "").trim(),
              })),
            ),
          );

          return all.filter((item) => item.instructions !== "");
        }),

      /**
       * A tool wanted scopes that the token lacks. The connection stays on for its other
       * tools; the person hears once per new scope, and the next sign-in asks for it.
       */
      wantsMore: (id: string, scopes: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const connection = (yield* list).find((item) => item.id === id);

          if (connection === undefined || authOf(connection) !== "oauth") return null;

          const known = yield* wantedScopes(connection.id);
          const all = [...new Set([...known, ...scopes])];

          if (known.length > 0 && all.length === known.length) return null;

          yield* kv.put(WantedScopes, `mcpscope:${connection.id}`, { scopes: all });

          const wants = scopes.length === 0 ? "more access" : `more access (${scopes.join(", ")})`;

          yield* update(connection.id, {
            error: `A tool needs ${wants}. Sign in again to give it.`,
          });

          const trouble: Trouble = {
            title: `${connection.name} needs more access`,
            body: `A tool of the ${connection.name} MCP server needs ${wants}. Sign in again on the Plugins page to give it. The other tools still work.`,
          };

          return trouble;
        }),

      /** The server at `url` answered 401 to a request with this token. */
      rejected: (
        id: string,
        { url, token }: { readonly url: string; readonly token: string | null },
      ) =>
        Effect.gen(function* () {
          const connection = (yield* list).find((item) => item.id === id);

          return connection?.url === url ? yield* markExpired(connection, token) : null;
        }),
    };
  });
