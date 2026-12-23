import { describe, expect, it } from "vitest";
import { type Answer, placeTokens } from "./vault-tokens.ts";

/** A Cloudflare that has some secrets on the Vault Worker, and refuses some calls. */
const cloudflare = (have: ReadonlyArray<string>, refuses = "nothing") => {
  const calls: Array<string> = [];
  const stored = new Map<string, string>();

  // Every answer is JSON, as from Cloudflare.
  const answerTo = (method: string, path: string, body: string) => {
    const end = path.split("/").at(-1) ?? "";

    calls.push(`${method} ${end}`);

    if (`${method} ${end}` === refuses)
      return `{"success":false,"errors":[{"code":10000,"message":"no"}],"result":null}`;

    if (method === "PUT") {
      const secret = JSON.parse(body);

      stored.set(secret.name, secret.text);
    }

    const result = method === "POST" ? { value: "new" } : have.map((name) => ({ name }));

    return JSON.stringify({ success: true, errors: [], result });
  };

  return {
    calls,
    stored,
    call: async <T>(path: string, init: RequestInit = {}): Promise<Answer<T>> =>
      JSON.parse(answerTo(init.method ?? "GET", path, String(init.body ?? ""))),
  };
};

const place = {
  accountId: "a".repeat(32),
  worker: "farstep-vault-prod-x",
  prefix: "farstep",
  wanted: { usage: true, deploys: true },
  old: { usage: "", deploys: "" },
  say: () => {},
};

const USAGE = "FARSTEP_USAGE_TOKEN";
const DEPLOY = "FARSTEP_DEPLOY_TOKEN";

describe("the installer's tokens", () => {
  it("makes them once, and leaves them alone on an update", async () => {
    const first = cloudflare([]);

    expect(await placeTokens({ ...place, call: first.call })).toEqual(["usage", "deploys"]);
    expect([...first.stored.keys()]).toEqual([USAGE, DEPLOY]);

    const later = cloudflare([USAGE, DEPLOY]);

    expect(await placeTokens({ ...place, call: later.call })).toEqual(["usage", "deploys"]);
    expect(later.calls).toEqual(["GET secrets"]);
  });

  it("moves the tokens of an older .env, and makes none", async () => {
    const { call, calls, stored } = cloudflare([]);

    await placeTokens({ ...place, call, old: { usage: "old-1", deploys: "old-2" } });
    expect([...stored.values()]).toEqual(["old-1", "old-2"]);
    expect(calls).not.toContain("POST tokens");
  });

  it("keeps the line in .env when Cloudflare does not take the token", async () => {
    const { call } = cloudflare([], "PUT secrets");

    expect(await placeTokens({ ...place, call, old: { usage: "old-1", deploys: "" } })).toEqual([]);
  });

  it("takes a token away when it is no longer wanted", async () => {
    const { call, calls } = cloudflare([USAGE, DEPLOY]);

    await placeTokens({ ...place, call, wanted: { usage: true, deploys: false } });
    expect(calls).toEqual(["GET secrets", `DELETE ${DEPLOY}`]);
  });

  it("goes on when Cloudflare refuses to make one", async () => {
    const { call, stored } = cloudflare([], "POST tokens");

    expect(await placeTokens({ ...place, call })).toEqual([]);
    expect(stored.size).toBe(0);
  });
});
