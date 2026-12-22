/**
 * Deploy your own copy to your own Cloudflare account, in one command:
 *
 *   npx farstep          gets the code and Bun, then runs this file (packages/install)
 *   bun run setup        the same, in a checkout you made yourself
 *
 * It signs you in to Cloudflare in the browser (or takes an API token), picks
 * the account, checks what the
 * account needs (workers.dev subdomain, R2), makes a claim code, saves all of it
 * in .env (git ignores it), builds the container images in that account
 * (scripts/cloud-build.ts, so no Docker is needed here), deploys with Alchemy and prints the link that claims the new deployment. Run it again to
 * redeploy: it reuses .env and asks nothing it already knows.
 *
 * Flags: --stage <name> (default prod), --yes (no questions; read .env and the
 * process environment only), --check (run the checks and save .env, no deploy). See docs/self-host.md.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  RESOURCE_PREFIX,
  STACK_NAME,
  toHostname,
} from "../packages/server/src/lib/DeployConfig.ts";
import { buildImages, type Images } from "./cloud-build.ts";
import { type TokenUse, tokenRequest } from "./cloudflare-tokens.ts";

const CF = "https://api.cloudflare.com/client/v4";

const TOKEN_PERMISSIONS = [
  "Account / Workers Scripts / Edit",
  "Account / Containers / Edit",
  "Account / Workers R2 Storage / Edit",
  "Account / Artifacts / Edit",
  "Account / AI Gateway / Edit",
  "Account / Account Settings / Read",
  "Account / Account API Tokens / Edit   (only so that Farstep can show its cost without another token)",
  "Account / Access: Apps and Policies / Edit   (only for Cloudflare Access)",
  "Zone / Zone / Read, Zone / DNS / Edit, Zone / Workers Routes / Edit   (only for your own domain)",
];

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);

const option = (name: string) => {
  const index = args.indexOf(`--${name}`);

  return index === -1 ? undefined : args[index + 1];
};

/** What the person ran, for "run it again" messages: `npx farstep` sets its own. */
const COMMAND = process.env["FARSTEP_SETUP_COMMAND"] || "bun run setup";

const yes = flag("yes") || !process.stdin.isTTY;
const stage = option("stage") ?? "prod";

const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const say = (text = "") => console.log(text);
const step = (text: string) => say(`\n${bold("›")} ${text}`);

const fail = (text: string): never => {
  console.error(`\n${bold("✗")} ${text}`);
  process.exit(1);
};

// .env: what earlier runs saved. Values in the process environment win.
const ENV_FILE = ".env";

const readEnvFile = () => {
  const values = new Map<string, string>();

  if (!existsSync(ENV_FILE)) return values;

  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);

    if (match !== null) values.set(match[1] ?? "", (match[2] ?? "").replace(/^"(.*)"$/, "$1"));
  }

  return values;
};

const saved = readEnvFile();
const known = (name: string) => process.env[name] || saved.get(name) || "";

const writeEnvFile = (values: Record<string, string>) => {
  const merged = new Map(saved);

  for (const [key, value] of Object.entries(values)) merged.set(key, value);

  const body = [...merged].map(([key, value]) => `${key}=${value}`).join("\n");

  writeFileSync(ENV_FILE, `${body}\n`, { mode: 0o600 });
};

const ask = (question: string, fallback = "") => {
  if (yes) return fallback;

  const answer = prompt(fallback === "" ? question : `${question} ${dim(`[${fallback}]`)}`);

  return (answer ?? "").trim() || fallback;
};

const confirm = (question: string, fallback: boolean) => {
  const answer = ask(`${question} (y/n)`, fallback ? "y" : "n").toLowerCase();

  return answer.startsWith("y");
};

/** Waits for the person to fix something, then looks again. False when nobody can answer. */
const pause = (question: string) => {
  if (yes) return false;

  return prompt(`  ${question} Press Enter to check again, or type q to stop:`)?.trim() !== "q";
};

