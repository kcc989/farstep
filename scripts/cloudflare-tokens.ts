import type { PermissionGroupName } from "@alchemy.run/cloudflare/ApiToken";
import { PERMISSION_GROUPS } from "@alchemy.run/cloudflare/ApiToken";
import { createHash } from "node:crypto";

/**
 * The Cloudflare tokens that the installer makes for a Farstep, so that nobody has to paste one:
 * one that only reads usage (the cost on the Usage page), and one for deploys when the person wants
 * them. The browser sign-in may create account tokens (`account_api_tokens:create`), with no more
 * than its own permissions.
 */

export type TokenUse = "usage" | "deploys";

interface Grant {
  readonly account: ReadonlyArray<PermissionGroupName>;
  readonly zone: ReadonlyArray<PermissionGroupName>;
}

/** The deploy permissions are those of `CLOUDFLARE_TOKEN_URL` in the contract. */
const GRANTS: Readonly<Record<TokenUse, Grant>> = {
  usage: { account: ["Account Analytics Read"], zone: [] },
  deploys: {
    account: [
      "Workers Scripts Write",
      "Workers KV Storage Write",
      "Workers R2 Storage Write",
      "D1 Write",
      "Queues Write",
      "Vectorize Write",
      // Alchemy keeps the keys of its state there.
      "Secrets Store Write",
      "Account Settings Read",
      // To read the errors of what projects deployed: Cloudflare asks for this right to query logs.
      "Workers Observability Write",
    ],
    zone: ["Workers Routes Write", "Zone Read"],
  },
};

const groups = (names: ReadonlyArray<PermissionGroupName>) =>
  names.flatMap((name) => {
    const group = PERMISSION_GROUPS.find((item) => item.name === name);

    return group === undefined ? [] : [{ id: group.id }];
  });

/** Changes when the permissions of a token change. */
export const grantOf = (use: TokenUse) =>
  createHash("sha256").update(JSON.stringify(GRANTS[use])).digest("hex").slice(0, 8).toUpperCase();

/** The body of `POST /accounts/{id}/tokens`. */
export const tokenRequest = (use: TokenUse, prefix: string, accountId: string) => {
  const account = `com.cloudflare.api.account.${accountId}`;
  const { account: wide, zone } = GRANTS[use];

  return {
    name: `${prefix} ${use}`,
    policies: [
      { effect: "allow", permission_groups: groups(wide), resources: { [account]: "*" } },
      // An account's own token names zones inside the account.
      ...(zone.length === 0
        ? []
        : [
            {
              effect: "allow",
              permission_groups: groups(zone),
              resources: { [account]: { "com.cloudflare.api.account.zone.*": "*" } },
            },
          ]),
    ],
  };
};
