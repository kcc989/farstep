import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type ParseError, parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { Send } from "./PreviewGate.ts";

/**
 * Why the deploy to production would fail, or delete data, after the merge of a change. A preview
 * cannot show this, because it starts empty:
 *
 * - Durable Objects: what the change does to the classes that production has now. Wrangler's files
 *   say it (`ofPlan`), and for Alchemy the upload of the preview does (`ofUpload`).
 * - The token: a permission that the deploy command asked for and the token does not have.
 *
 * Only what is sure to go wrong counts, because a risk fails the checks of the change.
 */

/** The check that a change gets for it. */
export const STEP = {
  name: "Deploy risks",
  kind: "check",
  command: "Compare the change with production on Cloudflare",
} as const;

/* ---------- what the change wants ---------- */

const Renamed = Schema.Struct({ from: Schema.String, to: Schema.String });

/** One Worker of a Wrangler file, as far as its Durable Objects go. */
export const Plan = Schema.Struct({
  path: Schema.String,
  worker: Schema.String,
  /** The classes of its own that it binds. */
  bound: Schema.Array(Schema.String),
  migrations: Schema.Array(
    Schema.Struct({
      tag: Schema.String,
      added: Schema.Array(Schema.String),
      renamed: Schema.Array(Renamed),
      deleted: Schema.Array(Schema.String),
    }),
  ),
});

export type Plan = typeof Plan.Type;

/** One Worker that Alchemy uploaded for the preview, by the name that production has for it. */
export const Upload = Schema.Struct({
  worker: Schema.String,
  /** Alchemy's id of each Durable Object, and its class. */
  objects: Schema.Record(Schema.String, Schema.String),
  /** Classes that the Worker uses from another one. */
  elsewhere: Schema.Array(Schema.String),
});

export type Upload = typeof Upload.Type;

const Names = Schema.optionalKey(Schema.Array(Schema.String));

const Migrations = Schema.Array(
  Schema.Struct({
    tag: Schema.String,
    new_classes: Names,
    new_sqlite_classes: Names,
    renamed_classes: Schema.optionalKey(Schema.Array(Renamed)),
    deleted_classes: Names,
    /** They come from another Worker, with their data. */
    transferred_classes: Schema.optionalKey(Schema.Array(Schema.Struct({ to: Schema.String }))),
  }),
);

const Scope = {
  name: Schema.optionalKey(Schema.String),
  durable_objects: Schema.optionalKey(
    Schema.Struct({
      bindings: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            class_name: Schema.String,
            script_name: Schema.optionalKey(Schema.String),
          }),
        ),
      ),
    }),
  ),
  migrations: Schema.optionalKey(Migrations),
  /** The newer way to declare classes. It has no migrations to compare. */
  exports: Schema.optionalKey(Schema.Unknown),
};

const WranglerFile = Schema.Struct({
  ...Scope,
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct(Scope))),
});

const CONFIG = /(?:^|\/)wrangler[^/]*\.(?:jsonc?|toml)$/;

/** The Wrangler files of a repository. A deploy can name any of them. */
export const configsIn = (paths: ReadonlyArray<string>) =>
  paths
    .filter((path) => CONFIG.test(path) && !path.split("/").includes("node_modules"))
    .slice(0, 20);

const decodeFile = Schema.decodeUnknownOption(WranglerFile);

/** Null: it cannot be read. */
const readConfig = (path: string, text: string) => {
  if (!path.endsWith(".toml")) {
    const errors: Array<ParseError> = [];
    const file = decodeFile(parseJsonc(text, errors, { allowTrailingComma: true }));

    return errors.length === 0 ? Option.getOrNull(file) : null;
  }

  try {
    return Option.getOrNull(decodeFile(parseToml(text)));
  } catch {
    return null;
  }
};

