import * as Cloudflare from "@alchemy.run/cloudflare";
import { RESOURCE_PREFIX, STACK_NAME } from "@farstep/server/lib/DeployConfig";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * The guard of the test deployments (worker.ts), as a stack of its own: `deploy.ts` deploys it
 * from main. Its name has the form of the production Workers, so a project that deploys to the
 * same account cannot change it (packages/server/src/lib/VaultGuard.ts).
 */
export const GUARD_NAME = `${RESOURCE_PREFIX}-testguard-prod-guard`;

export default Alchemy.Stack(
  `${STACK_NAME}TestGuard`,
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const guard = yield* Cloudflare.Worker("TestGuard", {
      name: GUARD_NAME,
      main: `${import.meta.dirname}/worker.ts`,
      env: {
        GUARD_KEY: Alchemy.makeRandom("GuardKey", { bytes: 32 }),
        // Not a name that someone else can take after a rename.
        REPOSITORY_ID: Config.String("GITHUB_REPOSITORY_ID"),
        FARSTEP_PREFIX: RESOURCE_PREFIX,
      },
    });

    return { guard: guard.url.as<string>() };
  }),
);
