/**
 * Deploys the guard of the test deployments, then gives it the token. CI runs it on main:
 *
 *   bun scripts/test-guard/deploy.ts
 *
 * Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, FARSTEP_NAME and GITHUB_REPOSITORY_ID.
 */
import { RESOURCE_PREFIX } from "../../packages/server/src/lib/DeployConfig.ts";

const token = process.env["CLOUDFLARE_API_TOKEN"] ?? "";
const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";

const deploy = Bun.spawnSync(
  ["bun", "alchemy", "deploy", `${import.meta.dirname}/stack.ts`, "--stage", "prod", "--yes"],
  { stdio: ["ignore", "inherit", "inherit"], env: process.env },
);

if (!deploy.success) throw new Error("The test guard was not deployed.");

// Straight to Cloudflare, so that Alchemy keeps no copy. A later deploy leaves it alone.
const placed = await fetch(
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${RESOURCE_PREFIX}-testguard-prod-guard/secrets`,
  {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "CLOUDFLARE_API_TOKEN", text: token, type: "secret_text" }),
  },
);

if (!placed.ok) throw new Error(`The test guard did not get its token: HTTP ${placed.status}.`);

console.log("The test guard is ready.");
