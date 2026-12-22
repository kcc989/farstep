import {
  CLOUDFLARE_RETURN_URL,
  nonceOf,
  originOf,
  signInState,
} from "@farstep/contract/CloudflareReturn";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";

/**
 * Sign in with Cloudflare: OAuth with PKCE and no client secret, because one public client serves
 * every Farstep. `CloudflareReturn.ts` in the contract says how a person gets back to theirs.
 */

const AUTH = "https://dash.cloudflare.com/oauth2";

/** Reads this Farstep's usage. */
const USAGE = "account-analytics.read";

/** Deploys Workers. Without it the connection has no deploys. */
const DEPLOY = "workers-scripts.write";

/**
 * What the consent page asks for. The client on Cloudflare must have the same scopes: only
 * account-settings.read is required there, so a person can decline any of the others.
 */
export const SCOPES = [
  "account-settings.read",
  USAGE,
  DEPLOY,
  "workers-kv-storage.write",
  "workers-r2.write",
  "d1.write",
  "queues.write",
  "workers-routes.write",
  "zone.read",
] as const;

export const allows = (scopes: ReadonlyArray<string>) => ({
  deploys: scopes.includes(DEPLOY),
  usage: scopes.includes(USAGE),
});

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.NullOr(Schema.String)),
  expires_in: Schema.optional(Schema.NullOr(Schema.Number)),
  scope: Schema.optional(Schema.NullOr(Schema.String)),
});

const Refused = Schema.Struct({ error: Schema.String });

export interface Tokens {
  readonly access: string;
  /** Cloudflare gives a new one with each refresh. Null: it gave none. */
  readonly refresh: string | null;
  /** Epoch milliseconds, or null when Cloudflare gave no lifetime. */
  readonly expiresAt: number | null;
  readonly scopes: ReadonlyArray<string>;
}

/** Cloudflare ended the connection: a person must sign in again. */
export const ended = new CloudflareError({
  message: "The Cloudflare connection has ended. Connect again in Settings > Tools.",
});

/** Does the token need a refresh? Five minutes early, so a long call does not fail on the way. */
export const stale = (expiresAt: number | null, now: number) =>
  expiresAt !== null && expiresAt - now < 5 * 60 * 1000;

const challengeOf = (verifier: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).pipe(
    Effect.map((digest) => Base64Url.encode(new Uint8Array(digest))),
  );

export const newVerifier = () => Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));

export const authorizeUrl = (input: {
  readonly clientId: string;
  readonly nonce: string;
  readonly verifier: string;
  /** The Api's own origin, to come back to. */
  readonly origin: string;
}) =>
  Effect.map(challengeOf(input.verifier), (challenge) => {
    const url = new URL(`${AUTH}/auth`);

    url.searchParams.set("client_id", input.clientId);
    url.searchParams.set("redirect_uri", CLOUDFLARE_RETURN_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", [...SCOPES, "offline_access"].join(" "));
    url.searchParams.set("state", signInState(input.nonce, input.origin));
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");

    return url.toString();
  });

export { nonceOf, originOf };

const post = (path: string, form: Record<string, string>) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${AUTH}${path}`, {
        method: "POST",
        headers: { accept: "application/json" },
        body: new URLSearchParams(form),
      });

      return { ok: response.ok, text: await response.text() };
    },
    catch: () => new CloudflareError({ message: "Cloudflare did not answer. Try again." }),
  });

/** `known`: the scopes to keep when the answer names none, which OAuth allows when none changed. */
const tokens = (form: Record<string, string>, known: ReadonlyArray<string>, now: number) =>
  post("/token", form).pipe(
    Effect.flatMap(({ ok, text }): Effect.Effect<Tokens, CloudflareError> => {
      const answer = Schema.decodeUnknownOption(Schema.fromJsonString(TokenResponse))(text);

      if (ok && Option.isSome(answer)) {
        const { access_token, refresh_token, expires_in, scope } = answer.value;

        return Effect.succeed({
          access: access_token,
          refresh: refresh_token ?? null,
          expiresAt: expires_in == null ? null : now + expires_in * 1000,
          scopes: scope?.split(" ").filter((name) => name !== "") ?? known,
        });
      }

      const refused = Schema.decodeUnknownOption(Schema.fromJsonString(Refused))(text);

      return Effect.fail(
        Option.isSome(refused) && refused.value.error === "invalid_grant"
          ? ended
          : new CloudflareError({ message: "Cloudflare did not complete the sign-in. Try again." }),
      );
    }),
  );

export const exchange = (clientId: string, code: string, verifier: string, now: number) =>
  tokens(
    {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: CLOUDFLARE_RETURN_URL,
    },
    SCOPES,
    now,
  );

export const refresh = (
  clientId: string,
  token: string,
  known: ReadonlyArray<string>,
  now: number,
) => tokens({ grant_type: "refresh_token", client_id: clientId, refresh_token: token }, known, now);

export const revoke = (clientId: string, token: string) =>
  post("/revoke", { client_id: clientId, token }).pipe(Effect.asVoid);
