import * as Schema from "effect/Schema";
import type { Send } from "./PreviewGate.ts";

/** One vault journal per account and preview generation. Nothing here comes from a build log,
 * a list of matching names, or a tool argument. A path is relative to the pinned account. */
export interface Receipt {
  readonly path: string;
  readonly name: string;
  readonly identity: string;
}

export interface Journal {
  getReceipt(path: string): Promise<Receipt | undefined>;
  remember(receipt: Receipt): Promise<void>;
  forget(path: string): Promise<void>;
  receipts(): Promise<ReadonlyArray<Receipt>>;
}

const Item = Schema.Record(Schema.String, Schema.Json);
const isItem = Schema.is(Item);

const items = (result: Schema.Json | undefined) =>
  Array.isArray(result) ? result.filter(isItem) : isItem(result) ? [result] : [];

const field = (item: typeof Item.Type, key: string) =>
  Schema.is(Schema.String)(item[key]) ? item[key] : "";

const resultOf = async (response: Response) => {
  if (!response.ok) return null;
  const data: unknown = await response.json().catch(() => null);

  return isItem(data) && data["success"] === true ? data["result"] : null;
};

// The first group is the collection. The second, when present, is its resource key.
const RESOURCE =
  /^(\/workers\/scripts|\/workflows|\/storage\/kv\/namespaces|\/d1\/database|\/queues\/[\w-]+\/consumers|\/queues|\/r2\/buckets|\/vectorize\/v2\/indexes|\/secrets_store\/stores\/[\w-]+\/secrets)(?:\/([\w-]+))?(\/.*)?$/;

const WORKERS = "/workers/scripts";
const BUCKETS = "/r2/buckets";
const INDEXES = "/vectorize/v2/indexes";
const WORKFLOWS = "/workflows";

/** IDs for ID-addressed products, immutable script tags / workflow IDs or creation times for
 * name-addressed ones. An incomplete response cannot confer ownership. */
const receiptOf = (collection: string, item: typeof Item.Type, prefix: string): Receipt | null => {
  const start = collection.endsWith("/secrets") ? `${prefix.replaceAll("-", "_")}_` : `${prefix}-`;

  const receipt = (name: string, identity: string, id = identity) => {
    if (!name.startsWith(start) || !identity || !/^[\w-]+$/.test(id)) return null;

    return { path: `${collection}/${id}`, name, identity };
  };

  const name = field(item, "name");
  const id = field(item, "id");

  switch (collection) {
    case WORKERS:
      return receipt(id, field(item, "tag"), id);
    case WORKFLOWS:
      return receipt(name, id, name);
    case BUCKETS:
      return receipt(name, field(item, "creation_date"), name);
    case INDEXES:
      return receipt(name, field(item, "created_on"), name);
    case "/d1/database":
      return receipt(name, field(item, "uuid"));
    case "/storage/kv/namespaces":
      return receipt(field(item, "title"), id);
    case "/queues":
      return receipt(field(item, "queue_name"), field(item, "queue_id"));
    default:
      return collection.endsWith("/consumers")
        ? receipt(field(item, "script_name") || field(item, "script"), field(item, "consumer_id"))
        : receipt(name, id);
  }
};

const order = ({ path }: Receipt) =>
  path.includes("/consumers/") || path.startsWith("/workflows/")
    ? 0
    : path.startsWith(`${WORKERS}/`)
      ? 1
      : 2;

const denied = () =>
  Response.json(
    { success: false, errors: [{ message: "No proof this preview created the resource." }] },
    { status: 403 },
  );

