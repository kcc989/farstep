import { passkey } from "@better-auth/passkey";
import type { Member, OAuthProvider, Role } from "@farstep/contract/User";
import { betterAuth } from "better-auth";
import { magicLink } from "better-auth/plugins";

/**
 * Sign-in for the people of one deployment, by better-auth, on the SQLite
 * storage of the Users Durable Object. better-auth runs the sign-in methods
 * (passkey, magic link, OAuth). A finished sign-in is traded for a device
 * token (see exchange), which every client then sends as its bearer token, so
 * the apps and the CLI work the same way as the browser.
 */

/** The part of a Durable Object's SqlStorage cursor this module reads. */
export interface SqlCursorLike {
  toArray(): Array<Record<string, SqlStorageValue>>;
  readonly rowsWritten: number;
}

/** The part of SqlStorage this module uses, so tests can run it on node:sqlite. */
export interface SqlLike {
  exec(query: string, ...bindings: Array<SqlStorageValue>): SqlCursorLike;
}

/** A bound value as SQLite stores it: booleans as 0/1, dates as ISO text. */
const toSql = (value: Bindable): SqlStorageValue => {
  if (value === undefined || value === null) return null;

  if (value === true) return 1;

  if (value === false) return 0;

  if (value instanceof Date) return value.toISOString();

  if (value instanceof Uint8Array) return Uint8Array.from(value).buffer;

  if (value instanceof ArrayBuffer) return value;

  if (Number.isFinite(value) || value === Number(value)) return Number(value);

  return String(value);
};

// The values Kysely binds for better-auth's queries.
type Bindable =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | Date
  | ArrayBuffer
  | Uint8Array;

interface D1ResultLike<T> {
  readonly results: Array<T>;
  readonly meta: { readonly changes: number; readonly last_row_id: number };
}

/**
 * A D1-shaped view of SqlStorage. better-auth's Kysely adapter speaks D1
 * (prepare, bind, all, batch); a Durable Object's SQLite answers at once, so
 * each call is synchronous under its Promise.
 */
class Statement {
  constructor(
    private readonly sql: SqlLike,
    readonly query: string,
    readonly params: ReadonlyArray<Bindable>,
  ) {}

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- better-auth's D1Database type binds unknown values.
  bind(...values: Array<unknown>) {
    // SAFETY: Kysely binds only the scalar values Bindable lists.
    return new Statement(this.sql, this.query, values as Array<Bindable>);
  }

  run<T>(): D1ResultLike<T> {
    const cursor = this.sql.exec(this.query, ...this.params.map(toSql));
    const rows = cursor.toArray();

    // SAFETY: the caller names the row type of its own query, as with D1.
    return { results: rows as Array<T>, meta: { changes: cursor.rowsWritten, last_row_id: 0 } };
  }

  all<T = Record<string, SqlStorageValue>>() {
    return Promise.resolve(this.run<T>());
  }
}

export const d1Of = (sql: SqlLike) => ({
  prepare: (query: string) => new Statement(sql, query, []),
  batch: <T>(statements: Array<Statement>) =>
    Promise.resolve(statements.map((item) => item.run<T>())),
  exec: (query: string) => {
    sql.exec(query);

    return Promise.resolve({ count: 1, duration: 0 });
  },
});

/**
 * better-auth's tables (from its migration generator, for passkey, magic link
 * and database rate limits), then this deployment's own: members (role and
 * space), device tokens, invites, outside agents (OutsideAgents.ts), Cloudflare Access logins
 * (AccessSignIn.ts) and settings.
 */
