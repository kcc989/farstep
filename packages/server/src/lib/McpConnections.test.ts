import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { RuntimeContext } from "alchemy";
import { afterEach, expect, it, vi } from "vitest";
import * as McpConnections from "./McpConnections.ts";

const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
  // SAFETY: the runtime context is only for the Durable Object's own calls.
  Effect.runPromise(effect as Effect.Effect<A, E>);

const A = "https://a.example/mcp";
const B = "https://b.example/mcp";

/** Two servers that want a sign-in, and what they got. Each token is named after its code. */
const web = () => {
  /** Requests with a token, as host and token. */
  const sent: Array<string> = [];
  /** What else happens while the provider works out a token, once. */
  const during: Array<() => Promise<void>> = [];
  /** Answers of the provider in place of a token, one for each request. */
  const faults: Array<() => Response> = [];
  let seconds = 3600;

  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const token = new Headers(init?.headers).get("authorization");

    if (token !== null) sent.push(`${url.host} ${token}`);

    if (url.pathname.startsWith("/.well-known/oauth-authorization-server"))
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: `${url.origin}/authorize`,
        token_endpoint: `${url.origin}/token`,
        registration_endpoint: `${url.origin}/register`,
        code_challenge_methods_supported: ["S256"],
      });

    if (url.pathname === "/register") return Response.json({ client_id: "c" }, { status: 201 });

    if (url.pathname === "/token") {
      const form = new URLSearchParams(String(init?.body));
      const from = form.get("code") ?? form.get("refresh_token");
      const lasts = seconds;

      await during.pop()?.();

      const fault = faults.pop();

      if (fault !== undefined) return fault();

      return Response.json({
        access_token: `access-${from}`,
        refresh_token: `again-${from}`,
        expires_in: lasts,
      });
    }

    if (url.pathname === "/mcp") {
      if (token === null) return new Response(null, { status: 401 });

      const rpc = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))(
        String(init?.body),
      );

      const result =
        rpc["method"] === "tools/list"
          ? { tools: [{ name: "search", inputSchema: { type: "object" } }] }
          : { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } };

      return Response.json({ jsonrpc: "2.0", id: rpc["id"], result });
    }

    return new Response(null, { status: 404 });
  });

  return { sent, during, faults, last: (next: number) => void (seconds = next) };
};

const open = async (name = "docs") => {
  const data = new Map<string, string>();

  const kv: McpConnections.Host["kv"] = {
    get: <S extends Schema.Codec<unknown, unknown>>(schema: S, key: string) =>
      Effect.sync(() =>
        Option.flatMap(Option.fromUndefinedOr(data.get(key)), (raw) =>
          Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw),
        ),
      ),
    put: <S extends Schema.Codec<unknown, unknown>>(schema: S, key: string, value: S["Type"]) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => void data.set(key, raw)),
        Effect.orDie,
      ),
    remove: (key: string) => Effect.sync(() => void data.delete(key)),
    list: () => Effect.succeed([]),
    // SAFETY: only `adopt` reads the raw storage, which is not used here.
    state: undefined as never,
  };

  const mcp = await run(McpConnections.make({ kv, dataKey: () => Redacted.make("11".repeat(32)) }));

  const [connection] = await run(mcp.add(name, A, "", null));

  if (connection === undefined) throw new Error("no connection");

  const { id } = connection;

  const signIn = async (code: string, midway?: () => Promise<void>) => {
    const { url } = await run(
      mcp.startSignIn("owner", id, "https://f.example/callback", "https://f.example/client.json"),
    );

    await midway?.();

    const nonce = new URL(url).searchParams.get("state")?.split("~")[1] ?? "";

    await run(mcp.finishSignIn(nonce, { code, iss: null, error: null }));

    expect((await run(mcp.list)).find((item) => item.id === id)?.status).toBe("active");
  };

  return { data, id, mcp, signIn };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("follows only the current OAuth attempt, through the callback and tool check", async () => {
  const { during } = web();
  const { id, mcp } = await open("Lore News");
  await expect(run(mcp.add("lore news", B, "", null))).rejects.toThrow("Lore News");
  await expect(run(mcp.add("Lore-News", B, "", null))).rejects.toThrow("Lore News");
  expect(await run(mcp.list)).toMatchObject([{ id, name: "Lore News", url: A }]);
  const other = (await run(mcp.add("other", B, "", null))).find((c) => c.name === "other");

  if (!other) throw new Error("missing second server");

  const start = async () => {
    const { url, attempt } = await run(
      mcp.startSignIn("owner", id, "https://f.example/callback", "https://f.example/client.json"),
    );

    const nonce = new URL(url).searchParams.get("state")?.split("~")[1] ?? "";

    return {
      follow: (cancel = false) => run(mcp.followSignIn(id, attempt, cancel)),
      finish: (iss: string | null = null, error: string | null = null) =>
        run(mcp.finishSignIn(nonce, { code: error === null ? "ok" : null, iss, error })),
      attempt,
    };
  };

  const old = await start();
  const latest = await start();
  await expect(old.finish()).rejects.toThrow("expired");
  expect((await old.follow(true)).error).toBeTruthy();
  expect((await run(mcp.followSignIn(other.id, latest.attempt, true))).error).toBeTruthy();
  expect(await latest.follow()).toEqual({ done: false, error: null });
  await latest.finish();
  expect(await latest.follow()).toEqual({ done: true, error: null });
  expect(await run(mcp.list)).toMatchObject([
    { id, name: "Lore News", status: "active", tools: ["search"] },
    { id: other.id, status: "pending" },
  ]);
  await expect(latest.finish()).rejects.toThrow("expired");

  const denied = await start();
  await expect(denied.finish(null, "access_denied")).rejects.toThrow("cancelled");
  expect((await denied.follow()).error).toContain("cancelled");
  const wrong = await start();
  await expect(wrong.finish(B)).rejects.toThrow("provider");
  expect((await wrong.follow()).error).toContain("provider");
  const cancelled = await start();
  during.push(async () => {
    await cancelled.follow(true);
  });
  await expect(cancelled.finish()).rejects.toThrow("Sign in again");
  expect((await cancelled.follow()).error).toContain("cancelled");
  const timedOut = await start();
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);

  try {
    expect((await timedOut.follow()).error).toContain("expired");
    await expect(timedOut.finish()).rejects.toThrow("expired");
  } finally {
    clock.mockRestore();
  }
});