/** The Workers of a Wrangler file, also those of its environments. A file that cannot be read has none. */
export const plansOf = (path: string, text: string): ReadonlyArray<Plan> => {
  const file = readConfig(path, text);

  if (file === null) return [];

  const scopes = [
    file,
    // An environment takes over the migrations, but not the bindings.
    ...Object.entries(file.env ?? {}).map(([name, scope]) => ({
      name: `${file.name ?? ""}-${name}`,
      ...(file.migrations === undefined ? undefined : { migrations: file.migrations }),
      ...(file.exports === undefined ? undefined : { exports: file.exports }),
      ...scope,
    })),
  ];

  return scopes.flatMap(({ name, durable_objects: objects, migrations, exports }) =>
    name === undefined || exports !== undefined
      ? []
      : [
          {
            path,
            worker: name,
            bound: [
              ...new Set(
                (objects?.bindings ?? [])
                  .filter((item) => (item.script_name ?? name) === name)
                  .map((item) => item.class_name),
              ),
            ],
            migrations: (migrations ?? []).map((step) => ({
              tag: step.tag,
              added: [
                ...(step.new_classes ?? []),
                ...(step.new_sqlite_classes ?? []),
                ...(step.transferred_classes ?? []).map(({ to }) => to),
              ],
              renamed: step.renamed_classes ?? [],
              deleted: step.deleted_classes ?? [],
            })),
          },
        ],
  );
};

const PACKED = "alchemy:dos:";

const LEGACY = "alchemy:do:";

/** Alchemy keeps the id and the class of each Durable Object in the tags of the Worker. */
export const objectsIn = (tags: ReadonlyArray<string>) => {
  const found: Record<string, string> = {};

  for (const tag of tags.filter((item) => item.startsWith(LEGACY))) {
    const [id = "", ...name] = tag.slice(LEGACY.length).split(":");

    found[id] = name.join(":");
  }

  for (const tag of tags.filter((item) => item.startsWith(PACKED)))
    for (const pair of tag.slice(PACKED.length).split(";")) {
      const [id = "", name = id] = pair.split("=");

      try {
        if (id !== "") found[decodeURIComponent(id)] = decodeURIComponent(name);
      } catch {
        // Not written by Alchemy.
      }
    }

  return found;
};

const AlchemyUpload = Schema.Struct({
  tags: Schema.Array(Schema.String),
  bindings: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        class_name: Schema.optionalKey(Schema.String),
        script_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});

/** What an upload does with Durable Objects; null when Alchemy did not make it. */
export const uploadOf = (
  worker: string,
  metadata: { readonly [key: string]: Schema.Json },
): Upload | null => {
  const upload = Option.getOrNull(Schema.decodeUnknownOption(AlchemyUpload)(metadata));

  if (upload === null || !upload.tags.some((tag) => tag.startsWith("alchemy:"))) return null;

  return {
    worker,
    objects: objectsIn(upload.tags),
    elsewhere: (upload.bindings ?? []).flatMap((item) =>
      item.type === "durable_object_namespace" &&
      item.class_name !== undefined &&
      (item.script_name ?? worker) !== worker
        ? [item.class_name]
        : [],
    ),
  };
};

/* ---------- what production has ---------- */

/** A Worker as it is on Cloudflare now. */
export const Live = Schema.Struct({
  worker: Schema.String,
  /** The last migration that was applied; null: none was. */
  tag: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  /** The Durable Object classes that it has storage for. */
  classes: Schema.Array(Schema.String),
});

export type Live = typeof Live.Type;

const Scripts = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        migration_tag: Schema.optionalKey(Schema.NullOr(Schema.String)),
        tags: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
      }),
    ),
  }),
);