export const resources = (accountId: string, prefix: string, journal: Journal, send: Send) => {
  const account = `/accounts/${accountId}`;
  const get = (path: string) => send(account + path, { method: "GET" });

  /** Only a definite 404 means absent. A failed lookup must not authorize a PUT or retire a receipt. */
  const current = async (collection: string, path: string) => {
    if (collection === WORKERS) {
      const scripts = await resultOf(await get(WORKERS));

      if (!Array.isArray(scripts)) return undefined;
      const script = items(scripts).find((item) => `${WORKERS}/${field(item, "id")}` === path);

      if (script) {
        const tags = script["tags"];

        return Array.isArray(tags) && tags.includes(`farstep:preview:${prefix}`)
          ? (receiptOf(collection, script, prefix) ?? undefined)
          : undefined;
      }

      // A list can be incomplete.
      const response = await get(path);
      await response.body?.cancel();

      return response.status === 404 ? null : undefined;
    }

    const response = await get(path);

    if (response.status === 404) return null;
    const item = await resultOf(response);

    return isItem(item) ? (receiptOf(collection, item, prefix) ?? undefined) : undefined;
  };

  const check = async (collection: string, path: string) => {
    const saved = await journal.getReceipt(path);
    const live = await current(collection, path);

    if (live === null) return "absent";

    if (
      !saved ||
      !live ||
      live.path !== path ||
      saved.identity !== live.identity ||
      saved.name !== live.name
    )
      return "unknown";

    return "owned";
  };

  // A binding lets unreviewed code change data without another API call.
  const mayBind = async (binding: typeof Item.Type) => {
    const value = (key: string) => field(binding, key);

    switch (value("type")) {
      case "kv_namespace":
        return (
          (await check(
            "/storage/kv/namespaces",
            `/storage/kv/namespaces/${value("namespace_id")}`,
          )) === "owned"
        );
      case "d1":
        return (await check("/d1/database", `/d1/database/${value("id")}`)) === "owned";
      case "r2_bucket":
        return (await check(BUCKETS, `${BUCKETS}/${value("bucket_name")}`)) === "owned";
      case "vectorize":
        return (await check(INDEXES, `${INDEXES}/${value("index_name")}`)) === "owned";
      case "queue":
      case "secrets_store_secret": {
        const queue = value("type") === "queue";
        const collection = queue ? "/queues" : `/secrets_store/stores/${value("store_id")}/secrets`;
        const name = value(queue ? "queue_name" : "secret_name");

        const found = (await journal.receipts()).find(
          (row) => row.name === name && row.path.startsWith(collection + "/"),
        );

        return found !== undefined && (await check(collection, found.path)) === "owned";
      }

      default:
        return true;
    }
  };

  const guarded: Send = async (url, init) => {
    if (!url.startsWith(`${account}/`)) return denied();
    const { method } = init;

    if (method === "GET" || method === "HEAD") return send(url, init);
    const path = url.slice(account.length).split("?")[0] ?? "";

    // The one shared store may be created, never claimed or deleted.
    if (path === "/secrets_store/stores" && method === "POST") return send(url, init);
    const event = /^\/event_notifications\/r2\/([\w-]+)\/configuration/.exec(path);

    if (event)
      return (await check(BUCKETS, `${BUCKETS}/${event[1]}`)) === "owned"
        ? send(url, init)
        : denied();
    const [, collection = "", id, rest] = RESOURCE.exec(path) ?? [];

    if (!collection || (id === undefined && (rest || method !== "POST"))) return denied();

    if (
      collection.endsWith("/consumers") &&
      (await check("/queues", collection.slice(0, -10))) !== "owned"
    )
      return denied();
    const root = `${collection}/${id}`;

    const upload =
      collection === WORKERS &&
      ((method === "PUT" && !rest) || (method === "POST" && rest === "/versions"));

    const put = upload || (collection === WORKFLOWS && method === "PUT" && !rest);

    if (id !== undefined) {
      if ((collection === WORKERS || collection === WORKFLOWS) && !id.startsWith(`${prefix}-`))
        return denied();
      const status = await check(collection, root);

      if (
        status !== "owned" &&
        !(
          status === "absent" &&
          (put ||
            (collection === WORKERS &&
              method === "POST" &&
              ["/edge-preview", "/assets-upload-session"].includes(rest ?? "")))
        )
      )
        return denied();

      if (method === "DELETE" && !rest) {
        // Do not forward force flags or a caller's body.
        const response = await send(account + root, { method });

        if (response.ok && response.status !== 202 && (await current(collection, root)) === null)
          await journal.forget(root);

        return response;
      }

      if (!put) return send(url, init);
    }

    // POST creates by unique ID, except for buckets and indexes addressed by name.
    // For those, insist on an absent name before accepting even a successful response.
    let expected = put ? root : null;

    if (collection === BUCKETS || collection === INDEXES) {
      const data: unknown = await new Response(init.body).json().catch(() => null);
      const name = isItem(data) ? field(data, "name") : "";

      if (!name.startsWith(`${prefix}-`) || !/^[\w-]+$/.test(name)) return denied();
      expected = `${collection}/${name}`;

      if ((await current(collection, expected)) !== null) return denied();
    }

    const response = await send(url, init);

    if (!response.ok) return response;
    const result = await resultOf(response.clone());
    const made = items(result).map((item) => receiptOf(collection, item, prefix));

    if (upload && rest === "/versions" && result != null) {
      // The version's ID is not the script's tag.
      const script = await current(collection, root);

      if (script) made.splice(0, made.length, script);
    }

    let complete = made.length > 0;

    for (const row of made) {
      if (!row || (expected !== null && row.path !== expected)) complete = false;
      else await journal.remember(row);
    }

    return complete ? response : denied();
  };

  const empty = async (path: string) => {
    for (let round = 0; round < 20; round++) {
      const at = `${path}/objects`;
      const objects = await resultOf(await get(`${at}?per_page=1000`));

      if (!Array.isArray(objects)) return false;

      if (!objects.length) return true;
      const keys = items(objects).map((item) => field(item, "key"));

      if (
        keys.length !== objects.length ||
        keys.includes("") ||
        (await check(BUCKETS, path)) !== "owned"
      )
        return false;

      const response = await send(account + at, {
        method: "DELETE",
        headers: new Headers({ "content-type": "application/json" }),
        body: JSON.stringify(keys),
      });

      if (!response.ok) return false;
    }

    return false;
  };

  /** Consumers before Workers, Workers before their storage. A failed item stays for the alarm. */
  const remove = async () => {
    for (const { path } of (await journal.receipts()).toSorted((a, b) => order(a) - order(b))) {
      const [, collection, id, rest] = RESOURCE.exec(path) ?? [];

      if (!collection || !id || rest) continue;
      const status = await check(collection, path);

      if (status === "absent") await journal.forget(path);

      if (status !== "owned") continue;

      if (
        collection === BUCKETS &&
        (!(await empty(path)) || (await check(collection, path)) !== "owned")
      )
        continue;
      const response = await send(account + path, { method: "DELETE" });
      await response.body?.cancel();

      if (
        response.status === 404 ||
        (response.ok && response.status !== 202 && (await current(collection, path)) === null)
      )
        await journal.forget(path);
    }

    return (await journal.receipts()).length === 0;
  };

  return { guarded, remove, mayBind };
};
