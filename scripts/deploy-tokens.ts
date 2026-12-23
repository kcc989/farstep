import { RESOURCE_PREFIX } from "../packages/server/src/lib/DeployConfig.ts";
import { type Answer, placeTokens } from "./vault-tokens.ts";

/**
 * After a deploy from GitHub Actions: Farstep's own Cloudflare tokens (vault-tokens.ts), as
 * `npx farstep` makes them. A token that is missing, or older than the permissions that this
 * version uses, is made new. FARSTEP_COST and FARSTEP_DEPLOYS are "on" or "off"; empty leaves the
 * token as it is. A refusal from Cloudflare is a warning: the deploy itself is good.
 *
 *   bun scripts/deploy-tokens.ts --stage prod
 */

const stage = process.argv[process.argv.indexOf("--stage") + 1] ?? "";
const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
const bearer = process.env["CLOUDFLARE_API_TOKEN"] ?? "";

const answerOf = (name: string) => {
  const answer = process.env[name];

  if (answer === "on") return true;

  return answer === "off" ? false : null;
};

const wanted = { usage: answerOf("FARSTEP_COST"), deploys: answerOf("FARSTEP_DEPLOYS") };

const warn = (text: string) => console.log(`::warning::${text}`);

const call = async <T>(path: string, init: RequestInit = {}): Promise<Answer<T>> => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
  });

  return JSON.parse(await response.text());
};

const run = async () => {
  if (wanted.usage === null && wanted.deploys === null) {
    console.log("FARSTEP_COST and FARSTEP_DEPLOYS are not set, so no token is made.");

    return;
  }

  const scripts = await call<ReadonlyArray<{ readonly id: string }>>(
    `/accounts/${accountId}/workers/scripts`,
  );

  const start = `${RESOURCE_PREFIX}-vault-${stage.toLowerCase()}-`;

  const worker = scripts.success
    ? scripts.result.find(({ id }) => id.startsWith(start))
    : undefined;

  if (worker === undefined) {
    warn("Found no Vault Worker, so the tokens stay as they are.");

    return;
  }

  await placeTokens({
    call,
    accountId,
    worker: worker.id,
    prefix: stage === "prod" ? RESOURCE_PREFIX : `${RESOURCE_PREFIX} ${stage}`,
    wanted,
    renew: process.env["FARSTEP_NEW_TOKENS"] === "true",
    old: { usage: "", deploys: "" },
    say: (text) => (text.startsWith("Made ") ? console.log(text) : warn(text)),
  });
};

await run().catch((cause: unknown) => warn(`The tokens stay as they are: ${String(cause)}`));
