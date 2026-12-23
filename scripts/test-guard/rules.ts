/**
 * What a test deployment may ask Cloudflare for (docs/test-deployments.md).
 *
 * The code of a test is a change that nobody reviewed, and the token can change every Worker in
 * the account. So the test has no token: its requests come here, and only those that a deploy or
 * a removal of its own stage makes go on. All else is refused, which is the difference from
 * packages/server/src/lib/VaultGuard.ts: that one refuses what is Farstep's and lets the rest
 * through, because a project may change its own things in the account.
 *
 * What goes on is written again from what was read here, so Cloudflare cannot read it otherwise.
 */
import * as Schema from "effect/Schema";
import { REGISTRY } from "../cloud-build/registry.ts";

export interface Test {
  /** The start of every resource name (FARSTEP_NAME), in lower case. */
  readonly prefix: string;
  readonly stage: string;
  readonly accountId: string;
}

/** Sends a request to Cloudflare. `auth` is the token, or what the caller sent. */
export type Send = (
  path: string,
  init: {
    readonly method: string;
    readonly auth: "token" | "caller";
    readonly headers?: Record<string, string>;
    readonly body?: BodyInit | null;
  },
) => Promise<Response>;

export class Refused extends Error {}

const refuse = (why: string): never => {
  throw new Refused(why);
};

/** Reads settings. One that is not in the schema can reach another resource, so it is refused. */
const read = <T, E>(schema: Schema.Codec<T, E>, text: string): T => {
  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(schema), { onExcessProperty: "error" })(
      text,
    );
  } catch (error) {
    // Only where the fault is: a value can be a secret, and the log of a test is public.
    const place = [...String(error).matchAll(/\["([\w-]+)"\]/g)].map((match) => match[1]).join(".");

    return refuse(`the settings are not those of a test deployment${place && ` (${place})`}`);
  }
};

const JsonObject = Schema.Record(Schema.String, Schema.Json);

const Envelope = Schema.fromJsonString(Schema.Struct({ result: Schema.Json }));

const nameLike = (pattern: RegExp) => Schema.String.check(Schema.isPattern(pattern));

const optional = Schema.optionalKey;

const isText = Schema.is(Schema.String);

const flag = optional(Schema.Boolean);

const Logs = Schema.Struct({
  enabled: flag,
  invocation_logs: flag,
  persist: flag,
  head_sampling_rate: optional(Schema.Number),
});

const Observability = Schema.Struct({
  enabled: flag,
  logs: optional(Logs),
  traces: optional(Logs),
});

const binding = <const T extends string, F extends Schema.Struct.Fields>(type: T, fields: F) =>
  Schema.Struct({ type: Schema.Literal(type), name: Schema.String, ...fields });

/**
 * Of an AI Gateway. `store_id` stays empty: it is where the account keeps the keys of its models.
 */
const gatewaySettings = {
  authentication: flag,
  cache_invalidate_on_update: flag,
  cache_ttl: optional(Schema.NullOr(Schema.Number)),
  collect_logs: flag,
  log_management: optional(Schema.NullOr(Schema.Number)),
  log_management_strategy: optional(Schema.NullOr(Schema.String)),
  logpush: optional(Schema.Literal(false)),
  rate_limiting_interval: optional(Schema.NullOr(Schema.Number)),
  rate_limiting_limit: optional(Schema.NullOr(Schema.Number)),
  rate_limiting_technique: optional(Schema.NullOr(Schema.String)),
  store_id: optional(Schema.Literal("")),
  zdr: flag,
};