const SCHEMA = [
  `create table if not exists "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null)`,
  `create table if not exists "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade)`,
  `create table if not exists "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null)`,
  `create table if not exists "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null)`,
  `create table if not exists "passkey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null references "user" ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" integer not null, "transports" text, "createdAt" date, "aaguid" text)`,
  `create table if not exists "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null)`,
  `create index if not exists "session_userId_idx" on "session" ("userId")`,
  `create index if not exists "account_userId_idx" on "account" ("userId")`,
  `create index if not exists "verification_identifier_idx" on "verification" ("identifier")`,
  `create index if not exists "passkey_userId_idx" on "passkey" ("userId")`,
  `create index if not exists "passkey_credentialID_idx" on "passkey" ("credentialID")`,
  `create table if not exists "member" ("userId" text not null primary key references "user" ("id") on delete cascade, "role" text not null, "space" text not null unique, "joined" integer not null, "createdAt" integer not null)`,
  `create table if not exists "device" ("hash" text not null primary key, "id" text not null unique, "userId" text not null references "user" ("id") on delete cascade, "name" text not null, "createdAt" integer not null, "lastUsedAt" integer not null)`,
  `create index if not exists "device_userId_idx" on "device" ("userId")`,
  `create table if not exists "invite" ("hash" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "expiresAt" integer not null)`,
  `create table if not exists "agent" ("id" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "clientId" text not null, "name" text not null, "projects" text not null, "createdAt" integer not null, "lastUsedAt" integer not null)`,
  `create index if not exists "agent_userId_idx" on "agent" ("userId")`,
  `create table if not exists "agentCode" ("hash" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "clientId" text not null, "name" text not null, "projects" text not null, "redirect" text not null, "challenge" text not null, "expiresAt" integer not null)`,
  `create table if not exists "agentToken" ("hash" text not null primary key, "agentId" text not null references "agent" ("id") on delete cascade, "kind" text not null, "expiresAt" integer not null, "usedAt" integer)`,
  `create table if not exists "accessLogin" ("issuer" text not null, "audience" text not null, "subject" text not null, "email" text not null, "userId" text not null unique references "user" ("id") on delete cascade, primary key ("issuer", "audience", "subject"))`,
  `create table if not exists "setting" ("key" text not null primary key, "value" text not null)`,
];

export const migrate = (sql: SqlLike) => {
  for (const statement of SCHEMA) sql.exec(statement);
};

/** The space of the first person: the data a one-person deployment already has. */
export const FIRST_SPACE = "owner";

/** The Owner Durable Object name of a person's space. */
export const spaceFor = (userId: string) => `u_${userId}`;

/** Whether text from outside has the form of a person's space. */
export const isSpace = (name: string) => name === FIRST_SPACE || /^u_[\w-]{1,64}$/.test(name);

/** Who sent a request: the person, their space and the device token used. */
export interface Caller {
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly space: string;
  readonly deviceId: string;
  /** A restore replaces the data now: only the routes of backups answer (Backups.ts). */
  readonly restoring?: true;
}

const text = (row: Record<string, SqlStorageValue> | undefined, key: string) => {
  const value = row?.[key];

  return value === undefined || value === null ? "" : String(value);
};

const num = (row: Record<string, SqlStorageValue> | undefined, key: string) =>
  Number(row?.[key] ?? 0);

const roleOf = (value: string): Role => (value === "admin" ? "admin" : "member");

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const randomToken = (bytes = 32) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

export const sha256 = async (value: string) =>
  hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

/* ---------- people ---------- */

export const hasMembers = (sql: SqlLike) =>
  num(sql.exec(`select count(*) as n from "member"`).toArray()[0], "n") > 0;

const memberRow = (sql: SqlLike, userId: string) =>
  sql
    .exec(
      `select u."id", u."name", u."email", m."role", m."space", m."joined", m."createdAt",
        (select count(*) from "passkey" p where p."userId" = u."id") as "passkeys",
        (select group_concat(a."providerId") from "account" a where a."userId" = u."id") as "providers"
       from "user" u join "member" m on m."userId" = u."id" where u."id" = ?`,
      userId,
    )
    .toArray()[0];

const toMember = (row: Record<string, SqlStorageValue>): Member => ({
  id: text(row, "id"),
  name: text(row, "name"),
  email: text(row, "email"),
  role: roleOf(text(row, "role")),
  createdAt: num(row, "createdAt"),
  joined: num(row, "joined") === 1,
  passkeys: num(row, "passkeys"),
  providers: text(row, "providers")
    .split(",")
    .filter((item) => item !== ""),
});

export const member = (sql: SqlLike, userId: string) => {
  const row = memberRow(sql, userId);

  return row === undefined ? null : toMember(row);
};

export const members = (sql: SqlLike) =>
  sql
    .exec(`select "userId" from "member" order by "createdAt"`)
    .toArray()
    .flatMap((row) => {
      const found = member(sql, text(row, "userId"));

      return found === null ? [] : [found];
    });

/** The space of this person, or null when nobody here has this id. */
export const spaceOf = (sql: SqlLike, userId: string) => {
  const row = sql.exec(`select "space" from "member" where "userId" = ?`, userId).toArray()[0];

  return row === undefined ? null : text(row, "space");
};

/** Set for a person who wrote their own address: an admin gave the others theirs. */
const ownEmailKey = (userId: string) => `own-email:${userId}`;