const Namespaces = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.Array(
      Schema.Struct({
        script: Schema.optionalKey(Schema.NullOr(Schema.String)),
        class: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);

const PAGE = 1000;

const PAGES = 20;

/** Read Workers from the account. Null: Cloudflare did not say, so nothing can be compared. */
export const liveOf = async (
  accountId: string,
  workers: ReadonlyArray<string>,
  send: Send,
): Promise<ReadonlyArray<Live> | null> => {
  const read = async <S extends Schema.Codec<unknown, string>>(schema: S, path: string) => {
    const response = await send(`/accounts/${accountId}/workers/${path}`, { method: "GET" });
    const text = await response.text();

    return response.ok ? Option.getOrNull(Schema.decodeUnknownOption(schema)(text)) : null;
  };

  const scripts = await read(Scripts, "scripts");

  if (scripts === null) return null;

  const objects: Array<(typeof Namespaces.Type)["result"][number]> = [];

  for (let page = 1; ; page += 1) {
    const found = await read(
      Namespaces,
      `durable_objects/namespaces?per_page=${PAGE}&page=${page}`,
    );

    // Part of the list would look like classes that are not there.
    if (found === null || page > PAGES) return null;

    objects.push(...found.result);

    if (found.result.length < PAGE) break;
  }

  return scripts.result
    .filter(({ id }) => workers.includes(id))
    .map((script) => ({
      worker: script.id,
      tag: script.migration_tag ?? null,
      tags: script.tags ?? [],
      classes: objects.flatMap((item) =>
        item.script === script.id && item.class != null ? [item.class] : [],
      ),
    }));
};

/* ---------- the comparison ---------- */

const loses = (worker: string, name: string, how: string) =>
  `The deploy deletes the Durable Object class ${name} of the Worker ${worker} in production, with all data in it: ${how}. This cannot be undone.`;

/** Do what Wrangler and Cloudflare do with the migrations, to the classes that production has. */
export const ofPlan = (plan: Plan, live: Live): ReadonlyArray<string> => {
  // Another tool made these classes, and it keeps no migrations.
  if (live.tag === null && live.classes.length > 0) return [];

  const risks: Array<string> = [];
  const known = plan.migrations.findIndex((step) => step.tag === live.tag);
  /** Each class with the name that it has in production now; null: it is new. */
  const classes = new Map<string, string | null>(live.classes.map((name) => [name, name]));

  const at =
    live.tag === null
      ? "Production has no migration yet"
      : `Production is at the migration "${live.tag}"${known === -1 ? ", which is not in the file, so all migrations run again" : ""}`;

  const fails = (why: string) =>
    risks.push(
      `The deploy of the Worker ${plan.worker} fails: ${why}. ${at} (${plan.path}). Do not edit or remove a migration that ran in production: add a new one after it.`,
    );

  // Wrangler runs what comes after production's tag, and all when it does not find the tag.
  for (const step of plan.migrations.slice(known + 1)) {
    for (const name of step.added) {
      if (classes.has(name))
        fails(`the migration "${step.tag}" makes the class ${name}, which is there already`);

      classes.set(name, classes.get(name) ?? null);
    }

    for (const { from, to } of step.renamed) {
      if (!classes.has(from))
        fails(`the migration "${step.tag}" renames the class ${from}, which is not there`);

      classes.set(to, classes.get(from) ?? null);
      classes.delete(from);
    }

    for (const name of step.deleted) {
      const before = classes.get(name);

      if (before === undefined)
        fails(`the migration "${step.tag}" deletes the class ${name}, which is not there`);
      else if (before !== null)
        risks.push(loses(plan.worker, before, `the migration "${step.tag}" says so`));

      classes.delete(name);
    }
  }

  for (const name of plan.bound)
    if (!classes.has(name))
      fails(`it uses the class ${name}, and no migration that still has to run makes it`);

  return risks;
};

/** Alchemy has no migrations: it deletes the classes that the code does not have any more. */
export const ofUpload = (upload: Upload, live: Live): ReadonlyArray<string> => {
  const kept = new Set([...Object.values(upload.objects), ...upload.elsewhere]);

  return Object.entries(objectsIn(live.tags)).flatMap(([id, name]) =>
    // The same id with another class is a rename, which keeps the data.
    upload.objects[id] !== undefined || kept.has(name) || !live.classes.includes(name)
      ? []
      : [
          loses(
            upload.worker,
            name,
            "the code does not have it any more. To keep the data, use renamedFrom or transferredFrom on the class that takes it over. This check cannot see those two, so it also fails when they are there",
          ),
        ],
  );
};

/* ---------- the token ---------- */

/** What a token needs for a part of Cloudflare's API, and a list there that shows whether it has it. */
const PRODUCTS = new Map([
  ["workers", { permission: "Workers Scripts: Edit", list: "/workers/scripts" }],
  [
    "storage",
    { permission: "Workers KV Storage: Edit", list: "/storage/kv/namespaces?per_page=10" },
  ],
  ["d1", { permission: "D1: Edit", list: "/d1/database?per_page=10" }],
  ["r2", { permission: "Workers R2 Storage: Edit", list: "/r2/buckets?per_page=10" }],
  ["queues", { permission: "Queues: Edit", list: "/queues?per_page=10" }],
  ["vectorize", { permission: "Vectorize: Edit", list: "/vectorize/v2/indexes" }],
  ["hyperdrive", { permission: "Hyperdrive: Edit", list: "/hyperdrive/configs" }],
  ["ai-gateway", { permission: "AI Gateway: Edit", list: "/ai-gateway/gateways" }],
  ["secrets_store", { permission: "Secrets Store: Edit", list: "/secrets_store/stores" }],
]);

const productOf = (path: string) => /^\/accounts\/[^/]+\/([^/?]+)/.exec(path)?.[1] ?? "";

/** Cloudflare's own words for a token that may not do this. A 403 can also mean a product that is not on. */
const NO_ACCESS = /authentication error|not authorized|unauthorized/i;

const isNoAccess = async (response: Response) =>
  (response.status === 401 || response.status === 403) &&
  response.headers.get("x-farstep-denied") === null &&
  NO_ACCESS.test(await response.clone().text());

/**
 * Looks at the calls that a preview's deploy command makes. `path` is the call as the command made
 * it: what only the preview needs, such as a KV namespace of its own, says nothing of production.
 */
export const watchToken = (accountId: string, path: string, send: Send) => {
  const name = productOf(path);
  const product = PRODUCTS.get(name);
  let missing = false;

  const watched: Send = async (to, init) => {
    const response = await send(to, init);

    if (product !== undefined && productOf(to) === name && (await isNoAccess(response)))
      missing = true;

    return response;
  };

  return {
    send: watched,
    /** The permission that the token lacks, or null. `refused`: the gate did not send the call. */
    missing: async (refused: boolean): Promise<string | null> => {
      if (product === undefined) return null;

      // Production will make the call, so ask for the list in its place.
      if (refused && !missing) {
        const response = await watched(`/accounts/${accountId}${product.list}`, { method: "GET" });

        await response.body?.cancel();
      }

      return missing ? product.permission : null;
    },
  };
};

const lacks = (permission: string) =>
  `The Cloudflare token of this Farstep does not have the permission "${permission}", and the deploy asks for it. A person must add it: on Cloudflare, under API tokens of the account, or with a new token in Settings > Tools > Cloudflare. No change of the code corrects this. Then run the checks again.`;

/* ---------- the result ---------- */

export interface Found {
  readonly plans: ReadonlyArray<Plan>;
  readonly uploads: ReadonlyArray<Upload>;
  /** Permissions that the token lacks. */
  readonly missing: ReadonlyArray<string>;
  readonly live: ReadonlyArray<Live>;
}

/** The result of the check and its log; null when there was nothing to compare. */
export const judge = ({ plans, uploads, missing, live }: Found) => {
  const at = new Map(live.map((item) => [item.worker, item]));

  const compared = [...plans, ...uploads].filter(({ worker }) => at.has(worker));

  if (compared.length === 0 && missing.length === 0) return null;

  const of = <A extends { readonly worker: string }>(
    items: ReadonlyArray<A>,
    risksOf: (item: A, now: Live) => ReadonlyArray<string>,
  ) =>
    items.flatMap((item) => {
      const now = at.get(item.worker);

      return now === undefined ? [] : risksOf(item, now);
    });

  const risks = [
    ...new Set([...missing.map(lacks), ...of(plans, ofPlan), ...of(uploads, ofUpload)]),
  ];

  const names = [...new Set(compared.map(({ worker }) => worker))].join(", ");

  return {
    success: risks.length === 0,
    log:
      risks.length === 0
        ? `Compared the Durable Objects of ${names} with production. The deploy makes no change that fails or deletes data.`
        : risks.join("\n\n"),
  };
};