interface CfResponse<T> {
  readonly success: boolean;
  readonly errors: ReadonlyArray<{ readonly code: number; readonly message: string }>;
  readonly result: T;
}

const cf = async <T>(token: string, path: string, init: RequestInit = {}) => {
  const response = await fetch(`${CF}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  });

  // SAFETY: every Cloudflare v4 API answer has this envelope; callers check `success` first.
  return (await response.json()) as CfResponse<T>;
};

const errorsOf = (response: CfResponse<unknown>) =>
  response.errors.map((error) => `${error.message} (${error.code})`).join("; ");

// 1. The name and Bun.
const wantedName = known("FARSTEP_NAME");

// DeployConfig falls back to the default name; here that would deploy to another copy.
if (wantedName !== "" && wantedName !== STACK_NAME)
  fail(`FARSTEP_NAME="${wantedName}" is not a usable name. Use letters, numbers and "-".`);

step("Checking local tools");

say(`  Bun ${Bun.version}.`);

// 2. Sign in: in the browser through Alchemy's Cloudflare OAuth (the default),
// or with an API token (needed for CI, and for anyone who prefers one).
step("Cloudflare sign-in");

/**
 * The Alchemy profile a browser sign-in is kept in, apart from any other Alchemy
 * use. Each copy has its own, so two copies can live in two accounts.
 */
const PROFILE = RESOURCE_PREFIX;

/** The OAuth session Alchemy saved for the profile: its access token and account. */
const readProfile = () => {
  const root = process.env["ALCHEMY_HOME"] || join(homedir(), ".alchemy");
  const file = join(root, "profiles", PROFILE, "cloudflare.json");

  if (!existsSync(file)) return undefined;

  const text = readFileSync(file, "utf8");
  const access = /"access"\s*:\s*"([^"]+)"/.exec(text)?.[1];
  const account = /"accountId"\s*:\s*"([a-f0-9]{32})"/.exec(text)?.[1];

  return access === undefined ? undefined : { access, account: account ?? "" };
};

const alchemy = (...command: ReadonlyArray<string>) =>
  Bun.spawnSync(["bun", "alchemy", ...command], { stdio: ["inherit", "inherit", "inherit"] });

let token = known("CLOUDFLARE_API_TOKEN");
let accountId = known("CLOUDFLARE_ACCOUNT_ID");
let browser = token === "" && known("ALCHEMY_PROFILE") === PROFILE;

if (token === "" && !browser) {
  say("  1. Sign in with Cloudflare in the browser (recommended)");
  say("  2. Paste an API token");
  browser = ask("  Which?", yes ? "2" : "1") === "1";
}

if (browser) {
  if (readProfile() !== undefined) {
    // The saved access token is short-lived, and the checks below use it directly.
    Bun.spawnSync(["bun", "alchemy", "profile", "refresh", "--profile", PROFILE], {
      stdout: "ignore",
      stderr: "ignore",
    });
  } else {
    say("\n  Alchemy opens the Cloudflare sign-in. Choose:");
    say(
      `    ${bold("OAuth")}, then ${bold("All Scopes")} (or Basic Scopes if you skip Access and your own domain),`,
    );
    say("    approve in the browser, then pick the account.\n");
    Bun.spawnSync(["bun", "alchemy", "profile", "create", PROFILE], {
      stdout: "ignore",
      stderr: "ignore",
    });

    if (alchemy("profile", "edit", "--profile", PROFILE, "--add", "Cloudflare").exitCode !== 0)
      fail(`The Cloudflare sign-in did not finish. Run \`${COMMAND}\` again.`);
  }

  const session = readProfile();

  // The deploy uses the profile; the checks below use its token when it can be read.
  token = session?.access ?? "";
  accountId = session?.account || accountId;

  if (accountId === "")
    accountId = ask("  Account ID (dashboard > Workers & Pages, right column):");

  say(`  Signed in (Alchemy profile "${PROFILE}").`);
} else {
  if (token === "") {
    say("  Create one at https://dash.cloudflare.com/profile/api-tokens > Create Token >");
    say("  Create Custom Token, with these permissions on your account:");

    for (const permission of TOKEN_PERMISSIONS) say(`    ${permission}`);

    token = ask("  Paste the token:");
  }

  if (token === "") fail("No API token. Set CLOUDFLARE_API_TOKEN or run without --yes.");
}