/**
 * The space of the person with this email address, or null when nobody here has it. An address
 * that a person wrote counts only after a sign-in with it: it can be the address of another one.
 */
export const spaceOfEmail = (sql: SqlLike, email: string) => {
  const row = sql
    .exec(
      `select "member"."userId", "member"."space", "user"."emailVerified" from "member" join "user" on "user"."id" = "member"."userId" where "user"."email" = ?`,
      email.trim().toLowerCase(),
    )
    .toArray()[0];

  const proven =
    num(row, "emailVerified") === 1 || getSetting(sql, ownEmailKey(text(row, "userId"))) === null;

  return row === undefined || !proven ? null : text(row, "space");
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalEmail = (email: string) => {
  const value = email.trim().toLowerCase();

  return EMAIL.test(value) ? value : null;
};

/** A placeholder address for the first person until they add their own. */
const PLACEHOLDER_DOMAIN = "users.farstep.invalid";

export const isPlaceholderEmail = (email: string) => email.endsWith(`@${PLACEHOLDER_DOMAIN}`);

export type AddResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: string };

/** Add a person. The first one is the admin and keeps the deployment's existing data. */
export const addMember = (
  sql: SqlLike,
  input: { readonly name: string; readonly email: string; readonly role: Role },
): AddResult => {
  const userId = randomToken(12);
  const email = input.email === "" ? `${userId}@${PLACEHOLDER_DOMAIN}` : normalEmail(input.email);

  if (email === null) return { ok: false, reason: "That email address does not look right." };

  if (sql.exec(`select 1 from "user" where "email" = ?`, email).toArray().length > 0)
    return { ok: false, reason: "Someone here already uses that email address." };

  const first = !hasMembers(sql);
  const now = Date.now();
  const iso = new Date(now).toISOString();

  sql.exec(
    `insert into "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") values (?, ?, ?, 0, ?, ?)`,
    userId,
    input.name.trim() === "" ? (first ? "Owner" : (email.split("@")[0] ?? "")) : input.name.trim(),
    email,
    iso,
    iso,
  );

  sql.exec(
    `insert into "member" ("userId", "role", "space", "joined", "createdAt") values (?, ?, ?, ?, ?)`,
    userId,
    first ? "admin" : input.role,
    first ? FIRST_SPACE : spaceFor(userId),
    first ? 1 : 0,
    now,
  );

  return { ok: true, userId };
};

const adminCount = (sql: SqlLike) =>
  num(sql.exec(`select count(*) as n from "member" where "role" = 'admin'`).toArray()[0], "n");

/** Change a role; the deployment always keeps one admin. */
export const setRole = (sql: SqlLike, userId: string, role: Role) => {
  const current = member(sql, userId);

  if (current === null) return "No such person.";

  if (current.role === "admin" && role !== "admin" && adminCount(sql) <= 1)
    return "Someone must stay an admin.";

  sql.exec(`update "member" set "role" = ? where "userId" = ?`, role, userId);

  return null;
};

/** Why a person cannot be removed, or null. */
export const removalProblem = (sql: SqlLike, userId: string) => {
  const current = member(sql, userId);

  if (current === null) return "No such person.";

  return current.role === "admin" && adminCount(sql) <= 1 ? "Someone must stay an admin." : null;
};

/** Remove a person and every way they sign in. Their space's data stays in storage. */
export const removeMember = (sql: SqlLike, userId: string) => {
  const problem = removalProblem(sql, userId);

  if (problem !== null) return problem;

  sql.exec(
    `delete from "agentToken" where "agentId" in (select "id" from "agent" where "userId" = ?)`,
    userId,
  );

  for (const table of [
    "agent",
    "agentCode",
    "device",
    "invite",
    "session",
    "account",
    "passkey",
    "accessLogin",
    "member",
  ])
    sql.exec(`delete from "${table}" where "userId" = ?`, userId);

  sql.exec(`delete from "user" where "id" = ?`, userId);
  putSetting(sql, ownEmailKey(userId), null);

  return null;
};

