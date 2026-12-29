import {
  CloudflareAccount,
  CloudflareConnected,
  type CloudflareCost,
  CloudflareCostReport,
  type CloudflareStatus,
} from "@farstep/contract/Cloudflare";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { accountsOf, checkWorkers, CloudflareError } from "./CloudflareAccount.ts";
import * as AppErrors from "./AppErrors.ts";
import * as AppUsage from "./AppUsage.ts";
import * as LiveSites from "./LiveSites.ts";
import * as Costs from "./CloudflareCost.ts";
import * as Crypto from "./Crypto.ts";
import { namesOf } from "./VaultGuard.ts";
import { Uploaded } from "./PreviewGate.ts";

/**
 * The Cloudflare tokens, and all that uses them. It runs in the Vault Worker (vault/worker.ts),
 * apart from the rest of Farstep: the Api asks for an answer, and never gets a token back.
 *
 * There are two: one that projects deploy with, and one that reads what this Farstep costs. An
 * admin connects them in the app, or the installer puts them on the Vault Worker as secrets.
 */

/* ---------- what the Api sends ---------- */

/** The header that says where a deploy step's request goes. */
export const FORWARD_URL = "x-farstep-forward-url";

/** The header that makes the request a preview's: what it may touch, and the test keys it gets. */
export const FORWARD_PREVIEW = "x-farstep-forward-preview";

export const PreviewGrant = Schema.Struct({
  prefix: Schema.String,
  keys: Schema.Record(Schema.String, Schema.String),
});

export type PreviewGrant = typeof PreviewGrant.Type;

/** On the answer to a preview's request: what an upload made. */
export const UPLOADED = "x-farstep-uploaded";

/** A header holds only plain characters, so the text goes there encoded. */
export const uploadedText = (uploaded: Uploaded) =>
  encodeURIComponent(Schema.encodeSync(Schema.fromJsonString(Uploaded))(uploaded));

export const uploadedOf = (header: string | null): Uploaded | null =>
  header === null
    ? null
    : Option.getOrNull(
        Schema.decodeUnknownOption(Schema.fromJsonString(Uploaded))(decodeURIComponent(header)),
      );

/** On the answer to a preview's request: why it may not do that. */
export const REFUSED = "x-farstep-refused";

export const RemovePreview = Schema.Struct({ prefix: Schema.String });

export const Connect = Schema.Struct({
  token: Schema.String,
  accountId: Schema.NullOr(Schema.String),
});

export const ReadCost = Schema.Struct({ refresh: Schema.Boolean });

/** The account projects deploy to. */
export const DeployRecord = Schema.Struct({
  account: CloudflareAccount,
  token: Schema.String,
  connectedAt: Schema.Number,
});

export type DeployRecord = typeof DeployRecord.Type;

/** What reads the usage, and the last report. An empty token: the installer's read it. */
export const CostRecord = Schema.Struct({
  token: Schema.String,
  report: CloudflareCostReport,
  /** The token is the one for deploys, so it goes when that one goes. */
  shared: Schema.optionalKey(Schema.Boolean),
});

export type CostRecord = typeof CostRecord.Type;

/** Tokens that the Api kept before there was a Vault, no longer sealed. */
export const Adopt = Schema.Struct({
  deploys: Schema.NullOr(DeployRecord),
  cost: Schema.NullOr(CostRecord),
});

export type Adopt = typeof Adopt.Type;

/* ---------- the vault ---------- */

/** Storage of the Vault's own Durable Object. */
export interface Store {
  readonly get: (key: string) => Promise<string | undefined>;
  readonly put: (key: string, value: string) => Promise<void>;
  readonly remove: (key: string) => Promise<void>;
}

export interface Settings {
  /** Seals the tokens in storage. No other Worker has it. */
  readonly key: string;
  readonly prefix: string;
  readonly stage: string;
  /** The account that Farstep runs in. */
  readonly account: CloudflareAccount;
  /** The installer's tokens, or empty. */
  readonly usageToken: string;
  readonly deployToken: string;
}

/** A report older than this is read again. */
const STALE_MS = 60 * 60_000;

/** A person may ask for a new report this often. */
const REFRESH_MS = 60_000;

const DEPLOYS = "deploys";
const COST = "cost";

const checked = (token: string) => {
  const text = token.trim();

  return /^[\w-]{20,200}$/.test(text)
    ? Effect.succeed(text)
    : Effect.fail(new CloudflareError({ message: "That is not a Cloudflare API token." }));
};

