import type { CloudflareCostReport } from "@farstep/contract/Cloudflare";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { CloudflareError } from "./CloudflareAccount.ts";
import { artifactsNamespace } from "./DeployConfig.ts";

/**
 * What this Farstep costs on Cloudflare, this month so far.
 *
 * Usage is measured: Cloudflare's GraphQL Analytics API, which a token with only
 * Account Analytics: Read may ask. The cost is an estimate: usage above the
 * plan's included amounts, times the list price. The included amounts belong to
 * the whole account, so the account's charge for a meter is worked out first, and
 * this Farstep gets the part of it that matches its part of the usage.
 *
 * Cloudflare's own cost API (`/billable/usage`) knows accounts, not resources,
 * so it cannot tell a Farstep from what runs beside it.
 */

const GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";

/** Rows one query may return. */
const LIMIT = 10_000;

/** Objects asked about per namespace, to find the container application they run. */
const SAMPLE = 100;

/* ---------- prices ---------- */

const MILLION = 1_000_000;

/**
 * List prices of the Workers Paid plan, read on 2026-12-22 from the pricing pages of
 * Workers, Containers, Durable Objects, R2, Artifacts and Workflows
 * (developers.cloudflare.com). `price` is US dollars for one unit.
 */
export const METERS = {
  "containers-memory": {
    product: "Containers",
    label: "Memory",
    unit: "GiB-hours",
    included: 25,
    price: 0.0000025 * 3600,
  },
  "containers-cpu": {
    product: "Containers",
    label: "CPU",
    unit: "vCPU-minutes",
    included: 375,
    price: 0.00002 * 60,
  },
  "containers-disk": {
    product: "Containers",
    label: "Disk",
    unit: "GB-hours",
    included: 200,
    price: 0.00000007 * 3600,
  },
  // The price in North America and Europe. Other regions cost up to twice this.
  "containers-egress": {
    product: "Containers",
    label: "Data sent",
    unit: "GB",
    included: 1000,
    price: 0.025,
  },
  "objects-duration": {
    product: "Durable Objects",
    label: "Active time",
    unit: "GB-seconds",
    included: 400_000,
    price: 12.5 / MILLION,
  },
  "objects-requests": {
    product: "Durable Objects",
    label: "Requests",
    unit: "requests",
    included: MILLION,
    price: 0.15 / MILLION,
  },
  "objects-reads": {
    product: "Durable Objects",
    label: "Rows read",
    unit: "rows",
    included: 25_000 * MILLION,
    price: 0.001 / MILLION,
  },
  "objects-writes": {
    product: "Durable Objects",
    label: "Rows written",
    unit: "rows",
    included: 50 * MILLION,
    price: 1 / MILLION,
  },
  "objects-storage": {
    product: "Durable Objects",
    label: "Storage",
    unit: "GB-months",
    included: 5,
    price: 0.2,
  },
  "workers-requests": {
    product: "Workers",
    label: "Requests",
    unit: "requests",
    included: 10 * MILLION,
    price: 0.3 / MILLION,
  },
  "workers-cpu": {
    product: "Workers",
    label: "CPU",
    unit: "CPU-ms",
    included: 30 * MILLION,
    price: 0.02 / MILLION,
  },
  "r2-storage": {
    product: "R2",
    label: "Storage",
    unit: "GB-months",
    included: 10,
    price: 0.015,
  },
  "r2-writes": {
    product: "R2",
    label: "Writes and lists",
    unit: "operations",
    included: MILLION,
    price: 4.5 / MILLION,
  },
  "r2-reads": {
    product: "R2",
    label: "Reads",
    unit: "operations",
    included: 10 * MILLION,
    price: 0.36 / MILLION,
  },
  "artifacts-operations": {
    product: "Artifacts",
    label: "Operations",
    unit: "operations",
    included: 10_000,
    price: 0.15 / 1000,
  },
  "artifacts-storage": {
    product: "Artifacts",
    label: "Storage",
    unit: "GB-months",
    included: 1,
    price: 0.5,
  },
  "workflows-steps": {
    product: "Workflows",
    label: "Steps",
    unit: "steps",
    included: 500_000,
    price: 0.8 / 100_000,
  },
} as const;

