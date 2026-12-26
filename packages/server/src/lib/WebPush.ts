import type { Notification } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * Web Push: a notification that reaches a browser or a phone while Farstep is closed. The browser
 * gives an address at its maker's push service. We encrypt for that browser alone (RFC 8291), so the
 * service cannot read the text, and sign each request with our own key (VAPID, RFC 8292).
 */

/** The makers' push services. The address comes from a client, so nothing else is called. */
const SERVICES = [
  "fcm.googleapis.com",
  "jmt17.google.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
];

export const isPushService = (endpoint: string) => {
  const url = URL.parse(endpoint);

  return (
    url !== null &&
    url.protocol === "https:" &&
    url.port === "" &&
    SERVICES.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
  );
};

/** Where one browser gets its notifications: what `PushSubscription` holds, in base64url. */
export interface PushTarget {
  readonly endpoint: string;
  /** The browser's public key, a point on P-256. */
  readonly p256dh: string;
  /** A secret that the browser shares only with us. */
  readonly auth: string;
}

/** Our signing key as the browser wants it, and the private half as a JWK. */
export const PushKey = Schema.Struct({ publicKey: Schema.String, privateJwk: Schema.String });

export type PushKey = typeof PushKey.Type;

const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
const ES256 = { name: "ECDSA", namedCurve: "P-256" } as const;

type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);

const bytesOf = (text: string) =>
  new Uint8Array(Result.getOrElse(Base64Url.decode(text), () => new Uint8Array(0)));

const joined = (...parts: ReadonlyArray<Bytes>) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;

  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }

  return out;
};

/** Whether the keys have the sizes that the encryption needs. */
export const isPushTarget = ({ endpoint, p256dh, auth }: PushTarget) =>
  isPushService(endpoint) && bytesOf(p256dh).length === 65 && bytesOf(auth).length === 16;

const pairOf = async (algorithm: typeof P256 | typeof ES256, uses: Array<KeyUsage>) => {
  // SAFETY: an EC algorithm makes a pair, never one key.
  const pair = (await crypto.subtle.generateKey(algorithm, true, uses)) as CryptoKeyPair;
  // SAFETY: only the format "jwk" gives something else than bytes.
  const raw = (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer;

  return { privateKey: pair.privateKey, publicRaw: new Uint8Array(raw) };
};

export const newPushKey = async (): Promise<PushKey> => {
  const { privateKey, publicRaw } = await pairOf(ES256, ["sign", "verify"]);

  return {
    publicKey: Base64Url.encode(publicRaw),
    privateJwk: JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)),
  };
};

const derived = async (secret: Bytes, salt: Bytes, info: Bytes, bytes: number) => {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);

  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
};

const RECORD_BYTES = 4096;

/** What a message is encrypted with, new for each one. A test gives those of the RFC. */
export interface Ephemeral {
  readonly salt: Bytes;
  readonly privateKey: CryptoKey;
  readonly publicRaw: Bytes;
}

/** The body of the request: one `aes128gcm` record that only this browser can open. */
export const encryptFor = async (target: PushTarget, text: string, given?: Ephemeral) => {
  const { salt, privateKey, publicRaw } = given ?? {
    salt: crypto.getRandomValues(new Uint8Array(16)),
    ...(await pairOf(P256, ["deriveBits"])),
  };

  const browserRaw = bytesOf(target.p256dh);
  const browserKey = await crypto.subtle.importKey("raw", browserRaw, P256, false, []);

  const agreement = { name: "ECDH", public: browserKey };
  const shared = new Uint8Array(await crypto.subtle.deriveBits(agreement, privateKey, 256));

  const secret = await derived(
    shared,
    bytesOf(target.auth),
    joined(utf8("WebPush: info\0"), browserRaw, publicRaw),
    32,
  );

  const [content, nonce] = await Promise.all([
    derived(secret, salt, utf8("Content-Encoding: aes128gcm\0"), 16),
    derived(secret, salt, utf8("Content-Encoding: nonce\0"), 12),
  ]);

  const key = await crypto.subtle.importKey("raw", content, "AES-GCM", false, ["encrypt"]);

  // The byte 2 ends the text of the last record.
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    key,
    joined(utf8(text), new Uint8Array([2])),
  );

  const size = new Uint8Array(4);

  new DataView(size.buffer).setUint32(0, RECORD_BYTES);

  return joined(salt, size, new Uint8Array([publicRaw.length]), publicRaw, new Uint8Array(sealed));
};

/** Push services want an address of who sends. */
const CONTACT = "https://farstep.dev";
const TOKEN_S = 12 * 60 * 60;

/** The `authorization` header for one push service. */
export const authorizationFor = async (key: PushKey, endpoint: string, nowMs: number) => {
  // SAFETY: `newPushKey` made this text from a JWK.
  const jwk = JSON.parse(key.privateJwk) as JsonWebKey;
  const signer = await crypto.subtle.importKey("jwk", jwk, ES256, false, ["sign"]);

  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + TOKEN_S,
    sub: CONTACT,
  };

  const unsigned = [{ typ: "JWT", alg: "ES256" }, claims]
    .map((part) => Base64Url.encode(JSON.stringify(part)))
    .join(".");

  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signer,
    utf8(unsigned),
  );

  return `vapid t=${unsigned}.${Base64Url.encode(new Uint8Array(signature))}, k=${key.publicKey}`;
};

const cut = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text;

/** What the service worker reads (`packages/web/public/sw.js`). A push takes at most 4 KB. */
export const pushText = ({ id, title, body, projectId, threadId }: Notification) =>
  JSON.stringify({
    id,
    title: cut(title, 200),
    body: cut(body, 600),
    path: `/p/${projectId}/t/${threadId}`,
  });

/** A phone that is off gets it within a day. Later it is old news. */
const KEEP_S = 24 * 60 * 60;

/**
 * Sends one notification. "gone": the browser ended the subscription, so it can be forgotten.
 * Any other failure loses only this one: it is in the inbox too.
 */
export const send = (key: PushKey, target: PushTarget, notification: Notification) =>
  Effect.tryPromise(async (signal): Promise<"sent" | "gone" | "failed"> => {
    const [body, authorization] = await Promise.all([
      encryptFor(target, pushText(notification)),
      authorizationFor(key, target.endpoint, Date.now()),
    ]);

    const response = await fetch(target.endpoint, {
      method: "POST",
      headers: {
        authorization,
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        ttl: String(KEEP_S),
        urgency: "high",
      },
      body,
      redirect: "manual",
      signal,
    });

    await response.body?.cancel();

    if (response.status === 404 || response.status === 410) return "gone";

    return response.ok ? "sent" : "failed";
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => "failed" as const),
  );
