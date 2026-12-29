/**
 * What a deploy step may ask Cloudflare for with the connected account's token.
 *
 * The token can change every Worker in the account, so without this a deploy step could
 * replace a Worker of Farstep's own, or bind its storage, and reach what Farstep keeps.
 * Everything else in the account is the project's to change.
 */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const HOST = "api.cloudflare.com";

/** The account's storage of Durable Objects, with the Worker that each one is of. */
const decodeNamespaces = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          script: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    }),
  ),
);

/** Alchemy keeps the state of its deploys here, with the secrets of Farstep's Workers in it. */
const STATE_STORE = "alchemy-state-store";

/** The parts of an upload that Cloudflare reads settings from. The others are the project's code. */
const SETTINGS_PARTS = new Set(["metadata", "settings"]);

/** Its sign-in and its key, in the account's Secrets Store. */
const STATE_SECRETS = new Set(["alchemystatestoretoken", "alchemystatestoreencryptionkey"]);

/** The variables of a Worker in the settings of its upload. */
const decodeVariables = Schema.decodeUnknownOption(
  Schema.Struct({
    bindings: Schema.Array(Schema.Struct({ type: Schema.String, name: Schema.String })),
  }),
);

/** Resources with an id in their address, whose name only Cloudflare can tell. */
const BY_ID =
  /^\/client\/v4\/accounts\/[^/]+\/(?:workers\/workers|workers\/domains|containers\/applications|secrets_store\/stores\/[^/]+\/secrets)\/[^/]+/;

/**
 * The changes of the Secrets Store that say which secret they are about: a new one by its name,
 * another by its id. Without that, a request can delete all of them, or several by ids in its body.
 */
const ONE_SECRET = /^POST [^ ]*\/stores(?:\/[^/]+\/secrets)?\/?$|\/stores\/[^/]+\/secrets\/[^/]+/;

/** Questions that reach what every Worker of the account stored or logged. */
const ACCOUNT_WIDE =
  /^\/client\/v4\/accounts\/[^/]+\/workers\/(?:durable_objects|observability\/telemetry)\//;

/**
 * Where the key starts in the address of something that a project stores, in a bucket or in KV.
 * The key can have slashes, and the body is the project's data.
 */
const keyAt = (segments: ReadonlyArray<string>) => {
  const [, , , , , product, kind, sort, id, values] = segments;

  if (product === "r2" && kind === "buckets" && id === "objects") return 9;

  return product === "storage" && kind === "kv" && sort === "namespaces" && values === "values"
    ? 10
    : null;
};

/** An upload of a Worker that is only its code, from before there were settings. */
const CODE = /^(?:application|text)\/javascript\b/i;

export interface Own {
  /** The start of every resource name (FARSTEP_NAME). */
  readonly prefix: string;
  readonly stage: string;
  /** Farstep's custom domains, if it has any. */
  readonly domains: ReadonlyArray<string>;
}

export interface Asked {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  readonly body: ArrayBuffer | null;
}

const escaped = (text: string) => text.replace(/[^a-z0-9]/g, "\\$&");

/** Tells the names of Farstep's own resources. */
export const namesOf = (own: Pick<Own, "prefix" | "stage">) => {
  const pattern = new RegExp(
    `^${escaped(own.prefix.toLowerCase())}-[a-z0-9-]+-${escaped(own.stage.toLowerCase())}-[a-z0-9]+$`,
  );

  return (name: string) => {
    const text = name.toLowerCase();

    return text === STATE_STORE || pattern.test(text);
  };
};

/** Whether a route such as `*.example.com/*` takes requests of one of the domains. */
const covers = (route: string, domains: ReadonlyArray<string>) => {
  const host = route
    .toLowerCase()
    .replace(/^[a-z*]+:\/\//, "")
    .replace(/[/:?].*$/, "");

  if (host === "") return false;

  const pattern = new RegExp(`^${host.split("*").map(escaped).join(".*")}$`);

  return domains.some((domain) => pattern.test(domain.toLowerCase()));
};

const textsIn = (json: string) =>
  [...json.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1] ?? "");

/**
 * Every string in a JSON text, as written and as read: a name with escapes in it, or a
 * key given twice, must not pass. Null when the text is not JSON.
 */