export const updateProfile = (
  sql: SqlLike,
  userId: string,
  input: { readonly name: string; readonly email: string },
) => {
  const email = normalEmail(input.email);

  if (email === null) return "That email address does not look right.";

  if (
    sql.exec(`select 1 from "user" where "email" = ? and "id" != ?`, email, userId).toArray()
      .length > 0
  )
    return "Someone here already uses that email address.";

  const before = text(
    sql.exec(`select "email" from "user" where "id" = ?`, userId).toArray()[0],
    "email",
  );

  sql.exec(
    `update "user" set "name" = ?, "email" = ?, "emailVerified" = case when "email" = ? then "emailVerified" else 0 end, "updatedAt" = ? where "id" = ?`,
    input.name.trim() === "" ? (email.split("@")[0] ?? "") : input.name.trim(),
    email,
    email,
    new Date().toISOString(),
    userId,
  );

  // A changed address unlinks OAuth accounts made for the old one.
  if (before !== email) {
    sql.exec(`delete from "account" where "userId" = ?`, userId);
    putSetting(sql, ownEmailKey(userId), "1");
  }

  return null;
};

/* ---------- device tokens ---------- */

/** A new device token for a person. The token is returned once; only its hash is kept. */
export const mintDevice = async (sql: SqlLike, userId: string, name: string) => {
  const token = randomToken(32);

  addDevice(sql, await sha256(token), userId, name);

  return token;
};

export const addDevice = (sql: SqlLike, hash: string, userId: string, name: string) => {
  const now = Date.now();

  sql.exec(
    `insert or replace into "device" ("hash", "id", "userId", "name", "createdAt", "lastUsedAt") values (?, ?, ?, ?, ?, ?)`,
    hash,
    randomToken(6),
    userId,
    name.trim().slice(0, 80) || "Device",
    now,
    now,
  );

  sql.exec(`update "member" set "joined" = 1 where "userId" = ?`, userId);
};

const TOUCH_MS = 60_000;

/** The person a device token belongs to; null for an unknown or revoked token. */
export const resolve = (sql: SqlLike, hash: string): Caller | null => {
  const row = sql
    .exec(
      `select d."id" as "deviceId", d."lastUsedAt", u."id", u."name", u."email", m."role", m."space"
       from "device" d join "user" u on u."id" = d."userId" join "member" m on m."userId" = u."id"
       where d."hash" = ?`,
      hash,
    )
    .toArray()[0];

  if (row === undefined) return null;

  const now = Date.now();

  if (now - num(row, "lastUsedAt") > TOUCH_MS)
    sql.exec(`update "device" set "lastUsedAt" = ? where "hash" = ?`, now, hash);

  return {
    userId: text(row, "id"),
    name: text(row, "name"),
    email: text(row, "email"),
    role: roleOf(text(row, "role")),
    space: text(row, "space"),
    deviceId: text(row, "deviceId"),
    ...(getSetting(sql, RESTORING) === null ? undefined : { restoring: true }),
  };
};

export const devices = (sql: SqlLike, userId: string, currentId: string) =>
  sql
    .exec(
      `select "id", "name", "createdAt", "lastUsedAt" from "device" where "userId" = ? order by "lastUsedAt" desc`,
      userId,
    )
    .toArray()
    .map((row) => ({
      id: text(row, "id"),
      name: text(row, "name"),
      createdAt: num(row, "createdAt"),
      lastUsedAt: num(row, "lastUsedAt"),
      current: text(row, "id") === currentId,
    }));

export const revokeDevice = (sql: SqlLike, userId: string, id: string) =>
  sql.exec(`delete from "device" where "userId" = ? and "id" = ?`, userId, id).rowsWritten > 0;

/* ---------- invites ---------- */

const INVITE_MS = 7 * 24 * 60 * 60 * 1000;

/** How long a code that carries a sign-in to another address works: one redirect. */
export const CARRY_MS = 2 * 60 * 1000;

/** A new one-time invite code for a person who has not joined; replaces older codes. */
export const newInvite = async (sql: SqlLike, userId: string, lifeMs = INVITE_MS) => {
  const code = randomToken(24);

  sql.exec(`delete from "invite" where "userId" = ?`, userId);
  sql.exec(
    `insert into "invite" ("hash", "userId", "expiresAt") values (?, ?, ?)`,
    await sha256(code),
    userId,
    Date.now() + lifeMs,
  );

  return code;
};

/** Use an invite code: the person gets a device token and is joined. Null when the code is not valid. */
export const acceptInvite = async (sql: SqlLike, code: string, deviceName: string) => {
  const hash = await sha256(code.trim());

  const row = sql
    .exec(`select "userId", "expiresAt" from "invite" where "hash" = ?`, hash)
    .toArray()[0];

  if (row === undefined) return null;

  sql.exec(`delete from "invite" where "hash" = ?`, hash);

  if (num(row, "expiresAt") < Date.now()) return null;

  const userId = text(row, "userId");

  // Opening the link from the invite proves nothing about the address, unless it was emailed.
  return mintDevice(sql, userId, deviceName);
};