/** What the names and the settings of one test deployment look like. */
export const termsOf = ({ prefix, stage, accountId }: Test) => {
  const Resource = nameLike(new RegExp(`^${prefix}-[a-z0-9]+(?:-containers)?-${stage}-[a-z0-9]+$`));
  const Workflow = nameLike(new RegExp(`^${prefix}-[a-z0-9]+-${stage}-[a-z0-9]+-[a-z0-9-]+$`));
  const Namespace = Schema.Literals([`${prefix}-code-${stage}`, `${prefix}-memory-${stage}`]);

  const Image = nameLike(
    new RegExp(
      `^${REGISTRY.replaceAll(".", "\\.")}/${accountId}/${prefix}-(?:workspace|sandbox)@sha256:[0-9a-f]{64}$`,
    ),
  );

  const Binding = Schema.Union([
    binding("plain_text", { text: Schema.String }),
    binding("secret_text", { text: Schema.String }),
    binding("json", { json: Schema.Json }),
    binding("assets", {}),
    binding("browser", {}),
    binding("ai", {}),
    binding("worker_loader", {}),
    binding("version_metadata", {}),
    binding("service", { service: Resource, entrypoint: optional(Schema.String) }),
    binding("r2_bucket", { bucket_name: Resource }),
    binding("artifacts", { namespace: Namespace }),
    binding("durable_object_namespace", {
      class_name: Schema.String,
      script_name: optional(Resource),
    }),
    binding("workflow", {
      workflow_name: Workflow,
      class_name: Schema.String,
      script_name: optional(Resource),
    }),
  ]);

  /** `migrations` is not here: one can take the data of another Worker. */
  const Upload = Schema.Struct({
    bindings: optional(Schema.Array(Binding)),
    containers: optional(
      Schema.Array(
        Schema.Struct({
          class_name: Schema.String,
          name: optional(Resource),
          images: optional(Schema.Record(Schema.String, Image)),
        }),
      ),
    ),
    exports: optional(
      Schema.Record(
        Schema.String,
        Schema.Struct({ type: Schema.String, storage: optional(Schema.String) }),
      ),
    ),
    observability: optional(Observability),
    assets: optional(Schema.Json),
    compatibility_date: optional(Schema.String),
    compatibility_flags: optional(Schema.Array(Schema.String)),
    keep_assets: flag,
    limits: optional(Schema.Json),
    main_module: Schema.String,
    tags: optional(Schema.Array(Schema.String)),
  });

  const configuration = {
    disk: optional(Schema.Json),
    environment_variables: optional(Schema.Json),
    instance_type: optional(Schema.String),
    memory: optional(Schema.String),
    memory_mib: optional(Schema.Number),
    observability: optional(Observability),
    vcpu: optional(Schema.Number),
  };

  const application = {
    name: Resource,
    durable_objects: Schema.Struct({ namespace_id: Schema.String }),
    constraints: optional(Schema.Json),
    instances: optional(Schema.Number),
    max_instances: optional(Schema.Number),
    observability: optional(Observability),
  };

  const Application = Schema.Union([
    Schema.Struct({
      ...application,
      scheduling_policy: Schema.Literal("default"),
      configuration: Schema.Struct({ ...configuration, image: Image }),
    }),
    // Here the image is in the settings of the Worker.
    Schema.Struct({
      ...application,
      scheduling_policy: Schema.Literal("durable_object"),
      configuration: Schema.Struct({ ...configuration, image: optional(Image) }),
    }),
  ]);

  const Gateway = Schema.Struct({ ...gatewaySettings, id: optional(Resource) });

  return { Gateway, Resource, Workflow, Namespace, Image, Upload, Application };
};

type Terms = ReturnType<typeof termsOf>;

/** Part of an address: a fixed word, or a check of the name there. */
type Part = string | ((name: string) => boolean);

interface Call {
  readonly request: Request;
  readonly segments: ReadonlyArray<string>;
  readonly query: URLSearchParams;
  /** Reads from Cloudflare, to learn whose a thing is that has only an id. */
  readonly look: (path: string) => Promise<Schema.Json>;
}

interface Rule {
  readonly methods: ReadonlyArray<string>;
  readonly path: ReadonlyArray<Part>;
  /** Refuses, or gives the body to send. */
  readonly body?: (call: Call) => Promise<BodyInit | null> | BodyInit | null;
  /** For a list of the whole account: the parts of an item that must be the test's. */
  readonly keep?: (item: typeof JsonObject.Type) => boolean;
  readonly auth?: "caller";
}

const any = () => true;

const isId = (text: string) => /^[0-9a-f-]{32,36}$/.test(text);

/** The body as it was read, with nothing in it that the schema does not know. */
const as =
  <T extends Schema.Json, E>(schema: Schema.Codec<T, E>) =>
  async ({ request }: Call) =>
    JSON.stringify(read(schema, await request.text()));

const plain = as(JsonObject);

/** An object that names a thing of the test, and has no other thing's name to look at. */
const naming = <T extends string>(key: string, Name: Schema.Codec<T>) =>
  as(Schema.StructWithRest(Schema.Struct({ [key]: Name }), [JsonObject]));