export const make = (store: Store, settings: Settings) => {
  const key = Redacted.make(settings.key);

  const seal = (plain: string) => (plain === "" ? Effect.succeed("") : Crypto.encrypt(key, plain));

  /** The token, or null when the key no longer opens it. */
  const unseal = (sealed: string) =>
    Crypto.decrypt(key, sealed).pipe(
      Effect.map(Redacted.value),
      Effect.catchCause(() => Effect.succeed(null)),
    );

  const load = <S extends Schema.Codec<unknown, unknown>>(schema: S, name: string) =>
    Effect.promise(() => store.get(name)).pipe(
      Effect.map((raw) =>
        raw === undefined
          ? null
          : Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw)),
      ),
    );

  const save = <S extends Schema.Codec<unknown, unknown>>(
    schema: S,
    name: string,
    value: S["Type"],
  ) =>
    Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
      Effect.orDie,
      Effect.flatMap((raw) => Effect.promise(() => store.put(name, raw))),
    );

  const forget = (name: string) => Effect.promise(() => store.remove(name));

  const status = Effect.map(load(DeployRecord, DEPLOYS), (record): CloudflareStatus => {
    if (record !== null) return { account: record.account, connectedAt: record.connectedAt };

    return { account: settings.deployToken === "" ? null : settings.account, connectedAt: null };
  });

  /** The token for a deploy step's request, or null. It never leaves the Vault Worker. */
  const deployToken = Effect.gen(function* () {
    const record = yield* load(DeployRecord, DEPLOYS);

    if (record !== null) return yield* unseal(record.token);

    return settings.deployToken === "" ? null : settings.deployToken;
  });

  /** Ask Cloudflare about Workers, for the project that deployed them. */
  const about = <A>(
    workers: ReadonlyArray<string>,
    ask: (token: string, accountId: string) => Effect.Effect<ReadonlyArray<A>, CloudflareError>,
  ) =>
    Effect.gen(function* () {
      const { account } = yield* status;

      // A pasted token can be from before logs were read. A deploy keeps the installer's up to date.
      const token =
        settings.deployToken !== "" && account?.id === settings.account.id
          ? settings.deployToken
          : yield* deployToken;

      if (token === null || account === null)
        return yield* new CloudflareError({ message: "No Cloudflare account is connected." });

      // Farstep's own logs have what its people wrote.
      if (workers.some(namesOf(settings)))
        return yield* new CloudflareError({ message: "That is a Worker of Farstep itself." });

      return workers.length === 0 ? [] : yield* ask(token, account.id);
    });

  const errors = (query: AppErrors.ErrorQuery) =>
    about(query.workers, (token, accountId) => AppErrors.read(token, accountId, query, Date.now()));

  const appUsage = (query: AppErrors.ErrorQuery) =>
    about(query.workers, (token, accountId) => AppUsage.read(token, accountId, query, Date.now()));

  const live = (query: LiveSites.LiveQuery) =>
    about(query.workers, (token, accountId) => LiveSites.read(token, accountId, query));

  const read = (token: string) =>
    Costs.read(
      { token, accountId: settings.account.id },
      { prefix: settings.prefix, stage: settings.stage },
      Date.now(),
    );

  /** The last report, read again when it is old. Cloudflare's own numbers lag by some minutes. */
  const cost = (refresh: boolean) =>
    Effect.gen(function* () {
      const record = yield* load(CostRecord, COST);
      const pasted = record !== null && record.token !== "" ? record.token : null;
      const installed = pasted === null && settings.usageToken !== "";

      if (pasted === null && !installed)
        return {
          connected: false,
          installed,
          report: null,
          problem: null,
        } satisfies CloudflareCost;

      const report = record?.report ?? null;
      const last: CloudflareCost = { connected: true, installed, report, problem: null };

      if (report !== null && Date.now() - report.checkedAt < (refresh ? REFRESH_MS : STALE_MS))
        return last;

      return yield* (pasted === null ? Effect.succeed(settings.usageToken) : unseal(pasted)).pipe(
        Effect.flatMap((plain) => (plain === null ? Effect.fail(Costs.unreadable) : read(plain))),
        Effect.tap((fresh) =>
          save(CostRecord, COST, { ...record, token: pasted ?? "", report: fresh }),
        ),
        Effect.map((fresh): CloudflareCost => ({ ...last, report: fresh })),
        Effect.catchTag("CloudflareError", (error) =>
          Effect.succeed<CloudflareCost>({ ...last, problem: error.message }),
        ),
      );
    });

  const connect = (input: typeof Connect.Type) =>
    Effect.gen(function* () {
      const token = yield* checked(input.token);
      const accounts = yield* accountsOf(token);

      const account =
        input.accountId === null
          ? accounts.length === 1
            ? accounts[0]
            : undefined
          : accounts.find((item) => item.id === input.accountId);

      if (account === undefined) return CloudflareConnected.cases.PickAccount.make({ accounts });

      yield* checkWorkers(token, account);

      yield* save(DeployRecord, DEPLOYS, {
        account,
        token: yield* seal(token),
        connectedAt: Date.now(),
      });

      // The same token often reads usage too. One for another account, or without that
      // permission, does not, and the cost stays as it was.
      yield* read(token).pipe(
        Effect.flatMap((report) =>
          Effect.flatMap(seal(token), (sealed) =>
            save(CostRecord, COST, { token: sealed, report, shared: true }),
          ),
        ),
        Effect.catchTag("CloudflareError", () => Effect.void),
      );

      return CloudflareConnected.cases.Connected.make({ status: yield* status });
    });

  const disconnect = Effect.gen(function* () {
    const record = yield* load(CostRecord, COST);

    if (record?.shared === true) yield* forget(COST);

    yield* forget(DEPLOYS);

    return yield* status;
  });

  const connectCost = (input: typeof Connect.Type) =>
    Effect.gen(function* () {
      const token = yield* checked(input.token);
      const report = yield* read(token);

      yield* save(CostRecord, COST, { token: yield* seal(token), report });

      return { connected: true, installed: false, report, problem: null } satisfies CloudflareCost;
    });

  const disconnectCost = Effect.andThen(forget(COST), cost(false));

  /** Takes what the Api kept. What is newer in here stays. */
  const adopt = ({ deploys, cost: usage }: Adopt) =>
    Effect.gen(function* () {
      const record = yield* load(DeployRecord, DEPLOYS);

      if (deploys !== null && (record === null || record.connectedAt < deploys.connectedAt))
        yield* save(DeployRecord, DEPLOYS, { ...deploys, token: yield* seal(deploys.token) });

      const last = yield* load(CostRecord, COST);

      if (usage !== null && (last === null || last.token === ""))
        yield* save(CostRecord, COST, { ...usage, token: yield* seal(usage.token) });
    });

  return {
    status,
    deployToken,
    errors,
    usage: appUsage,
    live,
    cost,
    connect,
    disconnect,
    connectCost,
    disconnectCost,
    adopt,
  };
};