/* ---------- passkeys ---------- */

export const passkeys = (sql: SqlLike, userId: string) =>
  sql
    .exec(
      `select "id", "name", "createdAt" from "passkey" where "userId" = ? order by "createdAt"`,
      userId,
    )
    .toArray()
    .map((row) => ({
      id: text(row, "id"),
      name: text(row, "name") || "Passkey",
      createdAt: Date.parse(text(row, "createdAt")) || 0,
    }));

export const deletePasskey = (sql: SqlLike, userId: string, id: string) =>
  sql.exec(`delete from "passkey" where "userId" = ? and "id" = ?`, userId, id).rowsWritten > 0;

/* ---------- settings ---------- */

export const getSetting = (sql: SqlLike, key: string) => {
  const row = sql.exec(`select "value" from "setting" where "key" = ?`, key).toArray()[0];

  return row === undefined ? null : text(row, "value");
};

export const putSetting = (sql: SqlLike, key: string, value: string | null) => {
  if (value === null) sql.exec(`delete from "setting" where "key" = ?`, key);
  else sql.exec(`insert or replace into "setting" ("key", "value") values (?, ?)`, key, value);
};

/** Set while a restore replaces the data of this deployment. */
const RESTORING = "restoring";

export const setRestoring = (sql: SqlLike, on: boolean) =>
  putSetting(sql, RESTORING, on ? "1" : null);

export const isRestoring = (sql: SqlLike) => getSetting(sql, RESTORING) !== null;

const ORIGINS = "origins";

export const origins = (sql: SqlLike): ReadonlyArray<string> =>
  (getSetting(sql, ORIGINS) ?? "").split("\n").filter((item) => item !== "");

/** Remember a web app address that may run sign-in (one an admin opened, or the claim's). */
export const allowOrigin = (sql: SqlLike, origin: string) => {
  const list = origins(sql);

  if (!list.includes(origin)) putSetting(sql, ORIGINS, [...list, origin].join("\n"));
};

export const removeOrigin = (sql: SqlLike, origin: string) =>
  putSetting(
    sql,
    ORIGINS,
    origins(sql)
      .filter((item) => item !== origin)
      .join("\n"),
  );

/**
 * Whether sign-in may run on a web address: one an admin used, or the domain
 * this deployment was set up with (FARSTEP_DOMAIN), which needs no first visit.
 */
export const isTrusted = (sql: SqlLike, origin: string, domain: string | null) =>
  origin === domain || origins(sql).includes(origin);

