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
 * - a KV namespace, D1 database, R2 bucket or queue of production is replaced by an empty one
 *   that belongs to the preview, made when it is first needed;
 * - routes, domains and schedules are answered here and set nowhere;
 * - all else is refused, and a binding that cannot be kept apart is left out.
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

const NAME_LIMIT = 54;

/** Pages of a list that are looked through. */
const PAGES = 20;

const shortHash = (text: string) => {
  let hash = 0x811c9dc5;

  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;

  return hash.toString(36).padStart(7, "0");
};

/** The name a resource has in the preview. A name that is the preview's already stays. */
export const ownName = (prefix: string, name: string) => {
  if (new RegExp(`^${prefix}-[a-z0-9-]*[a-z0-9]$`).test(name) && name.length <= NAME_LIMIT)
    return name;

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  const plain = `${prefix}-${slug}`;

  return slug === name && plain.length <= NAME_LIMIT
    ? plain
    : `${plain.slice(0, NAME_LIMIT - 8).replace(/-$/, "")}-${shortHash(name)}`;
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
  const bucket = async (asked: string) => {
    const name = ownName(preview.prefix, asked);

    return findOrMake(
      "an R2 bucket",
      async () => ((await get(`/r2/buckets/${name}`)).ok ? name : null),
      () => send(`${account}/r2/buckets`, json("POST", { name })),
      async () => name,
    );
  };

  const queueNamed = async (name: string) =>
    (await jsonOf(Schema.Array(Queue), await get(`/queues?name=${name}`)))?.find(
      (item) => item.queue_name === name,
    ) ?? null;

  /** The queue the preview has in place of this one. */
  const queue = async (asked: string) => {
    const name = ownName(preview.prefix, asked);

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

  const address = async (worker: string) => {
    const found = await jsonOf(Subdomain, await get("/workers/subdomain"));

    return found === null ? null : `https://${worker}.${found.subdomain}.workers.dev`;
  };

  return { account, namespace, database, bucket, queue, ownsQueue, consumers, address };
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
  prefix: string,
  resources: Resources,
): Promise<JsonObject | null> => {
  const type = text(binding["type"]);
  const base = { type, name: text(binding["name"]) };
  const own = (name: string) => ownName(prefix, name);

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
        workflow_name: own(text(binding["workflow_name"])),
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

    const next = await bindingOf(binding, preview.prefix, resources);

    if (next === null) left.push(`${name} (${text(binding["type"])})`);
    else bindings.push(next);
  }

  for (const [name, value] of Object.entries(preview.keys))
    bindings.push({ type: "secret_text", name, text: value });

  if (!bindings.some((binding) => binding["name"] === "FARSTEP_PREVIEW"))
    bindings.push({ type: "plain_text", name: "FARSTEP_PREVIEW", text: "true" });

  const migrations = migrationsOf(asked["migrations"]);
  const tags = tagsOf(asked["tags"], preview.prefix, worker);

  const metadata = {
    ...only(asked, SETTINGS),
    ...(tags.length === 0 ? undefined : { tags }),
    ...(migrations === null ? undefined : { migrations }),
    bindings,
    // The errors of a preview are what it is for.
    observability: { enabled: true, head_sampling_rate: 1 },
  };

  return { metadata, left };
};

/* ---------- the gate ---------- */

const PASS_HEADERS = ["accept", "cloudflare-workers-script-api-date"];