type MeterId = keyof typeof METERS;

// SAFETY: METERS is a constant of this file, so its own keys are exactly the meter ids.
const METER_IDS = Object.keys(METERS) as ReadonlyArray<MeterId>;

/** R2 Standard storage costs more from this day on. Accounts that start R2 in 2027 pay it at once. */
const R2_STORAGE_CHANGE = { day: "2027-03-15", price: 0.0185 };

const priceOf = (id: MeterId, day: string) =>
  id === "r2-storage" && day >= R2_STORAGE_CHANGE.day ? R2_STORAGE_CHANGE.price : METERS[id].price;

const R2_WRITES = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);

const R2_READS = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);

/** How much of a billed operation one Artifacts event is. */
const ARTIFACTS_WEIGHT = new Map([
  ["pull", 1],
  ["push", 1],
  ["create", 1],
  ["fork", 1],
  ["delete", 1],
  ["read", 1 / 100],
  ["token_create", 1 / 5],
  ["token_revoke", 1 / 5],
]);

/** Incoming WebSocket messages for one billed request. */
const MESSAGES_PER_REQUEST = 20;

/** Storage is billed as the average of each day's peak over this many days. */
const MONTH_DAYS = 30;

/** One day's peak in bytes, as GB-months. */
const stored = (bytes: number) => bytes / 1e9 / MONTH_DAYS;

/* ---------- which resources are ours ---------- */

/** Names a deployment: see DeployConfig.ts and alchemy's PhysicalName.ts. */
export interface Deployment {
  /** The lower-case name every resource starts with. */
  readonly prefix: string;
  readonly stage: string;
}

/** Random letters at the end of a name, and the hash before them when the name was cut. */
const SUFFIX = 16;
const HASH = 8;

/** Whether a resource is the one the stack calls `id`: `<prefix>-<id>-<stage>-<random>`. */
export const isResource = (at: Deployment, id: string, name: string) => {
  const start = `${at.prefix}-${id}-${at.stage}-`.toLowerCase().replaceAll(/[^a-z0-9-]/g, "-");

  if (name.startsWith(start)) return /^[a-z0-9]+$/.test(name.slice(start.length));

  // Too long for Cloudflare: the front is cut, and a hash of the whole name follows it.
  const cut = name.slice(0, -(SUFFIX + HASH));

  return cut.length > `${at.prefix}-${id}-`.length && start.startsWith(cut);
};

const WORKERS = ["api", "web", "programs", "ci"];
const BUCKETS = ["projectfiles", "snapshots", "macreleases", "pipelineworkspaces", "backupfiles"];

/* ---------- what Cloudflare answers ---------- */

const rows = <D extends Schema.Struct.Fields, S extends Schema.Struct.Fields>(
  dimensions: D,
  values: S,
) => Schema.Array(Schema.Struct({ dimensions: Schema.Struct(dimensions), ...values }));

const sum = <S extends Schema.Struct.Fields>(fields: S) => ({ sum: Schema.Struct(fields) });
const max = <S extends Schema.Struct.Fields>(fields: S) => ({ max: Schema.Struct(fields) });

const Text = Schema.String;
const Amount = Schema.Number;

export const Usage = Schema.Struct({
  workers: rows({ scriptName: Text }, sum({ requests: Amount, cpuTimeUs: Amount })),
  objects: rows({ scriptName: Text, namespaceId: Text, type: Text }, sum({ requests: Amount })),
  periodic: rows(
    { namespaceId: Text },
    sum({
      duration: Amount,
      rowsRead: Amount,
      rowsWritten: Amount,
      inboundWebsocketMsgCount: Amount,
    }),
  ),
  objectStorage: rows({ namespaceId: Text }, max({ storedBytes: Amount })),
  containers: rows(
    { applicationId: Text },
    sum({ cpuTimeSec: Amount, allocatedMemory: Amount, allocatedDisk: Amount, txBytes: Amount }),
  ),
  bucketOperations: rows({ bucketName: Text, actionType: Text }, sum({ requests: Amount })),
  bucketStorage: rows({ bucketName: Text }, max({ payloadSize: Amount, metadataSize: Amount })),
  repoOperations: rows({ repositoryNamespace: Text, eventType: Text }, { count: Amount }),
  repoStorage: rows({ repositoryNamespace: Text }, max({ repositorySizeBytes: Amount })),
  workflows: rows({ workflowName: Text }, sum({ stepCount: Amount })),
});

