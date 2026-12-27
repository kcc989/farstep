import type { Device } from "@farstep/contract/User";
import { ProjectId } from "@farstep/contract/Ids";
import { OUTSIDE_PATHS } from "@farstep/contract/OutsideAgent";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type Caller, member, randomToken, sha256, spaceOf, type SqlLike } from "./Auth.ts";
import { plainName } from "./Team.ts";

/**
 * The OAuth server for agents outside Farstep (docs/outside-agents.md), as the MCP authorization
 * spec wants it: public clients that register themselves, a code with PKCE, and refresh tokens that
 * change with each use. Its tokens are in tables of their own and are no device tokens, so they open
 * `/mcp` and nothing else. The database has only their hashes.
 */

const CODE_MS = 5 * 60_000;
const ACCESS_MS = 60 * 60_000;
const REFRESH_MS = 90 * 24 * 60 * 60_000;

/** Two processes of one agent can refresh at the same time. Later, a used token is a stolen one. */
const REUSE_MS = 60_000;

const TOUCH_MS = 60_000;
const MAX_REDIRECTS = 10;
const MAX_REDIRECT_LENGTH = 500;

const ProjectIds = Schema.fromJsonString(Schema.Array(ProjectId));

const text = (row: Record<string, SqlStorageValue> | undefined, key: string) =>
  String(row?.[key] ?? "");

const num = (row: Record<string, SqlStorageValue> | undefined, key: string) =>
  Number(row?.[key] ?? 0);

const projectsIn = (row: Record<string, SqlStorageValue>) =>
  Option.getOrElse(Schema.decodeUnknownOption(ProjectIds)(text(row, "projects")), () => []);

/** An error of the OAuth spec, for the agent to read. */
export interface Refusal {
  readonly ok: false;
  readonly error: string;
  readonly why: string;
}

const refuse = (error: string, why: string): Refusal => ({ ok: false, error, why });

/* ---------- registration ---------- */

/**
 * What an agent says of itself. Anyone can register, so nothing is stored: the client id is the
 * registration with a signature of this deployment.
 */
const Client = Schema.Struct({
  nonce: Schema.String,
  name: Schema.String,
  redirects: Schema.Array(Schema.String),
});

type Client = typeof Client.Type;

const Registration = Schema.Struct({
  client_name: Schema.optional(Schema.String),
  redirect_uris: Schema.Array(Schema.String),
});

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Schemes that run code or read files in the browser that opens them. */
const UNSAFE = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "filesystem:",
  "javascript:",
  "vbscript:",
  "view-source:",
  "ws:",
  "wss:",
  "ftp:",
]);

const isLoopback = (url: URL) => url.protocol === "http:" && LOOPBACK.has(url.hostname);

/** An address that a code may go to: https, this computer, or the own scheme of an app. */
export const isRedirect = (address: string) => {
  if (address.length > MAX_REDIRECT_LENGTH || !URL.canParse(address)) return false;

  const url = new URL(address);

  if (url.hash !== "" || url.username !== "" || url.password !== "") return false;

  return url.protocol === "http:" ? isLoopback(url) : !UNSAFE.has(url.protocol);
};

/** The same address. An app on this computer takes a free port each time (RFC 8252, 7.3). */
const sameRedirect = (known: string, asked: string) => {
  if (known === asked) return true;

  if (!URL.canParse(known) || !URL.canParse(asked)) return false;

  const [left, right] = [new URL(known), new URL(asked)];

  if (!isLoopback(left) || !isLoopback(right)) return false;

  left.port = "";
  right.port = "";

  return left.href === right.href;
};

