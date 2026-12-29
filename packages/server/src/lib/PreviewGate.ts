import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as DeployRisks from "./DeployRisks.ts";
import type { Asked } from "./VaultGuard.ts";

/**
 * What the deploy command of a preview may do with the connected Cloudflare account.
 *
 * A preview runs the code of a change that nobody reviewed, with a token that can change every
 * Worker in the account. So its requests to Cloudflare's API go through here first:
 *
 * - every name gets the preview's own prefix: the Worker `shop` becomes `fsp-1a2b3c4d5e-shop`;
 * - a KV namespace, D1 database, R2 bucket, queue or Vectorize index of production is replaced by
 *   an empty one that belongs to the preview, made when it is first needed;
 * - routes, domains and schedules are answered here and set nowhere;
 * - all else is refused, and a binding that cannot be kept apart is left out.
 *
 * The answers have the names that the tool gave, without the prefix. Alchemy compares them with its
 * own, and would replace a bucket that came back with another name at each deploy.
 *
 * So the command that deploys production also deploys a preview, with no change to it.
 */

export interface Preview {
  /** The start of every name the preview has in the account. */
  readonly prefix: string;
  readonly accountId: string;
  /** Test keys, which the Worker gets as secrets. */
  readonly keys: Readonly<Record<string, string>>;
}

/** What an upload made, for the preview's record. */
export const Uploaded = Schema.Struct({
  worker: Schema.String,
  /** Null: the account has no workers.dev address yet. */
  address: Schema.NullOr(Schema.String),
  /** Bindings the preview does not have, such as "PG (hyperdrive)". */
  left: Schema.Array(Schema.String),
  /** What it says of Durable Objects, to compare with production. */
  objects: Schema.NullOr(DeployRisks.Upload),
});

export type Uploaded = typeof Uploaded.Type;

export interface Passed {
  readonly response: Response;
  readonly uploaded: Uploaded | null;
  /** Why the request may not go on, when that is not Cloudflare's own word. */
  readonly refused: string | null;
  /** The permission that the token lacks for the request, which production will make too. */
  readonly missing: string | null;
}

/** Sends a request with the token on it. The path starts after `/client/v4`. */
export type Send = (
  path: string,
  init: { readonly method: string; readonly headers?: Headers; readonly body?: BodyInit | null },
) => Promise<Response>;

const HOST = "api.cloudflare.com";

const BASE = "/client/v4";

/** A Worker's: its name is a part of its address, and a preview of a version adds to it. */
const NAME_LIMIT = 54;

/** Of storage, queues and the like. */
const STORAGE_LIMIT = 63;

/** Pages of a list that are looked through. */
const PAGES = 20;

const shortHash = (text: string) => {
  let hash = 0x811c9dc5;

  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;

  return hash.toString(36).padStart(7, "0");
};

/** The name a resource has in the preview. A name that is the preview's already stays. */
export const ownName = (prefix: string, name: string, limit = NAME_LIMIT) => {
  if (new RegExp(`^${prefix}-[a-z0-9-]*[a-z0-9]$`).test(name) && name.length <= limit) return name;

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const plain = `${prefix}-${slug}`;

  return slug === name && plain.length <= limit
    ? plain
    : `${plain.slice(0, limit - 8).replace(/-$/, "")}-${shortHash(name)}`;
};

const storageName = (prefix: string, name: string) => ownName(prefix, name, STORAGE_LIMIT);

/** A title is only read by people, so it keeps each letter. */
const ownTitle = (prefix: string, title: string) =>
  title.startsWith(`${prefix}-`) ? title : `${prefix}-${title}`;

/** An account has one Secrets Store, so a preview's secrets are in it, under names of their own. */
const secretStart = (prefix: string) => `${prefix.replaceAll("-", "_")}_`;

const ownSecret = (prefix: string, name: string) =>
  name.startsWith(secretStart(prefix)) ? name : `${secretStart(prefix)}${name}`;

const WORKERS_DEV = /^([a-z0-9_-]+)\.([a-z0-9-]+)\.workers\.dev$/;

/**
 * Where a deploy step's request to one of the account's Workers goes: to the preview's Worker of
 * that name. The tool has only the name it gave, and that address is production's. Alchemy asks its
 * state store in this way. Null: the address stays.
 */
export const ownAddress = (prefix: string, subdomain: string, url: URL): string | null => {
  const [, name = "", account] = WORKERS_DEV.exec(url.hostname) ?? [];

  // Cloudflare's own pages on that host, such as the one that starts an edge preview.
  if (account !== subdomain || url.pathname.startsWith("/cdn-cgi/")) return null;

  const own = new URL(url);

  own.hostname = `${ownName(prefix, name)}.${subdomain}.workers.dev`;

  return own.href;
};

/** Keeps the name a Worker was asked for, when its own name does not show it. */
const NAME_TAG = "farstep:name:";

/** Cloudflare takes no more tags on one Worker. */
const TAG_LIMIT = 10;

/** The tags of an upload. Alchemy knows its own Workers by them. */
const tagsOf = (value: Schema.Json | undefined, prefix: string, asked: string) => {
  const tags = (Array.isArray(value) ? value : [])
    .map(text)
    .filter((tag) => tag !== "" && !tag.startsWith(NAME_TAG));

  return ownName(prefix, asked) === `${prefix}-${asked}` || tags.length >= TAG_LIMIT
    ? tags
    : [...tags, `${NAME_TAG}${asked}`];
};

/** The name the tool has for a Worker of the preview. */
const askedName = (prefix: string, name: string, tags: Schema.Json | undefined) =>
  (Array.isArray(tags) ? tags : [])
    .map(text)
    .find((tag) => tag.startsWith(NAME_TAG))
    ?.slice(NAME_TAG.length) ?? name.slice(prefix.length + 1);

/* ---------- Cloudflare's answers ---------- */

/** How each refusal starts, so that the log of a step shows it. */
export const REFUSAL_MARK = "farstep preview:";

const reply = <A>(result: A) =>
  Response.json({ success: true, errors: [], messages: [], result, result_info: null });

const refused = (message: string) =>
  Response.json(
    {
      success: false,
      errors: [{ code: 10_000, message: `${REFUSAL_MARK} ${message}` }],
      messages: [],
      result: null,
    },
    { status: 403 },
  );

const Envelope = Schema.fromJsonString(Schema.Struct({ result: Schema.Unknown }));

/**
 * An answer with the names that the tool gave. `asked` is the name in the request; the others lose
 * the prefix, and with it they get back to the same resource.
 */