export type Usage = typeof Usage.Type;

/** The Durable Object namespaces of this Farstep's Workers. */
export const namespacesOf = (at: Deployment, usage: Pick<Usage, "objects">) => [
  ...new Set(
    usage.objects
      .filter(({ dimensions }) => WORKERS.some((id) => isResource(at, id, dimensions.scriptName)))
      .map(({ dimensions }) => dimensions.namespaceId),
  ),
];

/** The Worker of each Durable Object namespace. Cloudflare leaves it out on some rows. */
const workersOf = (usage: Pick<Usage, "objects">) =>
  new Map(
    usage.objects
      .filter(({ dimensions }) => dimensions.scriptName !== "")
      .map(({ dimensions }) => [dimensions.namespaceId, dimensions.scriptName] as const),
  );

/** The test deployments of this Farstep (scripts/test-stage.ts) count as one: there are many, for hours. */
const nameIn = (at: Deployment, name: string) =>
  name.startsWith(`${at.prefix}-`) && /-test-[0-9a-z]{5}-[0-9a-f]{4}(?:-|$)/.test(name)
    ? "Farstep's test deployments"
    : name;

/** What costs less than half a cent is not worth a line. */
const SHOWN_USD = 0.005;

/**
 * The month's bill so far: this Farstep's part meter by meter, and the rest of the account by name.
 * `applications` are this Farstep's container applications, and `runs` says which Worker another
 * one belongs to.
 */