const signingKey = (secret: string) =>
  crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${secret}:outside-client`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

export const register = async (secret: string, body: string) => {
  const given = Option.getOrNull(
    Schema.decodeUnknownOption(Schema.fromJsonString(Registration))(body),
  );

  if (given === null) return refuse("invalid_client_metadata", "Give redirect_uris.");

  const redirects = given.redirect_uris;

  if (redirects.length === 0 || redirects.length > MAX_REDIRECTS || !redirects.every(isRedirect))
    return refuse(
      "invalid_redirect_uri",
      "A redirect address is https, http on localhost, or the own scheme of an app.",
    );

  // The name goes in quotes in a message (`fromOutside`).
  const name = plainName((given.client_name ?? "An agent").replaceAll('"', "'"));
  const client: Client = { nonce: randomToken(8), name, redirects };
  const signed = Base64Url.encode(JSON.stringify(client));

  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    new TextEncoder().encode(signed),
  );

  return {
    ok: true as const,
    id: `${signed}.${Base64Url.encode(new Uint8Array(signature))}`,
    name,
    redirects,
  };
};

const clientOf = async (secret: string, id: string): Promise<Client | null> => {
  const [signed = "", signature = ""] = id.split(".");
  const bytes = Result.getOrNull(Base64Url.decode(signature));

  if (bytes === null) return null;

  const valid = await crypto.subtle.verify(
    "HMAC",
    await signingKey(secret),
    new Uint8Array(bytes),
    new TextEncoder().encode(signed),
  );

  return valid
    ? Option.getOrNull(
        Schema.decodeUnknownOption(Schema.fromJsonString(Client))(
          Result.getOrElse(Base64Url.decodeString(signed), () => ""),
        ),
      )
    : null;
};

/* ---------- the person's answer ---------- */

export interface Asked {
  readonly ok: true;
  readonly clientId: string;
  readonly name: string;
  readonly redirect: string;
  readonly challenge: string;
  readonly state: string | null;
}

/**
 * What an authorize request asks. A bad one never sends the browser on: anyone can register, so
 * that would make each deployment a link to any site.
 */
export const asked = async (
  secret: string,
  query: string,
  /** The deployment's own MCP address. */
  resource: string,
): Promise<Asked | Refusal> => {
  const params = new URLSearchParams(query);
  const clientId = params.get("client_id") ?? "";
  const client = await clientOf(secret, clientId);

  if (client === null)
    return refuse("invalid_client", "This Farstep does not know the agent. Connect it again.");

  const redirect = params.get("redirect_uri") ?? "";

  if (!isRedirect(redirect) || !client.redirects.some((known) => sameRedirect(known, redirect)))
    return refuse("invalid_request", "The agent asked to go back to an address that is not its.");

  if (params.get("response_type") !== "code")
    return refuse("unsupported_response_type", "The agent asked for another kind of answer.");

  const challenge = params.get("code_challenge") ?? "";

  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
    return refuse("invalid_request", "The agent must use PKCE with S256.");

  if (!isResource(params.get("resource"), resource))
    return refuse("invalid_target", "The agent asked for access to another server.");

  return {
    ok: true,
    clientId,
    name: client.name,
    redirect,
    challenge,
    state: params.get("state"),
  };
};

/** Older agents name no resource. */
const isResource = (named: string | null, resource: string) =>
  named === null || named.replace(/\/$/, "") === resource;

/** Where the person sees that the agent gets the code: null for an app on this computer. */
export const hostOf = (redirect: string) => {
  const url = new URL(redirect);

  return url.protocol === "https:" ? url.host : null;
};

/** The address that takes the browser back to the agent, with the answer. */
export const backTo = (
  ask: Asked,
  issuer: string,
  answer: { readonly code: string } | { readonly error: string },
) => {
  const url = new URL(ask.redirect);

  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value);

  if (ask.state !== null) url.searchParams.set("state", ask.state);

  url.searchParams.set("iss", issuer);

  return url.href;
};

/** The person said yes, for these projects. */
export const approve = async (
  sql: SqlLike,
  userId: string,
  ask: Asked,
  projectIds: ReadonlyArray<ProjectId>,
) => {
  const code = randomToken(32);

  sql.exec(`delete from "agentCode" where "expiresAt" < ?`, Date.now());
  sql.exec(
    `insert into "agentCode" ("hash", "userId", "clientId", "name", "projects", "redirect", "challenge", "expiresAt") values (?, ?, ?, ?, ?, ?, ?, ?)`,
    await sha256(code),
    userId,
    ask.clientId,
    ask.name,
    JSON.stringify(projectIds),
    ask.redirect,
    ask.challenge,
    Date.now() + CODE_MS,
  );

  return code;
};

/* ---------- tokens ---------- */

const issue = async (sql: SqlLike, agentId: string) => {
  const [access, refresh] = [`fsa_${randomToken(32)}`, `fsr_${randomToken(32)}`];
  const [accessHash, refreshHash] = [await sha256(access), await sha256(refresh)];
  const now = Date.now();

  sql.exec(`delete from "agentToken" where "expiresAt" < ?`, now);

  for (const [hash, kind, life] of [
    [accessHash, "access", ACCESS_MS],
    [refreshHash, "refresh", REFRESH_MS],
  ] as const)
    sql.exec(
      `insert into "agentToken" ("hash", "agentId", "kind", "expiresAt") values (?, ?, ?, ?)`,
      hash,
      agentId,
      kind,
      now + life,
    );

  return { ok: true as const, access, refresh, seconds: ACCESS_MS / 1000 };
};

const challengeOf = async (verifier: string) =>
  Base64Url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

const NO_GRANT = refuse("invalid_grant", "This is not valid any more. Connect again.");

const fromCode = async (sql: SqlLike, params: URLSearchParams) => {
  const hash = await sha256(params.get("code") ?? "");
  const proof = await challengeOf(params.get("code_verifier") ?? "");
  const row = sql.exec(`select * from "agentCode" where "hash" = ?`, hash).toArray()[0];

  if (row === undefined) return NO_GRANT;

  // Once, also when the rest is wrong.
  sql.exec(`delete from "agentCode" where "hash" = ?`, hash);

  const userId = text(row, "userId");
  const clientId = text(row, "clientId");

  if (
    num(row, "expiresAt") < Date.now() ||
    clientId !== params.get("client_id") ||
    text(row, "redirect") !== params.get("redirect_uri") ||
    text(row, "challenge") !== proof ||
    member(sql, userId) === null
  )
    return NO_GRANT;

  // The same agent again: the new answer takes the place of the old one.
  const before = sql
    .exec(`select "id" from "agent" where "userId" = ? and "clientId" = ?`, userId, clientId)
    .toArray();

  for (const old of before) remove(sql, userId, text(old, "id"));

  const id = randomToken(6);
  const now = Date.now();

  sql.exec(
    `insert into "agent" ("id", "userId", "clientId", "name", "projects", "createdAt", "lastUsedAt") values (?, ?, ?, ?, ?, ?, ?)`,
    id,
    userId,
    clientId,
    text(row, "name"),
    text(row, "projects"),
    now,
    now,
  );

  return issue(sql, id);
};

const fromRefresh = async (sql: SqlLike, params: URLSearchParams) => {
  const hash = await sha256(params.get("refresh_token") ?? "");

  const row = sql
    .exec(
      `select t."expiresAt", t."usedAt", a."id", a."clientId", a."userId" from "agentToken" t join "agent" a on a."id" = t."agentId" where t."hash" = ? and t."kind" = 'refresh'`,
      hash,
    )
    .toArray()[0];

  const now = Date.now();

  if (
    row === undefined ||
    num(row, "expiresAt") < now ||
    text(row, "clientId") !== params.get("client_id")
  )
    return NO_GRANT;

  const usedAt = num(row, "usedAt");

  if (usedAt !== 0 && now - usedAt > REUSE_MS) {
    remove(sql, text(row, "userId"), text(row, "id"));

    return NO_GRANT;
  }

  if (usedAt === 0) sql.exec(`update "agentToken" set "usedAt" = ? where "hash" = ?`, now, hash);

  return issue(sql, text(row, "id"));
};

/** The token endpoint. */
export const token = async (sql: SqlLike, body: string, resource: string) => {
  const params = new URLSearchParams(body);

  if (!isResource(params.get("resource"), resource))
    return refuse("invalid_target", "This server gives access only to its own address.");

  switch (params.get("grant_type")) {
    case "authorization_code":
      return fromCode(sql, params);
    case "refresh_token":
      return fromRefresh(sql, params);
    default:
      return refuse("unsupported_grant_type", "Use authorization_code or refresh_token.");
  }
};

/** The agent signs itself out (RFC 7009). Nothing says whether the token was known. */
export const revoke = async (sql: SqlLike, body: string) => {
  const row = sql
    .exec(
      `select a."id", a."userId" from "agentToken" t join "agent" a on a."id" = t."agentId" where t."hash" = ?`,
      await sha256(new URLSearchParams(body).get("token") ?? ""),
    )
    .toArray()[0];

  if (row !== undefined) remove(sql, text(row, "userId"), text(row, "id"));
};

export interface OutsideAgent {
  readonly id: string;
  readonly name: string;
  readonly projectIds: ReadonlyArray<ProjectId>;
  /** The person who connected it. The projects must be open to them at each call. */
  readonly caller: Caller;
}

/** The agent that an access token belongs to; null for an unknown or old one. */
export const resolve = (sql: SqlLike, hash: string): OutsideAgent | null => {
  const now = Date.now();

  const row = sql
    .exec(
      `select a.* from "agentToken" t join "agent" a on a."id" = t."agentId" where t."hash" = ? and t."kind" = 'access' and t."expiresAt" > ?`,
      hash,
      now,
    )
    .toArray()[0];

  if (row === undefined) return null;

  const userId = text(row, "userId");
  const person = member(sql, userId);
  const space = spaceOf(sql, userId);

  if (person === null || space === null) return null;

  const id = text(row, "id");

  if (now - num(row, "lastUsedAt") > TOUCH_MS)
    sql.exec(`update "agent" set "lastUsedAt" = ? where "id" = ?`, now, id);

  return {
    id,
    name: text(row, "name"),
    projectIds: projectsIn(row),
    caller: {
      userId,
      name: person.name,
      email: person.email,
      // Never more than a member, whoever connected it.
      role: "member",
      space,
      deviceId: id,
    },
  };
};

/* ---------- Settings ---------- */

export const list = (sql: SqlLike, userId: string): ReadonlyArray<Device> =>
  sql
    .exec(`select * from "agent" where "userId" = ? order by "lastUsedAt" desc`, userId)
    .toArray()
    .map((row) => ({
      id: text(row, "id"),
      name: text(row, "name"),
      createdAt: num(row, "createdAt"),
      lastUsedAt: num(row, "lastUsedAt"),
      current: false,
      agent: { projectIds: projectsIn(row) },
    }));

/** False when this person has no such agent. */
export const setProjects = (
  sql: SqlLike,
  userId: string,
  id: string,
  projectIds: ReadonlyArray<ProjectId>,
) =>
  sql.exec(
    `update "agent" set "projects" = ? where "id" = ? and "userId" = ?`,
    JSON.stringify(projectIds),
    id,
    userId,
  ).rowsWritten > 0;

/** Its tokens stop at once. */
export const remove = (sql: SqlLike, userId: string, id: string) => {
  sql.exec(
    `delete from "agentToken" where "agentId" in (select "id" from "agent" where "id" = ? and "userId" = ?)`,
    id,
    userId,
  );
  sql.exec(`delete from "agent" where "id" = ? and "userId" = ?`, id, userId);
};

/* ---------- what an agent reads first ---------- */

export const resourceDocument = (issuer: string) => ({
  resource: `${issuer}${OUTSIDE_PATHS.mcp}`,
  resource_name: "Farstep",
  authorization_servers: [issuer],
  bearer_methods_supported: ["header"],
});

export const serverDocument = (issuer: string) => ({
  issuer,
  authorization_endpoint: `${issuer}${OUTSIDE_PATHS.authorize}`,
  token_endpoint: `${issuer}${OUTSIDE_PATHS.token}`,
  revocation_endpoint: `${issuer}${OUTSIDE_PATHS.revoke}`,
  registration_endpoint: `${issuer}${OUTSIDE_PATHS.register}`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  token_endpoint_auth_methods_supported: ["none"],
  code_challenge_methods_supported: ["S256"],
  authorization_response_iss_parameter_supported: true,
});
