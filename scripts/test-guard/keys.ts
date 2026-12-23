/**
 * Who may start a test deployment, and the key of one.
 *
 * A job on GitHub shows a token that GitHub signs for it: it says the repository and the
 * environment of the job, so no secret is stored there. In return it gets a key that is good for
 * one test deployment and some time.
 */
import * as Schema from "effect/Schema";

export const AUDIENCE = "farstep-test-guard";

const ISSUER = "https://token.actions.githubusercontent.com";

/** Longer than a job that tests may run. */
const KEY_TIME = 100 * 60_000;

/** A job gets one of these only by the rules that the owner set for it on GitHub. */
const ENVIRONMENTS = new Set(["test", "production"]);

const Header = Schema.fromJsonString(
  Schema.Struct({ alg: Schema.Literal("RS256"), kid: Schema.String }),
);

const Claims = Schema.fromJsonString(
  Schema.Struct({
    iss: Schema.Literal(ISSUER),
    aud: Schema.Literal(AUDIENCE),
    exp: Schema.Number,
    nbf: Schema.optional(Schema.Number),
    repository_id: Schema.String,
    environment: Schema.optional(Schema.String),
  }),
);

const Keys = Schema.fromJsonString(
  Schema.Struct({
    keys: Schema.Array(Schema.Struct({ kid: Schema.String, n: Schema.String, e: Schema.String })),
  }),
);

const Key = Schema.fromJsonString(Schema.Struct({ stage: Schema.String, until: Schema.Number }));

type Bytes = Uint8Array<ArrayBuffer>;

const bytesOf = (text: string): Bytes =>
  Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
    char.charCodeAt(0),
  );

const textOf = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

const encode = (text: string): Bytes => new Uint8Array(new TextEncoder().encode(text));

const textIn = (part: string) => new TextDecoder().decode(bytesOf(part));

const publicKeys = async () => (await fetch(`${ISSUER}/.well-known/jwks`)).text();

/** Why the job may not start a test, or null when it may. */
export const jobRefusal = async (
  token: string,
  repositoryId: string,
  now = Date.now(),
  readKeys = publicKeys,
): Promise<string | null> => {
  try {
    const [head = "", body = "", signature = "", ...more] = token.split(".");

    if (more.length > 0) return "GitHub's token cannot be read";

    const { kid } = Schema.decodeUnknownSync(Header)(textIn(head));
    const { keys } = Schema.decodeUnknownSync(Keys)(await readKeys());
    const jwk = keys.find((key) => key.kid === kid);

    if (jwk === undefined) return "GitHub did not sign the token";

    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e },
      algorithm,
      false,
      ["verify"],
    );

    if (
      !(await crypto.subtle.verify(algorithm, key, bytesOf(signature), encode(`${head}.${body}`)))
    )
      return "GitHub did not sign the token";

    const claims = Schema.decodeUnknownSync(Claims)(textIn(body));
    const seconds = now / 1000;

    if (claims.exp < seconds || (claims.nbf ?? 0) > seconds + 60)
      return "GitHub's token is not valid now";

    if (repositoryId === "" || claims.repository_id !== repositoryId)
      return "the job is of another repository";

    return ENVIRONMENTS.has(claims.environment ?? "")
      ? null
      : 'the job has no GitHub environment "test" or "production"';
  } catch {
    return "GitHub's token cannot be read";
  }
};

const signer = (secret: string) =>
  crypto.subtle.importKey("raw", encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

export const signStage = async (secret: string, stage: string, now = Date.now()) => {
  const body = textOf(encode(JSON.stringify({ stage, until: now + KEY_TIME })));
  const signature = await crypto.subtle.sign("HMAC", await signer(secret), encode(body));

  return `${body}.${textOf(new Uint8Array(signature))}`;
};

/** The test deployment that a key is for; null when the key is not good. */
export const stageOf = async (secret: string, key: string, now = Date.now()) => {
  const [body = "", signature = ""] = key.split(".");

  try {
    const good = await crypto.subtle.verify(
      "HMAC",
      await signer(secret),
      bytesOf(signature),
      encode(body),
    );

    if (!good) return null;

    const { stage, until } = Schema.decodeUnknownSync(Key)(textIn(body));

    return until > now ? stage : null;
  } catch {
    return null;
  }
};
