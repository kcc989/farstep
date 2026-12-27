import { ProjectId } from "@farstep/contract/Ids";
import * as Base64Url from "effect/encoding/Base64Url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Auth from "./Auth.ts";
import * as OutsideAgents from "./OutsideAgents.ts";
import { memorySql } from "./TestSql.ts";

const SECRET = "secret";
const ISSUER = "https://farstep.test";
const RESOURCE = `${ISSUER}/mcp`;
const VERIFIER = "v".repeat(43);
const PROJECT = ProjectId.make("prj_1");

const start = () => {
  const sql = memorySql();

  Auth.migrate(sql);

  const person = Auth.addMember(sql, { name: "Casey", email: "", role: "admin" });

  if (!person.ok) throw new Error(person.reason);

  return { sql, userId: person.userId };
};

const challenge = async () => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));

  return Base64Url.encode(new Uint8Array(digest));
};

const register = async (redirect = "http://localhost:1234/callback") => {
  const client = await OutsideAgents.register(
    SECRET,
    JSON.stringify({ client_name: "Claude Code", redirect_uris: [redirect] }),
  );

  if (!client.ok) throw new Error(client.why);

  return client.id;
};

const query = async (id: string, change: Record<string, string> = {}) =>
  String(
    new URLSearchParams({
      client_id: id,
      redirect_uri: "http://localhost:1234/callback",
      response_type: "code",
      code_challenge: await challenge(),
      code_challenge_method: "S256",
      resource: RESOURCE,
      ...change,
    }),
  );

const form = (values: Record<string, string>) => String(new URLSearchParams(values));

const connect = async ({ sql, userId }: ReturnType<typeof start>, id: string) => {
  const ask = await OutsideAgents.asked(SECRET, await query(id), RESOURCE);

  if (!ask.ok) throw new Error(ask.why);

  return OutsideAgents.approve(sql, userId, ask, [PROJECT]);
};

const trade = (sql: Auth.SqlLike, id: string, code: string, verifier = VERIFIER) =>
  OutsideAgents.token(
    sql,
    form({
      grant_type: "authorization_code",
      client_id: id,
      code,
      code_verifier: verifier,
      redirect_uri: "http://localhost:1234/callback",
    }),
    RESOURCE,
  );

const refresh = (sql: Auth.SqlLike, id: string, token: string) =>
  OutsideAgents.token(
    sql,
    form({ grant_type: "refresh_token", client_id: id, refresh_token: token }),
    RESOURCE,
  );

const agentOf = async (sql: Auth.SqlLike, token: string) =>
  OutsideAgents.resolve(sql, await Auth.sha256(token));

afterEach(() => {
  vi.useRealTimers();
});

describe("OutsideAgents", () => {
  it("gives a token that opens the picked projects and is no sign-in, until it is removed", async () => {
    const all = start();
    const { sql, userId } = all;
    const id = await register();
    const code = await connect(all, id);
    const issued = await trade(sql, id, code);

    if (!issued.ok) throw new Error(issued.why);

    const agent = await agentOf(sql, issued.access);

    expect(agent).toMatchObject({ projectIds: [PROJECT], caller: { userId, role: "member" } });
    expect(Auth.resolve(sql, await Auth.sha256(issued.access))).toBeNull();
    // A refresh token opens nothing itself, and a code works once.
    expect(await agentOf(sql, issued.refresh)).toBeNull();
    expect(await trade(sql, id, code)).toMatchObject({ error: "invalid_grant" });

    OutsideAgents.remove(sql, userId, agent?.id ?? "");

    expect(await agentOf(sql, issued.access)).toBeNull();
    expect(await refresh(sql, id, issued.refresh)).toMatchObject({ error: "invalid_grant" });
  });

  it("takes a code only with its proof and from its own agent", async () => {
    const all = start();
    const [id, other] = [await register(), await register()];

    for (const [client, verifier] of [
      [id, "w".repeat(43)],
      [other, VERIFIER],
    ] as const)
      expect(await trade(all.sql, client, await connect(all, id), verifier)).toMatchObject({
        error: "invalid_grant",
      });
  });

  it("sends a code only to an address that the agent registered and that runs no code", async () => {
    const id = await register();
    const at = (change: Record<string, string>) =>
      query(id, change).then((text) => OutsideAgents.asked(SECRET, text, RESOURCE));

    // An app on this computer takes a new port each time.
    expect(await at({ redirect_uri: "http://localhost:9/callback" })).toMatchObject({ ok: true });

    for (const change of [
      { redirect_uri: "https://evil.example/callback" },
      { redirect_uri: "http://localhost:1234/other" },
      { client_id: id.replace(/\.(.)/, (_all, first: string) => (first === "A" ? ".B" : ".A")) },
      { code_challenge_method: "plain" },
      { resource: "https://other.example/mcp" },
    ])
      expect(await at(change)).toMatchObject({ ok: false });

    for (const address of [
      "javascript://x/%0aalert(1)",
      "http://evil.example/",
      "data:text/html,x",
    ])
      expect(OutsideAgents.isRedirect(address)).toBe(false);
  });

  it("disconnects an agent whose used refresh token comes back later", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });

    const all = start();
    const { sql } = all;
    const id = await register();
    const first = await trade(sql, id, await connect(all, id));

    if (!first.ok) throw new Error(first.why);

    const second = await refresh(sql, id, first.refresh);

    // Two processes of one agent at the same time.
    expect(await refresh(sql, id, first.refresh)).toMatchObject({ ok: true });

    if (!second.ok) throw new Error(second.why);

    vi.setSystemTime(1_000_000 + 10 * 60_000);

    expect(await agentOf(sql, second.access)).not.toBeNull();
    expect(await refresh(sql, id, first.refresh)).toMatchObject({ error: "invalid_grant" });
    expect(await agentOf(sql, second.access)).toBeNull();
  });
});