/** Parts of a Worker's address that read it, or change only the Worker itself. */
const WORKER_READS = new Set([
  "",
  "settings",
  "bindings",
  "deployments",
  "versions",
  "subdomain",
  "secrets",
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

  if (segments[0] !== "accounts" || segments[1] !== preview.accountId)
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

  const upload = async (asName: string, path: string): Promise<Answer> => {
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

    for (const [name, value] of form.entries()) {
      if (name === "metadata" || name === "settings") continue;

      const file: unknown = value;

      if (file instanceof File) body.append(name, file, file.name);
      else body.append(name, value);
    }

    const response = await send(`${resources.account}${path}${url.search}`, {
      method: asked.method,
      body,
    });

    if (!response.ok) return answer(response);

    // Whatever the settings say of routes, a preview is at its workers.dev address.
    await send(
      `${resources.account}/workers/scripts/${worker}/subdomain`,
      json("POST", { enabled: true, previews_enabled: false }),
    );

    return {
      response,
      uploaded: {
        worker,
        address: await resources.address(worker),
        left: next.left,
        objects: DeployRisks.uploadOf(asName, metadata),
      },
      refused: null,
    };
  };

  /** Only the preview's Workers, by the names the tool has for them: it looks for those. */
  const workerList = async (): Promise<Answer> => {
    const response = await go(`/workers/scripts${url.search}`);

    if (!response.ok) return answer(response);

    const all = await jsonOf(Schema.Array(Schema.Record(Schema.String, Schema.Json)), response);

    const mine = (all ?? []).flatMap((item) => {
      const name = text(item["id"]);

      return name.startsWith(`${preview.prefix}-`)
        ? [{ ...item, id: askedName(preview.prefix, name, item["tags"]) }]
        : [];
    });

    return answer(reply(mine));
  };

  const worker = async (): Promise<Answer> => {
    const [kind = "", asName = "", ...more] = rest;

    if (kind === "subdomain" && asName === "" && reads)
      return answer(await go("/workers/subdomain"));

    if (kind === "domains") return reads ? answer(reply([])) : refuse("a domain");

    if (kind === "scripts" && asName === "" && reads) return workerList();

    if (asName === "" || !["scripts", "services", "workers"].includes(kind))
      return refuse("this call");

    const name = own(asName);
    const path = `/workers/${kind}/${name}`;

    if (kind !== "scripts")
      return reads && more.length === 0 ? answer(await go(path)) : refuse("this call");

    const absent = without(more);

    if (absent !== null) return answer(absent);

    if (asked.method === "PUT" && more.length === 0) return upload(asName, path);

    if (asked.method === "POST" && more[0] === "versions" && more.length === 1)
      return upload(asName, `${path}/versions`);

    if (reads && WORKER_READS.has(more[0] ?? ""))
      return answer(await go(`${path}${tail(more)}${url.search}`));

    if (asked.method === "POST" && more[0] === "subdomain") {
      // It is on since the upload. The answer is what was asked for, so the tool goes on.
      const wants = bodyOf(asked.body)?.["enabled"] === true;

      return answer(reply({ enabled: wants, previews_enabled: false }));
    }

    const changesOnlyItself =
      (asked.method === "POST" &&
        ["assets-upload-session", "deployments"].includes(more[0] ?? "")) ||
      more[0] === "secrets";

    if (changesOnlyItself) return answer(await go(`${path}${tail(more)}${url.search}`));

    // Log settings and the like: they stay as the upload set them.
    if (more[0] === "script-settings") return answer(reply({}));

    return refuse("this call");
  };

  const kv = async (): Promise<Answer> => {
    const [group, kind, id = "", ...more] = rest;

    if (group !== "kv" || kind !== "namespaces") return refuse("this call");

    if (id !== "") {
      if (more.length === 0 && !reads) return refuse("a change of a namespace");

      const found = await resources.namespace(id);

      return answer(await go(`/storage/kv/namespaces/${found}${tail(more)}${url.search}`));
    }

    if (reads) {
      const list = await jsonOf(
        Schema.Array(Namespace),
        await go(`/storage/kv/namespaces${url.search}`),
      );

      return answer(
        reply((list ?? []).filter((item) => item.title.startsWith(`${preview.prefix}-`))),
      );
    }

    return answer(
      await goJson("/storage/kv/namespaces", { title: own(text(bodyOf(asked.body)?.["title"])) }),
    );
  };

  const d1 = async (): Promise<Answer> => {
    const [kind, id = "", ...more] = rest;

    if (kind !== "database") return refuse("this call");

    if (id !== "") {
      if (more.length === 0 && !reads) return refuse("a change of a database");

      if (more.length > 0 && !["query", "raw", "import", "export"].includes(more[0] ?? ""))
        return refuse("this call");

      return answer(await go(`/d1/database/${await resources.database(id)}${tail(more)}`));
    }

    if (reads) {
      const name = url.searchParams.get("name") ?? "";

      return name === "" ? answer(reply([])) : answer(await go(`/d1/database?name=${own(name)}`));
    }

    return answer(await goJson("/d1/database", { name: own(text(bodyOf(asked.body)?.["name"])) }));
  };

  const r2 = async (): Promise<Answer> => {
    const [kind, name = "", ...more] = rest;

    if (kind !== "buckets") return refuse("this call");

    if (name === "") {
      if (reads) return answer(reply({ buckets: [] }));

      const made = await resources.bucket(text(bodyOf(asked.body)?.["name"]));

      return answer(reply({ name: made }));
    }

    if (more.length === 0 ? !reads : more[0] !== "objects") return refuse("this call");

    return answer(
      await go(`/r2/buckets/${await resources.bucket(name)}${tail(more)}${url.search}`),
    );
  };

  const queues = async (): Promise<Answer> => {
    const [id = "", ...more] = rest;

    if (id === "") {
      const name = reads
        ? (url.searchParams.get("name") ?? "")
        : text(bodyOf(asked.body)?.["queue_name"]);

      if (name === "") return reads ? answer(reply([])) : refuse("a queue with no name");

      const found = await jsonOf(
        Schema.Array(Schema.Record(Schema.String, Schema.Json)),
        await send(`${resources.account}/queues?name=${await resources.queue(name)}`, {
          method: "GET",
        }),
      );

      // With the name that was asked for: the tool looks for it in the list.
      const named = (found ?? []).map((item) => ({ ...item, queue_name: name }));

      return answer(reply(reads ? named : (named[0] ?? null)));
    }

    if (!(await resources.ownsQueue(id))) return refuse("another queue");

    if (more.length === 0)
      return reads ? answer(await go(`/queues/${encodeURIComponent(id)}`)) : refuse("this call");

    if (more[0] === "messages") return answer(await go(`/queues${tail([id, ...more])}`));

    if (more[0] !== "consumers") return refuse("this call");

    if (asked.method === "GET" || asked.method === "DELETE")
      return answer(await go(`/queues${tail([id, ...more])}`));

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

    return answer(
      before === undefined
        ? await goJson(path, body)
        : await send(`${resources.account}${path}/${before.consumer_id}`, json("PUT", body)),
    );
  };

  const workflows = async (): Promise<Answer> => {
    const [name = "", ...more] = rest;

    if (name === "") return reads ? answer(reply([])) : refuse("this call");

    if (more.length > 0) return refuse("this call");

    const path = `/workflows/${own(name)}`;

    if (reads) return answer(await go(path));

    if (asked.method !== "PUT") return refuse("this call");

    const body = bodyOf(asked.body) ?? {};

    return answer(
      await goJson(path, {
        // Not its schedules: nobody asked the preview to run.
        ...only(body, ["class_name", "limits", "concurrency", "default_retention"]),
        script_name: own(text(body["script_name"])),
      }),
    );
  };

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