export const billOf = (
  at: Deployment,
  usage: Usage,
  applications: ReadonlySet<string>,
  day: string,
  runs: ReadonlyMap<string, string> = new Map(),
) => {
  const used = new Map<MeterId, { ours: number; account: number }>();
  const rest = new Map<string, Map<MeterId, number>>();

  const add = (id: MeterId, ours: boolean, amount: number, owner: string) => {
    const before = used.get(id) ?? { ours: 0, account: 0 };

    used.set(id, {
      ours: before.ours + (ours ? amount : 0),
      account: before.account + amount,
    });

    if (ours) return;

    const name = nameIn(at, owner);
    const meters = rest.get(name) ?? new Map<MeterId, number>();

    rest.set(name, meters.set(id, (meters.get(id) ?? 0) + amount));
  };

  const workers = workersOf(usage);

  const workerOf = (namespace: string) =>
    workers.get(namespace) ?? `Durable Objects ${namespace.slice(0, 8)}`;

  const namespaces = new Set(namespacesOf(at, usage));

  const repos = new Set([
    artifactsNamespace(at.prefix, "code", at.stage),
    artifactsNamespace(at.prefix, "memory", at.stage),
  ]);

  for (const row of usage.workers) {
    const ours = WORKERS.some((id) => isResource(at, id, row.dimensions.scriptName));

    add("workers-requests", ours, row.sum.requests, row.dimensions.scriptName);
    add("workers-cpu", ours, row.sum.cpuTimeUs / 1000, row.dimensions.scriptName);
  }

  // By namespace: Cloudflare does not know the Worker of every request.
  for (const { dimensions, sum: amounts } of usage.objects)
    add(
      "objects-requests",
      namespaces.has(dimensions.namespaceId),
      dimensions.type === "hibernation"
        ? amounts.requests / MESSAGES_PER_REQUEST
        : amounts.requests,
      workerOf(dimensions.namespaceId),
    );

  for (const { dimensions, sum: amounts } of usage.periodic) {
    const ours = namespaces.has(dimensions.namespaceId);
    const owner = workerOf(dimensions.namespaceId);

    add("objects-requests", ours, amounts.inboundWebsocketMsgCount / MESSAGES_PER_REQUEST, owner);
    add("objects-duration", ours, amounts.duration, owner);
    add("objects-reads", ours, amounts.rowsRead, owner);
    add("objects-writes", ours, amounts.rowsWritten, owner);
  }

  for (const { dimensions, max: peak } of usage.objectStorage)
    add(
      "objects-storage",
      namespaces.has(dimensions.namespaceId),
      stored(peak.storedBytes),
      workerOf(dimensions.namespaceId),
    );

  for (const { dimensions, sum: amounts } of usage.containers) {
    const id = dimensions.applicationId;
    const ours = applications.has(id);
    const owner = runs.get(id) ?? `Container application ${id.slice(0, 8)}`;

    add("containers-memory", ours, amounts.allocatedMemory / 2 ** 30 / 3600, owner);
    add("containers-cpu", ours, amounts.cpuTimeSec / 60, owner);
    add("containers-disk", ours, amounts.allocatedDisk / 1e9 / 3600, owner);
    add("containers-egress", ours, amounts.txBytes / 1e9, owner);
  }

  const isBucket = (name: string) => BUCKETS.some((id) => isResource(at, id, name));

  for (const { dimensions, sum: amounts } of usage.bucketOperations) {
    if (R2_WRITES.has(dimensions.actionType))
      add("r2-writes", isBucket(dimensions.bucketName), amounts.requests, dimensions.bucketName);

    if (R2_READS.has(dimensions.actionType))
      add("r2-reads", isBucket(dimensions.bucketName), amounts.requests, dimensions.bucketName);
  }

  for (const { dimensions, max: peak } of usage.bucketStorage)
    add(
      "r2-storage",
      isBucket(dimensions.bucketName),
      stored(peak.payloadSize + peak.metadataSize),
      dimensions.bucketName,
    );

  for (const { dimensions, count } of usage.repoOperations)
    add(
      "artifacts-operations",
      repos.has(dimensions.repositoryNamespace),
      count * (ARTIFACTS_WEIGHT.get(dimensions.eventType) ?? 0),
      dimensions.repositoryNamespace,
    );

  for (const { dimensions, max: peak } of usage.repoStorage)
    add(
      "artifacts-storage",
      repos.has(dimensions.repositoryNamespace),
      stored(peak.repositorySizeBytes),
      dimensions.repositoryNamespace,
    );

  // A Workflow's name starts with its Worker's: `<worker>-pipelineworkflow-<hash>`.
  for (const { dimensions, sum: amounts } of usage.workflows)
    add(
      "workflows-steps",
      isResource(at, "ci", dimensions.workflowName.replace(/-pipelineworkflow-[a-z0-9]+$/, "")),
      amounts.stepCount,
      dimensions.workflowName,
    );

  /** The part of the account's charge for a meter that belongs to this much of its use. */
  const costOf = (id: MeterId, amount: number) => {
    const account = used.get(id)?.account ?? 0;
    const charge = Math.max(0, account - METERS[id].included) * priceOf(id, day);

    return account === 0 ? 0 : (charge * amount) / account;
  };

  const lines = METER_IDS.map((id) => {
    const { ours, account } = used.get(id) ?? { ours: 0, account: 0 };
    const { product, label, unit, included } = METERS[id];

    return {
      id,
      product,
      label,
      unit,
      used: ours,
      accountUsed: account,
      included,
      costUsd: costOf(id, ours),
    };
  });

  const others = [...rest]
    .flatMap(([name, meters]) => {
      const products = new Map<string, number>();

      for (const [id, amount] of meters) {
        const { product } = METERS[id];

        products.set(product, (products.get(product) ?? 0) + costOf(id, amount));
      }

      const [most] = [...products].toSorted(([, a], [, b]) => b - a);

      const costUsd = [...products.values()].reduce((total, usd) => total + usd, 0);

      return costUsd < SHOWN_USD ? [] : [{ name, product: most?.[0] ?? "", costUsd }];
    })
    .toSorted((a, b) => b.costUsd - a.costUsd);

  return { lines, others } satisfies Pick<CloudflareCostReport, "lines" | "others">;
};

/* ---------- asking Cloudflare ---------- */

const refused = new CloudflareError({
  message:
    "Cloudflare did not accept this token for the account Farstep runs in. Make it in that account, with the permission Account Analytics: Read.",
});

/** The saved token no longer opens, as after a change of the data key. */
export const unreadable = new CloudflareError({
  message: "The saved Cloudflare token cannot be read. Disconnect, then connect it again.",
});

