import { describe, expect, it } from "vitest";
import { grantOf } from "./cloudflare-tokens.ts";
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

    const result = method === "POST" ? { id: "id2", value: "new" } : have.map((name) => ({ name }));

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
const USAGE_MADE = `${USAGE}_MADE_${grantOf("usage")}_id1`;
const DEPLOY_MADE = `${DEPLOY}_MADE_${grantOf("deploys")}_id1`;

describe("the installer's tokens", () => {
  it("makes them once, and leaves them alone on an update", async () => {
    const first = cloudflare([]);

    expect(await placeTokens({ ...place, call: first.call })).toEqual(["usage", "deploys"]);
    expect([...first.stored.keys()]).toEqual([
      USAGE,
      USAGE_MADE.replace("id1", "id2"),
      DEPLOY,
      DEPLOY_MADE.replace("id1", "id2"),
    ]);

    const later = cloudflare([USAGE, USAGE_MADE, DEPLOY, DEPLOY_MADE]);

    expect(await placeTokens({ ...place, call: later.call })).toEqual(["usage", "deploys"]);
    expect(later.calls).toEqual(["GET secrets"]);
  });

  it("makes a new token when the permissions changed, and deletes the one before", async () => {
    const before = `${DEPLOY}_MADE_00000000_id1`;
    const { call, calls, stored } = cloudflare([USAGE, USAGE_MADE, DEPLOY, before]);

    expect(await placeTokens({ ...place, call })).toEqual(["usage", "deploys"]);
    expect([...stored.keys()]).toEqual([DEPLOY, DEPLOY_MADE.replace("id1", "id2")]);
    expect(calls.filter((item) => item.startsWith("DELETE"))).toEqual([
      "DELETE id1",
      `DELETE ${before}`,
    ]);
  });

  it("keeps the old token when Cloudflare refuses a new one", async () => {
    const { call, calls, stored } = cloudflare([USAGE, DEPLOY], "POST tokens");

    expect(await placeTokens({ ...place, call })).toEqual(["usage", "deploys"]);
    expect(stored.size).toBe(0);
    expect(calls.some((item) => item.startsWith("DELETE"))).toBe(false);
  });

  it("leaves a token alone that nobody decided on, and makes new ones on request", async () => {
    const { call, calls } = cloudflare([USAGE, USAGE_MADE, DEPLOY]);

    await placeTokens({ ...place, call, renew: true, wanted: { usage: true, deploys: null } });
    expect(calls.filter((item) => item === "POST tokens")).toHaveLength(1);
    expect(calls).toContain("DELETE id1");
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
    const { call, calls } = cloudflare([USAGE, USAGE_MADE, DEPLOY, DEPLOY_MADE]);

    await placeTokens({ ...place, call, wanted: { usage: true, deploys: false } });
    expect(calls).toEqual(["GET secrets", `DELETE ${DEPLOY}`, `DELETE ${DEPLOY_MADE}`]);
  });

  it("goes on when Cloudflare refuses to make one", async () => {
    const { call, stored } = cloudflare([], "POST tokens");

    expect(await placeTokens({ ...place, call })).toEqual([]);
    expect(stored.size).toBe(0);
  });
});
