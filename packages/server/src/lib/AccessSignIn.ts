import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { getSetting, member, members, mintDevice, putSetting, type SqlLike } from "./Auth.ts";

/**
 * Sign-in with the login of Cloudflare Access, for a deployment that has Access in front of it.
 * Access puts a signed token on each request that it lets through. A login is linked to a person
 * while they are signed in here: by itself when it is surely theirs (`adopt`), else in Settings >
 * Account. From then on it signs them in on any browser. A login that is not linked opens the
 * outer gate and no more.
 */

export const ACCESS_HEADER = "cf-access-jwt-assertion";

/** Who Access let through. */
export interface AccessLogin {
  /** The team that signed the token: https://<team>.cloudflareaccess.com. */
  readonly issuer: string;
  /** The Access application, so a token for another app of the same team does not count. */
  readonly audience: ReadonlyArray<string>;
  readonly subject: string;
  readonly email: string;
}

/** The keys are read from this address, so it must be one of Cloudflare's. */
const ISSUER = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;

const RS256 = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

const Head = Schema.fromJsonString(
  Schema.Struct({ alg: Schema.Literal("RS256"), kid: Schema.String }),
);

const Claims = Schema.fromJsonString(
  Schema.Struct({
    iss: Schema.String,
    aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
    exp: Schema.Number,
    nbf: Schema.optional(Schema.Number),
    // Both are empty for a service token, which is an app and not a person.
    sub: Schema.NonEmptyString,
    email: Schema.NonEmptyString,
  }),
);

const Certs = Schema.Struct({
  keys: Schema.Array(Schema.Struct({ kid: Schema.String, n: Schema.String, e: Schema.String })),
});

const json = (part: string) => Result.getOrElse(Base64Url.decodeString(part), () => "");

/** The person in an Access token that is valid now, else null. */
export const verify = async (jwt: string): Promise<AccessLogin | null> => {
  const [head = "", body = "", signature = "", ...rest] = jwt.split(".");
  const header = Option.getOrNull(Schema.decodeUnknownOption(Head)(json(head)));
  const claims = Option.getOrNull(Schema.decodeUnknownOption(Claims)(json(body)));
  const signed = Result.getOrNull(Base64Url.decode(signature));

  if (
    header === null ||
    claims === null ||
    signed === null ||
    rest.length > 0 ||
    !ISSUER.test(claims.iss) ||
    claims.exp * 1000 <= Date.now() ||
    // The clocks can differ a little.
    (claims.nbf ?? 0) * 1000 > Date.now() + 60_000
  )
    return null;

  try {
    const response = await fetch(`${claims.iss}/cdn-cgi/access/certs`, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });

    const { keys } = Schema.decodeUnknownSync(Certs)(await response.json());
    const found = keys.find(({ kid }) => kid === header.kid);

    if (found === undefined) return null;

    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: found.n, e: found.e },
      RS256,
      false,
      ["verify"],
    );

    const valid = await crypto.subtle.verify(
      RS256,
      key,
      Uint8Array.from(signed),
      new TextEncoder().encode(`${head}.${body}`),
    );

    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    issuer: claims.iss,
    audience: [claims.aud].flat(),
    subject: claims.sub,
    email: claims.email,
  };
};

/* ---------- the links, in the Users object ---------- */

/** The address of the Access login that this person linked, or null. */
export const linked = (sql: SqlLike, userId: string) => {
  const row = sql.exec(`select "email" from "accessLogin" where "userId" = ?`, userId).toArray()[0];

  return row === undefined ? null : String(row["email"]);
};

const offKey = (userId: string) => `access-off:${userId}`;

/** Turn it off. It stays off until the person turns it on again. */
export const unlink = (sql: SqlLike, userId: string) => {
  sql.exec(`delete from "accessLogin" where "userId" = ?`, userId);
  putSetting(sql, offKey(userId), "1");
};

/** One login for each person. A login that another person here linked before is theirs no more. */
export const link = (sql: SqlLike, userId: string, login: AccessLogin) => {
  const [audience] = login.audience;

  if (audience === undefined) return;

  putSetting(sql, offKey(userId), null);
  sql.exec(`delete from "accessLogin" where "userId" = ?`, userId);
  sql.exec(
    `insert or replace into "accessLogin" ("issuer", "audience", "subject", "email", "userId") values (?, ?, ?, ?, ?)`,
    login.issuer,
    audience,
    login.subject,
    login.email,
    userId,
  );
};

/** The person who linked this login, or null. */
export const personOf = (sql: SqlLike, login: AccessLogin) => {
  for (const audience of login.audience) {
    const row = sql
      .exec(
        `select "userId" from "accessLogin" where "issuer" = ? and "audience" = ? and "subject" = ?`,
        login.issuer,
        audience,
        login.subject,
      )
      .toArray()[0];

    const userId = row === undefined ? "" : String(row["userId"]);

    if (userId !== "" && member(sql, userId) !== null) return userId;
  }

  return null;
};

/** Whether a login can be linked to this person by itself: none is, and they did not turn it off. */
export const isOpen = (sql: SqlLike, userId: string) =>
  linked(sql, userId) === null && getSetting(sql, offKey(userId)) === null;

/**
 * Link the login that a signed-in device of this person came with, so that their next phone needs
 * no other device. Only when it is surely theirs: they are the only person here, or it has their
 * email address. A person can also be signed in on a browser with the login of another one, such
 * as an admin who opens the invite of someone else.
 */
export const adopt = (sql: SqlLike, userId: string, login: AccessLogin) => {
  const people = members(sql);
  const email = people.find(({ id }) => id === userId)?.email.toLowerCase();

  const theirs =
    email !== undefined && (people.length === 1 || email === login.email.toLowerCase());

  if (theirs && isOpen(sql, userId) && personOf(sql, login) === null) link(sql, userId, login);
};

/** A device token for the person who linked this login, or null when nobody did. */
export const signIn = async (sql: SqlLike, login: AccessLogin, deviceName: string) => {
  const userId = personOf(sql, login);

  return userId === null ? null : mintDevice(sql, userId, deviceName);
};