const stringsIn = (text: string) => {
  try {
    return [...textsIn(text), ...textsIn(JSON.stringify(JSON.parse(text)))];
  } catch {
    return null;
  }
};

/**
 * How often a Worker's own variables have the name of a state secret. A project's state store has
 * such a variable. The name is only the Worker's: which secret it reads is in `secret_name`.
 */
const variablesNamedAsSecrets = (value: Schema.Json) => {
  const { bindings } = Option.getOrElse(decodeVariables(value), () => ({ bindings: [] }));

  return bindings.filter(
    ({ type, name }) => type === "secrets_store_secret" && STATE_SECRETS.has(name.toLowerCase()),
  ).length;
};

interface Settings {
  readonly strings: ReadonlyArray<string>;
  /** The settings name one of the secrets of Farstep's state. */
  readonly stateSecret: boolean;
  /** Storage of Durable Objects, which has only an id here. */
  readonly namespaces: ReadonlyArray<string>;
  /** Namespaces of Artifacts, where Farstep's own have no stage in their name. */
  readonly artifacts: ReadonlyArray<string>;
}

const NOTHING: Settings = { strings: [], stateSecret: false, namespaces: [], artifacts: [] };

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const isStateSecret = (text: string) => STATE_SECRETS.has(text.toLowerCase());

interface Binding {
  readonly type: "storage" | "artifacts";
  readonly name: string;
}

/** The bindings with no name of a resource in them. `storage`: a list of Durable Objects. */
const bindingsIn = (value: Schema.Json, storage = false): ReadonlyArray<Binding> => {
  if (
    value === null ||
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  )
    return [];

  const fields = new Map<string, Schema.Json>(Object.entries(value));
  const type = fields.get("type");
  const id = fields.get("namespace_id") ?? null;
  const own: Array<Binding> = [];

  if ((storage || type === "durable_object_namespace") && id !== null)
    own.push({ type: "storage", name: String(id) });

  if (type === "artifacts") own.push({ type, name: String(fields.get("namespace")) });

  return [
    ...own,
    ...fields
      .entries()
      .flatMap(([key, item]) => bindingsIn(item, storage || key.startsWith("durable_object"))),
  ];
};

/** What settings name. Null when they cannot be read, or when a key is given twice. */
const readSettings = (text: string, worker: boolean): Settings | null => {
  const strings = stringsIn(text);
  const value = Option.getOrUndefined(decodeJson(text));

  if (strings === null || value === undefined) return null;

  // Only one of the two values is left after reading, and Cloudflare could take the other.
  if (textsIn(JSON.stringify(value)).length !== textsIn(text).length) return null;

  const bindings = bindingsIn(value);

  const named = (type: Binding["type"]) =>
    bindings.filter((binding) => binding.type === type).map(({ name }) => name);

  const allowed = worker ? variablesNamedAsSecrets(value) : 0;

  return {
    strings,
    // As read, where each text is once and has no escapes: a name must not hide a second one.
    stateSecret: textsIn(JSON.stringify(value)).filter(isStateSecret).length > allowed,
    namespaces: named("storage"),
    artifacts: named("artifacts"),
  };
};

/**
 * The settings of a request. Null when they cannot be read. `code`: it is the upload of a Worker,
 * which can be a bare script.
 */
const settingsOf = async ({ headers, body }: Asked, code: boolean): Promise<Settings | null> => {
  if (body === null || body.byteLength === 0) return NOTHING;

  const type = headers.get("content-type") ?? "";

  // Only what can be read here goes on.
  if ((headers.get("content-encoding") ?? "identity") !== "identity") return null;

  if (code && CODE.test(type)) return NOTHING;

  if (!/^multipart\/form-data/i.test(type))
    return readSettings(new TextDecoder().decode(body), code);

  const form = await new Response(body, { headers: { "content-type": type } })
    .formData()
    .catch(() => null);

  if (form === null) return null;

  const found: Array<Settings> = [];

  for (const [name, part] of form.entries()) {
    if (!SETTINGS_PARTS.has(name.toLowerCase())) continue;

    const settings = readSettings(await new Response(part).text(), code);

    if (settings === null) return null;

    found.push(settings);
  }

  return {
    strings: found.flatMap(({ strings }) => strings),
    stateSecret: found.some(({ stateSecret }) => stateSecret),
    namespaces: found.flatMap(({ namespaces }) => namespaces),
    artifacts: found.flatMap(({ artifacts }) => artifacts),
  };
};

