import { describe, expect, it } from "vitest";
import { errorsIn } from "./AppErrors.ts";
import { ownAddress, pass, type Send } from "./PreviewGate.ts";

const ACCOUNT = "a".repeat(32);
const PREFIX = "fsp-0123456789ab";
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;

/** An account with nothing in it that takes every request, and what it was sent. */
const cloudflare = () => {
  const sent: Array<string> = [];
  let metadata = "";

  const send: Send = async (path, init) => {
    const at = path.replace(`/accounts/${ACCOUNT}`, "");

    sent.push(`${init.method} ${at}`);

    if (init.body instanceof FormData) {
      const part = init.body.get("metadata");

      metadata = part === null ? "" : await new Response(part).text();
    }

    if (at === "/workers/subdomain") return Response.json({ result: { subdomain: "acme" } });

    if (init.method === "POST" && at === "/storage/kv/namespaces")
      return Response.json({ result: { id: "kv-of-preview", title: "x" } });

    return at.startsWith("/storage/kv/namespaces?")
      ? Response.json({ result: [] })
      : Response.json({ result: { id: "kv-production", title: "Sessions" } });
  };

  return { sent, send, metadata: () => metadata };
};

const asked = (method: string, path: string, body: ArrayBuffer | null = null, type = "") => ({
  method,
  url: `${API}${path}`,
  headers: new Headers(type === "" ? {} : { "content-type": type }),
  body,
});

const preview = { prefix: PREFIX, accountId: ACCOUNT, keys: { MODEL_KEY: "test-key" } };