// 3. The account.
step("Cloudflare account");

if (accountId === "") {
  const accounts = await cf<ReadonlyArray<{ id: string; name: string }>>(token, "/accounts");

  if (!accounts.success) fail(`The token was not accepted: ${errorsOf(accounts)}`);

  const list = accounts.result ?? [];

  if (list.length === 1) {
    accountId = list[0]?.id ?? "";
  } else if (list.length > 1) {
    list.forEach((account, index) => say(`  ${index + 1}. ${account.name} ${dim(account.id)}`));
    accountId = list[Number(ask("  Which account?", "1")) - 1]?.id ?? "";
  } else {
    accountId = ask("  Account ID (dashboard > Workers & Pages, right column):");
  }
}

if (!/^[a-f0-9]{32}$/.test(accountId)) fail(`"${accountId}" is not a Cloudflare account ID.`);

const savedAccount = saved.get("CLOUDFLARE_ACCOUNT_ID") ?? "";

// Going on would deploy a second, empty copy and leave this one behind.
if (savedAccount !== "" && savedAccount !== accountId)
  fail(
    `This copy is in account ${savedAccount}, but you are signed in to ${accountId}.\n` +
      "  Sign in to the first account, or install a new copy under another name.",
  );

let accountName = "";

/** False when a browser sign-in's token could not be read: the account checks are skipped. */
const canCheck = token !== "";

if (canCheck) {
  const account = await cf<{ id: string; name: string }>(token, `/accounts/${accountId}`);

  if (!account.success)
    fail(
      browser
        ? `Could not read the account with the browser sign-in: ${errorsOf(account)}.\n  Run \`bun alchemy profile edit --profile ${PROFILE} --reconfigure Cloudflare\`, then \`${COMMAND}\`.`
        : `The token was not accepted: ${errorsOf(account)}`,
    );

  accountName = account.result.name;
  say(`  ${accountName} ${dim(accountId)}`);
} else {
  say("  Could not read the sign-in here, so the account checks are skipped.");
}

// 4. workers.dev subdomain: both Workers answer on it.
step("workers.dev subdomain");

let workersDev = "";

if (canCheck) {
  const subdomain = await cf<{ subdomain: string }>(
    token,
    `/accounts/${accountId}/workers/subdomain`,
  );

  workersDev = subdomain.success ? subdomain.result.subdomain : "";

  if (workersDev === "") {
    const wanted = ask("  This account has no workers.dev subdomain yet. Pick one:");

    if (wanted === "")
      fail("A workers.dev subdomain is needed. Pick one in the dashboard, then retry.");

    const created = await cf<{ subdomain: string }>(
      token,
      `/accounts/${accountId}/workers/subdomain`,
      {
        method: "PUT",
        body: JSON.stringify({ subdomain: wanted }),
      },
    );

    if (!created.success) fail(`Could not set the subdomain: ${errorsOf(created)}`);

    workersDev = created.result.subdomain;
  }

  say(`  ${workersDev}.workers.dev`);
}

// 5. A copy with this name that this folder did not make. A deploy would
// change that copy, because Alchemy keeps its state in the account, by name.
step(`Name "${STACK_NAME}"`);

interface Script {
  readonly id: string;
  readonly modified_on: string;
}

