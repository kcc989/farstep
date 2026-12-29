import { passkeyClient } from "@better-auth/passkey/client";
import { AccessLogin, AuthConfig, type OAuthProvider } from "@farstep/contract/User";
import { createAuthClient } from "better-auth/client";
import { magicLinkClient } from "better-auth/client/plugins";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { MeTag, MembersTag, PasskeysTag } from "./Rpc.ts";
import * as Session from "./Session.ts";

/**
 * Sign-in for people: passkeys, magic links and OAuth through better-auth on
 * the Api (under /auth), then a device token for this browser, which every Api
 * call sends from then on (see Session).
 */

const makeClient = (headers: Record<string, string>) =>
  createAuthClient({
    baseURL: `${Session.apiUrl()}/auth`,
    fetchOptions: { credentials: "include", headers },
    plugins: [passkeyClient(), magicLinkClient()],
  });

let client: ReturnType<typeof makeClient> | null = null;

const auth = () => {
  client ??= makeClient(Session.accessHeaders());

  return client;
};

/** Where OAuth and magic links bring the browser back. */
const returnUrl = (hash: string) => `${globalThis.location.origin}/#${hash}`;

const SIGNED_IN = "signed-in";
const FAILED = "sign-in-failed";

const CONNECT_NOTICE = "Sign in here first. Then you can connect the app or the agent.";

const CLAIMED_NOTICE =
  "This Farstep already has an owner, so its claim link does not work any more. Sign in instead.";

const WRONG_CODE_NOTICE =
  "The code in that link was not accepted. Copy the whole link, or paste the code here.";

export class SignInError extends Schema.TaggedError<SignInError>()("SignInError", {
  message: Schema.String,
}) {}

const failWith = (message: string) => new SignInError({ message });

/** What the sign-in page offers. */
export const loadConfig = Effect.tryPromise(() =>
  Session.accessAwareFetch(`${Session.apiUrl()}/auth-config`, {
    headers: Session.accessHeaders(),
  }).then((response) => response.json()),
).pipe(
  Effect.flatMap(Schema.decodeUnknownEffect(AuthConfig)),
  Effect.orElseSucceed((): AuthConfig => ({
    claimed: true,
    needsCode: false,
    passkey: true,
    magicLink: false,
    providers: [],
  })),
);

const TokenBody = Schema.Struct({ token: Schema.String });

