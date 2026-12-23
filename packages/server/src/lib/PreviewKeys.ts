import type { PreviewKeyKind } from "@farstep/contract/Cloudflare";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";
import * as Crypto from "./Crypto.ts";

/**
 * The keys that previews get in place of production's. A `value` is one test key that all
 * previews share. An `openrouter` key makes keys: each preview gets one of its own, with a
 * spending limit, which ends with the preview.
 */

/** A key as the project keeps it. The value is encrypted. */
export const StoredKey = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["value", "openrouter"]),
  limitUsd: Schema.NullOr(Schema.Number),
  value: Schema.String,
  updatedAt: Schema.Number,
});

export type StoredKey = typeof StoredKey.Type;

/** A key that was made for one preview. */
export const MadeKey = Schema.Struct({
  hash: Schema.String,
  /** Encrypted. */
  value: Schema.String,
  /** The key that made it, so that it can end it too. Encrypted. */
  maker: Schema.String,
  /** When that key was saved: another key or limit makes a new one. */
  madeBy: Schema.Number,
  expiresAt: Schema.Number,
});

export type MadeKey = typeof MadeKey.Type;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A key ends by itself, also when nothing removes it. */
export const KEY_DAYS = 30;

/** A push makes a new key when the old one ends sooner than this. */
export const fresh = (key: MadeKey, now: number) => key.expiresAt - now > 7 * DAY_MS;

export const expiryOf = (now: number) => now + KEY_DAYS * DAY_MS;

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Why a key cannot be saved, or null. */
export const problemOf = (key: {
  readonly name: string;
  readonly kind: PreviewKeyKind;
  readonly value: string;
  readonly limitUsd: number | null;
}) => {
  if (!NAME.test(key.name)) return "Use letters, digits and _ in the name, such as OPENROUTER_KEY.";

  if (key.value.trim() === "") return "Paste the key.";

  return key.kind === "openrouter" && !((key.limitUsd ?? 0) > 0 && (key.limitUsd ?? 0) <= 1000)
    ? "Give a spending limit between 0 and 1,000 US dollars."
    : null;
};

const KEYS = "https://openrouter.ai/api/v1/keys";

const Made = Schema.fromJsonString(
  Schema.Struct({ data: Schema.Struct({ hash: Schema.String }), key: Schema.String }),
);

const call = (method: string, url: string, maker: string, body: string | null) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${maker}`, "content-type": "application/json" },
        body,
      });

      return { status: response.status, text: await response.text() };
    },
    catch: () => new CloudflareError({ message: "OpenRouter did not answer." }),
  });

/** A new OpenRouter key with a spending limit. `label` is only for the owner's list there. */
export const make = (maker: string, label: string, limitUsd: number, expiresAt: number) =>
  call(
    "POST",
    KEYS,
    maker,
    JSON.stringify({
      name: label,
      limit: limitUsd,
      expires_at: new Date(expiresAt).toISOString(),
    }),
  ).pipe(
    Effect.flatMap(({ status, text }) =>
      status === 200 || status === 201
        ? Schema.decodeEffect(Made)(text).pipe(
            Effect.mapError(
              () => new CloudflareError({ message: "OpenRouter's answer had no key." }),
            ),
          )
        : Effect.fail(new CloudflareError({ message: `OpenRouter made no key (${status}).` })),
    ),
    Effect.map(({ data, key }) => ({ hash: data.hash, key })),
  );

/** True when the key is gone. */
const end = (maker: string, hash: string) =>
  call("DELETE", `${KEYS}/${encodeURIComponent(hash)}`, maker, null).pipe(
    Effect.map(({ status }) => status < 300 || status === 404),
    Effect.orElseSucceed(() => false),
  );

/** Ends a key that was made for a preview. What cannot be ended now ends at its own time. */
export const endMade = (dataKey: Redacted.Redacted<string>, made: MadeKey) =>
  Effect.gen(function* () {
    const maker = yield* Crypto.opened(dataKey, made.maker);

    if (maker === null || !(yield* end(maker, made.hash)))
      yield* Effect.logWarning(`preview: test key ${made.hash} not ended`);
  });