const uploadOf =
  ({ Upload }: Terms) =>
  async ({ request }: Call) => {
    const form = await request.formData().catch(() => refuse("the upload cannot be read"));
    const copy = new FormData();
    let seen = false;

    for (const [name, value] of form.entries()) {
      const part: unknown = value;

      if (name.toLowerCase() === "metadata") {
        if (seen || name !== "metadata") return refuse("the upload has its settings two times");

        seen = true;

        const settings = read(Upload, await new Response(value).text());

        copy.append(name, new Blob([JSON.stringify(settings)], { type: "application/json" }));
      } else if (part instanceof File) copy.append(name, part, part.name);
      else return refuse(`the upload has the setting "${name}"`);
    }

    return seen ? copy : refuse("the upload has no settings");
  };

const applicationOf =
  ({ Application, Resource }: Terms) =>
  async ({ request, look }: Call) => {
    const application = read(Application, await request.text());

    const namespaces = Schema.decodeUnknownSync(Schema.Array(JsonObject))(
      await look("/workers/durable_objects/namespaces?page=1&per_page=1000"),
    );

    const owner = namespaces.find(({ id }) => id === application.durable_objects.namespace_id);

    return Schema.is(Resource)(owner?.["script"])
      ? JSON.stringify(application)
      : refuse("the container belongs to another Worker");
  };

const ownApplication =
  ({ Resource }: Terms) =>
  async ({ look, segments }: Call) => {
    const found = await look(`/${segments.join("/")}`);

    // Gone already is no reason to refuse: Cloudflare says so itself.
    if (found === null) return null;

    return Schema.is(Schema.Record(Schema.String, Schema.Json))(found) &&
      Schema.is(Resource)(found["name"])
      ? null
      : refuse("the container application is not the test's");
  };

const READ = ["GET"];

const REMOVE = ["GET", "DELETE"];

const rulesFor = (terms: Terms): ReadonlyArray<Rule> => {
  const isOwn = Schema.is(terms.Resource);
  const isWorkflow = Schema.is(terms.Workflow);
  const isNamespace = Schema.is(terms.Namespace);
  const script = ["workers", "scripts", isOwn];
  const bucket = ["r2", "buckets", isOwn];
  const gateway = ["ai-gateway", "gateways", isOwn];
  const namespace = ["artifacts", "namespaces", isNamespace];

  return [
    { methods: READ, path: ["workers", "subdomain"] },
    { methods: READ, path: ["workers", "scripts"], keep: ({ id }) => isOwn(id) },
    { methods: ["DELETE"], path: script },
    { methods: ["PUT"], path: script, body: uploadOf(terms) },
    ...["settings", "deployments", "subdomain", "secrets"].map((part) => ({
      methods: READ,
      path: [...script, part],
    })),
    { methods: ["POST"], path: [...script, "subdomain"], body: plain },
    { methods: ["POST"], path: [...script, "assets-upload-session"], body: plain },
    {
      methods: ["PUT"],
      path: [...script, "secrets"],
      body: as(
        Schema.Struct({
          name: Schema.String,
          text: Schema.String,
          type: Schema.Literal("secret_text"),
        }),
      ),
    },
    { methods: ["DELETE"], path: [...script, "secrets", any] },
    // Cloudflare gave the caller a sign-in for these files only (assets-upload-session).
    {
      methods: ["POST"],
      path: ["workers", "assets", "upload"],
      auth: "caller",
      body: ({ request }) => request.arrayBuffer(),
    },
    {
      methods: READ,
      path: ["workers", "domains"],
      body: ({ query }) =>
        query.getAll("service").length === 1 && isOwn(query.get("service"))
          ? null
          : refuse("the domains are not the test's"),
    },
    {
      methods: READ,
      path: ["workers", "durable_objects", "namespaces"],
      keep: ({ script: owner }) => isOwn(owner),
    },
    { methods: READ, path: ["r2", "buckets"], keep: ({ name }) => isOwn(name) },
    { methods: ["POST"], path: ["r2", "buckets"], body: naming("name", terms.Resource) },
    { methods: REMOVE, path: bucket },
    ...[["lifecycle"], ["cors"], ["domains", "managed"]].flatMap((part) => [
      { methods: READ, path: [...bucket, ...part] },
      { methods: ["PUT"], path: [...bucket, ...part], body: plain },
    ]),
    { methods: READ, path: [...bucket, "domains", "custom"] },
    { methods: READ, path: [...bucket, "objects"] },
    { methods: ["DELETE"], path: [...bucket, "objects", any] },
    { methods: READ, path: ["ai-gateway", "gateways"], keep: ({ id }) => isOwn(id) },
    { methods: ["POST"], path: ["ai-gateway", "gateways"], body: as(terms.Gateway) },
    { methods: REMOVE, path: gateway },
    { methods: ["PUT"], path: gateway, body: as(terms.Gateway) },
    { methods: READ, path: ["workflows"], keep: ({ name }) => isWorkflow(name) },
    { methods: REMOVE, path: ["workflows", isWorkflow] },
    {
      methods: ["PUT"],
      path: ["workflows", isWorkflow],
      body: naming("script_name", terms.Resource),
    },
    { methods: READ, path: ["containers", "applications"], keep: ({ name }) => isOwn(name) },
    { methods: ["POST"], path: ["containers", "applications"], body: applicationOf(terms) },
    {
      methods: REMOVE,
      path: ["containers", "applications", isId],
      body: ownApplication(terms),
    },
    {
      methods: ["POST"],
      path: ["containers", "image-preparations"],
      body: naming("image", terms.Image),
    },
    {
      methods: READ,
      path: ["artifacts", "namespaces"],
      keep: (item) => isNamespace(item["namespace"]),
    },
    { methods: REMOVE, path: namespace },
    { methods: READ, path: [...namespace, "repos"] },
    { methods: ["DELETE"], path: [...namespace, "repos", any] },
  ];
};