const silent = new CloudflareError({ message: "Cloudflare did not give the usage. Try again." });

const Answer = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        viewer: Schema.NullOr(Schema.Struct({ accounts: Schema.Array(Schema.Unknown) })),
      }),
    ),
  ),
  errors: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          extensions: Schema.optional(
            Schema.NullOr(Schema.Struct({ code: Schema.optional(Schema.String) })),
          ),
        }),
      ),
    ),
  ),
});

export interface Access {
  readonly token: string;
  readonly accountId: string;
}

/** Ask for the fields of one account. */
const ask = <S extends Schema.Top & { readonly DecodingServices: never }>(
  { token, accountId }: Access,
  answer: S,
  fields: string,
) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(GRAPHQL, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          query: `query ($account: string!) { viewer { accounts(filter: { accountTag: $account }) { ${fields} } } }`,
          variables: { account: accountId },
        }),
        signal: AbortSignal.timeout(30_000),
      });

      return { status: response.status, text: await response.text() };
    },
    catch: () => silent,
  }).pipe(
    Effect.flatMap(({ status, text }) => {
      if (status === 400 || status === 401 || status === 403) return Effect.fail(refused);

      const reply = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))(text);

      if (Option.isNone(reply)) return Effect.fail(silent);

      const problems = reply.value.errors ?? [];

      if (problems.some(({ extensions }) => extensions?.code === "authz"))
        return Effect.fail(refused);

      if (problems.length > 0) return Effect.fail(silent);

      const [account] = reply.value.data?.viewer?.accounts ?? [];

      if (account === undefined) return Effect.fail(refused);

      const found = Schema.decodeUnknownOption(answer)(account);

      return Option.isNone(found) ? Effect.fail(silent) : Effect.succeed(found.value);
    }),
  );

const Objects = Schema.Record(
  Schema.String,
  Schema.Array(Schema.Struct({ dimensions: Schema.Struct({ objectId: Schema.String }) })),
);

const Applications = Schema.Struct({
  found: Schema.Array(
    Schema.Struct({ dimensions: Schema.Struct({ applicationId: Schema.String }) }),
  ),
});

/** Other namespaces, and objects of each, that are asked which container application they run. */
const OTHERS = 25;
const OTHERS_SAMPLE = 20;

/**
 * The Worker of each container application of the rest of the account, by its id. It is only for the
 * names, so with no answer there are none.
 */