const postForToken = (path: string, body: string, init: RequestInit = {}) =>
  Effect.tryPromise({
    try: () =>
      Session.accessAwareFetch(`${Session.apiUrl()}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...Session.accessHeaders() },
        body,
        ...init,
      }).then(async (response) => ({ ok: response.ok, text: await response.text() })),
    catch: () => failWith("Can't reach the server."),
  }).pipe(
    Effect.flatMap(({ ok, text }) =>
      ok
        ? Schema.decodeUnknownEffect(Schema.fromJsonString(TokenBody))(text).pipe(
            Effect.map((value) => value.token),
            Effect.mapError(() => failWith("The server's answer was not understood.")),
          )
        : Effect.fail(failWith(text.trim() || "Sign-in did not finish.")),
    ),
  );

/** Trade the finished sign-in (better-auth's cookie) for this browser's device token. */
const exchange = postForToken("/auth-exchange", "{}", { credentials: "include" }).pipe(
  Effect.tap(Session.adoptToken),
  Effect.asVoid,
);

/** Trade the Cloudflare Access login of this browser for a device token. */
const signInWithAccess = postForToken("/access-exchange", "{}").pipe(
  Effect.tap(Session.adoptToken),
  Effect.asVoid,
);

/** Read the Cloudflare Access login of the person signed in, link this browser's, or unlink it. */
const accessLogin = (method: "GET" | "POST" | "DELETE") =>
  Effect.tryPromise(() =>
    Session.accessAwareFetch(`${Session.apiUrl()}/access-login`, {
      method,
      headers: Session.apiHeaders(),
    }).then((response) => response.json()),
  ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(AccessLogin)));

const fromResult = <A>(
  run: () => Promise<{ error: { message?: string | undefined } | null; data: A }>,
) =>
  Effect.tryPromise({
    try: run,
    catch: () => failWith("Sign-in did not finish."),
  }).pipe(
    Effect.flatMap((result) =>
      result.error === null
        ? Effect.succeed(result.data)
        : Effect.fail(failWith(result.error.message ?? "Sign-in did not finish.")),
    ),
  );

export const signInWithPasskey = fromResult(() => auth().signIn.passkey()).pipe(
  Effect.andThen(exchange),
);

export const sendMagicLink = (email: string) =>
  fromResult(() =>
    auth().signIn.magicLink({
      email: email.trim(),
      callbackURL: returnUrl(SIGNED_IN),
      errorCallbackURL: returnUrl(FAILED),
    }),
  ).pipe(Effect.asVoid);

/** Leaves the page for the provider; the browser comes back to #signed-in. */
export const signInWithProvider = (provider: OAuthProvider) =>
  fromResult(() =>
    auth().signIn.social({
      provider,
      callbackURL: returnUrl(SIGNED_IN),
      errorCallbackURL: returnUrl(FAILED),
    }),
  ).pipe(Effect.asVoid);

/**
 * Add a passkey for the person signed in on this device. Its device token says who, and it must
 * be on every request: better-auth sends the headers given to `addPasskey` only with the last one.
 */
export const addPasskey = (name: string) =>
  fromResult(() =>
    makeClient(Session.apiHeaders()).passkey.addPasskey(
      name.trim() === "" ? {} : { name: name.trim() },
    ),
  ).pipe(Effect.asVoid);

/** The page, on an address where this browser is signed in, that carries the sign-in here. */
export const carryUrl = (from: string) =>
  `${from}/sign-in-on?to=${encodeURIComponent(globalThis.location.origin)}`;

/** The address in this page's `?to=`; null when it is not a web address. */
export const carryTarget = () => {
  const to = new URLSearchParams(globalThis.location.search).get("to") ?? "";

  return URL.canParse(to) && /^https?:$/.test(new URL(to).protocol) ? new URL(to).origin : null;
};

const CodeBody = Schema.Struct({ code: Schema.String });

/**
 * Sign in on another address of this deployment. The server gives a one-time
 * code only for an address it trusts; the other page takes it as an invite.
 */
const signInOn = (origin: string) =>
  Effect.tryPromise({
    try: () =>
      Session.accessAwareFetch(`${Session.apiUrl()}/sign-in-code`, {
        method: "POST",
        headers: { "content-type": "application/json", ...Session.apiHeaders() },
        body: JSON.stringify({ origin }),
      }).then(async (response) => ({ ok: response.ok, text: await response.text() })),
    catch: () => failWith("Can't reach the server."),
  }).pipe(
    Effect.flatMap(({ ok, text }) =>
      ok
        ? Schema.decodeUnknownEffect(Schema.fromJsonString(CodeBody))(text).pipe(
            Effect.mapError(() => failWith("The server's answer was not understood.")),
          )
        : Effect.fail(failWith(text.trim() || "Sign-in did not finish.")),
    ),
    Effect.tap(({ code }) =>
      Effect.sync(() => globalThis.location.assign(`${origin}/#invite=${code}`)),
    ),
    Effect.asVoid,
  );

const takeHash = (pattern: RegExp) => {
  const match = pattern.exec(globalThis.location.hash);

  if (match === null) return null;

  globalThis.history.replaceState(
    null,
    "",
    globalThis.location.pathname + globalThis.location.search,
  );

  return decodeURIComponent(match[1] ?? "");
};

/** A sign-in that the address bar carries: the code of an invite, or null for a finished sign-in. */
export const SignInLink = Schema.Struct({ invite: Schema.NullOr(Schema.String) });

type SignInLink = typeof SignInLink.Type;

/** An invite link (#invite=<code>), or the return from OAuth or a magic link (#signed-in). */
const takeLink = (): SignInLink | null => {
  const invite = takeHash(/^#invite=([^&]+)/);

  return invite !== null || takeHash(/^#(signed-in)/) !== null ? { invite } : null;
};

/** Sign in with a link. Returns a message to show when it failed, else null. */
const finishLink = Effect.fn(function* ({ invite }: SignInLink) {
  if (invite !== null) {
    const token = yield* postForToken("/invite-accept", JSON.stringify({ code: invite })).pipe(
      Effect.orElseSucceed(() => null),
    );

    if (token === null) return "This sign-in link is not valid any more. Get a new one.";

    Session.setToken(token);
    // A new person adds a passkey first, on their account page.
    globalThis.location.replace(Session.waitingConnect() ?? "/settings/account#welcome");

    return null;
  }

  return yield* exchange.pipe(
    Effect.as(null),
    Effect.orElseSucceed(() => "Sign-in did not finish. Try again."),
  );
});

const FAILED_NOTICE =
  "That sign-in did not work. Use the email address an admin invited, or ask them for an invite.";

/* ---------- commands ---------- */

export class LoadSignIn extends Command.Service<LoadSignIn>()("farstep/LoadSignIn", {
  success: AuthConfig,
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => loadConfig));
}

const outcome = (effect: Effect.Effect<void, SignInError>) =>
  effect.pipe(
    Effect.match({
      onSuccess: () => null,
      onFailure: (error) => error.message,
    }),
  );

/** Sign in with a passkey; null on success, else the message to show. */
export class PasskeySignIn extends Command.Service<PasskeySignIn>()("farstep/PasskeySignIn", {
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => outcome(signInWithPasskey)));
}

/** Sign in with the login of Cloudflare Access; null on success, else the message to show. */
export class AccessSignIn extends Command.Service<AccessSignIn>()("farstep/AccessSignIn", {
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(Effect.succeed(() => outcome(signInWithAccess)));
}

/** Null when it did not work, and from a server that is too old to know it. */
export class ChangeAccessLogin extends Command.Service<ChangeAccessLogin>()(
  "farstep/ChangeAccessLogin",
  {
    args: { method: Schema.Literals(["GET", "POST", "DELETE"]) },
    success: Schema.NullOr(AccessLogin),
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ method }) => accessLogin(method).pipe(Effect.orElseSucceed(() => null))),
  );
}