/** The parts of an address as they are read here. Refuses what another reader could take apart. */
const segmentsOf = (path: string) => {
  const segments = path.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return refuse("the address cannot be read");
    }
  });

  return segments.some((part) => part === "" || part === "." || part === "..")
    ? refuse("the address cannot be read")
    : segments;
};

const matches = (part: Part, segment: string) => (isText(part) ? part === segment : part(segment));

const List = Schema.Array(JsonObject);

const Listed = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      // R2 puts its list one level down.
      result: Schema.Union([List, Schema.Struct({ buckets: List })]),
    }),
    [JsonObject],
  ),
);

/** An answer with only the test's own things in it. */
const filtered = async (response: Response, keep: (item: typeof JsonObject.Type) => boolean) => {
  const { result, ...rest } = Schema.decodeUnknownSync(Listed)(await response.text());

  return Response.json({
    ...rest,
    result: "buckets" in result ? { buckets: result.buckets.filter(keep) } : result.filter(keep),
  });
};

/** Sends the request of a test on to Cloudflare, or fails with `Refused`. */
export const pass = async (test: Test, request: Request, send: Send): Promise<Response> => {
  const url = new URL(request.url);
  const account = `/accounts/${test.accountId}`;
  const start = `/client/v4${account}/`;

  if (!url.pathname.startsWith(start)) return refuse("the address is not one of the account");

  const segments = segmentsOf(url.pathname.slice(start.length));

  const rule = rulesFor(termsOf(test)).find(
    ({ methods, path }) =>
      methods.includes(request.method) &&
      path.length === segments.length &&
      path.every((part, index) => matches(part, segments[index] ?? "")),
  );

  if (rule === undefined)
    return refuse(`a test deployment cannot ${request.method} ${segments.join("/")}`);

  const look = async (path: string) => {
    const response = await send(`${account}${path}`, { method: "GET", auth: "token" });

    if (response.status === 404) return null;

    if (!response.ok) return refuse("Cloudflare did not say whose this is");

    return Schema.decodeUnknownSync(Envelope)(await response.text()).result;
  };

  const body = (await rule.body?.({ request, segments, query: url.searchParams, look })) ?? null;

  const headers = new Headers();

  // The type of a form has the mark between its parts: `fetch` writes it for a new form.
  if (rule.auth === "caller")
    headers.set("content-type", request.headers.get("content-type") ?? "");
  else if (body !== null && !(body instanceof FormData))
    headers.set("content-type", "application/json");

  const query = url.searchParams.toString();

  const response = await send(
    `${account}/${segments.map(encodeURIComponent).join("/")}${query === "" ? "" : `?${query}`}`,
    {
      method: request.method,
      auth: rule.auth ?? "token",
      headers: Object.fromEntries(headers),
      body,
    },
  );

  if (rule.keep !== undefined && response.ok) return filtered(response, rule.keep);

  // Only the answer. Cloudflare's headers say how its own text was packed, for one.
  const empty = response.status === 204 || response.status === 304;

  return new Response(empty ? null : response.body, {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
};
