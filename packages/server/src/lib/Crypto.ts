import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

/**
 * AES-GCM for secrets at rest in Durable Object storage. The data key is a
 * 32-byte hex Worker secret. Output is base64 of iv (12 bytes) + ciphertext.
 */
const importKey = (hexKey: Redacted.Redacted<string>) =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new Uint8Array(
        Result.getOrElse(Hex.decode(Redacted.value(hexKey)), () => new Uint8Array(32)),
      ),
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    ),
  );

export const encrypt = (hexKey: Redacted.Redacted<string>, plain: string) =>
  Effect.gen(function* () {
    const key = yield* importKey(hexKey);
    const iv = crypto.getRandomValues(new Uint8Array(12));

    const sealed = yield* Effect.promise(() =>
      crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)),
    );

    const out = new Uint8Array(12 + sealed.byteLength);

    out.set(iv, 0);
    out.set(new Uint8Array(sealed), 12);

    return Base64.encode(out);
  });

export const decrypt = (hexKey: Redacted.Redacted<string>, sealed: string) =>
  Effect.gen(function* () {
    const key = yield* importKey(hexKey);
    const bytes = yield* Effect.fromResult(Base64.decode(sealed));

    const plain = yield* Effect.tryPromise(() =>
      crypto.subtle.decrypt(
        { name: "AES-GCM", iv: new Uint8Array(bytes.slice(0, 12)) },
        key,
        new Uint8Array(bytes.slice(12)),
      ),
    );

    return Redacted.make(new TextDecoder().decode(plain));
  });

/** The plain text, or null when the key does not open it. */
export const opened = (hexKey: Redacted.Redacted<string>, sealed: string) =>
  decrypt(hexKey, sealed).pipe(
    Effect.map(Redacted.value),
    Effect.orElseSucceed(() => null),
  );

export const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) => Hex.encode(new Uint8Array(digest))),
  );

export const newId = (prefix: string) =>
  `${prefix}_${Hex.encode(crypto.getRandomValues(new Uint8Array(10)))}`;

/** Whether two non-empty keys match, without stopping at the first byte that differs. */
export const sameSecret = (a: string, b: string) => {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.byteLength ^ right.byteLength;

  for (let i = 0; i < left.byteLength; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);

  return left.byteLength > 0 && diff === 0;
};
