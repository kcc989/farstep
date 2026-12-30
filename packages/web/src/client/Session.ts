import { CONSENT_PAGE } from "@farstep/contract/OutsideAgent";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { endSubscription } from "./PushWorker.ts";

const TOKEN_KEY = "farstep.token";
const API_KEY = "farstep.api";
const ACCESS_ID_KEY = "farstep.accessId";
const ACCESS_SECRET_KEY = "farstep.accessSecret";

let served = "";
let direct = "";

const trimSlash = (url: string) => url.replace(/\/$/, "");

/** The Api Worker's URL: a saved override, else the build's (desktop and mobile shells), else the one the web Worker serves. */
export const apiUrl = () =>
  trimSlash(globalThis.localStorage.getItem(API_KEY) ?? import.meta.env.VITE_API_URL ?? served);

/**
 * The Api Worker's own origin, for the MCP Apps sandbox. It must not be the web
 * app's origin, so it stays direct when the browser reaches the Api through /api.
 */
export const sandboxUrl = () => (direct === "" ? apiUrl() : direct);

const ServedConfig = Schema.Struct({
  apiUrl: Schema.String,
  sandboxUrl: Schema.optional(Schema.String),
});

const originOf = (url: string) =>
  URL.canParse(url, globalThis.location.href)
    ? new URL(url, globalThis.location.href).origin
    : url.trim();

/** What this device signs in with. It belongs to one server. */
const SIGN_IN_KEYS = [TOKEN_KEY, ACCESS_ID_KEY, ACCESS_SECRET_KEY];

/** Where the sign-in of a server waits while this device uses another one. */
const waitingKey = (key: string, origin: string) => `${key}@${origin}`;

/**
 * Learn the Api Worker's URL from the web Worker when nothing else names it.
 * The web Worker serves the Api on its own origin (/api), so a Cloudflare Access
 * sign-in on the web app covers the Api too. A saved override that names the
 * Api's direct URL is dropped: behind Access the browser cannot call it.
 */
export const loadServedUrl = Effect.gen(function* () {
  if (import.meta.env.VITE_API_URL !== undefined) return;

  // The answer is the same as long as the page is open. One that failed is asked for again.
  if (served === "") {
    const response = yield* Effect.tryPromise(() => fetch("/config.json"));
    const body = yield* Effect.tryPromise(() => response.json());
    const config = yield* Schema.decodeUnknownEffect(ServedConfig)(body);

    served = new URL(config.apiUrl, globalThis.location.origin).href;
    direct = trimSlash(config.sandboxUrl ?? "");
  }

  const saved = globalThis.localStorage.getItem(API_KEY);

  if (saved !== null && direct !== "" && trimSlash(saved.trim()) === direct) {
    globalThis.localStorage.removeItem(API_KEY);

    // Both addresses are this deployment, so a sign-in that waits for this one is right again.
    for (const key of SIGN_IN_KEYS) {
      const waiting = waitingKey(key, originOf(apiUrl()));
      const mine = globalThis.localStorage.getItem(waiting);

      if (mine !== null && globalThis.localStorage.getItem(key) === null)
        globalThis.localStorage.setItem(key, mine);

      globalThis.localStorage.removeItem(waiting);
    }
  }
}).pipe(Effect.ignore);

/**
 * Let the app's frames open only the MCP Apps sandbox. An artifact's page is
 * in the frame itself (srcdoc), so this stops a page from going to another
 * address with what it read through the bridge: its own policy cannot.
 */
export const lockFrames = () => {
  const policy = document.createElement("meta");

  policy.httpEquiv = "Content-Security-Policy";
  policy.content = `frame-src ${new URL(sandboxUrl(), globalThis.location.href).origin}`;
  document.head.appendChild(policy);
};

/**
 * Cloudflare Access service token headers. Apps outside the browser (desktop,
 * mobile) send them so Access lets them reach the Api; empty when unset.
 */