const renamed = async (
  prefix: string,
  response: Response,
  own = "",
  asked = "",
): Promise<Response> => {
  if (!(response.headers.get("content-type") ?? "").includes("json")) return response;

  const body = await response.text();
  const headers = new Headers(response.headers);

  headers.delete("content-length");
  headers.delete("content-encoding");

  return new Response(
    (own === "" ? body : body.replaceAll(JSON.stringify(own), () => JSON.stringify(asked)))
      .replaceAll(`"${prefix}-`, '"')
      .replaceAll(`"${secretStart(prefix)}`, '"'),
    { status: response.status, headers },
  );
};

/** The result of a call, or null when it is not what was expected. */
const jsonOf = async <S extends Schema.Codec<unknown, unknown>>(
  schema: S,
  response: Response,
): Promise<S["Type"] | null> =>
  Schema.decodeUnknownOption(Envelope)(await response.text()).pipe(
    Option.flatMap(({ result }) => Schema.decodeUnknownOption(schema)(result)),
    Option.getOrNull,
  );

const Namespace = Schema.Struct({ id: Schema.String, title: Schema.String });

const Database = Schema.Struct({ uuid: Schema.String, name: Schema.String });

const Queue = Schema.Struct({ queue_id: Schema.String, queue_name: Schema.String });

const Consumer = Schema.Struct({
  consumer_id: Schema.String,
  script: Schema.optionalKey(Schema.String),
  script_name: Schema.optionalKey(Schema.String),
});

const Subdomain = Schema.Struct({ subdomain: Schema.String });

/** The account's workers.dev name in Cloudflare's answer to `/workers/subdomain`. */
export const subdomainIn = async (response: Response) =>
  (await jsonOf(Subdomain, response))?.subdomain ?? null;

const Index = Schema.Struct({
  name: Schema.String,
  config: Schema.Json,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const MetadataIndexes = Schema.Struct({
  metadataIndexes: Schema.Array(
    Schema.Struct({ propertyName: Schema.String, indexType: Schema.String }),
  ),
});

/** A Secrets Store, and a secret in it. */
const SecretsStore = Schema.Struct({ id: Schema.String, name: Schema.String });

/** A thing in a list, as Cloudflare gave it. */
const Item = Schema.Record(Schema.String, Schema.Json);

const Items = Schema.Array(Item);

const ItemsText = Schema.fromJsonString(Items);

const BucketItems = Schema.Struct({ buckets: Items });

/* ---------- the preview's own resources ---------- */

class Failed extends Error {}

const failed = async (what: string, response: Response) =>
  new Failed(
    `Cloudflare did not make ${what}: ${response.status} ${(await response.text()).slice(0, 300)}`,
  );

const json = (method: string, body: Schema.Json) => ({
  method,
  headers: new Headers({ "content-type": "application/json" }),
  body: JSON.stringify(body),
});

/** Cloudflare answers 429 or 500 now and then, and a moment later all is well. */
const TRIES = 4;

const pause = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

const isFault = ({ status }: Response) => status === 429 || status >= 500;

/**
 * Find a resource of the preview, or make it. After a fault of Cloudflare it looks again before
 * it makes one, because the call that failed can have made it.
 */
const findOrMake = async <A>(
  what: string,
  find: () => Promise<A | null>,
  make: () => Promise<Response>,
  made: (response: Response) => Promise<A | null>,
): Promise<A> => {
  for (let attempt = 1; ; attempt += 1) {
    const found = await find();

    if (found !== null) return found;

    const response = await make();

    if (response.ok) {
      const next = await made(response);

      if (next !== null) return next;

      throw new Failed(`Cloudflare did not name ${what}`);
    }

    // Another step can have made it meanwhile, which is a conflict and not a fault.
    const last = attempt === TRIES || (!isFault(response) && attempt > 1);

    if (last) throw await failed(what, response);

    await response.body?.cancel();

    if (isFault(response)) await pause(500 * 2 ** attempt);
  }
};

/** Every page of a list, or null when Cloudflare does not give it. */
const allPages = async <S extends Schema.Codec<unknown, unknown>>(
  item: S,
  size: number,
  get: (query: string) => Promise<Response>,
): Promise<Array<S["Type"]> | null> => {
  const all: Array<S["Type"]> = [];

  for (let page = 1; page <= PAGES; page++) {
    const found = await jsonOf(Schema.Array(item), await get(`per_page=${size}&page=${page}`));

    if (found === null) return page === 1 ? null : all;

    all.push(...found);

    if (found.length < size) break;
  }

  return all;
};

const resourcesOf = (preview: Preview, send: Send) => {
  const account = `/accounts/${preview.accountId}`;
  const mine = (name: string) => name.startsWith(`${preview.prefix}-`);

  const get = (path: string) => send(`${account}${path}`, { method: "GET" });

  const namespaceNamed = async (title: string) => {
    for (let page = 1; page <= PAGES; page++) {
      const found = await jsonOf(
        Schema.Array(Namespace),
        await get(`/storage/kv/namespaces?per_page=1000&page=${page}`),
      );

      const match = found?.find((item) => item.title === title);

      if (match !== undefined) return match.id;

      if (found === null || found.length < 1000) return null;
    }

    return null;
  };

  /** The KV namespace the preview has in place of this one. */
  const namespace = async (id: string) => {
    const asked = await jsonOf(
      Namespace,
      await get(`/storage/kv/namespaces/${encodeURIComponent(id)}`),
    );

    if (asked !== null && mine(asked.title)) return asked.id;

    const title = `${preview.prefix}-kv-${shortHash(id)}`;

    return findOrMake(
      "a KV namespace",
      () => namespaceNamed(title),
      () => send(`${account}/storage/kv/namespaces`, json("POST", { title })),
      async (response) => (await jsonOf(Namespace, response))?.id ?? null,
    );
  };

  /** The D1 database the preview has in place of this one. */
  const database = async (id: string) => {
    const asked = await jsonOf(Database, await get(`/d1/database/${encodeURIComponent(id)}`));

    if (asked !== null && mine(asked.name)) return asked.uuid;

    const name = `${preview.prefix}-d1-${shortHash(id)}`;

    return findOrMake(
      "a D1 database",
      async () => {
        const found = await jsonOf(Schema.Array(Database), await get(`/d1/database?name=${name}`));

        return found?.find((item) => item.name === name)?.uuid ?? null;
      },
      () => send(`${account}/d1/database`, json("POST", { name })),
      async (response) => (await jsonOf(Database, response))?.uuid ?? null,
    );
  };

  /** The R2 bucket the preview has in place of this one. */
  const bucket = async (asked: string, options: JsonObject = {}) => {
    const name = storageName(preview.prefix, asked);

    return findOrMake(
      "an R2 bucket",
      async () => ((await get(`/r2/buckets/${name}`)).ok ? name : null),
      () => send(`${account}/r2/buckets`, json("POST", { ...options, name })),
      async () => name,
    );
  };

  /**
   * The Vectorize index the preview has in place of this one, with the same settings. Null: there is
   * none to take them from, or the token has no Vectorize.
   */
  const index = async (asked: string): Promise<string | null> => {
    const name = storageName(preview.prefix, asked);
    const at = "/vectorize/v2/indexes";

    if ((await get(`${at}/${name}`)).ok) return name;

    const from = `${at}/${encodeURIComponent(asked)}`;
    const model = await jsonOf(Index, await get(from));

    if (model === null) return null;

    const filters = await jsonOf(MetadataIndexes, await get(`${from}/metadata_index/list`));

    await findOrMake(
      "a Vectorize index",
      async () => ((await get(`${at}/${name}`)).ok ? name : null),
      () =>
        send(
          `${account}${at}`,
          json("POST", { name, config: model.config, description: model.description ?? "" }),
        ),
      async () => name,
    );

    // A filter works only for vectors that were added after it.
    for (const filter of filters?.metadataIndexes ?? []) {
      const response = await send(
        `${account}${at}/${name}/metadata_index/create`,
        json("POST", { ...filter, indexType: filter.indexType.toLowerCase() }),
      );

      if (!response.ok && response.status !== 409)
        throw await failed("a Vectorize metadata index", response);
    }

    return name;
  };

  /** The preview's secrets in a Secrets Store. */
  const secrets = async (store: string) =>
    (
      await allPages(Item, 100, (query) =>
        get(`/secrets_store/stores/${encodeURIComponent(store)}/secrets?${query}`),
      )
    )?.filter((secret) => text(secret["name"]).startsWith(secretStart(preview.prefix))) ?? null;

  /** The preview's Workers. */
  const workers = async () =>
    ((await jsonOf(Items, await get("/workers/scripts"))) ?? []).filter((item) =>
      mine(text(item["id"])),
    );

  const queueNamed = async (name: string) =>
    (await jsonOf(Schema.Array(Queue), await get(`/queues?name=${name}`)))?.find(
      (item) => item.queue_name === name,
    ) ?? null;

  /** The queue the preview has in place of this one. */
  const queue = async (asked: string) => {
    const name = storageName(preview.prefix, asked);

    return findOrMake(
      "a queue",
      async () => ((await queueNamed(name)) === null ? null : name),
      () => send(`${account}/queues`, json("POST", { queue_name: name })),
      async () => name,
    );
  };

  const ownsQueue = async (id: string) => {
    const found = await jsonOf(Queue, await get(`/queues/${encodeURIComponent(id)}`));

    return found !== null && mine(found.queue_name);
  };

  const consumers = async (id: string) =>
    (await jsonOf(
      Schema.Array(Consumer),
      await get(`/queues/${encodeURIComponent(id)}/consumers`),
    )) ?? [];

  const subdomain = async () => subdomainIn(await get("/workers/subdomain"));

  const address = async (worker: string) => {
    const found = await subdomain();

    return found === null ? null : `https://${worker}.${found}.workers.dev`;
  };

  /**
   * A value with the addresses of the preview's own Workers in place of production's. An address of
   * a Worker that the preview does not have stays.
   */
  const addressed = async (value: string) => {
    if (!value.includes(".workers.dev")) return value;

    const [found, all] = [await subdomain(), await workers()];
    const names = new Set(all.map((item) => text(item["id"])));

    return value.replace(/[a-z0-9_-]+\.[a-z0-9-]+\.workers\.dev/g, (host) => {
      const [, name = "", owner] = WORKERS_DEV.exec(host) ?? [];
      const own = ownName(preview.prefix, name);

      return owner === found && names.has(own) ? `${own}.${owner}.workers.dev` : host;
    });
  };

  return {
    account,
    get,
    mine,
    namespace,
    database,
    bucket,
    index,
    secrets,
    workers,
    queue,
    ownsQueue,
    consumers,
    address,
    addressed,
  };
};

type Resources = ReturnType<typeof resourcesOf>;

/* ---------- an upload ---------- */

type JsonObject = { readonly [key: string]: Schema.Json };

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

const JsonText = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

const text = (value: Schema.Json | undefined) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.String)(value), () => "");