/** The Workers of this copy and stage, newest first. */
const workersOf = async (part: "api" | "web") => {
  const scripts = await cf<ReadonlyArray<Script>>(token, `/accounts/${accountId}/workers/scripts`);

  if (!scripts.success) return fail(`Could not list the Workers: ${errorsOf(scripts)}`);

  const pattern = new RegExp(`^${RESOURCE_PREFIX}-${part}-${stage.toLowerCase()}-[a-z0-9]+$`);

  return scripts.result
    .filter((script) => pattern.test(script.id))
    .toSorted((a, b) => b.modified_on.localeCompare(a.modified_on));
};

// The claim code is saved only after this check, so it marks a folder that owns its copy.
const ours =
  savedAccount === accountId &&
  (saved.get("FARSTEP_NAME") || "Farstep") === STACK_NAME &&
  (saved.get("FARSTEP_CLAIM_CODE") ?? "") !== "";

if (!ours) {
  if (canCheck) {
    const existing = (await workersOf("api"))[0];

    if (existing !== undefined)
      fail(
        `This account already has a Farstep named "${RESOURCE_PREFIX}" (${existing.id}).\n` +
          "  Nothing was changed. Choose another name to install a second copy beside it, or run\n" +
          "  this from the folder that deployed it, which has its .env file.",
      );
  } else if (!confirm(`  Is "${RESOURCE_PREFIX}" a new name in this account?`, false)) {
    fail("Stopped, because a deploy could change the copy that has this name.");
  }
}

say(ours ? "  Installed from this folder. This run updates it." : "  Free in this account.");

// 6. R2 must be turned on once in the dashboard (free tier, needs a payment method).
step("R2");

const r2IsOn = async () => {
  const buckets = await cf<unknown>(token, `/accounts/${accountId}/r2/buckets?per_page=1`);

  if (!buckets.success && !buckets.errors.some((error) => error.code === 10042))
    fail(`Could not read R2: ${errorsOf(buckets)}. Does the token have Workers R2 Storage Edit?`);

  return buckets.success;
};

if (canCheck) {
  while (!(await r2IsOn())) {
    say("  R2 is not turned on. Open https://dash.cloudflare.com/?to=/:account/r2 and press");
    say("  Get started (it has a free tier, but asks for a payment method).");

    if (!pause("Turn R2 on."))
      fail(`R2 is not turned on. Turn it on, then run \`${COMMAND}\` again.`);
  }

  say("  On.");
}

say(
  `\n  ${dim("Containers and Artifacts need the Workers Paid plan ($5/month). On the free plan the deploy stops with Cloudflare's message.")}`,
);

// 7. Optional Cloudflare Access in front of both Workers.
step("Cloudflare Access (optional)");

let access = known("FARSTEP_ACCESS");
let accessEmail = known("FARSTEP_ACCESS_EMAIL");

if (access === "") {
  say("  Access puts a Cloudflare sign-in in front of the app. It needs Zero Trust (free) on the");
  say("  account and Access: Apps and Policies Edit on the token. You can turn it on later.");
  access = confirm("  Turn on Access now?", false) ? "on" : "off";

  if (access === "on") accessEmail = ask("  Email allowed in (blank: account members only):");
}

// 8. Optional own domain, on a zone already in this account.
step("Your own domain (optional)");

const zoneOf = async (host: string) => {
  const labels = host.split(".");

  for (let index = 0; index < labels.length - 1; index++) {
    const name = labels.slice(index).join(".");

    const zones = await cf<ReadonlyArray<{ id: string; name: string }>>(
      token,
      `/zones?name=${encodeURIComponent(name)}&account.id=${accountId}`,
    );

    if (zones.success && zones.result.length > 0) return name;
  }

  return undefined;
};

const pickDomain = async (name: string, question: string) => {
  const raw = known(name) || ask(question);

  if (raw === "") return "";

  const host = toHostname(raw);

  if (host === undefined) return fail(`"${raw}" is not a hostname, such as farstep.example.com.`);

  const zone = canCheck ? await zoneOf(host) : host;

  if (zone === undefined)
    return fail(
      `No zone for ${host} in this account (or the token lacks Zone Read). Add the domain to\n` +
        "  Cloudflare first (dashboard > Add a domain), or leave the answer blank for workers.dev.",
    );

  say(`  ${host} (zone ${zone})`);

  return host;
};