export const accessHeaders = (): Record<string, string> => {
  const id = globalThis.localStorage.getItem(ACCESS_ID_KEY) ?? "";
  const secret = globalThis.localStorage.getItem(ACCESS_SECRET_KEY) ?? "";

  return id === "" || secret === ""
    ? {}
    : { "cf-access-client-id": id, "cf-access-client-secret": secret };
};

export const accessClientId = () => globalThis.localStorage.getItem(ACCESS_ID_KEY) ?? "";

/** Save or clear (both empty) this device's Access service token. */
export const setAccessToken = (id: string, secret: string) => {
  if (id.trim() === "") {
    globalThis.localStorage.removeItem(ACCESS_ID_KEY);
    globalThis.localStorage.removeItem(ACCESS_SECRET_KEY);

    return;
  }

  globalThis.localStorage.setItem(ACCESS_ID_KEY, id.trim());

  if (secret.trim() !== "") globalThis.localStorage.setItem(ACCESS_SECRET_KEY, secret.trim());
};

const RELOAD_KEY = "farstep.accessReload";

/**
 * Reload so Cloudflare Access can sign the browser in again. At most once a
 * minute, so a sign-in that keeps failing never loops.
 */
const signInAgain = () => {
  const last = Number(globalThis.sessionStorage.getItem(RELOAD_KEY) ?? "0");

  if (Date.now() - last < 60_000) return;

  globalThis.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  globalThis.location.reload();
};

/** Sent when the server got another version than the one this page came with. */
export const NEW_VERSION = "farstep-new-version";

let version: string | null = null;

export const isOutdated = { now: false };

export const noteVersion = (seen: string | undefined) => {
  if (seen === undefined || seen === version) return;

  if (version !== null && !isOutdated.now) {
    isOutdated.now = true;
    globalThis.dispatchEvent(new Event(NEW_VERSION));
  }

  version ??= seen;
};

/** Sent when the server says that a restore replaces its data now. */
export const RESTORING = "farstep-restoring";

export const noteRestoring = () => globalThis.dispatchEvent(new Event(RESTORING));

/**
 * fetch for Api calls. When the Access sign-in has run out, Access answers an
 * Api call on this origin with a redirect to its login page, which the browser
 * would block as a cross-origin call. Not following it shows the expiry, and a
 * reload takes the browser through the login and back.
 */
const fetchFollowingAccess = (input: RequestInfo | URL, init?: RequestInit) =>
  globalThis.fetch(input, { ...init, redirect: "manual" }).then((response) => {
    const sameOrigin = new URL(apiUrl() || "/", globalThis.location.href).origin;

    if (response.type === "opaqueredirect" && sameOrigin === globalThis.location.origin)
      signInAgain();

    return response;
  });

// Object.assign keeps fetch's own members (Bun's types declare one) on the wrapper.
export const accessAwareFetch: typeof globalThis.fetch = Object.assign(
  fetchFollowingAccess,
  globalThis.fetch,
);

/** Headers for every Api request: the owner token, plus Access headers when set. */
export const apiHeaders = (bearer: string = token() ?? "") => ({
  authorization: `Bearer ${bearer}`,
  ...accessHeaders(),
});

/**
 * Point this device at another server. The sign-in of the server before stays here for the way
 * back, and never goes to the new one: this can be the only copy of the owner token.
 */
export const setApiUrl = (url: string) => {
  const { localStorage } = globalThis;
  const before = originOf(apiUrl());
  const next = originOf(trimSlash(url.trim()));

  // The Api's own address, which this page's server names, is the same deployment.
  const ours = direct === "" ? [] : [originOf(served), originOf(direct)];

  if (next !== before && !(ours.includes(next) && ours.includes(before)))
    for (const key of SIGN_IN_KEYS) {
      const mine = localStorage.getItem(key);
      const theirs = localStorage.getItem(waitingKey(key, next));

      if (mine !== null) localStorage.setItem(waitingKey(key, before), mine);

      if (theirs === null) localStorage.removeItem(key);
      else localStorage.setItem(key, theirs);

      localStorage.removeItem(waitingKey(key, next));
    }

  localStorage.setItem(API_KEY, url.trim());
};

