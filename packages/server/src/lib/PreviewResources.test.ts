import { expect, it } from "vitest";
import { pass, type Send } from "./PreviewGate.ts";
import { resources, type Journal, type Receipt } from "./PreviewResources.ts";

const accountId = "a".repeat(32);
const account = `/accounts/${accountId}`;
const prefix = "fsp-0123456789ab";
const preview = { accountId, prefix, keys: {} };
const response = <A>(result: A) => Response.json({ success: true, result });
const absent = () => new Response(null, { status: 404 });

const journal = (): Journal => {
  const rows = new Map<string, Receipt>();

  return {
    async getReceipt(path) {
      return rows.get(path);
    },
    async remember(row) {
      rows.set(row.path, row);
    },
    async forget(path) {
      rows.delete(path);
    },
    async receipts() {
      return [...rows.values()];
    },
  };
};

it("keeps the storage made before a failed upload, retries only failed deletes and never sweeps a prefix", async () => {
  const saved = journal();
  const kv = `${account}/storage/kv/namespaces`;
  const other = { id: "existing", title: `${prefix}-sessions` };
  const live = new Map([[other.id, other]]);
  const deletes: string[] = [];
  let fail = true;

  const send: Send = async (path, init) => {
    if (path.startsWith(`${kv}?`)) return response([...live.values()]);

    if (path === kv && init.method === "POST") {
      const item = { id: `kv${live.size}`, title: JSON.parse(String(init.body)).title };
      live.set(item.id, item);

      return response(item);
    }

    if (path === `${account}/workers/scripts`) return response([]);

    if (init.method === "PUT") return new Response(null, { status: 500 });
    const id = path.slice(kv.length + 1);

    if (init.method === "DELETE") {
      deletes.push(path);

      if (fail && id === "kv1") return new Response(null, { status: 503 });
      live.delete(id);

      return response(null);
    }

    return live.has(id) ? response(live.get(id)) : absent();
  };

  const gate = resources(accountId, prefix, saved, send);
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      bindings: ["A", "B"].map((name) => ({ type: "kv_namespace", name, namespace_id: name })),
    }),
  );

  const request = new Request(
    `https://api.cloudflare.com/client/v4${account}/workers/scripts/app`,
    { method: "PUT", body: form },
  );

  const result = await pass(
    {
      method: "PUT",
      url: request.url,
      headers: request.headers,
      body: await request.arrayBuffer(),
    },
    { ...preview, mayBind: gate.mayBind },
    gate.guarded,
  );

  expect(result.response.status).toBe(500);
  expect(await gate.mayBind({ type: "kv_namespace", namespace_id: other.id })).toBe(false);
  const stranger = resources(accountId, prefix, journal(), send);
  expect((await stranger.guarded(`${kv}/kv1`, { method: "DELETE" })).status).toBe(403);
  expect((await gate.guarded(`${kv}/existing`, { method: "DELETE" })).status).toBe(403);
  expect(
    (await gate.guarded("/accounts/another/storage/kv/namespaces/kv1", { method: "DELETE" }))
      .status,
  ).toBe(403);
  expect(await gate.remove()).toBe(false);
  fail = false;
  expect(await resources(accountId, prefix, saved, send).remove()).toBe(true);
  expect(await gate.remove()).toBe(true);
  expect(deletes).toEqual([`${kv}/kv1`, `${kv}/kv2`, `${kv}/kv1`]);
  expect([...live.values()]).toEqual([other]);
});

it("refuses pre-existing Workers and replacements, and strips force from a step's own delete", async () => {
  const path = `${account}/workers/scripts`;
  const name = `${prefix}-shop`;

  const live = new Map([
    [`${prefix}-old`, "other"],
    ["production", "live"],
  ]);

  const writes: string[] = [];

  const send: Send = async (url, init) => {
    if (url === path)
      return response(
        [...live].map(([id, tag]) => ({ id, tag, tags: [`farstep:preview:${prefix}`] })),
      );

    if (init.method === "GET") return absent();
    writes.push(`${init.method} ${url}`);

    if (init.method === "DELETE") {
      live.delete(name);

      return response(null);
    }

    live.set(name, "mine");

    return response({ id: name, tag: "mine" });
  };

  const gate = resources(accountId, prefix, journal(), send);
  await gate.guarded(`${path}/${prefix}-old`, { method: "PUT" });
  await gate.guarded(`${path}/production`, { method: "DELETE" });
  await gate.guarded(`${path}/${name}`, { method: "PUT" });
  live.set(name, "replacement");
  await gate.guarded(`${path}/${name}`, { method: "DELETE" });
  expect(await gate.remove()).toBe(false);
  expect(writes).toEqual([`PUT ${path}/${name}`]);
  live.set(name, "mine");
  await gate.guarded(`${path}/${name}?force=true`, { method: "DELETE" });
  expect(writes.at(-1)).toBe(`DELETE ${path}/${name}`);
  expect(await gate.remove()).toBe(true);
});

it("never empties a replacement bucket or deletes a shared Secrets Store", async () => {
  const saved = journal();
  const buckets = `${account}/r2/buckets`;
  const store = `${account}/secrets_store/stores/shared`;
  const name = `${prefix}-data`;
  let bucket: { name: string; creation_date: string } | null = null;
  let secret = true;
  const entry = { id: "key", name: "fsp_0123456789ab_test" };
  const deletes: string[] = [];

  const send: Send = async (path, init) => {
    if (init.method === "DELETE") {
      deletes.push(path);
      secret = false;

      return response(null);
    }

    if (path === buckets) {
      bucket = { name, creation_date: "first" };

      return response(bucket);
    }

    if (path === `${store}/secrets`) return response([entry]);

    if (path === `${store}/secrets/key`) return secret ? response(entry) : absent();

    return bucket ? response(bucket) : absent();
  };

  const gate = resources(accountId, prefix, saved, send);
  await gate.guarded(buckets, { method: "POST", body: JSON.stringify({ name }) });
  await gate.guarded(`${store}/secrets`, { method: "POST", body: JSON.stringify([entry]) });
  expect(await saved.receipts()).toHaveLength(2);
  bucket = { name, creation_date: "second" };
  expect(await gate.remove()).toBe(false);
  expect(deletes).toEqual([`${store}/secrets/key`]);
});
