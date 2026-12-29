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

  it("keeps an account disconnected when a read of its numbers ends later", async () => {
    /** What an admin does while Cloudflare works out the numbers, once. */
    const during: Array<() => Promise<void>> = [];

    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!url.endsWith("/graphql")) return Response.json({ success: true, result: [ACCOUNT] });

      await during.pop()?.();

      // An empty list for each name in the question, which is JSON with its line ends escaped.
      const query = String(init?.body).replaceAll("\\n", " ");
      const names = [...query.matchAll(/(\w+): \w+\(/g)].map(([, name]) => [name, []]);

      return Response.json({
        data: { viewer: { accounts: [Object.fromEntries(names)] } },
        errors: null,
      });
    });

    const read = open();

    await Effect.runPromise(
      read.vault.adopt({
        deploys: null,
        cost: { token: TOKEN, report: { ...REPORT, checkedAt: 0 } },
      }),
    );
    during.push(async () => void (await Effect.runPromise(read.vault.disconnectCost)));
    expect(await Effect.runPromise(read.vault.cost(false))).toMatchObject({ connected: false });
    expect(read.kept.size).toBe(0);

    const connect = open();

    during.push(async () => void (await Effect.runPromise(connect.vault.disconnect)));
    await Effect.runPromise(connect.vault.connect({ token: TOKEN, accountId: null }));
    expect(connect.kept.size).toBe(0);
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