/** Only the named fields, so that nothing passes that was not thought of. */
const only = (from: JsonObject, names: ReadonlyArray<string>) =>
  Object.fromEntries(Object.entries(from).filter(([name]) => names.includes(name)));

/** Settings of an upload that touch nothing but the Worker itself. */
const SETTINGS = [
  "main_module",
  "body_part",
  "compatibility_date",
  "compatibility_flags",
  "cache_options",
  "code_update_strategy",
  "keep_bindings",
  "keep_assets",
  "assets",
  "annotations",
  "placement",
  "limits",
  "usage_model",
];

/** Bindings with nothing behind them that production shares. */
const PLAIN = new Set([
  "plain_text",
  "json",
  "secret_text",
  "text_blob",
  "data_blob",
  "wasm_module",
  "version_metadata",
  "assets",
  "ai",
  "browser",
  "images",
  "worker_loader",
]);

/** The binding the preview gets, or null when it cannot have one of its own. */
const bindingOf = async (
  binding: JsonObject,
  worker: string,
  prefix: string,
  resources: Resources,
): Promise<JsonObject | null> => {
  const type = text(binding["type"]);
  const base = { type, name: text(binding["name"]) };
  const own = (name: string) => ownName(prefix, name);

  // Alchemy tells a Worker its own name, which is another one here.
  if (type === "plain_text" && base.name.startsWith("ALCHEMY_") && binding["text"] === worker)
    return { ...base, text: own(worker) };

  if (type === "plain_text" || type === "secret_text")
    return { ...binding, text: await resources.addressed(text(binding["text"])) };

  if (PLAIN.has(type)) return binding;

  switch (type) {
    case "inherit":
      return only(binding, ["type", "name", "old_name", "version_id"]);
    case "kv_namespace":
      return { ...base, namespace_id: await resources.namespace(text(binding["namespace_id"])) };
    case "d1":
      return {
        ...base,
        id: await resources.database(text(binding["id"]) || text(binding["database_id"])),
      };
    case "r2_bucket":
      return { ...base, bucket_name: await resources.bucket(text(binding["bucket_name"])) };
    case "vectorize": {
      const index = await resources.index(text(binding["index_name"]));

      return index === null ? null : { ...base, index_name: index };
    }

    case "secrets_store_secret": {
      const store = text(binding["store_id"]);
      const secret = ownSecret(prefix, text(binding["secret_name"]));
      const has = (await resources.secrets(store))?.some((item) => item["name"] === secret);

      return has === true ? { ...base, store_id: store, secret_name: secret } : null;
    }

    case "queue":
      return {
        ...only(binding, ["delivery_delay"]),
        ...base,
        queue_name: await resources.queue(text(binding["queue_name"])),
      };
    case "analytics_engine":
      return { ...base, dataset: own(text(binding["dataset"])).replaceAll("-", "_") };
    case "ratelimit":
      return {
        ...only(binding, ["simple"]),
        ...base,
        namespace_id: String(
          Number.parseInt(shortHash(`${prefix}${text(binding["namespace_id"])}`), 36) %
            2_000_000_000,
        ),
      };
    case "durable_object_namespace": {
      const script = text(binding["script_name"]);

      return {
        ...base,
        class_name: text(binding["class_name"]),
        ...(script === "" ? undefined : { script_name: own(script) }),
      };
    }

    case "workflow": {
      const script = text(binding["script_name"]);

      return {
        ...base,
        workflow_name: storageName(prefix, text(binding["workflow_name"])),
        class_name: text(binding["class_name"]),
        ...(script === "" ? undefined : { script_name: own(script) }),
      };
    }

    case "service":
      return {
        ...only(binding, ["entrypoint"]),
        ...base,
        service: own(text(binding["service"])),
      };
    default:
      return null;
  }
};