it("sends the token of one address to no other when the connection changes", async () => {
  const { during, last, sent } = web();
  const before = await open();

  // The person gives the connection another address before the provider sends them back.
  await expect(
    before.signIn("one", async () => void (await run(before.mcp.add("docs", B, "", null)))),
  ).rejects.toThrow("Sign in again");
  expect(sent.filter((item) => item.startsWith("b.example"))).toEqual([]);

  // The same while the provider works out the token.
  const midway = await open();

  during.push(async () => void (await run(midway.mcp.add("docs", B, "", null))));
  await expect(midway.signIn("two")).rejects.toThrow("Sign in again");
  expect(sent.filter((item) => item.startsWith("b.example"))).toEqual([]);

  // And while an old token is made new.
  const renewed = await open();

  last(1);
  await renewed.signIn("three");
  last(3600);
  during.push(async () => void (await run(renewed.mcp.add("docs", B, "", null))));
  expect(await run(renewed.mcp.target(renewed.id))).toBeNull();
  expect(sent.filter((item) => item.startsWith("b.example"))).toEqual([]);
  expect([...renewed.data.keys()].filter((key) => key.startsWith("mcpoauth"))).toEqual([]);
});

it("keeps a new sign-in when news about the old token comes late", async () => {
  const { during, last } = web();
  const { data, id, mcp, signIn } = await open();

  await signIn("one");
  await signIn("two");

  // A request that went out with the first token.
  expect(await run(mcp.rejected(id, { url: A, token: "access-one" }))).toBeNull();
  expect(await run(mcp.target(id))).toEqual({ url: A, token: "access-two" });
  expect(await run(mcp.rejected(id, { url: A, token: "access-two" }))).not.toBeNull();
  expect(await run(mcp.target(id))).toBeNull();

  // Removed while its token is made new: nothing of it stays.
  last(1);
  await signIn("three");
  last(3600);
  during.push(async () => void (await run(mcp.remove(id))));
  expect(await run(mcp.target(id))).toBeNull();
  expect([...data.keys()].filter((key) => key.startsWith("mcp") && key.endsWith(id))).toEqual([]);
});

const down = () => new Response("busy", { status: 503 });

const unreachable = () => {
  throw new TypeError("network");
};

const refusal = (error: string, status: number) => () => Response.json({ error }, { status });

it("keeps a connection on while the provider is out of order, and ends it on a refusal", async () => {
  const { during, faults, last } = web();
  const { data, id, mcp, signIn } = await open();

  // Close to its end, but still valid. The check after the sign-in renewed it once.
  last(30);
  await signIn("one");
  faults.push(down);
  expect(await run(mcp.target(id))).toEqual({ url: A, token: "access-again-one" });

  last(0);
  await signIn("two");

  for (const fault of [down, unreachable, refusal("temporarily_unavailable", 400)]) {
    faults.push(fault);
    expect(await run(mcp.target(id))).toBe("unavailable");
  }

  // A check in Settings during the fault leaves it on too.
  faults.push(down);
  expect((await run(mcp.check(id)))[0]).toMatchObject({ status: "active" });

  // The provider is back, with the same sign-in.
  last(3600);
  expect(await run(mcp.target(id))).toEqual({ url: A, token: "access-again-again-two" });

  // Some providers refuse with 200.
  for (const refused of [refusal("invalid_grant", 400), refusal("bad_refresh_token", 200)]) {
    last(0);
    await signIn("three");
    faults.push(refused);
    expect(await run(mcp.target(id))).toEqual({ url: A, token: null });
  }

  expect(await run(mcp.rejected(id, { url: A, token: null }))).not.toBeNull();
  expect(await run(mcp.target(id))).toBeNull();
  last(0);
  await signIn("three");

  // A refusal of the old sign-in says nothing about one that came meanwhile.
  const key = `mcpoauth:${id}`;
  const old = data.get(key);
  let signedIn: Promise<void> | undefined;

  during.push(async () => {
    last(3600);
    // Its check waits for this renewal, so only its save can be waited for here.
    signedIn = signIn("four");
    await vi.waitFor(() => expect(data.get(key)).not.toBe(old));
    faults.push(refusal("invalid_grant", 400));
  });
  expect(await run(mcp.target(id))).toEqual({ url: A, token: "access-four" });
  await signedIn;
  expect(await run(mcp.rejected(id, { url: A, token: null }))).toBeNull();
});
