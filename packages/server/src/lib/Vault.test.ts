import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Vault from "./Vault.ts";

const ACCOUNT = { id: "a".repeat(32), name: "Home" };
const TOKEN = "pasted-token-pasted-token";
const REPORT = { from: "2026-12-01", checkedAt: Date.now(), lines: [] };

const open = (installer = { usageToken: "", deployToken: "" }) => {
  const kept = new Map<string, string>();

  const vault = Vault.make(
    {
      get: async (key) => kept.get(key),
      put: async (key, value) => void kept.set(key, value),
      remove: async (key) => void kept.delete(key),
    },
    { key: "11".repeat(32), prefix: "farstep", stage: "prod", account: ACCOUNT, ...installer },
  );

  return { kept, vault };
};

const old = {
  deploys: { account: ACCOUNT, token: TOKEN, connectedAt: 5 },
  cost: { token: TOKEN, report: REPORT, shared: true },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the vault", () => {
  it("takes the tokens that an older Farstep kept, and seals them again", async () => {
    const { kept, vault } = open();

    await Effect.runPromise(vault.adopt(old));

    expect(await Effect.runPromise(vault.status)).toEqual({ account: ACCOUNT, connectedAt: 5 });
    expect(await Effect.runPromise(vault.deployToken)).toBe(TOKEN);
    expect(await Effect.runPromise(vault.cost(false))).toMatchObject({ connected: true });
    expect([...kept.values()].join("")).not.toContain(TOKEN);
  });

  it("keeps a newer connection when an old one comes late", async () => {
    const { vault } = open();

    await Effect.runPromise(vault.adopt(old));

    await Effect.runPromise(
      vault.adopt({
        deploys: { ...old.deploys, token: "older-token-older-token", connectedAt: 1 },
        cost: null,
      }),
    );

    expect(await Effect.runPromise(vault.deployToken)).toBe(TOKEN);
  });

  it("uses the installer's token until an admin connects another account", async () => {
    const { vault } = open({ usageToken: "", deployToken: "installer" });

    expect(await Effect.runPromise(vault.status)).toEqual({ account: ACCOUNT, connectedAt: null });
    expect(await Effect.runPromise(vault.deployToken)).toBe("installer");

    await Effect.runPromise(vault.adopt(old));
    expect(await Effect.runPromise(vault.deployToken)).toBe(TOKEN);

    await Effect.runPromise(vault.disconnect);
    expect(await Effect.runPromise(vault.deployToken)).toBe("installer");
    expect(await Effect.runPromise(vault.cost(false))).toMatchObject({ connected: false });
  });

  it("reads errors with the installer's token, also when an admin pasted one", async () => {
    const asked: Array<string | null> = [];

    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      asked.push(new Headers(init.headers).get("authorization"));

      return new Response("{}", { status: 403 });
    });

    const { vault } = open({ usageToken: "", deployToken: "installer" });

    await Effect.runPromise(vault.adopt(old));
    await Effect.runPromise(Effect.ignore(vault.errors({ workers: ["shop"], since: 0 })));
    expect(asked).toEqual(["Bearer installer"]);
  });

  it("connects a pasted token, and answers without it", async () => {
    const asked: Array<string> = [];

    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);

      return url.endsWith("/graphql")
        ? new Response("{}", { status: 403 })
        : Response.json({ success: true, result: [ACCOUNT] });
    });

    const { vault } = open();
    const answer = await Effect.runPromise(vault.connect({ token: ` ${TOKEN} `, accountId: null }));

    expect(answer).toMatchObject({ status: { account: ACCOUNT } });
    expect(JSON.stringify(answer)).not.toContain(TOKEN);
    expect(asked.length).toBeGreaterThan(1);
    expect(await Effect.runPromise(vault.deployToken)).toBe(TOKEN);
  });
});