/** Durable Object classes of the Worker itself. A class can also come from another Worker, with its data. */
const migrationsOf = (value: Schema.Json | undefined): JsonObject | null => {
  if (!isObject(value)) return null;

  const step = (from: JsonObject) =>
    only(from, ["new_classes", "new_sqlite_classes", "renamed_classes", "deleted_classes"]);

  const steps = value["steps"];

  return {
    ...only(value, ["old_tag", "new_tag"]),
    ...step(value),
    ...(Array.isArray(steps) ? { steps: steps.filter(isObject).map(step) } : undefined),
  };
};

/** The newer way to say the same, for each class or entrypoint of the Worker. Alchemy uses it. */
const exportsOf = (value: Schema.Json | undefined, prefix: string): JsonObject | null => {
  if (!isObject(value)) return null;

  return Object.fromEntries(
    Object.entries(value).flatMap(([name, item]) => {
      if (!isObject(item)) return [];

      const others = Object.entries(only(item, ["transferred_to", "transfer_from"]));

      return [
        [
          name,
          {
            ...only(item, ["type", "cache", "storage", "state", "renamed_to"]),
            ...Object.fromEntries(
              others.map(([key, other]) => [key, ownName(prefix, text(other))]),
            ),
          },
        ],
      ];
    }),
  );
};

/** An upload's settings, as the preview may have them, and the bindings it does not get. */
const metadataOf = async (
  asked: JsonObject,
  worker: string,
  preview: Preview,
  resources: Resources,
) => {
  const bindings: Array<JsonObject> = [];
  const left: Array<string> = [];
  const all = Array.isArray(asked["bindings"]) ? asked["bindings"].filter(isObject) : [];

  for (const binding of all) {
    const name = text(binding["name"]);

    // A test key goes before a value of the same name.
    if (preview.keys[name] !== undefined) continue;

    const next = await bindingOf(binding, worker, preview.prefix, resources);

    if (next === null) left.push(`${name} (${text(binding["type"])})`);
    else bindings.push(next);
  }

  for (const [name, value] of Object.entries(preview.keys))
    bindings.push({ type: "secret_text", name, text: value });

  if (!bindings.some((binding) => binding["name"] === "FARSTEP_PREVIEW"))
    bindings.push({ type: "plain_text", name: "FARSTEP_PREVIEW", text: "true" });

  const migrations = migrationsOf(asked["migrations"]);
  const exports = exportsOf(asked["exports"], preview.prefix);
  const tags = tagsOf(asked["tags"], preview.prefix, worker);

  const metadata = {
    ...only(asked, SETTINGS),
    ...(tags.length === 0 ? undefined : { tags }),
    ...(migrations === null ? undefined : { migrations }),
    ...(exports === null ? undefined : { exports }),
    bindings,
    // The errors of a preview are what it is for.
    observability: { enabled: true, head_sampling_rate: 1 },
  };

  return { metadata, left };
};

/* ---------- the gate ---------- */

const PASS_HEADERS = ["accept", "cloudflare-workers-script-api-date", "cf-r2-storage-class"];

/** Only Alchemy's state store has this binding. It is for the tool, and no address of the app. */
const STATE_STORE_BINDING = "ALCHEMY_STATE_STORE_VERSION";

const EDGE_TOKEN = "cf-preview-upload-config-token";

/** Parts of a Worker's address that read it, or change only the Worker itself. */
const WORKER_READS = new Set([
  "",
  "settings",
  "bindings",
  "deployments",
  "versions",
  "subdomain",
  "secrets",
  "script-settings",
]);

/** Settings of a bucket that touch nothing but the bucket. */
const BUCKET_SETTINGS = new Set(["cors", "lifecycle", "lock", "local-uploads"]);

/** What can be done in an index. */
const INDEX_CALLS = new Set([
  "delete_by_ids",
  "get_by_ids",
  "info",
  "insert",
  "list",
  "metadata_index",
  "query",
  "upsert",
]);

/** What a preview does not get. The answers are those of a Worker that has none. */
const without = (rest: ReadonlyArray<string>) => {
  if (rest[0] === "schedules") return reply({ schedules: [] });

  if (rest[0] === "routes") return reply([]);

  if (rest[0] === "domains")
    return reply(
      rest[1] === "changeset" ? { added: [], removed: [], updated: [], conflicting: [] } : [],
    );

  return null;
};

const bodyOf = (body: ArrayBuffer | null): JsonObject | null =>
  body === null
    ? null
    : Option.getOrNull(Schema.decodeUnknownOption(JsonText)(new TextDecoder().decode(body)));

type Answer = Omit<Passed, "missing">;

const answer = (response: Response): Answer => ({ response, uploaded: null, refused: null });

const refusal = (message: string): Answer => ({ ...answer(refused(message)), refused: message });

const tail = (parts: ReadonlyArray<string>) =>
  parts.map((part) => `/${encodeURIComponent(part)}`).join("");

