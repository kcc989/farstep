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
  connectedAt: Schema.NullOr(Schema.Number),
});

export type CloudflareStatus = typeof CloudflareStatus.Type;

/** The answer to a token: connected, or the accounts it reaches when a person must pick one. */
export const CloudflareConnected = Schema.TaggedUnion({
  Connected: { status: CloudflareStatus },
  PickAccount: { accounts: Schema.Array(CloudflareAccount) },
});

export type CloudflareConnected = typeof CloudflareConnected.Type;

/** What a deploy may change: Workers, their storage and queues, and their routes on a domain. */
const PERMISSIONS = [
  { key: "workers_scripts", type: "edit" },
  { key: "workers_kv_storage", type: "edit" },
  { key: "workers_r2", type: "edit" },
  { key: "d1", type: "edit" },
  { key: "queues", type: "edit" },
  { key: "account_settings", type: "read" },
  { key: "workers_routes", type: "edit" },
  { key: "zone", type: "read" },
];

/** Cloudflare's form for a new account token, with the name and the permissions filled in. */
export const CLOUDFLARE_TOKEN_URL = `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${encodeURIComponent(
  JSON.stringify(PERMISSIONS),
)}&name=${encodeURIComponent("Farstep deploys")}`;

/**
 * When a project deploys: never, only when a person presses Deploy, or also after
 * each merge to the default branch.
 */
export const DeployMode = Schema.Literals(["off", "manual", "merge"]);

export type DeployMode = typeof DeployMode.Type;
