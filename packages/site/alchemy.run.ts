import * as Cloudflare from "@alchemy.run/cloudflare";
import { toHostname } from "@farstep/server/lib/DeployConfig";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * The public site of Farstep (farstep.dev): static files on a Worker of their own, in a
 * stack apart from the app and the docs, so someone who deploys Farstep does not deploy
 * it. CI deploys it on main when FARSTEP_SITE_DOMAIN is set.
 */
export default Alchemy.Stack(
  "FarstepSite",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const site = yield* Cloudflare.Website.StaticSite("Site", {
      command: "bun run build",
      outdir: "dist",
      // Unset: workers.dev only. `www` serves the same page, which names the bare domain as canonical.
      domain: Config.String("FARSTEP_SITE_DOMAIN").pipe(
        Config.withDefault(""),
        Config.map(toHostname),
        Config.map((name) => (name === undefined ? undefined : { name, aliases: [`www.${name}`] })),
      ),
      assets: { notFoundHandling: "404-page", htmlHandling: "auto-trailing-slash" },
    });

    return { site: site.url.as<string>() };
  }),
);