const passOn = async (asked: Asked, preview: Preview, send: Send): Promise<Answer> => {
  const url = new URL(asked.url);
  const resources = resourcesOf(preview, send);
  const own = (name: string) => ownName(preview.prefix, name);
  const ownStored = (name: string) => storageName(preview.prefix, name);
  const reads = asked.method === "GET" || asked.method === "HEAD";

  const refuse = (what: string) =>
    refusal(`${what} is not possible in a preview (${asked.method} ${url.pathname})`);

  if (url.protocol !== "https:" || url.hostname !== HOST || url.port !== "")
    return refuse("another host");

  if (!url.pathname.startsWith(`${BASE}/`)) return refuse("this address");

  let segments: ReadonlyArray<string>;

  try {
    segments = url.pathname
      .slice(BASE.length + 1)
      .split("/")
      .map(decodeURIComponent);
  } catch {
    return refuse("this address");
  }

  if (
    segments.some((segment) => /[/\\]|^\.{1,2}$/.test(segment)) &&
    segments[4] !== "objects" &&
    segments[6] !== "values"
  )
    return refuse("this address");

  // Wrangler asks who it is. The answer needs no token.
  if (segments[0] === "accounts" && segments.length === 1 && reads)
    return answer(reply([{ id: preview.accountId, name: "Preview" }]));

  if (segments[0] === "memberships" && reads)
    return answer(reply([{ account: { id: preview.accountId, name: "Preview" } }]));

  if (segments[0] === "user" && reads)
    return answer(reply({ id: "preview", email: "preview", status: "active" }));

  if (segments[0] !== "zones" && (segments[0] !== "accounts" || segments[1] !== preview.accountId))
    return refuse("a call outside the account's Workers and storage");

  const [product = "", ...rest] = segments.slice(2);

  /** The request as it is, at another address. */
  const go = (path: string, body: BodyInit | null = asked.body) => {
    const headers = new Headers();

    for (const name of [...PASS_HEADERS, "content-type"]) {
      const value = asked.headers.get(name);

      if (value !== null) headers.set(name, value);
    }

    return send(`${resources.account}${path}`, {
      method: asked.method,
      headers,
      body: reads ? null : body,
    });
  };

  const goJson = (path: string, body: JsonObject) => go(path, JSON.stringify(body));

  /** Cloudflare's answer, with the names that the tool gave. */
  const named = async (response: Response, ownAs = "", asName = "") =>
    answer(await renamed(preview.prefix, response, ownAs, asName));

  /** A list that is all here at once, so there is nothing on the next page. */
  const listed = (items: ReadonlyArray<JsonObject>) =>
    named(reply(Number(url.searchParams.get("page") ?? "1") > 1 ? [] : items));

  /** `edge`: the upload runs for a minute in place of the Worker, only for who sent it. */
  const upload = async (asName: string, path: string, edge = false): Promise<Answer> => {
    const worker = own(asName);

    const form = await new Response(asked.body, {
      headers: { "content-type": asked.headers.get("content-type") ?? "" },
    })
      .formData()
      .catch(() => null);

    const part = form?.get("metadata") ?? null;

    if (form === null || part === null) return refuse("an upload with no settings");

    const metadata = Option.getOrNull(
      Schema.decodeUnknownOption(JsonText)(await new Response(part).text()),
    );

    if (metadata === null) return refuse("an upload with settings that cannot be read");

    const next = await metadataOf(metadata, asName, preview, resources);
    const body = new FormData();

    body.set("metadata", new Blob([JSON.stringify(next.metadata)], { type: "application/json" }));

    // At its workers.dev address only, whatever route the tool names.
    if (edge)
      body.set(
        "wrangler-session-config",
        new Blob([JSON.stringify({ workers_dev: true, minimal_mode: true })], {
          type: "application/json",
        }),
      );

    for (const [name, value] of form.entries()) {
      if (["metadata", "settings", "wrangler-session-config"].includes(name)) continue;

      const file: unknown = value;

      if (file instanceof File) body.append(name, file, file.name);
      else body.append(name, value);
    }

    const response = await send(`${resources.account}${path}${url.search}`, {
      method: asked.method,
      body,
      ...(edge
        ? { headers: new Headers({ [EDGE_TOKEN]: asked.headers.get(EDGE_TOKEN) ?? "" }) }
        : undefined),
    });

    if (!response.ok || edge) return named(response, worker, asName);

    // Whatever the settings say of routes, a preview is at its workers.dev address.
    await send(
      `${resources.account}/workers/scripts/${worker}/subdomain`,
      json("POST", { enabled: true, previews_enabled: false }),
    );

    const forTool = next.metadata.bindings.some(({ name }) => name === STATE_STORE_BINDING);

    return {
      ...(await named(response, worker, asName)),
      uploaded: {
        worker,
        address: forTool ? null : await resources.address(worker),
        left: next.left,
        objects: DeployRisks.uploadOf(asName, metadata),
      },
    };
  };

  /** Only the preview's Workers, by the names the tool has for them: it looks for those. */
  const workerList = async (): Promise<Answer> => {
    const response = await go(`/workers/scripts${url.search}`);

    if (!response.ok) return answer(response);

    const mine = ((await jsonOf(Items, response)) ?? []).flatMap((item) => {
      const name = text(item["id"]);

      return resources.mine(name)
        ? [{ ...item, id: askedName(preview.prefix, name, item["tags"]) }]
        : [];
    });

    return answer(reply(mine));
  };

  /** Only the Durable Objects of the preview's Workers. */
  const objectList = async (): Promise<Answer> => {
    const path = "/workers/durable_objects/namespaces";
    const all = await allPages(Item, 1000, (query) => resources.get(`${path}?${query}`));

    if (all === null) return answer(await go(path));

    const mine = all.filter((item) => resources.mine(text(item["script"])));

    const names = new Map(
      (mine.length === 0 ? [] : await resources.workers()).map((item) => {
        const name = text(item["id"]);

        return [name, askedName(preview.prefix, name, item["tags"])] as const;
      }),
    );

    return listed(
      mine.map((item) => {
        const script = text(item["script"]);

        return { ...item, script: names.get(script) ?? script };
      }),
    );
  };

  const worker = async (): Promise<Answer> => {
    const [kind = "", asName = "", ...more] = rest;

    if (kind === "subdomain" && reads && (asName === "" || asName === "edge-preview"))
      return answer(await go(`/workers${tail(rest)}`));

    if (kind === "durable_objects" && asName === "namespaces" && more.length === 0 && reads)
      return objectList();

    if (kind === "domains") {
      const domain = bodyOf(asked.body) ?? {};

      return answer(
        reply(reads ? [] : { id: asName || shortHash(text(domain["hostname"])), ...domain }),
      );
    }

    if (kind === "scripts" && asName === "" && reads) return workerList();

    if (asName === "" || !["scripts", "services", "workers"].includes(kind))
      return refuse("this call");

    const name = own(asName);
    const path = `/workers/${kind}/${name}`;

    if (kind !== "scripts")
      return reads && more.length === 0 ? named(await go(path), name, asName) : refuse("this call");

    const absent = without(more);

    if (absent !== null) return answer(absent);

    if (asked.method === "PUT" && more.length === 0) return upload(asName, path);

    if (asked.method === "POST" && more[0] === "versions" && more.length === 1)
      return upload(asName, `${path}/versions`);

    if (asked.method === "POST" && more[0] === "edge-preview" && more.length === 1)
      return upload(asName, `${path}/edge-preview`, true);

    if (asked.method === "DELETE" && more.length === 0)
      return named(await go(`${path}${url.search}`), name, asName);

    if (reads && WORKER_READS.has(more[0] ?? ""))
      return named(await go(`${path}${tail(more)}${url.search}`), name, asName);

    if (asked.method === "POST" && more[0] === "subdomain") {
      // It is on since the upload. The answer is what was asked for, so the tool goes on.
      const wants = bodyOf(asked.body)?.["enabled"] === true;

      return answer(reply({ enabled: wants, previews_enabled: false }));
    }

    const changesOnlyItself =
      (asked.method === "POST" &&
        ["assets-upload-session", "deployments"].includes(more[0] ?? "")) ||
      more[0] === "secrets" ||
      more[0] === "secrets-bulk";

    if (changesOnlyItself) return answer(await go(`${path}${tail(more)}${url.search}`));

    // Log settings and the like: they stay as the upload set them.
    if (more[0] === "script-settings") return answer(reply({}));

    return refuse("this call");
  };

  const kv = async (): Promise<Answer> => {
    const [group, kind, id = "", ...more] = rest;

    if (group !== "kv" || kind !== "namespaces") return refuse("this call");

    const title = ownTitle(preview.prefix, text(bodyOf(asked.body)?.["title"]));

    if (id !== "") {
      if (more.length === 0 && !reads) {
        const path = `/storage/kv/namespaces/${encodeURIComponent(id)}`;

        // The namespace itself, and not its stand-in: a change of production's is no change here.
        const found = await jsonOf(Namespace, await resources.get(path));

        if (found === null || !resources.mine(found.title))
          return refuse("a change of a namespace");

        return named(asked.method === "DELETE" ? await go(path) : await goJson(path, { title }));
      }

      const found = await resources.namespace(id);
      const path = `/storage/kv/namespaces/${found}${tail(more)}${url.search}`;

      return more.length === 0 ? named(await go(path)) : answer(await go(path));
    }

    if (reads) {
      const all = await allPages(Item, 1000, (query) =>
        resources.get(`/storage/kv/namespaces?${query}`),
      );

      return listed((all ?? []).filter((item) => resources.mine(text(item["title"]))));
    }

    return named(await goJson("/storage/kv/namespaces", { title }));
  };

  const d1 = async (): Promise<Answer> => {
    const [kind, id = "", ...more] = rest;

    if (kind !== "database") return refuse("this call");

    if (id !== "") {
      if (more.length === 0 && !reads) {
        const path = `/d1/database/${encodeURIComponent(id)}`;
        const found = await jsonOf(Database, await resources.get(path));

        if (found === null || !resources.mine(found.name)) return refuse("a change of a database");

        return named(await go(path));
      }

      if (more.length > 0 && !["query", "raw", "import", "export"].includes(more[0] ?? ""))
        return refuse("this call");

      const response = await go(`/d1/database/${await resources.database(id)}${tail(more)}`);

      return more.length === 0 ? named(response) : answer(response);
    }

    if (reads) {
      const name = url.searchParams.get("name") ?? "";
      const start = name === "" ? preview.prefix : ownStored(name);

      const all = await allPages(Item, 1000, (query) =>
        resources.get(`/d1/database?name=${start}&${query}`),
      );

      return listed(
        (all ?? []).flatMap((item) => {
          const found = text(item["name"]);

          if (!resources.mine(found)) return [];

          return [found === start ? { ...item, name } : item];
        }),
      );
    }

    const body = bodyOf(asked.body) ?? {};
    const name = text(body["name"]);

    return named(
      await goJson("/d1/database", {
        ...only(body, ["primary_location_hint", "read_replication"]),
        name: ownStored(name),
      }),
      ownStored(name),
      name,
    );
  };

  const r2 = async (): Promise<Answer> => {
    const [kind, name = "", ...more] = rest;

    if (kind !== "buckets") return refuse("this call");

    // A bucket of a jurisdiction is in a list of its own, where the end of the preview would not
    // find it. So this one is in the normal list, and the tool reads what it asked for.
    const jurisdiction = asked.headers.get("cf-r2-jurisdiction") ?? "default";

    const settled = async (bucket: string) => {
      const found = ownStored(bucket);

      const response = reads
        ? await go(`/r2/buckets/${found}`)
        : await resources.get(`/r2/buckets/${found}`);

      if (!response.ok || jurisdiction === "default") return named(response, found, bucket);

      return named(reply({ ...(await jsonOf(Item, response)), jurisdiction }), found, bucket);
    };

    if (name === "") {
      if (reads) {
        const query = `per_page=1000&name_contains=${preview.prefix}`;
        const all = await jsonOf(BucketItems, await resources.get(`/r2/buckets?${query}`));

        return named(
          reply({
            buckets: (all?.buckets ?? []).filter((item) => resources.mine(text(item["name"]))),
          }),
        );
      }

      const body = bodyOf(asked.body) ?? {};
      const wanted = text(body["name"]);

      await resources.bucket(wanted, only(body, ["storageClass", "locationHint"]));

      return settled(wanted);
    }

    const at = `/r2/buckets/${ownStored(name)}`;

    if (more.length === 0) {
      if (reads) return settled(name);

      const response = await go(at);

      return response.ok && asked.method !== "DELETE"
        ? settled(name)
        : named(response, ownStored(name), name);
    }

    // Its own domains belong to production. The public one of Cloudflare is new for each bucket.
    if (more[0] === "domains" && more[1] === "custom") {
      if (reads) return answer(reply({ domains: [] }));

      const domain = bodyOf(asked.body) ?? {};

      return answer(reply({ enabled: true, ...domain, domain: more[2] ?? domain["domain"] ?? "" }));
    }

    if (
      BUCKET_SETTINGS.has(more[0] ?? "") ||
      (more[0] === "domains" && more[1] === "managed" && more.length === 2)
    )
      return answer(await go(`${at}${tail(more)}`));

    if (more[0] !== "objects") return refuse("this call");

    return answer(
      await go(`/r2/buckets/${await resources.bucket(name)}${tail(more)}${url.search}`),
    );
  };

  /** A bucket that tells a queue of its objects: both are the preview's. */
  const bucketEvents = async (): Promise<Answer> => {
    const [kind, name = "", part, ...more] = rest;

    if (kind !== "r2" || name === "" || part !== "configuration") return refuse("this call");

    if (more.length > 0 && !(await resources.ownsQueue(more[1] ?? "")))
      return refuse("another queue");

    return named(
      await go(`/event_notifications/r2/${ownStored(name)}/configuration${tail(more)}`),
      ownStored(name),
      name,
    );
  };

  const vectorize = async (): Promise<Answer> => {
    const [version, kind, name = "", ...more] = rest;

    if (version !== "v2" || kind !== "indexes") return refuse("this call");

    const at = "/vectorize/v2/indexes";

    if (name === "") {
      if (reads) {
        const all = await jsonOf(Items, await resources.get(at));

        return listed((all ?? []).filter((item) => resources.mine(text(item["name"]))));
      }

      const body = bodyOf(asked.body) ?? {};
      const wanted = text(body["name"]);

      return named(
        await goJson(at, {
          ...only(body, ["config", "description"]),
          name: ownStored(wanted),
        }),
        ownStored(wanted),
        wanted,
      );
    }

    if (more.length === 0) {
      if (!reads && asked.method !== "DELETE") return refuse("this call");

      return named(await go(`${at}/${ownStored(name)}`), ownStored(name), name);
    }

    if (!INDEX_CALLS.has(more[0] ?? "")) return refuse("this call");

    const index = (await resources.index(name)) ?? ownStored(name);

    return answer(await go(`${at}/${index}${tail(more)}${url.search}`));
  };

  /** Alchemy keeps the key of its state here. An account has one store, for all who use it. */
  const secretsStore = async (): Promise<Answer> => {
    const [kind, store = "", part, id = "", ...more] = rest;

    if (kind === "quota" && store === "" && reads) return answer(await go("/secrets_store/quota"));

    if (kind !== "stores") return refuse("this call");

    if (store === "") {
      if (reads) return answer(await go(`/secrets_store/stores${url.search}`));

      const [first] =
        (await jsonOf(Schema.Array(SecretsStore), await resources.get("/secrets_store/stores"))) ??
        [];

      return answer(
        first === undefined
          ? await goJson("/secrets_store/stores", { name: "default_secrets_store" })
          : reply(first),
      );
    }

    // The store stays: other Workers of the account have their secrets in it.
    if (part === undefined)
      return asked.method === "DELETE" ? answer(reply(null)) : refuse("this call");

    if (part !== "secrets" || more.length > 0) return refuse("this call");

    const at = `/secrets_store/stores/${encodeURIComponent(store)}/secrets`;

    if (id !== "") {
      const all = await resources.secrets(store);

      if (all?.some((item) => item["id"] === id) !== true) return refuse("another secret");

      const path = `${at}/${encodeURIComponent(id)}`;

      if (reads || asked.method === "DELETE") return named(await go(path));

      return asked.method === "PATCH"
        ? named(await goJson(path, only(bodyOf(asked.body) ?? {}, ["value", "scopes", "comment"])))
        : refuse("this call");
    }

    if (reads) {
      const all = await resources.secrets(store);

      return all === null ? answer(await go(at)) : listed(all);
    }

    const wanted = Option.getOrNull(
      Schema.decodeUnknownOption(ItemsText)(
        new TextDecoder().decode(asked.body ?? new ArrayBuffer()),
      ),
    );

    if (asked.method !== "POST" || wanted === null) return refuse("this call");

    const body = wanted.map((secret) => ({
      ...only(secret, ["value", "scopes", "comment"]),
      name: ownSecret(preview.prefix, text(secret["name"])),
    }));

    return named(await go(at, JSON.stringify(body)));
  };

  /**
   * The zone of a domain and its routes. A preview has neither, so nothing is asked of Cloudflare:
   * the zone is made up, and a route in it goes nowhere.
   */
  const zones = (): Answer => {
    const [, zone = "", part, kind, route = ""] = segments;
    const name = url.searchParams.get("name") ?? "";

    if (zone === "" && reads)
      return answer(
        reply(
          name === ""
            ? []
            : [
                {
                  id: shortHash(name).padStart(32, "0"),
                  name,
                  status: "active",
                  account: { id: preview.accountId, name: "Preview" },
                },
              ],
        ),
      );

    if (part !== "workers" || kind !== "routes")
      return refuse("a call outside the account's Workers and storage");

    if (reads) return answer(reply([]));

    const body = bodyOf(asked.body) ?? {};

    return answer(reply({ id: route || shortHash(text(body["pattern"])), ...body }));
  };

  const queues = async (): Promise<Answer> => {
    const [id = "", ...more] = rest;

    if (id === "") {
      const name = reads
        ? (url.searchParams.get("name") ?? "")
        : text(bodyOf(asked.body)?.["queue_name"]);

      if (name === "") {
        if (!reads) return refuse("a queue with no name");

        const all = await allPages(Item, 100, (query) => resources.get(`/queues?${query}`));

        return listed((all ?? []).filter((item) => resources.mine(text(item["queue_name"]))));
      }

      const found = await jsonOf(
        Items,
        await resources.get(`/queues?name=${await resources.queue(name)}`),
      );

      // With the name that was asked for: the tool looks for it in the list.
      const matches = (found ?? []).map((item) => ({ ...item, queue_name: name }));

      return answer(reply(reads ? matches : (matches[0] ?? null)));
    }

    if (!(await resources.ownsQueue(id))) return refuse("another queue");

    if (more.length === 0) {
      const path = `/queues/${encodeURIComponent(id)}`;

      if (reads || asked.method === "DELETE") return named(await go(path));

      const change = bodyOf(asked.body) ?? {};
      const name = text(change["queue_name"]);

      return named(
        await goJson(path, {
          ...only(change, ["settings"]),
          ...(name === "" ? undefined : { queue_name: ownStored(name) }),
        }),
        ownStored(name),
        name,
      );
    }

    if (more[0] === "messages") return answer(await go(`/queues${tail([id, ...more])}`));

    if (more[0] !== "consumers") return refuse("this call");

    if (asked.method === "GET" || asked.method === "DELETE")
      return named(await go(`/queues${tail([id, ...more])}`));

    const consumer = bodyOf(asked.body) ?? {};
    const dead = text(consumer["dead_letter_queue"]);
    const script = own(text(consumer["script_name"]) || text(consumer["script"]));

    const body = {
      ...only(consumer, ["type", "settings"]),
      script_name: script,
      ...(dead === "" ? undefined : { dead_letter_queue: await resources.queue(dead) }),
    };

    // A tool looks for its Worker's own name among the consumers, does not find it, and adds it
    // again at each deploy. Cloudflare refuses a second one, so the first is changed.
    const before =
      asked.method === "POST"
        ? (await resources.consumers(id)).find(
            (item) => (item.script ?? item.script_name) === script,
          )
        : undefined;

    const path = `/queues${tail([id, ...more])}`;

    return named(
      before === undefined
        ? await goJson(path, body)
        : await send(`${resources.account}${path}/${before.consumer_id}`, json("PUT", body)),
    );
  };

  const workflows = async (): Promise<Answer> => {
    const [name = "", ...more] = rest;

    if (name === "") {
      if (!reads) return refuse("this call");

      const all = await allPages(Item, 100, (query) =>
        resources.get(`/workflows?search=${preview.prefix}&${query}`),
      );

      return listed((all ?? []).filter((item) => resources.mine(text(item["name"]))));
    }

    const path = `/workflows/${ownStored(name)}`;

    if (more.length > 0)
      return ["instances", "versions"].includes(more[0] ?? "")
        ? named(await go(`${path}${tail(more)}${url.search}`), ownStored(name), name)
        : refuse("this call");

    if (reads || asked.method === "DELETE") return named(await go(path), ownStored(name), name);

    if (asked.method !== "PUT") return refuse("this call");

    const body = bodyOf(asked.body) ?? {};

    return named(
      await goJson(path, {
        // Not its schedules: nobody asked the preview to run.
        ...only(body, ["class_name", "limits", "concurrency", "default_retention"]),
        script_name: own(text(body["script_name"])),
      }),
      ownStored(name),
      name,
    );
  };

  if (segments[0] === "zones") return zones();

  try {
    switch (product) {
      case "workers":
        return await worker();
      case "storage":
        return await kv();
      case "d1":
        return await d1();
      case "r2":
        return await r2();
      case "queues":
        return await queues();
      case "workflows":
        return await workflows();
      case "vectorize":
        return await vectorize();
      case "secrets_store":
        return await secretsStore();
      case "event_notifications":
        return await bucketEvents();
      default:
        return refuse("this call");
    }
  } catch (cause) {
    if (cause instanceof Failed) return refusal(cause.message);

    throw cause;
  }
};

