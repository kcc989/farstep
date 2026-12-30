import { afterEach, expect, it, vi } from "vitest";
import * as AccessSignIn from "./AccessSignIn.ts";
import * as Auth from "./Auth.ts";
import { memorySql } from "./TestSql.ts";

const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  hash: "SHA-256",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
};

interface Claims {
  readonly iss?: string;
  readonly aud?: ReadonlyArray<string>;
  readonly exp?: number;
  readonly sub?: string;
}

const part = (
  value: Claims & { readonly alg?: string; readonly kid?: string; readonly email?: string },
) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A team of Cloudflare Access: it signs tokens, and its keys are at its own address. */
const makeTeam = async (issuer: string) => {
  const pair = await crypto.subtle.generateKey(RSA, true, ["sign", "verify"]);
  const { n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);

  const token = async (claims: Claims) => {
    const input = `${part({ alg: "RS256", kid: "k" })}.${part({
      iss: issuer,
      aud: ["farstep"],
      exp: Date.now() / 1000 + 60,
      sub: "casey",
      email: "casey@example.com",
      ...claims,
    })}`;

    const signature = await crypto.subtle.sign(RSA.name, pair.privateKey, Buffer.from(input));

    return `${input}.${Buffer.from(signature).toString("base64url")}`;
  };

  return { issuer, keys: [{ kid: "k", n, e }], token };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("signs in only the person who linked this Cloudflare Access login", async () => {
  const ours = await makeTeam("https://ours.cloudflareaccess.com");
  const theirs = await makeTeam("https://theirs.cloudflareaccess.com");

  vi.stubGlobal("fetch", (url: string) => {
    const team = [ours, theirs].find(({ issuer }) => url === `${issuer}/cdn-cgi/access/certs`);

    return team === undefined
      ? Promise.reject(new Error(`unexpected request to ${url}`))
      : Promise.resolve(Response.json({ keys: team.keys }));
  });

  const sql = memorySql();

  Auth.migrate(sql);

  const added = Auth.addMember(sql, { name: "Casey", email: "", role: "admin" });

  if (!added.ok) throw new Error(added.reason);

  const signIn = async (jwt: string) => {
    const login = await AccessSignIn.verify(jwt);

    return login === null ? null : AccessSignIn.signIn(sql, login, "Phone");
  };

  const good = await ours.token({});

  // Access alone is not enough before it is linked.
  expect(await signIn(good)).toBeNull();

  const login = await AccessSignIn.verify(good);

  if (login === null) throw new Error("a good token was refused");

  AccessSignIn.link(sql, added.userId, login);

  const device = await signIn(good);

  expect(Auth.resolve(sql, await Auth.sha256(device ?? ""))?.userId).toBe(added.userId);

  const refused = {
    "another person of the team": await ours.token({ sub: "ana" }),
    "another application": await ours.token({ aud: ["blog"] }),
    "an old token": await ours.token({ exp: Date.now() / 1000 - 1 }),
    "a service token": await ours.token({ sub: "" }),
    "another team": await theirs.token({}),
    "another team that says it is ours": await theirs.token({ iss: ours.issuer }),
    "keys at another address": await theirs.token({ iss: "https://evil.example" }),
  };

  for (const [what, jwt] of Object.entries(refused))
    expect({ [what]: await signIn(jwt) }).toEqual({ [what]: null });

  AccessSignIn.unlink(sql, added.userId);
  expect(await signIn(good)).toBeNull();
});

const login = (subject: string, email: string): AccessSignIn.AccessLogin => ({
  issuer: "https://ours.cloudflareaccess.com",
  audience: ["farstep"],
  subject,
  email,
});

it("links a login by itself only when it is surely the person's", () => {
  const sql = memorySql();

  Auth.migrate(sql);

  const add = (email: string) => {
    const added = Auth.addMember(sql, { name: "", email, role: "admin" });

    if (!added.ok) throw new Error(added.reason);

    return added.userId;
  };

  const casey = login("casey", "Casey@example.com");
  const owner = add("");

  AccessSignIn.adopt(sql, owner, casey);
  expect(AccessSignIn.personOf(sql, casey)).toBe(owner);

  // Off stays off.
  AccessSignIn.unlink(sql, owner);
  AccessSignIn.adopt(sql, owner, casey);
  expect(AccessSignIn.personOf(sql, casey)).toBeNull();

  // With more people, only a login with the person's own address, and never one that is taken.
  const ana = add("ana@example.com");

  AccessSignIn.adopt(sql, ana, casey);
  expect(AccessSignIn.personOf(sql, casey)).toBeNull();

  const hers = login("ana", "ana@example.com");

  AccessSignIn.link(sql, owner, hers);
  AccessSignIn.adopt(sql, ana, hers);
  expect(AccessSignIn.personOf(sql, hers)).toBe(owner);

  AccessSignIn.unlink(sql, owner);
  AccessSignIn.adopt(sql, ana, hers);
  expect(AccessSignIn.personOf(sql, hers)).toBe(ana);
});
