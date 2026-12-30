import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";
import * as Result from "effect/Result";

/**
 * Sealed values (`Crypto.encrypt`) from another deployment get this one's seal. Which values are
 * sealed is not written down anywhere, so each text that can be one is tried: AES-GCM opens only
 * what its own key sealed, so nothing else can change by mistake.
 */

/** An escape of JSON first (also one in a text in a text), so that its letter is in no sealed value. */
const CANDIDATE = /\\+(?:u[\da-f]{4}|["/bfnrt])?|[A-Za-z0-9+/]{38,}={0,2}/gi;

/** An IV of 12 bytes and a tag of 16. */
const LEAST = 28;

const importKey = (hex: string) =>
  crypto.subtle.importKey(
    "raw",
    new Uint8Array(Result.getOrThrow(Hex.decode(hex))),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );

/** `from` and `to` are data keys (lib/Keys.ts), `text` is lines of lib/StorageCopy.ts. */
export const reseal = async (from: string, to: string, text: string) => {
  if (from === to) return text;

  const [old, own] = await Promise.all([importKey(from), importKey(to)]);
  const out: Array<string> = [];
  let done = 0;

  for (const match of text.matchAll(CANDIDATE)) {
    const [found] = match;

    if (found.startsWith("\\") || found.length % 4 !== 0) continue;

    const bytes = Result.getOrNull(Base64.decode(found));

    if (bytes === null || bytes.length < LEAST) continue;

    const plain = await crypto.subtle
      .decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, old, bytes.slice(12))
      .catch(() => null);

    if (plain === null) continue;

    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, own, plain);
    const next = new Uint8Array(12 + sealed.byteLength);

    next.set(iv, 0);
    next.set(new Uint8Array(sealed), 12);
    out.push(text.slice(done, match.index), Base64.encode(next));
    done = match.index + found.length;
  }

  out.push(text.slice(done));

  return out.join("");
};
