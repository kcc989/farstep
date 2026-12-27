import * as Cloudflare from "@alchemy.run/cloudflare";
import Api from "@farstep/server/Api";
import { MCP_SANDBOX_PATH } from "@farstep/contract/McpSandbox";
import { OUTSIDE_PATHS } from "@farstep/contract/OutsideAgent";
import { RESOURCE_PREFIX, STACK_NAME, WEB_DOMAIN } from "@farstep/server/lib/DeployConfig";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/**
 * Api paths that must stay reachable without an Access sign-in: the MCP OAuth
 * callback (the provider's redirect) and client metadata document (the provider reads it), MCP event deliveries (servers post them),
 * the GitHub App's manifest redirects and webhooks, Linear's OAuth redirect and webhooks, error reports from production (services post them), feedback from the people who use a product, the OAuth and MCP server for outside agents, and the MCP Apps sandbox page (an iframe on the Api's own origin). Each
 * checks its own secret, or serves only static HTML.
 */
const PUBLIC_API_PATHS = [
  "/mcp/callback",
  "/mcp/client.json",
  "/mcp/events/*",
  MCP_SANDBOX_PATH,
  "/github/*",
  "/linear/*",
  "/hooks/*",
  "/feedback/*",
  // Outside agents: the OAuth server, and the MCP server that wants one of its tokens.
  OUTSIDE_PATHS.mcp,
  OUTSIDE_PATHS.register,
  OUTSIDE_PATHS.authorize,
  OUTSIDE_PATHS.token,
  OUTSIDE_PATHS.revoke,
  "/.well-known/*",
];

export default Alchemy.Stack(
  STACK_NAME,
  {
    providers: Cloudflare.providers(),
    // The shared store has the secrets of every stack in the account, so a test deployment
    // keeps its state in a folder (scripts/test-deploy.ts).
    state: process.env["FARSTEP_STATE"] === "local" ? Alchemy.localState() : Cloudflare.state(),
  },
  Effect.gen(function* () {
    const api = yield* Api;

    const web = yield* Cloudflare.Website.EffectUI("Web", {
      rootDir: "packages/web",
      // Optional custom domain (FARSTEP_DOMAIN). Unset: workers.dev only.
      domain: WEB_DOMAIN,
      main: "src/worker.ts",
      // The browser reaches the Api through the web Worker (/api), so one Access sign-in covers both.
      env: { API_URL: api.url.as<string>(), API: api },
      assets: {
        runWorkerFirst: [
          "/config.json",
          "/connect",
          "/api",
          "/api/*",
          "/mac-download",
          "/assets/*",
        ],
      },
    });

    // Cloudflare Access, on when FARSTEP_ACCESS=on (a repo variable in CI). It
    // needs Zero Trust on the account and a deploy token with Access edit rights.
    const access = yield* Config.String("FARSTEP_ACCESS").pipe(Config.withDefault(""));

    if (access === "on") {
      const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");

      // One address, or several separated by commas: everyone a deployment with
      // several people lets in must also pass Access while it is on.
      const emails = (yield* Config.String("FARSTEP_ACCESS_EMAIL").pipe(Config.withDefault("")))
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");

      // Both Workers, every URL they answer on (workers.dev and preview URLs).
      yield* Cloudflare.Access.Application("Access", {
        type: "self_hosted",
        name: RESOURCE_PREFIX,
        sessionDuration: "720h",
        // CORS preflights from the desktop and mobile apps carry no credentials.
        optionsPreflightBypass: true,
        destinations: [api.workerId, web.workerId].flatMap((workerId) => [
          { type: "worker" as const, workerId },
          { type: "preview_worker" as const, workerId },
        ]),
        policies: [
          {
            name: "Owner",
            decision: "allow",
            include: [
              { cloudflareAccountMember: accountId },
              ...emails.map((email) => ({ email })),
            ],
          },
          // Desktop, mobile, the Mac app and the CLI send a service token from this account.
          { name: "Apps", decision: "non_identity", include: ["anyValidServiceToken"] },
        ],
      });

      // Hostname rules win over Worker rules, so these paths stay open.
      yield* Cloudflare.Access.Application("AccessPublic", {
        type: "self_hosted",
        name: `${RESOURCE_PREFIX} public callbacks`,
        destinations: PUBLIC_API_PATHS.map((path) => ({
          type: "public" as const,
          uri: Output.map(api.url.as<string>(), (url) => `${new URL(url).host}${path}`),
        })),
        policies: [{ name: "Public", decision: "bypass", include: ["everyone"] }],
      });
    }

    return { api: api.url.as<string>(), web: web.url.as<string>() };
  }),
);