describe("the gate of a preview", () => {
  it("uploads to the preview's own Worker, with its own storage and test keys", async () => {
    const form = new FormData();

    const bindings = [
      { type: "kv_namespace", name: "SESSIONS", namespace_id: "kv-production" },
      { type: "secret_text", name: "MODEL_KEY", text: "from the change" },
      { type: "hyperdrive", name: "PG", id: "production-database" },
    ];

    form.set(
      "metadata",
      new Blob([JSON.stringify({ main_module: "a.js", bindings })], { type: "application/json" }),
    );
    form.set("a.js", new File(["export default {}"], "a.js"));

    const request = new Request("https://x.example", { method: "POST", body: form });
    const account = cloudflare();

    const { uploaded, refused } = await pass(
      asked(
        "PUT",
        "/workers/scripts/shop",
        await request.arrayBuffer(),
        request.headers.get("content-type") ?? "",
      ),
      preview,
      account.send,
    );

    expect(refused).toBeNull();
    expect(uploaded).toEqual({
      worker: `${PREFIX}-shop`,
      address: `https://${PREFIX}-shop.acme.workers.dev`,
      left: ["PG (hyperdrive)"],
      objects: null,
    });
    expect(account.sent).toContain(`PUT /workers/scripts/${PREFIX}-shop`);
    expect(account.metadata()).toContain("kv-of-preview");
    expect(account.metadata()).toContain("test-key");
    expect(account.metadata()).not.toMatch(/kv-production|production-database|from the change/);
  });

  it("asks again when Cloudflare fails, and does not make a second database", async () => {
    const made: Array<{ readonly uuid: string; readonly name: string }> = [];

    const send: Send = async (path, init) => {
      if (init.method === "POST" && path.endsWith("/d1/database")) {
        made.push({ ...JSON.parse(String(init.body)), uuid: "own" });

        // The answer is lost, but the database is there.
        return new Response("internal error", { status: 500 });
      }

      return path.includes("/d1/database?name=")
        ? Response.json({ result: made })
        : path.endsWith("/query")
          ? Response.json({ result: path })
          : new Response("no", { status: 404 });
    };

    const { response } = await pass(asked("POST", "/d1/database/production/query"), preview, send);

    expect(await response.json()).toEqual({
      result: `/accounts/${ACCOUNT}/d1/database/own/query`,
    });
    expect(made).toHaveLength(1);
  });

  it("lists only its own Workers, as the tool that made them knows them", async () => {
    const long = "a-name-that-does-not-fit-behind-the-prefix-of-a-preview";
    const workers = [{ id: "production", tag: "0", tags: ["secret"] }];

    const send: Send = async (path, init) => {
      if (init.body instanceof FormData) {
        const { tags } = await new Response(init.body.get("metadata")).json<{ tags: string[] }>();

        workers.push({ id: path.split("/").at(-1) ?? "", tag: "1", tags });
      }

      return Response.json({ result: workers });
    };

    for (const name of ["shop", long]) {
      const form = new FormData();

      form.set("metadata", JSON.stringify({ tags: ["alchemy:id:Shop"] }));

      const upload = new Request("https://x.example", { method: "POST", body: form });
      const type = upload.headers.get("content-type") ?? "";

      await pass(
        asked("PUT", `/workers/scripts/${name}`, await upload.arrayBuffer(), type),
        preview,
        send,
      );
    }

    const { response } = await pass(asked("GET", "/workers/scripts"), preview, send);

    expect(await response.json()).toMatchObject({
      result: [
        { id: "shop", tag: "1", tags: ["alchemy:id:Shop"] },
        { id: long, tag: "1", tags: expect.arrayContaining(["alchemy:id:Shop"]) },
      ],
    });
  });

  it("sends a request for the account's own Worker to the preview's", () => {
    const at = (url: string) => ownAddress(PREFIX, "acme", new URL(url));

    expect(at("https://alchemy-state-store.acme.workers.dev/state?a=1")).toBe(
      `https://${PREFIX}-alchemy-state-store.acme.workers.dev/state?a=1`,
    );
    expect(at("https://shop.other.workers.dev/")).toBeNull();
  });

  it("never changes what is not the preview's", async () => {
    for (const [method, path] of [
      ["DELETE", "/storage/kv/namespaces/kv-production"],
      ["PUT", "/storage/kv/namespaces/kv-production/values/a"],
      ["PUT", "/workers/scripts/shop%2F..%2F..%2Ftokens"],
      ["POST", "/tokens"],
      ["POST", "/access/apps"],
    ] as const) {
      const account = cloudflare();
      const { response } = await pass(asked(method, path), preview, account.send);
      const changes = account.sent.filter((line) => !line.startsWith("GET"));

      expect(
        changes.every(
          (line) => line === "POST /storage/kv/namespaces" || line.includes("kv-of-preview"),
        ),
      ).toBe(true);
      expect(response.ok && changes.length === 0).toBe(false);
    }

    // A custom domain is production's: the tool gets an answer, and nothing is set.
    const account = cloudflare();
    const domain = new TextEncoder().encode('{"hostname":"shop.example","service":"shop"}').buffer;

    await pass(asked("PUT", "/workers/domains", domain, "application/json"), preview, account.send);
    expect(account.sent.filter((line) => !line.startsWith("GET"))).toEqual([]);

    const elsewhere = { ...asked("GET", ""), url: API.replace(ACCOUNT, "b".repeat(32)) };

    expect((await pass(elsewhere, preview, cloudflare().send)).response.status).toBe(403);
  });
});

const event = (worker: string, over: Readonly<Record<string, string>>) => ({
  timestamp: 5000,
  $metadata: { service: worker, level: "error", error: "no cart", ...over },
  source: { exception: { name: "TypeError", stack: "at cart (a.js:1)" } },
  $workers: {
    event: { request: { method: "GET", path: "/cart?token=secret", headers: { cookie: "c" } } },
  },
});

describe("the errors of a deployed app", () => {
  it("keeps what finds the fault, from the asked Workers only", () => {
    const events = [
      event("shop", {}),
      event("other", {}),
      event("shop", { type: "cf-worker-event" }),
      event("shop", { error: "GET https://x.example/a?key=secret failed" }),
    ];

    const errors = errorsIn(JSON.stringify({ result: { events: { events } } }), ["shop"]) ?? [];

    expect(errors.map((error) => [error.worker, error.message, error.request])).toEqual([
      ["shop", "TypeError: no cart", "GET /cart"],
      ["shop", "TypeError: GET https://x.example/a failed", "GET /cart"],
    ]);
    expect(JSON.stringify(errors)).not.toMatch(/secret|cookie/);
    expect(errorsIn("<html>", ["shop"])).toBeNull();
  });
});
