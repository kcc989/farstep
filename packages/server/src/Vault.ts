import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { API_DOMAIN, RESOURCE_PREFIX, WEB_DOMAIN } from "./lib/DeployConfig.ts";

const optional = (name: string) => Config.String(name).pipe(Config.withDefault(""));

/**
 * The Worker that holds the Cloudflare tokens: a Worker of its own, so the code that runs the
 * rest of Farstep cannot read them. No route leads to it; the Api calls it through a binding.
 *
 * `bun run setup` adds the secrets FARSTEP_USAGE_TOKEN and FARSTEP_DEPLOY_TOKEN after the
 * deploy, straight to Cloudflare. They are not named here on purpose: a deploy leaves a secret
 * alone that it did not make, and Alchemy would keep a copy of one that it did.
 */
export const VaultWorker = Cloudflare.Worker("Vault", {
  main: `${import.meta.dirname}/vault/worker.ts`,
  workersDev: false,
  // An update asks its temporary Worker, which is in the same account (lib/Updates.ts). Without
  // this, Cloudflare answers "error code: 1042".
  compatibility: { flags: ["global_fetch_strictly_public"] },
  env: {
    VAULT: Cloudflare.DurableObject("TokenVault"),
    UPDATER: Cloudflare.DurableObject("Updater"),
    VAULT_KEY: Alchemy.makeRandom("VaultKey", { bytes: 32 }),
    FARSTEP_NAME: RESOURCE_PREFIX,
    // How this copy was set up, for an update from the app. Only `bun run setup` gives it.
    FARSTEP_SETUP: optional("FARSTEP_SETUP"),
    FARSTEP_ACCOUNT_NAME: optional("FARSTEP_ACCOUNT_NAME"),
    FARSTEP_DOMAIN: WEB_DOMAIN.pipe(Effect.map((host) => host ?? "")),
    FARSTEP_API_DOMAIN: API_DOMAIN.pipe(Effect.map((host) => host ?? "")),
  },
});