const applicationsOfOthers = (
  access: Access,
  usage: Usage,
  ours: ReadonlySet<string>,
  days: string,
) =>
  Effect.gen(function* () {
    const workers = workersOf(usage);

    // An object is awake while its container runs, so the busiest namespaces have them.
    const busiest = usage.periodic
      .filter(({ dimensions }) => !ours.has(dimensions.namespaceId))
      .toSorted((a, b) => b.sum.duration - a.sum.duration)
      .slice(0, OTHERS)
      .flatMap(({ dimensions: { namespaceId: id } }) => {
        const worker = workers.get(id);

        return worker === undefined ? [] : [{ id, worker }];
      });

    if (busiest.length === 0) return new Map<string, string>();

    const objects = yield* ask(
      access,
      Objects,
      busiest
        .map(
          ({ id }, index) =>
            `n${index}: durableObjectsPeriodicGroups(limit: ${OTHERS_SAMPLE}, filter: { ${days}, namespaceId: "${id}" }, orderBy: [sum_duration_DESC]) { dimensions { objectId } }`,
        )
        .join("\n"),
    );

    const found = yield* ask(
      access,
      Schema.Record(Schema.String, Applications.fields.found),
      busiest
        .map((_, index) => {
          const ids = (objects[`n${index}`] ?? []).map(({ dimensions }) => dimensions.objectId);

          return `n${index}: containersUsageAdaptiveGroups(limit: ${OTHERS_SAMPLE}, filter: { ${days}, instanceId_in: ${JSON.stringify(ids)} }) { dimensions { applicationId } }`;
        })
        .join("\n"),
    );

    return new Map(
      busiest.flatMap(({ worker }, index) =>
        (found[`n${index}`] ?? []).map(
          ({ dimensions }) => [dimensions.applicationId, worker] as const,
        ),
      ),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("containers of the rest of the account not named", error).pipe(
        Effect.as(new Map<string, string>()),
      ),
    ),
  );

/** Read the month so far, up to `now`. */
export const read = (access: Access, at: Deployment, now: number) =>
  Effect.gen(function* () {
    const today = new Date(now).toISOString().slice(0, 10);
    const from = `${today.slice(0, 8)}01`;
    const days = `date_geq: "${from}", date_leq: "${today}"`;

    const node = (as: string, set: string, fields: string, filter = "", order = "") =>
      `${as}: ${set}(limit: ${LIMIT}, filter: { ${days}${filter} }${order === "" ? "" : `, orderBy: [${order}]`}) { ${fields} }`;

    // Peaks are per day. The largest come first, so a full page loses only crumbs.
    const usage = yield* ask(
      access,
      Usage,
      [
        node(
          "workers",
          "workersInvocationsAdaptive",
          "dimensions { scriptName } sum { requests cpuTimeUs }",
        ),
        node(
          "objects",
          "durableObjectsInvocationsAdaptiveGroups",
          "dimensions { scriptName namespaceId type } sum { requests }",
        ),
        node(
          "periodic",
          "durableObjectsPeriodicGroups",
          "dimensions { namespaceId } sum { duration rowsRead rowsWritten inboundWebsocketMsgCount }",
        ),
        node(
          "objectStorage",
          "durableObjectsSqlStorageGroups",
          "dimensions { date namespaceId } max { storedBytes }",
          "",
          "max_storedBytes_DESC",
        ),
        node(
          "containers",
          "containersUsageAdaptiveGroups",
          "dimensions { applicationId } sum { cpuTimeSec allocatedMemory allocatedDisk txBytes }",
        ),
        node(
          "bucketOperations",
          "r2OperationsAdaptiveGroups",
          "dimensions { bucketName actionType } sum { requests }",
          ', storageClass: "Standard", responseStatusCode_neq: 401',
        ),
        node(
          "bucketStorage",
          "r2StorageAdaptiveGroups",
          "dimensions { date bucketName } max { payloadSize metadataSize }",
          ', storageClass: "Standard"',
          "max_payloadSize_DESC",
        ),
        node(
          "repoOperations",
          "artifactsEventsAdaptiveGroups",
          "dimensions { repositoryNamespace eventType } count",
          ', eventKind: "action"',
        ),
        node(
          "repoStorage",
          "artifactsStorageAdaptiveGroups",
          "dimensions { date repositoryNamespace repositoryName } max { repositorySizeBytes }",
          "",
          "max_repositorySizeBytes_DESC",
        ),
        node(
          "workflows",
          "workflowsAdaptiveGroups",
          "dimensions { workflowName } sum { stepCount }",
        ),
      ].join("\n"),
    );

    // Usage names a container's application only by id. Its instances carry the ids of the
    // Durable Objects that own them, so the busiest objects of each namespace lead to it.
    const namespaces = namespacesOf(at, usage);

    const objects =
      namespaces.length === 0
        ? {}
        : yield* ask(
            access,
            Objects,
            namespaces
              .map(
                (id, index) =>
                  `n${index}: durableObjectsPeriodicGroups(limit: ${SAMPLE}, filter: { ${days}, namespaceId: "${id}" }, orderBy: [sum_duration_DESC]) { dimensions { objectId } }`,
              )
              .join("\n"),
          );

    const ids = Object.values(objects).flatMap((list) =>
      list.map(({ dimensions }) => dimensions.objectId),
    );

    const applications =
      ids.length === 0
        ? []
        : (yield* ask(
            access,
            Applications,
            node(
              "found",
              "containersUsageAdaptiveGroups",
              "dimensions { applicationId }",
              `, instanceId_in: ${JSON.stringify(ids)}`,
            ),
          )).found.map(({ dimensions }) => dimensions.applicationId);

    const runs = yield* applicationsOfOthers(access, usage, new Set(namespaces), days);

    const report: CloudflareCostReport = {
      from,
      checkedAt: now,
      ...billOf(at, usage, new Set(applications), today, runs),
    };

    return report;
  });