if (known("FARSTEP_DOMAIN") === "")
  say(
    "  Serve the app on a hostname of a domain already on Cloudflare, such as farstep.example.com.",
  );

const domain = await pickDomain("FARSTEP_DOMAIN", "  Hostname for the app (blank: workers.dev):");

const apiDomain =
  domain === ""
    ? ""
    : await pickDomain(
        "FARSTEP_API_DOMAIN",
        `  Hostname for the Api, used by MCP sign-ins and the desktop apps (blank: workers.dev), such as api.${domain}:`,
      );

if (domain === "") say("  workers.dev only.");

// 9. Whether projects may deploy to this account.
step("Deploys from your projects (optional)");

let deploys = known("FARSTEP_DEPLOYS");

if (deploys === "") {
  say(
    "  Farstep can put your projects live in this same account. For that it keeps a token that can",
  );
  say("  change every Worker in the account, Farstep too. Only deploy steps use it, in projects");
  say("  where you turn deploys on. You can also connect an account later, in Settings > Tools.");

  // With --yes nobody answers, so the next run by hand asks again.
  if (!yes) deploys = confirm("  Allow deploys to this account?", false) ? "on" : "off";
} else {
  say(`  ${deploys === "on" ? "On" : "Off"}.`);
}

// 10. The last look before anything is made or changed.
if (!flag("check")) {
  step(ours ? "Ready to update" : "Ready to deploy");
  say(`  Account    ${accountId}`);
  say(`  Name       ${STACK_NAME}: every resource starts with "${RESOURCE_PREFIX}-"`);
  say(`  Address    ${domain === "" ? `${workersDev || "your"}.workers.dev` : domain}`);

  if (!yes && !confirm("  Deploy?", true)) fail("Stopped. Nothing was deployed.");
}

/** A token of Farstep's own: the one it has, or a new one. Empty when Cloudflare refuses. */
const ownToken = async (use: TokenUse, name: string) => {
  const have = known(name);

  if (have !== "" || !canCheck || flag("check")) return have;

  const made = await cf<{ value?: string }>(token, `/accounts/${accountId}/tokens`, {
    method: "POST",
    body: JSON.stringify(tokenRequest(use, RESOURCE_PREFIX, accountId)),
  });

  if (made.success && made.result.value !== undefined) {
    say(`  Made the token "${RESOURCE_PREFIX} ${use}".`);

    return made.result.value;
  }

  say(`  Could not make a token for ${use}: ${errorsOf(made)}`);
  say(
    use === "usage"
      ? "  The deploy goes on. To see the cost, connect Cloudflare on the Usage page."
      : "  The deploy goes on. To deploy projects, connect Cloudflare in Settings > Tools.",
  );

  return "";
};

// 11. Farstep's own tokens: to read what it costs, and for deploys when wanted.
const usageToken = await ownToken("usage", "FARSTEP_USAGE_TOKEN");
const deployToken = deploys === "on" ? await ownToken("deploys", "FARSTEP_DEPLOY_TOKEN") : "";

// 12. The claim code: only someone who has it can claim the new deployment.
const claimCode = known("FARSTEP_CLAIM_CODE") || randomBytes(12).toString("hex");

writeEnvFile({
  // A browser sign-in keeps its token in the Alchemy profile, never in .env.
  CLOUDFLARE_API_TOKEN: browser ? "" : token,
  ALCHEMY_PROFILE: browser ? PROFILE : "",
  CLOUDFLARE_ACCOUNT_ID: accountId,
  FARSTEP_NAME: STACK_NAME,
  FARSTEP_CLAIM_CODE: claimCode,
  FARSTEP_ACCESS: access,
  FARSTEP_ACCESS_EMAIL: accessEmail,
  FARSTEP_DOMAIN: domain,
  FARSTEP_API_DOMAIN: apiDomain,
  FARSTEP_DEPLOYS: deploys,
  FARSTEP_USAGE_TOKEN: usageToken,
  FARSTEP_DEPLOY_TOKEN: deployToken,
});