/** The deployment's web addresses other than the ones in `except`, its own domain first. */
export const otherAddresses = (
  sql: SqlLike,
  domain: string | null,
  except: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  [...new Set([...(domain === null ? [] : [domain]), ...origins(sql)])].filter(
    (item) => !except.includes(item),
  );

/* ---------- a restore ---------- */

/** What stays of the people who are here now: how their devices and agents are signed in. */
const KEPT_TABLES = ["device", "agent", "agentToken"] as const;

/** Never brought back: a code or a sign-in of the time of the backup can be one that was ended. */
const CLEARED_TABLES = [
  "agentToken",
  "agentCode",
  "agent",
  "device",
  "invite",
  "session",
  "verification",
];

/**
 * The people of a backup in place of the ones here (`write`). A device that was signed out since
 * then stays out, and a device that is signed in now stays in if its person is in the backup. The
 * one that asked for the restore is let in as the first person, or nobody could open a deployment
 * that got the backup of another one. Ends the time of the restore.
 */
export const replacePeople = (sql: SqlLike, deviceId: string, write: () => void) => {
  const kept = KEPT_TABLES.map((table) => ({
    table,
    rows: sql.exec(`select * from "${table}"`).toArray(),
  }));

  const here = origins(sql);

  write();
  // A backup of an older version does not have every table.
  migrate(sql);

  for (const table of CLEARED_TABLES) sql.exec(`delete from "${table}"`);

  const people = new Map(
    sql
      .exec(`select "userId", "space" from "member" order by "role", "createdAt"`)
      .toArray()
      .map((row) => [text(row, "userId"), text(row, "space")]),
  );

  const first =
    [...people].find(([, space]) => space === FIRST_SPACE)?.[0] ?? people.keys().next().value;

  if (first === undefined) throw new Error("The backup has no person in it.");

  const agents = new Set<string>();

  for (const { table, rows } of kept)
    for (const row of rows) {
      const asked = table === "device" && text(row, "id") === deviceId;

      const next = asked && !people.has(text(row, "userId")) ? { ...row, userId: first } : row;

      if (
        table === "agentToken"
          ? !agents.has(text(row, "agentId"))
          : !people.has(text(next, "userId"))
      )
        continue;

      if (table === "agent") agents.add(text(row, "id"));

      const columns = Object.keys(next);

      sql.exec(
        `insert into "${table}" (${columns.map((name) => `"${name}"`).join(", ")}) values (${columns.map(() => "?").join(", ")})`,
        ...Object.values(next),
      );
    }

  putSetting(sql, ORIGINS, here.join("\n"));
  setRestoring(sql, false);
};

/* ---------- better-auth ---------- */

export interface Provider {
  readonly provider: OAuthProvider;
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface Mail {
  readonly to: string;
  readonly url: string;
}

/** Where a sign-in runs: the address the browser opened and the path the Api answers under. */
export interface Site {
  /** The browser's origin, e.g. https://farstep.example. */
  readonly origin: string;
  /** "/api" through the web Worker, "" on the Api's own address. */
  readonly prefix: string;
}

/**
 * A better-auth instance for one request. Made per request: it is cheap, and
 * the magic-link outbox and the site stay this request's own.
 */
export const makeAuth = (
  sql: SqlLike,
  input: {
    readonly secret: string;
    readonly site: Site;
    readonly providers: ReadonlyArray<Provider>;
    readonly email: boolean;
    readonly outbox: Array<Mail>;
  },
) => {
  const { site } = input;
  const host = new URL(site.origin).hostname;

  const socialProviders = Object.fromEntries(
    input.providers.map((item) => [
      item.provider,
      { clientId: item.clientId, clientSecret: item.clientSecret, disableSignUp: true },
    ]),
  );

  return betterAuth({
    appName: "Farstep",
    database: d1Of(sql),
    secret: input.secret,
    baseURL: site.origin,
    basePath: `${site.prefix}/auth`,
    trustedOrigins: [site.origin],
    telemetry: { enabled: false },
    emailAndPassword: { enabled: false },
    // The session lasts only until it is traded for a device token.
    session: { expiresIn: 60 * 60, updateAge: 60 * 60 },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 30 },
    // An account is linked by an email that its provider verified. No provider is trusted without.
    account: { accountLinking: { enabled: true } },
    advanced: {
      cookiePrefix: "farstep",
      useSecureCookies: site.origin.startsWith("https://"),
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    socialProviders,
    plugins: [
      passkey({
        rpID: host,
        rpName: "Farstep",
        origin: site.origin,
        registration: {
          // A person adds a passkey while signed in on this device: its device token says who.
          requireSession: false,
          resolveUser: async ({ ctx }) => {
            const bearer = (ctx.headers?.get("authorization") ?? "")
              .replace(/^Bearer\s+/i, "")
              .trim();

            const caller = bearer.length >= 32 ? resolve(sql, await sha256(bearer)) : null;

            if (caller === null) throw new Error("Sign in on this device first.");

            return { id: caller.userId, name: caller.email, displayName: caller.name };
          },
        },
      }),
      ...(input.email
        ? [
            magicLink({
              disableSignUp: true,
              expiresIn: 15 * 60,
              sendMagicLink: ({ email, url }) => {
                // better-auth sends to any address and refuses strangers later; mail only people here.
                const known = sql.exec(
                  `select 1 from "user" where "email" = ?`,
                  email.toLowerCase(),
                );

                if (known.toArray().length > 0) input.outbox.push({ to: email, url });

                return Promise.resolve();
              },
            }),
          ]
        : []),
    ],
  });
};

export type Auth = ReturnType<typeof makeAuth>;

/** Trade a finished better-auth sign-in (its session cookie) for a device token. */
export const exchange = async (sql: SqlLike, auth: Auth, headers: Headers, deviceName: string) => {
  const session = await auth.api.getSession({ headers });

  if (session === null || member(sql, session.user.id) === null) return null;

  const token = await mintDevice(sql, session.user.id, deviceName);

  // The session has done its job; only the device token signs this device in from here.
  sql.exec(`delete from "session" where "id" = ?`, session.session.id);

  return token;
};

/** Mark an address as proven once a magic link or OAuth sign-in used it. */
export const markVerified = (sql: SqlLike, userId: string) =>
  sql.exec(`update "user" set "emailVerified" = 1 where "id" = ?`, userId);
