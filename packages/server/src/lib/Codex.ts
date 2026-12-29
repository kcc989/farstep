import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * ChatGPT (Codex) device-code sign-in and token refresh. Provider-specific:
 * used only by the Codex adapter and its Credential DO flow.
 */
const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const AUTH = "https://auth.openai.com";

const UserCode = Schema.Struct({
  device_auth_id: Schema.String,
  user_code: Schema.String,
  interval: Schema.optional(Schema.Union([Schema.Number, Schema.String])),
});

const DeviceToken = Schema.Struct({
  authorization_code: Schema.String,
  code_verifier: Schema.String,
});

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Number,
  id_token: Schema.optional(Schema.String),
});

/** With no limit, a server that never answers holds every turn that waits for the sign-in. */
const ANSWER_MS = 10_000;

/** ChatGPT refused the refresh token: only a new sign-in helps. After other failures, try again. */
export class RefreshRefused extends Schema.TaggedError<RefreshRefused>()("RefreshRefused", {
  status: Schema.Number,
}) {}

const postJson = (url: string, body: string, contentType: string) =>
  Effect.tryPromise(() =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": contentType },
      body,
      // Also for reading the body.
      signal: AbortSignal.timeout(ANSWER_MS),
    }),
  );

export const startDeviceAuth = Effect.gen(function* () {
  const response = yield* postJson(
    `${AUTH}/api/accounts/deviceauth/usercode`,
    JSON.stringify({ client_id: CLIENT_ID }),
    "application/json",
  );

  const json = yield* Effect.tryPromise(() => response.json());
  const code = yield* Schema.decodeUnknownEffect(UserCode)(json);

  return {
    deviceAuthId: code.device_auth_id,
    userCode: code.user_code,
    verificationUrl: `${AUTH}/codex/device`,
    intervalSeconds: Number(code.interval ?? 5),
  };
});

const exchange = (authorizationCode: string, verifier: string) =>
  Effect.gen(function* () {
    const response = yield* postJson(
      `${AUTH}/oauth/token`,
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        code: authorizationCode,
        code_verifier: verifier,
        redirect_uri: `${AUTH}/deviceauth/callback`,
      }).toString(),
      "application/x-www-form-urlencoded",
    );

    return yield* Schema.decodeUnknownEffect(TokenResponse)(
      yield* Effect.tryPromise(() => response.json()),
    );
  });

/** Poll once. `null` while the owner has not finished the sign-in. */
export const pollDeviceAuth = (deviceAuthId: string, userCode: string) =>
  Effect.gen(function* () {
    const response = yield* postJson(
      `${AUTH}/api/accounts/deviceauth/token`,
      JSON.stringify({ device_auth_id: deviceAuthId, user_code: userCode }),
      "application/json",
    );

    if (response.status === 403 || response.status === 404) return null;

    const token = yield* Schema.decodeUnknownEffect(DeviceToken)(
      yield* Effect.tryPromise(() => response.json()),
    );

    const tokens = yield* exchange(token.authorization_code, token.code_verifier);

    return toOAuth(tokens);
  });

export const refresh = (refreshToken: string) =>
  Effect.gen(function* () {
    const response = yield* postJson(
      `${AUTH}/oauth/token`,
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
      }).toString(),
      "application/x-www-form-urlencoded",
    );

    // OAuth answers 400 or 401 for a token that ended. A busy server or a proxy answers the rest.
    if (response.status === 400 || response.status === 401)
      return yield* new RefreshRefused({ status: response.status });

    if (!response.ok) {
      return yield* Effect.fail(new Error(`refresh failed: ${response.status}`));
    }

    return toOAuth(
      yield* Schema.decodeUnknownEffect(TokenResponse)(
        yield* Effect.tryPromise(() => response.json()),
      ),
    );
  });

/** The file `codex login` writes (`$CODEX_HOME/auth.json`), as far as the sign-in needs it. */
const AuthFile = Schema.Struct({
  tokens: Schema.Struct({ refresh_token: Schema.String }),
});

/**
 * Tokens from a `codex login` run on the owner's machine. The refresh token is used at once:
 * that proves it works and gives an access token with a known end.
 */
export const fromAuthFile = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AuthFile))(text).pipe(
    Effect.flatMap((file) => refresh(file.tokens.refresh_token)),
  );

const AccountClaims = Schema.Struct({
  "https://api.openai.com/auth": Schema.optional(
    Schema.Struct({ chatgpt_account_id: Schema.optional(Schema.String) }),
  ),
});

const accountIdOf = (accessToken: string) => {
  const payload = accessToken.split(".")[1] ?? "";

  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(AccountClaims))(
    atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
  );

  return Option.match(decoded, {
    onNone: () => null,
    onSome: (claims) => claims["https://api.openai.com/auth"]?.chatgpt_account_id ?? null,
  });
};

const toOAuth = (tokens: typeof TokenResponse.Type) => ({
  access: tokens.access_token,
  refresh: tokens.refresh_token,
  expires: Date.now() + tokens.expires_in * 1000,
  accountId: accountIdOf(tokens.access_token),
});