export const token = () => globalThis.localStorage.getItem(TOKEN_KEY);

export const setToken = (value: string) => globalThis.localStorage.setItem(TOKEN_KEY, value.trim());

export const clearToken = () => globalThis.localStorage.removeItem(TOKEN_KEY);

/** Names this server and token without holding the token; null when signed out. */
export const owner = () => {
  const current = token();

  return current === null ? null : String(Hash.string(`${apiUrl()} ${current}`));
};

/** The database of the kept messages (Transcripts.ts). */
export const TRANSCRIPTS = "farstep.transcripts";

/** What the keys of the kept answers have in them (Kept.ts). */
export const KEPT = "farstep.kept.";

export const keptKeys = () =>
  Object.keys(globalThis.localStorage).filter((key) => key.includes(KEPT));

/** The page that waits for a sign-in: the Mac app's (worker.ts), or that of an outside agent. */
const CONNECT_KEY = "farstep.connect";

/** The app waits this long for the browser (browser.rs, TIMEOUT), and an agent about as long. */
const CONNECT_WAITS = 10 * 60_000;

const WaitingConnect = Schema.fromJsonString(
  Schema.Struct({ path: Schema.String, at: Schema.Number }),
);

/** The connect page's address in what it saved; null when there is none or the app stopped waiting. */
export const connectPathOf = (saved: string | null, now: number) =>
  Schema.decodeUnknownOption(WaitingConnect)(saved).pipe(
    Option.filter(
      ({ path, at }) =>
        (path.startsWith("/connect?") || path.startsWith(`${CONSENT_PAGE}?`)) &&
        now - at < CONNECT_WAITS,
    ),
    Option.map(({ path }) => path),
    Option.getOrNull,
  );

/** The connect page that waits for this browser's sign-in, or null. */
export const waitingConnect = () =>
  connectPathOf(globalThis.localStorage.getItem(CONNECT_KEY), Date.now());

/** An outside agent opened this browser with no sign-in here: its page comes back after one. */
export const keepConsent = () => {
  const { pathname, search } = globalThis.location;

  if (pathname === CONSENT_PAGE && search !== "")
    globalThis.localStorage.setItem(
      CONNECT_KEY,
      JSON.stringify({ path: `${pathname}${search}`, at: Date.now() }),
    );
};

/** After a sign-in: back to the connect page, when one waits for it. */
const continueConnect = Effect.suspend(() => {
  const path = waitingConnect();

  globalThis.localStorage.removeItem(CONNECT_KEY);

  if (path === null) return Effect.void;

  globalThis.location.replace(path);

  return Effect.never;
});

/**
 * Sign in with a new token. In place of another one the page starts again: it
 * still holds what the other token could read.
 */
export const adoptToken = (value: string) =>
  Effect.suspend(() => {
    const before = token();

    setToken(value);

    if (waitingConnect() !== null || before === null || before === token()) return continueConnect;

    globalThis.location.reload();

    return Effect.never;
  });

export const SessionState = Schema.Literals(["ready", "unclaimed", "needs-token", "offline"]);

export type SessionState = typeof SessionState.Type;

const newToken = () => Hex.encode(crypto.getRandomValues(new Uint8Array(32)));

const post = (path: string, bearer: string, claimCode = "") => {
  const headers: Record<string, string> = apiHeaders(bearer);

  if (claimCode !== "") headers["x-claim-code"] = claimCode;

  return Effect.tryPromise(() =>
    accessAwareFetch(`${apiUrl()}${path}`, { method: "POST", headers }),
  );
};

/**
 * The claim code from a claim link (`/#claim=<code>`), which `bun run setup`
 * prints for a new deployment. Read once, then taken off the address bar.
 */
