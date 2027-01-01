import * as Schema from "effect/Schema";

/**
 * The Cloudflare account that projects of this Farstep deploy to. An admin
 * connects it once, when they set Farstep up or later in Settings.
 */

export const CloudflareAccount = Schema.Struct({ id: Schema.String, name: Schema.String });

export type CloudflareAccount = typeof CloudflareAccount.Type;

export const CloudflareStatus = Schema.Struct({
  /** Null: not connected. */
  account: Schema.NullOr(CloudflareAccount),
  /** Null with an account: the installer set it up, so there is nothing to disconnect here. */
  connectedAt: Schema.NullOr(Schema.Number),
});

export type CloudflareStatus = typeof CloudflareStatus.Type;

/** The answer to a token: connected, or the accounts it reaches when a person must pick one. */
export const CloudflareConnected = Schema.TaggedUnion({
  Connected: { status: CloudflareStatus },
  PickAccount: { accounts: Schema.Array(CloudflareAccount) },
});

export type CloudflareConnected = typeof CloudflareConnected.Type;

/** What a deploy may change (Workers, their storage and queues, their routes on a domain), and reading usage. */
const PERMISSIONS = [
  { key: "workers_scripts", type: "edit" },
  { key: "workers_kv_storage", type: "edit" },
  { key: "workers_r2", type: "edit" },
  { key: "d1", type: "edit" },
  { key: "queues", type: "edit" },
  { key: "account_settings", type: "read" },
  { key: "workers_routes", type: "edit" },
  { key: "zone", type: "read" },
  { key: "account_analytics", type: "read" },
  // Workers Observability: Edit. Cloudflare asks for it to read logs. The form takes the id.
  { key: "82c075da3f4647a2a03becd0fe240f8a", type: "edit" },
  // Vectorize: Edit.
  { key: "64156ba5be47441096c83c7fc17c488b", type: "edit" },
  // Secrets Store: Edit. Alchemy keeps the keys of its state there.
  { key: "adc8fa2bc6124928a8b3314dc63a1235", type: "edit" },
];

/** Cloudflare's form for a new account token, with the name and the permissions filled in. */
export const CLOUDFLARE_TOKEN_URL = `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(
  JSON.stringify(PERMISSIONS),
)}&name=${encodeURIComponent("Farstep")}`;

/** Production Worker binding. The value never comes back to the client. */
export const DeploymentSecret = Schema.Struct({
  repository: Schema.String,
  worker: Schema.String,
  name: Schema.String,
});

export type DeploymentSecret = typeof DeploymentSecret.Type;

/* ---------- test keys for previews ---------- */

/** `openrouter`: a management key, which makes one key with a spending limit for each preview. */
export const PreviewKeyKind = Schema.Literals(["value", "openrouter"]);

export type PreviewKeyKind = typeof PreviewKeyKind.Type;

/** A key that previews of a project's changes get in place of production's. Its value never leaves the server. */
export const PreviewKey = Schema.Struct({
  /** The secret's name in the Worker. */
  name: Schema.String,
  kind: PreviewKeyKind,
  /** What the key of one preview may spend, in US dollars. Null for a value: Farstep cannot limit it. */
  limitUsd: Schema.NullOr(Schema.Number),
  updatedAt: Schema.Number,
});

export type PreviewKey = typeof PreviewKey.Type;

/* ---------- what this Farstep costs on Cloudflare ---------- */

/** The Workers Paid plan, in US dollars a month. One payment covers the whole account. */
export const WORKERS_PLAN_USD = 5;

/** One thing Cloudflare bills, this month so far. */
export const CloudflareCostLine = Schema.Struct({
  id: Schema.String,
  /** Such as "Containers". */
  product: Schema.String,
  /** Such as "Memory". */
  label: Schema.String,
  /** What the amounts count, such as "GiB-hours". */
  unit: Schema.String,
  /** What this Farstep used. */
  used: Schema.Number,
  /** What the whole account used, this Farstep included. */
  accountUsed: Schema.Number,
  /** What the plan includes each month, for the whole account. */
  included: Schema.Number,
  /** This Farstep's part of what the account pays above the included amount. */
  costUsd: Schema.Number,
});

export type CloudflareCostLine = typeof CloudflareCostLine.Type;

/** Something else in the same account that costs money. */
export const CloudflareCostOther = Schema.Struct({
  /** The Worker, bucket or other resource, as the account names it. */
  name: Schema.String,
  /** What most of its cost is for, such as "Durable Objects". */
  product: Schema.String,
  costUsd: Schema.Number,
});

export type CloudflareCostOther = typeof CloudflareCostOther.Type;

export const CloudflareCostReport = Schema.Struct({
  /** The first UTC day counted, such as 2026-12-01. */
  from: Schema.String,
  /** Epoch milliseconds when the usage was read. */
  checkedAt: Schema.Number,
  lines: Schema.Array(CloudflareCostLine),
  /** The rest of the account, the most expensive first. Missing on a report from before it was read. */
  others: Schema.optionalKey(Schema.Array(CloudflareCostOther)),
});

export type CloudflareCostReport = typeof CloudflareCostReport.Type;

export const CloudflareCost = Schema.Struct({
  /** Whether Farstep has a token to read the usage with. */
  connected: Schema.Boolean,
  /** The installer made the token, so there is nothing to disconnect here. */
  installed: Schema.Boolean,
  report: Schema.NullOr(CloudflareCostReport),
  /** Why there is no newer report, in plain words. */
  problem: Schema.NullOr(Schema.String),
});

export type CloudflareCost = typeof CloudflareCost.Type;

/** Cloudflare's form for a token that can only read the account's usage numbers. */
export const CLOUDFLARE_USAGE_TOKEN_URL = `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([{ key: "account_analytics", type: "read" }]),
)}&name=${encodeURIComponent("Farstep usage")}`;