export class MagicLink extends Command.Service<MagicLink>()("farstep/MagicLink", {
  args: { email: Schema.String },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ email }) => outcome(sendMagicLink(email))),
  );
}

export class ProviderSignIn extends Command.Service<ProviderSignIn>()("farstep/ProviderSignIn", {
  args: { provider: Schema.Literals(["github", "google"]) },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ provider }) => outcome(signInWithProvider(provider))),
  );
}

export class AddPasskey extends Command.Service<AddPasskey>()("farstep/AddPasskey", {
  args: { name: Schema.String },
  success: Schema.NullOr(Schema.String),
  invalidates: () => [PasskeysTag, MeTag, MembersTag],
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ name }) => outcome(addPasskey(name))));
}

/** Carry this sign-in to another address; null when the browser is on its way there. */
export class CarrySignIn extends Command.Service<CarrySignIn>()("farstep/CarrySignIn", {
  args: { origin: Schema.String },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ origin }) => outcome(signInOn(origin))));
}

/** Sign in with a link that waited for the person's yes; null on success. */
export class UseLink extends Command.Service<UseLink>()("farstep/UseLink", {
  args: { link: SignInLink },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ link }) => finishLink(link)));
}

/**
 * Where this device stands, after finishing any sign-in the address bar carries. On a device that
 * is signed in, the person decides about `link` first: anyone can send a link to an account of
 * their own, and what is written there after it would be theirs to read.
 */
export class StartSession extends Command.Service<StartSession>()("farstep/StartSession", {
  success: Schema.Struct({
    session: Session.SessionState,
    notice: Schema.NullOr(Schema.String),
    link: Schema.NullOr(SignInLink),
  }),
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.gen(function* () {
        yield* Session.loadServedUrl;

        const { hash } = globalThis.location;
        const claims = hash.includes("claim=");

        if (/^#(?:invite=|signed-in)/.test(hash) && Session.token() !== null) {
          const current = yield* Session.resolveSession;

          // Offline, the link stays in the address bar for the next try.
          if (current === "offline") return { session: current, notice: null, link: null };

          if (current === "ready") return { session: current, notice: null, link: takeLink() };
        }

        const link = takeLink();
        const failed = takeHash(/^#(sign-in-failed)/) === null ? null : FAILED_NOTICE;
        const notice = link === null ? failed : yield* finishLink(link);
        const session = yield* Session.resolveSession;

        if (session === "needs-token") Session.keepConsent();

        const connects = session === "needs-token" && Session.waitingConnect() !== null;

        // A claim link that did not make this browser the owner.
        const unclaimed =
          claims && session === "needs-token"
            ? CLAIMED_NOTICE
            : claims && session === "unclaimed"
              ? WRONG_CODE_NOTICE
              : null;

        return {
          session,
          notice: notice ?? unclaimed ?? (connects ? CONNECT_NOTICE : null),
          link: null,
        };
      }),
    ),
  );
}
