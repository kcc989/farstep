import * as Schema from "effect/Schema";

/**
 * The Cloudflare connection of this Farstep. An admin signs in to Cloudflare once, when they set
 * Farstep up or later in Settings. Projects deploy with it, and the Usage page reads the cost.
 */

export const CloudflareAccount = Schema.Struct({ id: Schema.String, name: Schema.String });

export type CloudflareAccount = typeof CloudflareAccount.Type;

export const CloudflareStatus = Schema.Struct({
  /** Null: not connected. */
  connectedAt: Schema.NullOr(Schema.Number),
  /** The account projects deploy to. Null: none picked yet, or deploys were not allowed. */
  account: Schema.NullOr(CloudflareAccount),
  /** The accounts that projects can deploy to with this connection. */
  accounts: Schema.Array(CloudflareAccount),
  /** The person allowed deploys. */
  deploys: Schema.Boolean,
  /** The person allowed reading the usage numbers. */
  usage: Schema.Boolean,
});

export type CloudflareStatus = typeof CloudflareStatus.Type;

export const NO_CLOUDFLARE: CloudflareStatus = {
  connectedAt: null,
  account: null,
  accounts: [],
  deploys: false,
  usage: false,
};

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

export const CloudflareCostReport = Schema.Struct({
  /** The first UTC day counted, such as 2026-12-01. */
  from: Schema.String,
  /** Epoch milliseconds when the usage was read. */
  checkedAt: Schema.Number,
  lines: Schema.Array(CloudflareCostLine),
});

export type CloudflareCostReport = typeof CloudflareCostReport.Type;

export const CloudflareCost = Schema.Struct({
  /** Whether the Cloudflare connection may read the usage. */
  connected: Schema.Boolean,
  report: Schema.NullOr(CloudflareCostReport),
  /** Why there is no newer report, in plain words. */
  problem: Schema.NullOr(Schema.String),
});

export type CloudflareCost = typeof CloudflareCost.Type;