const claimCodeFromLink = () => {
  const match = /(?:^#|&)claim=([^&]+)/.exec(globalThis.location.hash);

  if (match === null) return "";

  globalThis.history.replaceState(
    null,
    "",
    globalThis.location.pathname + globalThis.location.search,
  );

  return decodeURIComponent(match[1] ?? "");
};

/** Claim a new deployment with a fresh token. True when this device is now the owner. */
const claimWith = (claimCode: string) =>
  Effect.gen(function* () {
    const fresh = newToken();
    const result = yield* post("/claim", fresh, claimCode);

    if (!result.ok) return false;

    setToken(fresh);
    yield* continueConnect;

    return true;
  });

/**
 * Where this device stands. With no token on a fresh deployment, it claims the
 * deployment with a new token. A claimed deployment needs the owner's token.
 */
export const resolveSession = Effect.gen(function* () {
  yield* loadServedUrl;

  const linkCode = claimCodeFromLink();

  const current = token();

  if (current !== null) {
    const check = yield* post("/claim", current);

    if (check.ok) return "ready" as const;

    return "needs-token" as const;
  }

  const claimed = yield* Effect.tryPromise(() =>
    accessAwareFetch(`${apiUrl()}/claimed`, { headers: accessHeaders() }),
  ).pipe(
    Effect.flatMap((response) => Effect.tryPromise(() => response.json())),
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Struct({ claimed: Schema.Boolean, needsCode: Schema.optional(Schema.Boolean) }),
      ),
    ),
  );

  if (claimed.claimed) return "needs-token" as const;

  // A deployment that wants a claim code and has none from a link asks for it.
  if (claimed.needsCode === true && linkCode === "") return "unclaimed" as const;

  if (yield* claimWith(linkCode)) return "ready" as const;

  return claimed.needsCode === true ? ("unclaimed" as const) : ("needs-token" as const);
}).pipe(Effect.orElseSucceed(() => "offline" as const));

/** Claim a new deployment with the claim code that setup printed. */
export const useClaimCode = (code: string) =>
  claimWith(code.trim()).pipe(Effect.orElseSucceed(() => false));

/** Use a token from another device. True when the deployment accepts it. */
export const useToken = (value: string) =>
  post("/claim", value.trim()).pipe(
    Effect.tap((response) => (response.ok ? adoptToken(value) : Effect.void)),
    Effect.map((response) => response.ok),
    Effect.orElseSucceed(() => false),
  );

/** Find where this device stands; claims a fresh deployment. */
export class CheckSession extends Command.Service<CheckSession>()("farstep/CheckSession", {
  success: SessionState,
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => resolveSession));
}

/** Sign this device in with the owner token from another device. */
export class UseToken extends Command.Service<UseToken>()("farstep/UseToken", {
  args: { token: Schema.String, claimCode: Schema.Boolean },
  success: Schema.Boolean,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ token: value, claimCode }) =>
      claimCode ? useClaimCode(value) : useToken(value),
    ),
  );
}

/** Forget the token on this device and start over. */
export const SignOut = Command.make("farstep/SignOut", {}, () =>
  Effect.promise(async () => {
    // Nobody is signed in here after this, so nobody's threads may show.
    await endSubscription().catch(() => undefined);
    clearToken();

    for (const key of keptKeys()) globalThis.localStorage.removeItem(key);

    // It waits for the page's open connections; the next start clears what is left.
    globalThis.indexedDB.deleteDatabase(TRANSCRIPTS);
    globalThis.location.assign("/");
  }),
);

/** Save this device's Access service token, then reload so every client uses it. */
export const SaveAccessToken = Command.make(
  "farstep/SaveAccessToken",
  { args: { id: Schema.String, secret: Schema.String } },
  ({ id, secret }) =>
    Effect.sync(() => {
      setAccessToken(id, secret);
      globalThis.location.reload();
    }),
);

/** Point this device at another server, then reload. */
export const SaveApiUrl = Command.make(
  "farstep/SaveApiUrl",
  { args: { url: Schema.String } },
  ({ url }) =>
    Effect.sync(() => {
      setApiUrl(url);
      globalThis.location.reload();
    }),
);