/** Send a preview's request to Cloudflare as far as it may go. */
export const pass = async (asked: Asked, preview: Preview, send: Send): Promise<Passed> => {
  const path = new URL(asked.url).pathname.slice(BASE.length);
  const token = DeployRisks.watchToken(preview.accountId, path, send);
  const passed = await passOn(asked, preview, token.send);

  return { ...passed, missing: await token.missing(passed.refused !== null) };
};

/* ---------- the end of a preview ---------- */

const Script = Schema.Struct({ id: Schema.String });

const Named = Schema.Struct({ name: Schema.String });

const Buckets = Schema.Struct({ buckets: Schema.Array(Named) });

const StoredObject = Schema.Struct({ key: Schema.String });

/** Rounds of 1000 objects that one removal deletes from a bucket. The next removal goes on. */
const ROUNDS = 20;

/**
 * Delete all that a preview made, found by its prefix, so that nothing stays when a record was
 * lost. False: something is left, and it must be asked for again.
 */
export const remove = async (accountId: string, prefix: string, send: Send): Promise<boolean> => {
  // A prefix that is not a preview's would delete production.
  if (!isPrefix(prefix)) return false;

  const account = `/accounts/${accountId}`;
  const mine = (name: string) => name.startsWith(`${prefix}-`);
  let clean = true;

  const list = async <S extends Schema.Codec<unknown, unknown>>(schema: S, path: string) => {
    const response = await send(`${account}${path}`, { method: "GET" });

    // The token may not have the product at all: then the preview made nothing there. D1 says 401
    // for that. Every token has Workers, so there the same answer means a token that ended.
    if ([401, 403].includes(response.status) && path !== "/workers/scripts") return null;

    const found = response.ok ? await jsonOf(schema, response) : null;

    if (found === null) clean = false;

    return found;
  };

  const drop = async (path: string) => {
    const response = await send(`${account}${path}`, { method: "DELETE" });

    await response.body?.cancel();

    if (!response.ok && response.status !== 404) clean = false;
  };

  for (const { name } of (await list(
    Schema.Array(Named),
    `/workflows?per_page=100&search=${prefix}`,
  )) ?? [])
    if (mine(name)) await drop(`/workflows/${encodeURIComponent(name)}`);

  const queues = ((await list(Schema.Array(Queue), "/queues?per_page=1000")) ?? []).filter((item) =>
    mine(item.queue_name),
  );

  // A Worker cannot go while it reads a queue, and a queue cannot go while a Worker sends to it.
  for (const { queue_id: id } of queues)
    for (const consumer of (await list(Schema.Array(Consumer), `/queues/${id}/consumers`)) ?? [])
      await drop(`/queues/${id}/consumers/${consumer.consumer_id}`);

  for (const { id } of (await list(Schema.Array(Script), "/workers/scripts")) ?? [])
    if (mine(id)) await drop(`/workers/scripts/${encodeURIComponent(id)}?force=true`);

  for (const { queue_id: id } of queues) await drop(`/queues/${id}`);

  for (const { name } of (await list(Schema.Array(Named), "/vectorize/v2/indexes")) ?? [])
    if (mine(name)) await drop(`/vectorize/v2/indexes/${name}`);

  for (const { id: store } of (await list(
    Schema.Array(SecretsStore),
    "/secrets_store/stores?per_page=100",
  )) ?? []) {
    const at = `/secrets_store/stores/${store}/secrets`;

    // All of them are read first: a deletion moves the others to an earlier page.
    const own: Array<string> = [];

    for (let page = 1; page <= PAGES; page++) {
      const found = await list(Schema.Array(SecretsStore), `${at}?per_page=100&page=${page}`);

      for (const { id, name } of found ?? [])
        if (name.startsWith(secretStart(prefix))) own.push(id);

      if (found === null || found.length < 100) break;
    }

    for (const id of own) await drop(`${at}/${id}`);
  }

  for (let page = 1; page <= PAGES; page++) {
    const found = await list(
      Schema.Array(Namespace),
      `/storage/kv/namespaces?per_page=1000&page=${page}`,
    );

    for (const { id, title } of found ?? [])
      if (mine(title)) await drop(`/storage/kv/namespaces/${id}`);

    if (found === null || found.length < 1000) break;
  }

  for (const { uuid, name } of (await list(
    Schema.Array(Database),
    `/d1/database?per_page=1000&name=${prefix}`,
  )) ?? [])
    if (mine(name)) await drop(`/d1/database/${uuid}`);

  for (const { name } of (await list(Buckets, `/r2/buckets?per_page=1000&name_contains=${prefix}`))
    ?.buckets ?? []) {
    if (!mine(name)) continue;

    for (let round = 0; round < ROUNDS; round++) {
      const objects = await list(
        Schema.Array(StoredObject),
        `/r2/buckets/${name}/objects?per_page=1000`,
      );

      if (objects === null || objects.length === 0) break;

      const response = await send(
        `${account}/r2/buckets/${name}/objects`,
        json(
          "DELETE",
          objects.map(({ key }) => key),
        ),
      );

      if (!response.ok) break;
    }

    await drop(`/r2/buckets/${name}`);
  }

  return clean;
};

/* ---------- names ---------- */

const PREFIX = /^fsp-[0-9a-f]{12}$/;

export const isPrefix = (value: string) => PREFIX.test(value);

/** The prefix of one change's preview. It is also what makes the address hard to guess. */
export const prefixOf = async (projectId: string, store: string, line: string) => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([projectId, store, line])),
  );

  return `fsp-${[...new Uint8Array(digest)]
    .slice(0, 6)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
};

/** Whether a host can be a preview's: its Worker's name starts as this gate names it. */
export const isPreviewHost = (host: string) =>
  /^fsp-[0-9a-f]{12}-/.test(host) && host.endsWith(".workers.dev");