say(`\n  Saved to ${ENV_FILE} (git ignores it).`);

if (flag("check")) {
  say(`\n${bold("✓ Checks passed.")} Run \`${COMMAND}\` without --check to deploy.`);
  process.exit(0);
}

// 13. The container images, built in the account. Only a change to them builds again.
step("Building the container images in your Cloudflare account (the first time: some minutes)");

if (!canCheck)
  fail(
    `The build needs the Cloudflare sign-in, which could not be read. Run \`${COMMAND}\` again with\n` +
      "  an API token in CLOUDFLARE_API_TOKEN.",
  );

const makeImages = async (): Promise<Images> => {
  try {
    return await buildImages({ token, accountId, stage, say: (text) => say(`  ${text}`) });
  } catch (error) {
    return fail(
      `${error instanceof Error ? error.message : String(error)}\n\n` +
        `  Fix the error above, then run \`${COMMAND}\` again.`,
    );
  }
};

const images = await makeImages();

// 14. Deploy.
step(`Deploying stage "${stage}"`);

const deploy = Bun.spawnSync(["bun", "alchemy", "deploy", "--stage", stage, "--yes"], {
  stdio: ["inherit", "inherit", "inherit"],
  env: {
    ...process.env,
    // Empty counts as unset, so a browser sign-in deploys with its Alchemy profile.
    CLOUDFLARE_API_TOKEN: browser ? "" : token,
    ALCHEMY_PROFILE: browser ? PROFILE : (process.env["ALCHEMY_PROFILE"] ?? ""),
    CLOUDFLARE_ACCOUNT_ID: accountId,
    FARSTEP_NAME: STACK_NAME,
    FARSTEP_CLAIM_CODE: claimCode,
    FARSTEP_ACCESS: access,
    FARSTEP_ACCESS_EMAIL: accessEmail,
    FARSTEP_DOMAIN: domain,
    FARSTEP_API_DOMAIN: apiDomain,
    FARSTEP_USAGE_TOKEN: usageToken,
    FARSTEP_DEPLOY_TOKEN: deployToken,
    FARSTEP_ACCOUNT_NAME: accountName,
    FARSTEP_WORKSPACE_IMAGE: images.workspace,
    FARSTEP_SANDBOX_IMAGE: images.sandbox,
  },
});

if (deploy.exitCode !== 0)
  fail(`The deploy failed. Fix the error above, then run \`${COMMAND}\` again.`);

// 15. Find the web Worker and print the claim link.
const web = canCheck ? (await workersOf("web"))[0] : undefined;

const workersDevUrl =
  web === undefined ? "<the Web URL above>" : `https://${web.id}.${workersDev}.workers.dev`;

// A new custom domain can take a few minutes for its certificate.
const webUrl = domain === "" ? workersDevUrl : `https://${domain}`;

say(`\n${bold("✓ Deployed.")}`);

say(`\n  Open this link to claim it. The device you open it on becomes the owner:`);

say(`\n    ${bold(`${webUrl}/#claim=${claimCode}`)}`);

say(`\n  Or open ${webUrl} and paste the claim code: ${claimCode}`);

if (domain !== "")
  say(`  A new domain's certificate can take a few minutes. Until then use ${workersDevUrl}.`);

say(
  `  Then follow the welcome flow: sign in to a model provider, and choose the Cloudflare account that your projects deploy to. See docs/self-host.md.`,
);

say(
  `  To let agents work in GitHub and Linear, connect your own apps under Settings > Tools (docs/github.md, docs/linear.md).`,
);
