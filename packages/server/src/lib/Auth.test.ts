import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Auth from "./Auth.ts";

/** SqlStorage's exec, on node:sqlite. */
const memorySql = (): Auth.SqlLike => {
  const db = new DatabaseSync(":memory:");

  return {
    exec: (query, ...bindings) => {
      const statement = db.prepare(query);

      const params = bindings.map((value) =>
        value instanceof ArrayBuffer ? new Uint8Array(value) : value,
      );

      if (statement.columns().length > 0) {
        const rows = statement.all(...params);

        // SAFETY: node:sqlite returns the same scalar kinds SqlStorage does.
        const out = rows.map((row) => ({ ...row })) as Array<Record<string, SqlStorageValue>>;

        return { toArray: () => out, rowsWritten: 0 };
      }

      const result = statement.run(...params);

      return { toArray: () => [], rowsWritten: Number(result.changes) };
    },
  };
};

const site = { origin: "https://farstep.test", prefix: "/api" };

const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");

/** Sign in with a GitHub account whose main email is `email`, as the browser would. */
const signInWithGitHub = async (auth: Auth.Auth, email: string, verified: boolean) => {
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);

    if (url.endsWith("/login/oauth/access_token"))
      return Promise.resolve(
        Response.json({ access_token: "t", token_type: "bearer", scope: "user:email" }),
      );

    if (url.endsWith("/user/emails"))
      return Promise.resolve(
        Response.json([{ email, primary: true, verified, visibility: "public" }]),
      );

    if (url.endsWith("/user"))
      return Promise.resolve(Response.json({ id: 7, login: "someone", name: "Someone", email }));

    return Promise.reject(new Error(`unexpected request to ${url}`));
  });

  const started = await auth.handler(
    new Request(`${site.origin}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: site.origin },
      body: JSON.stringify({ provider: "github", callbackURL: "/#signed-in" }),
    }),
  );

  // SAFETY: better-auth answers a social sign-in with the address to open.
  const { url } = (await started.json()) as { url: string };
  const state = new URL(url).searchParams.get("state") ?? "";

  const done = await auth.handler(
    new Request(`${site.origin}/api/auth/callback/github?code=c&state=${state}`, {
      headers: { cookie: cookies(started) },
    }),
  );

  return { cookie: cookies(done), location: done.headers.get("location") ?? "" };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Auth", () => {
  it("makes the first person the admin of the existing space, then invites others", async () => {
    const sql = memorySql();

    Auth.migrate(sql);

    const first = Auth.addMember(sql, { name: "", email: "", role: "member" });

    expect(first.ok).toBe(true);

    if (!first.ok) return;

    Auth.addDevice(sql, "legacyhash", first.userId, "First device");

    expect(Auth.resolve(sql, "legacyhash")).toMatchObject({ role: "admin", space: "owner" });

    const second = Auth.addMember(sql, { name: "Ana", email: "Ana@Example.com", role: "member" });

    expect(Auth.spaceOfEmail(sql, "ANA@example.com")).toMatch(/^u_/);
    expect(Auth.spaceOfEmail(sql, "nobody@example.com")).toBeNull();

    expect(second.ok).toBe(true);

    if (!second.ok) return;

    expect(Auth.member(sql, second.userId)).toMatchObject({
      email: "ana@example.com",
      joined: false,
    });

    const code = await Auth.newInvite(sql, second.userId);
    const token = await Auth.acceptInvite(sql, code, "Phone");

    expect(token).not.toBeNull();
    expect(await Auth.acceptInvite(sql, code, "Again")).toBeNull();

    const caller = Auth.resolve(sql, await Auth.sha256(token ?? ""));

    expect(caller).toMatchObject({ role: "member", space: `u_${second.userId}` });
    expect(Auth.removeMember(sql, first.userId)).toBe("Someone must stay an admin.");
    expect(Auth.removeMember(sql, second.userId)).toBeNull();
    expect(Auth.resolve(sql, await Auth.sha256(token ?? ""))).toBeNull();
  });

  it("signs in by magic link and trades the session for a device token", async () => {
    const sql = memorySql();

    Auth.migrate(sql);

    const added = Auth.addMember(sql, { name: "Casey", email: "casey@example.com", role: "admin" });

    if (!added.ok) throw new Error(added.reason);

    const outbox: Array<Auth.Mail> = [];

    const auth = Auth.makeAuth(sql, {
      secret: "s".repeat(64),
      site,
      providers: [],
      email: true,
      outbox,
    });

    const unknown = await auth.handler(
      new Request(`${site.origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: site.origin },
        body: JSON.stringify({ email: "stranger@example.com", callbackURL: "/" }),
      }),
    );

    // No sign-up: a stranger gets no link (better-auth still answers ok, so addresses do not leak).
    expect(unknown.status).toBeLessThan(500);
    expect(outbox).toHaveLength(0);

    const sent = await auth.handler(
      new Request(`${site.origin}/api/auth/sign-in/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: site.origin },
        body: JSON.stringify({ email: "casey@example.com", callbackURL: "/#signed-in" }),
      }),
    );

    expect(sent.status).toBe(200);
    expect(outbox[0]?.url.startsWith(`${site.origin}/api/auth/magic-link/verify`)).toBe(true);

    const verified = await auth.handler(new Request(outbox[0]?.url ?? ""));

    expect(verified.status).toBe(302);

    const cookie = verified.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");

    const token = await Auth.exchange(sql, auth, new Headers({ cookie }), "Browser");

    expect(token).not.toBeNull();
    expect(Auth.resolve(sql, await Auth.sha256(token ?? ""))?.userId).toBe(added.userId);
    // The session is spent.
    expect(await Auth.exchange(sql, auth, new Headers({ cookie }), "Browser")).toBeNull();
  });

  it("trusts the deployment's own domain, and carries a sign-in with a short-lived code", async () => {
    const sql = memorySql();

    Auth.migrate(sql);

    const first = "https://farstep-web.example.workers.dev";
    const domain = "https://farstep.test";

    Auth.allowOrigin(sql, first);

    expect(Auth.isTrusted(sql, first, domain)).toBe(true);
    expect(Auth.isTrusted(sql, domain, domain)).toBe(true);
    expect(Auth.isTrusted(sql, domain, null)).toBe(false);
    expect(Auth.isTrusted(sql, "https://evil.test", domain)).toBe(false);
    expect(Auth.otherAddresses(sql, domain, [domain])).toEqual([first]);
    expect(Auth.otherAddresses(sql, domain, [first])).toEqual([domain]);

    const added = Auth.addMember(sql, { name: "", email: "", role: "admin" });

    if (!added.ok) throw new Error(added.reason);

    const code = await Auth.newInvite(sql, added.userId, Auth.CARRY_MS);
    const token = await Auth.acceptInvite(sql, code, "Browser");

    expect(Auth.resolve(sql, await Auth.sha256(token ?? ""))?.userId).toBe(added.userId);
    expect(await Auth.acceptInvite(sql, code, "Browser")).toBeNull();

    const late = await Auth.newInvite(sql, added.userId, -1);

    expect(await Auth.acceptInvite(sql, late, "Browser")).toBeNull();
  });

  it("lets a signed-in device add a passkey, and no one else", async () => {
    const sql = memorySql();

    Auth.migrate(sql);

    const added = Auth.addMember(sql, { name: "Casey", email: "casey@example.com", role: "admin" });

    if (!added.ok) throw new Error(added.reason);

    const token = await Auth.mintDevice(sql, added.userId, "Browser");

    const auth = Auth.makeAuth(sql, {
      secret: "s".repeat(64),
      site,
      providers: [],
      email: false,
      outbox: [],
    });

    const options = (authorization: string) =>
      auth.handler(
        new Request(`${site.origin}/api/auth/passkey/generate-register-options`, {
          headers: { authorization, origin: site.origin },
        }),
      );

    const mine = await options(`Bearer ${token}`);
    const body = await mine.text();

    expect(mine.status).toBe(200);
    expect(body).toContain("challenge");
    expect(body).toContain("farstep.test");

    expect((await options("Bearer " + "0".repeat(64))).status).toBeGreaterThanOrEqual(400);
    expect((await options("")).status).toBeGreaterThanOrEqual(400);
  });

  it("links a GitHub account only by an email that GitHub verified, and keeps linked ones", async () => {
    const sql = memorySql();

    Auth.migrate(sql);

    const added = Auth.addMember(sql, { name: "Casey", email: "casey@example.com", role: "admin" });

    if (!added.ok) throw new Error(added.reason);

    Auth.markVerified(sql, added.userId);

    const auth = Auth.makeAuth(sql, {
      secret: "s".repeat(64),
      site,
      providers: [{ provider: "github", clientId: "id", clientSecret: "secret" }],
      email: false,
      outbox: [],
    });

    const signedIn = async (verified: boolean) => {
      const { cookie } = await signInWithGitHub(auth, "casey@example.com", verified);

      return Auth.exchange(sql, auth, new Headers({ cookie }), "Browser");
    };

    expect(await signedIn(false)).toBeNull();
    expect(Auth.member(sql, added.userId)?.providers).toEqual([]);

    expect(await signedIn(true)).not.toBeNull();
    expect(Auth.member(sql, added.userId)?.providers).toEqual(["github"]);

    // Linked before: it signs in by the account's id, whatever its email is now.
    expect(await signedIn(false)).not.toBeNull();
  });
});