const OWN = "a deploy cannot change or read Farstep's own resources";

/**
 * Why a request may not go to Cloudflare, or null when it may. `lookup` reads the resource
 * at an address, and gives its JSON text, or null when there is none.
 */
export const refusal = async (
  asked: Asked,
  own: Own,
  lookup: (url: string) => Promise<string | null>,
): Promise<string | null> => {
  const url = new URL(asked.url);

  if (url.protocol !== "https:" || url.hostname !== HOST || url.port !== "")
    return `the token goes only to ${HOST}`;

  const isOwn = namesOf(own);
  const changes = asked.method !== "GET" && asked.method !== "HEAD";
  let segments: ReadonlyArray<string>;

  try {
    segments = url.pathname.split("/").map(decodeURIComponent);
  } catch {
    return "the address cannot be read";
  }

  // Cloudflare could read each of these as another address than this does.
  const key = keyAt(segments);
  const address = key === null ? segments : segments.slice(0, key);

  if (
    segments.some((segment) => segment.split(/[/\\]/).some((part) => /^\.{1,2}$/.test(part))) ||
    address.some(
      (segment, index) =>
        /[/\\]/.test(segment) || (segment === "" && index > 0 && index < segments.length - 1),
    )
  )
    return "the address cannot be read";

  if (segments.some(isOwn) || [...url.searchParams.values()].some(isOwn)) return OWN;

  const prefix = own.prefix.toLowerCase();

  if (
    segments.some((segment) => segment === "artifacts" || segment === "ai-gateway") &&
    segments.some((segment) => segment.toLowerCase().startsWith(prefix))
  )
    return OWN;

  // What a project stores is its own data: the bucket's name was checked above.
  if (key !== null && segments.length > key) return null;

  const path = segments.join("/");
  const routes = segments.includes("routes") || segments.includes("domains");

  if (changes) {
    if (segments.includes("tokens")) return "a deploy cannot make or change API tokens";

    // Farstep's own address is on it.
    if (/^\/client\/v4\/accounts\/[^/]+\/workers\/subdomain\/?$/.test(path))
      return "a deploy cannot change the account's workers.dev subdomain";

    if (ACCOUNT_WIDE.test(path)) return OWN;

    // The account has one store, with the keys of Farstep's own state in it.
    if (segments[5] === "secrets_store" && !ONE_SECRET.test(`${asked.method} ${path}`)) return OWN;

    const settings = await settingsOf(
      asked,
      /^\/client\/v4\/accounts\/[^/]+\/workers\/scripts\/[^/]+$/.test(path),
    );

    if (settings === null) return "the settings in the request cannot be read";

    const { strings, stateSecret, namespaces, artifacts } = settings;

    if (
      stateSecret ||
      strings.some(isOwn) ||
      artifacts.some((name) => name.toLowerCase().startsWith(prefix))
    )
      return OWN;

    if (routes && strings.some((text) => covers(text, own.domains))) return OWN;

    if (namespaces.length > 0) {
      const all = await lookup(
        `https://${HOST}/client/v4/accounts/${segments[4]}/workers/durable_objects/namespaces?per_page=1000`,
      );

      const { result } = Option.getOrElse(decodeNamespaces(all ?? ""), () => ({ result: [] }));

      const ofProject = (id: string) =>
        result.some((item) => item.id === id && !isOwn(item.script ?? ""));

      if (!namespaces.every(ofProject)) return OWN;
    }
  }

  const byId = BY_ID.exec(path)?.[0];

  if (byId === undefined) return null;

  const found = await lookup(`https://${HOST}${byId}`);
  const names = found === null ? [] : stringsIn(found);

  if (names === null) return "Cloudflare did not say what the request is about";

  return names.some(
    (text) =>
      isOwn(text) || STATE_SECRETS.has(text.toLowerCase()) || (routes && covers(text, own.domains)),
  )
    ? OWN
    : null;
};
