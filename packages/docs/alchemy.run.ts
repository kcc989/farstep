import * as Cloudflare from "@alchemy.run/cloudflare";
import { toHostname } from "@farstep/server/lib/DeployConfig";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * The docs site: static files on a Worker of their own. It is a stack apart from the
 * app's (`alchemy.run.ts` at the root), so someone who deploys Farstep does not deploy
 * a copy of its docs. CI deploys it on main when FARSTEP_DOCS_DOMAIN is set.
 */
export default Alchemy.Stack(
  "FarstepDocs",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const site = yield* Cloudflare.Website.StaticSite("Docs", {
      command: "bun run build",
      outdir: "dist",
      // Unset: workers.dev only.
      domain: Config.String("FARSTEP_DOCS_DOMAIN").pipe(
        Config.withDefault(""),
        Config.map(toHostname),
      ),
      assets: { notFoundHandling: "404-page", htmlHandling: "auto-trailing-slash" },
    });

    return { docs: site.url.as<string>() };
  }),
);
