/**
 * Test deployments: a whole new Farstep for one test, removed after it (docs/test-deployments.md).
 *
 *   bun scripts/test-deploy.ts run  [--config <file or JSON>]   deploy, check, remove
 *   bun scripts/test-deploy.ts up   [--config <file or JSON>]   deploy, and leave it for its hours
 *   bun scripts/test-deploy.ts down <stage>
 *   bun scripts/test-deploy.ts list
 *   bun scripts/test-deploy.ts sweep                            remove those whose time is over
 *
 * Each one is a stage of its own, so it shares nothing with production. The time at which it may
 * be removed is in its name: a sweep needs no list, and also finds what a killed run left.
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID. In a job on GitHub, FARSTEP_TEST_GUARD is
 * enough: the address of the Worker that sends the requests on (scripts/test-guard).
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as Schema from "effect/Schema";
import {
  RESOURCE_PREFIX,
  STACK_NAME,
  artifactsNamespace,
} from "../packages/server/src/lib/DeployConfig.ts";
import { buildImages } from "./cloud-build.ts";
import { putEvalWorker } from "./guard-eval/worker.ts";
import { putStandIn } from "./stand-in.ts";
import { guarded } from "./test-guard/client.ts";
import { AUDIENCE } from "./test-guard/keys.ts";
import { KEY_HEADER, Looked, Started } from "./test-guard/protocol.ts";
import { deleteSnapshots } from "./test-guard/snapshots.ts";
import { TestConfig, expiryOf, isPartOf, isTestStage, newStage, stagesIn } from "./test-stage.ts";

const CF = "https://api.cloudflare.com/client/v4";
let token = process.env["CLOUDFLARE_API_TOKEN"] ?? "";
let accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";

/** The Worker that holds the token for a test of code that nobody reviewed (scripts/test-guard). */
const guard = process.env["FARSTEP_TEST_GUARD"] ?? "";
const inCi = process.env["GITHUB_ENV"] !== undefined;

globalThis.fetch = guarded;

const say = (text: string) => console.log(text);

/* ---------- the guard ---------- */

const ask = async (path: string, body: Record<string, string | number>) => {
  const response = await fetch(new URL(path, guard), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [KEY_HEADER]: process.env["FARSTEP_TEST_KEY"] ?? "",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok)
    throw new Error(`The test guard answered HTTP ${response.status}: ${await response.text()}`);

  return response.json();
};

/** GitHub signs who this job is. The job needs the permission `id-token: write`. */
const jobToken = async () => {
  const url = process.env["ACTIONS_ID_TOKEN_REQUEST_URL"] ?? "";
  const bearer = process.env["ACTIONS_ID_TOKEN_REQUEST_TOKEN"] ?? "";

  if (url === "" || bearer === "")
    throw new Error("The test guard answers only a job on GitHub with `id-token: write`.");

  const response = await fetch(`${url}&audience=${AUDIENCE}`, {
    headers: { authorization: `Bearer ${bearer}` },
  });

  return Schema.decodeUnknownSync(Schema.Struct({ value: Schema.String }))(await response.json())
    .value;
};

/** From here on, this process and those it starts send their Cloudflare requests to the guard. */
const useGuard = (key: string, account: string) => {
  // Alchemy wants a token. The guard does not read it.
  token = "held-by-the-test-guard";
  accountId = account;

  Object.assign(process.env, {
    FARSTEP_TEST_KEY: key,
    CLOUDFLARE_API_TOKEN: token,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    // The shared store has the secrets of other stacks. `down` finds all by its name.
    FARSTEP_STATE: "local",
    BUN_OPTIONS: `--preload=${import.meta.dirname}/test-guard/client.ts`,
  });
};

const startWithGuard = async (hours: number) => {
  const started = Schema.decodeUnknownSync(Started)(
    await ask("/start", { hours, job: await jobToken() }),
  );

  if (started.prefix !== RESOURCE_PREFIX)
    throw new Error(`The test guard is for "${started.prefix}", and this is "${RESOURCE_PREFIX}".`);

  say(`::add-mask::${started.key}`);
  useGuard(started.key, started.accountId);

  // For the step that removes the deployment of a stopped run.
  appendFileSync(
    process.env["GITHUB_ENV"] ?? "",
    `FARSTEP_TEST_KEY=${started.key}\nCLOUDFLARE_ACCOUNT_ID=${started.accountId}\n`,
  );

  return started.stage;
};

const stageFor = (hours: number) => (guard === "" ? newStage(hours) : startWithGuard(hours));

const findImages = async (workspace: string, sandbox: string) => {
  const found = Schema.decodeUnknownSync(Looked)(await ask("/images", { workspace, sandbox }));

  return [found.workspace ?? undefined, found.sandbox ?? undefined] as const;
};

const KINDS = ["code", "memory"] as const;

interface Page<T> {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ readonly message: string }>;
  readonly result: T;
}

/** Each call here can be sent twice, so one that Cloudflare throttles or drops is sent again. */
const send = async (path: string, method = "GET") => {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${CF}/accounts/${accountId}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });

    if (attempt === 6 || (response.status !== 429 && response.status < 500)) return response;

    await Bun.sleep(attempt * 3000);
  }
};

const read = async <T>(path: string): Promise<T> => {
  const response = await send(path);
  const page: Page<T> = JSON.parse(await response.text());

  if (!page.success)
    throw new Error(
      `Cloudflare refused ${path}: ${page.errors?.map(({ message }) => message).join("; ") ?? response.status}`,
    );

  return page.result;
};

/** A whole list. The guard takes out what is not the test's, so a short page is not the last. */
const pages = async <T>(path: string) => {
  const found: Array<T> = [];

  for (let page = 1; ; page += 1) {
    const response = await send(`${path}?per_page=50&page=${page}`);

    const answer: Page<ReadonlyArray<T>> & {
      readonly result_info?: { readonly total_count?: number };
    } = JSON.parse(await response.text());

    if (!answer.success) throw new Error(`Cloudflare refused ${path}: HTTP ${response.status}`);

    found.push(...answer.result);

    if (page * 50 >= (answer.result_info?.total_count ?? 0)) return found;
  }
};

/** The names in the account that a deployment can own. */
const namesInAccount = async () => {
  const [workers, buckets, namespaces, applications, workflows, gateways] = await Promise.all([
    read<ReadonlyArray<{ readonly id: string }>>("/workers/scripts"),
    read<{ readonly buckets: ReadonlyArray<{ readonly name: string }> }>(
      `/r2/buckets?per_page=1000&name_contains=${RESOURCE_PREFIX}-`,
    ),
    read<ReadonlyArray<{ readonly namespace: string }>>("/artifacts/namespaces?limit=200"),
    read<ReadonlyArray<{ readonly id: string; readonly name: string }>>("/containers/applications"),
    pages<{ readonly name: string }>("/workflows"),
    pages<{ readonly id: string }>("/ai-gateway/gateways"),
  ]);

  return {
    workers: workers.map(({ id }) => id),
    buckets: buckets.buckets.map(({ name }) => name),
    namespaces: namespaces.map(({ namespace }) => namespace),
    applications,
    workflows: workflows.map(({ name }) => name),
    gateways: gateways.map(({ id }) => id),
  };
};

const ownedBy = async (stage: string) => {
  const { workers, buckets, namespaces, applications, workflows, gateways } =
    await namesInAccount();

  const mine = (name: string) => isPartOf(RESOURCE_PREFIX, stage, name);

  return {
    workers: workers.filter(mine),
    buckets: buckets.filter(mine),
    namespaces: namespaces.filter(mine),
    applications: applications.filter(({ name }) => mine(name)),
    workflows: workflows.filter(mine),
    gateways: gateways.filter(mine),
  };
};

/**
 * What every command of a test deployment runs with. A `.env` of a real copy can be in this
 * folder: its domains and its Access application belong to production, so they are turned off.
 */
const environment = (more: Record<string, string> = {}) => ({
  ...process.env,
  CI: "true",
  FARSTEP_NAME: STACK_NAME,
  FARSTEP_DOMAIN: "",
  FARSTEP_API_DOMAIN: "",
  FARSTEP_ACCESS: "off",
  FARSTEP_CLAIM_CODE: "",
  FARSTEP_ACCESS_CLIENT_ID: "",
  FARSTEP_ACCESS_CLIENT_SECRET: "",
  ...more,
});

/** The command that runs now, so that a stop also ends it: a deploy that goes on makes new things. */
let running: Bun.Subprocess | undefined;

let stopping = false;

const bun = async (args: ReadonlyArray<string>, env: Record<string, string | undefined>) => {
  const before = stopping;
  const child = Bun.spawn(["bun", ...args], { stdio: ["ignore", "inherit", "inherit"], env });

  running = child;

  const code = await child.exited;

  // A stop ended it. What waited for it must not go on: the stop does the removal.
  if (stopping && !before) await new Promise(() => {});

  return code === 0;
};

/* ---------- down ---------- */

/** Things of one kind, which do not need each other. `send` waits when Cloudflare has enough. */
const removeAll = (paths: ReadonlyArray<string>) =>
  Promise.all(paths.map((path) => send(path, "DELETE")));

/** Artifacts namespaces are not Alchemy's: a repository makes one, and nothing removes it. */
const removeNamespace = async (namespace: string) => {
  const path = `/artifacts/namespaces/${namespace}`;

  for (const end = Date.now() + 60_000; Date.now() < end; await Bun.sleep(1000)) {
    const repos = await read<ReadonlyArray<{ readonly name: string }>>(`${path}/repos?limit=200`);

    await removeAll(repos.map(({ name }) => `${path}/repos/${encodeURIComponent(name)}`));

    // 409 while Cloudflare still deletes the repositories.
    const { status } = await send(path, "DELETE");

    if (status === 204 || status === 200 || status === 404) return;
  }
};

/** Cloudflare deletes only a bucket with nothing in it, and a test can leave files. */
const emptyBucket = async (bucket: string) => {
  const path = `/r2/buckets/${bucket}/objects`;

  for (;;) {
    const objects = await read<ReadonlyArray<{ readonly key: string }>>(`${path}?per_page=500`);

    if (objects.length === 0) return;

    await removeAll(objects.map(({ key }) => `${path}/${encodeURIComponent(key)}`));
  }
};

const emptyBuckets = async (stage: string) => {
  const { buckets } = await ownedBy(stage);

  await Promise.all(buckets.map(emptyBucket));
};

/** The environment of the deployment that this process made, once it has its owner. */
let owned: Record<string, string | undefined> | undefined;

/**
 * Cloudflare does not stop a container when its Worker and its application are deleted: it ran on
 * for about 20 minutes, and cost money. So the deployment stops its own while it still can. With
 * no owner token (a sweep, a killed run) they end by their idle time.
 */
const stopContainers = async () => {
  if (owned === undefined) return;

  const stopped = await bun(["scripts/acceptance.ts", "clear"], owned);

  owned = undefined;

  if (!stopped) say("Some containers may run on until their idle time is over.");
};

const down = async (stage: string) => {
  // The one guard between this command and production: only names that `newStage` makes.
  if (!isTestStage(stage)) throw new Error(`"${stage}" is not a test deployment.`);

  say(`Removing ${stage}`);
  await stopContainers();

  const destroy = async () => {
    await emptyBuckets(stage);

    // The state was on the machine of the test, and Alchemy's removal needs more rights than the
    // guard gives. All that a deployment has is removed by its name below.
    if (guard !== "") return true;

    return bun(["alchemy", "destroy", "--stage", stage, "--yes"], environment());
  };

  // The Workers run until they are gone, and one can write a file after the first look.
  let destroyed = (await destroy()) || (await destroy());

  await Promise.all(
    KINDS.map((kind) => removeNamespace(artifactsNamespace(RESOURCE_PREFIX, kind, stage))),
  );

  // A deploy that was killed can have made things that Alchemy had not yet written down.
  // One kind after the other: a Worker can write to a bucket until it is gone.
  const unknown = await ownedBy(stage);

  await Promise.all(
    unknown.applications.map(async ({ id }) => {
      // The guard does this itself.
      if (guard === "") await deleteSnapshots(token, accountId, id);

      await send(`/containers/applications/${id}`, "DELETE");
    }),
  );
  await removeAll(unknown.workflows.map((name) => `/workflows/${name}`));
  await removeAll(unknown.workers.map((name) => `/workers/scripts/${name}?force=true`));
  await removeAll(unknown.gateways.map((id) => `/ai-gateway/gateways/${id}`));

  // Now nothing writes any more: a workspace that was still up can have left a file.
  if (unknown.buckets.length > 0) await emptyBuckets(stage);

  await removeAll(unknown.buckets.map((name) => `/r2/buckets/${name}`));

  if (!destroyed) destroyed = await destroy();

  const { applications, ...others } = await ownedBy(stage);
  const left = [...Object.values(others).flat(), ...applications.map(({ name }) => name)];

  if (!destroyed || left.length > 0)
    throw new Error(`${stage} is not all removed. Still there: ${left.join(", ") || "see above"}`);

  say(`Removed ${stage}. Nothing of it is left.`);
};

/* ---------- up ---------- */

interface Running {
  readonly stage: string;
  readonly env: Record<string, string | undefined>;
}

/** A new workers.dev address answers 404 from some locations for a while after the first 200. */
const settle = async (address: string) => {
  let passed = 0;

  for (let attempt = 0; attempt < 120 && passed < 20; attempt += 1) {
    const ok = await fetch(address).then(
      (response) => response.ok,
      () => false,
    );

    passed = ok ? passed + 1 : 0;

    if (passed < 20) await Bun.sleep(1000);
  }

  if (passed < 20) throw new Error(`${address} does not answer.`);
};

const claim = async (api: string, owner: string, code: string) => {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const ok = await fetch(`${api}/claim`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner}`, "x-claim-code": code },
    }).then(
      (response) => response.ok,
      () => false,
    );

    if (ok) return;

    await Bun.sleep(5000);
  }

  throw new Error("The new deployment could not be claimed.");
};

const startsUnclaimed = (config: TestConfig) =>
  config.checks.some(({ name }) => name === "first-run");

const deploy = async (config: TestConfig, stage: string): Promise<Running> => {
  // The log of a run is public. Without a token that the person already has, nobody could
  // sign in to a deployment that stays, and the token cannot be printed there.
  const given = process.env["FARSTEP_TEST_TOKEN"] ?? "";

  if (inCi && config.keep && given === "")
    throw new Error("To keep a deployment, add the secret FARSTEP_TEST_TOKEN first.");

  for (const [provider, name] of Object.entries(config.keys))
    if ((process.env[name] ?? "") === "")
      throw new Error(`The key for ${provider} is not set: ${name} is empty.`);

  const owner = given === "" ? randomBytes(24).toString("hex") : given;
  const code = randomBytes(24).toString("hex");

  if (inCi) for (const secret of [owner, code]) say(`::add-mask::${secret}`);

  say(`Deploying ${stage}, to be removed after ${expiryOf(stage)?.toISOString() ?? "now"}`);

  // The stage is known to the steps after this one even when the deploy fails.
  if (inCi) appendFileSync(process.env["GITHUB_ENV"] ?? "", `FARSTEP_TEST_STAGE=${stage}\n`);

  const target = { token, accountId, stage, say };
  const images = await buildImages(guard === "" ? target : { ...target, find: findImages });

  const deployEnv = {
    ...config.settings,
    FARSTEP_CLAIM_CODE: code,
    FARSTEP_WORKSPACE_IMAGE: images.workspace,
    FARSTEP_SANDBOX_IMAGE: images.sandbox,
  };

  // `busy` needs a model that follows a script. The key of the run stays the real one.
  const putBack = config.checks.some(({ name }) => name === "busy") ? putStandIn() : null;

  const deployed = await bun(
    ["alchemy", "deploy", "--stage", stage, "--yes"],
    environment(deployEnv),
  ).finally(() => putBack?.());

  if (!deployed) throw new Error("The deploy failed.");

  const { workers } = await ownedBy(stage);
  const { subdomain } = await read<{ readonly subdomain: string }>("/workers/subdomain");

  const addressOf = (id: string) => {
    const name = workers.find((worker) => worker.startsWith(`${RESOURCE_PREFIX}-${id}-${stage}-`));

    if (name === undefined) throw new Error(`The deploy made no ${id} Worker.`);

    return `https://${name}.${subdomain}.workers.dev`;
  };

  const api = addressOf("api");
  const web = addressOf("web");

  const env = environment({
    ...deployEnv,
    FARSTEP_API: api,
    FARSTEP_WEB_URL: web,
    FARSTEP_TOKEN: owner,
  });

  // This check is the person who installed it: it claims the deployment and connects the model.
  if (startsUnclaimed(config)) {
    await Promise.all([settle(`${api}/health`), settle(web)]);

    return { stage, env };
  }

  await claim(api, owner, code);
  owned = env;
  await settle(`${api}/health`);

  for (const [provider, name] of Object.entries(config.keys))
    if (
      !(await bun(["scripts/acceptance.ts", "key", provider], {
        ...env,
        FARSTEP_MODEL_KEY: process.env[name],
        FARSTEP_MODELS: config.models.join(","),
      }))
    )
      throw new Error(`The key for ${provider} was not stored.`);

  if (
    config.projects.length > 0 &&
    !(await bun(["scripts/acceptance.ts", "seed", JSON.stringify(config.projects)], env))
  )
    throw new Error("The projects were not made.");

  say(`\n  App    ${web}\n  Api    ${api}\n  Stage  ${stage}`);
  say(inCi ? "  Token  the secret FARSTEP_TEST_TOKEN" : `  Token  ${owner}`);

  return { stage, env };
};

/** A deployment that did not come up whole is no use to anyone, so it goes away at once. */
const up = async (config: TestConfig, stage: string): Promise<Running> => {
  try {
    return await deploy(config, stage);
  } catch (error) {
    say(String(error));
    await down(stage);
    throw error;
  }
};

/** After Ctrl+C: end the command that runs, then remove what is there. */
const removeOnStop = (stage: string) => {
  const stop = async () => {
    if (stopping) return;

    stopping = true;
    say("Stopping.");
    running?.kill("SIGKILL");
    await running?.exited;

    await down(stage).catch((error: Error) => {
      console.error(error.message);
    });

    process.exit(130);
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop());
};

/* ---------- run ---------- */

/** These use the web app in a browser. The others talk to the server. */
const PLAYS = new Set(["scenarios", "search"]);

/** These ask the models of Workers AI themselves, so they need no Farstep. */
const EVALS = new Map<string, (only: string) => ReadonlyArray<string>>([
  ["guard-eval", (only) => ["scripts/guard-eval.ts", "--set", only || "all", "--wait"]],
  // One at a time keeps to the calls a minute that the first model takes.
  [
    "merge-eval",
    (only) => ["scripts/merge-eval.ts", "--only", only, "--repeat", "3", "--concurrency", "1"],
  ],
]);

const isEval = ({ name }: TestConfig["checks"][number]) => EVALS.has(name);

const evaluate = async (config: TestConfig, stage: string) => {
  const worker = await putEvalWorker({
    account: `${CF}/accounts/${accountId}`,
    token,
    name: `${RESOURCE_PREFIX}-eval-${stage}-ai`,
  });

  if (inCi) say(`::add-mask::${worker.key}`);

  await settle(worker.address);

  const failed: Array<string> = [];

  for (const { name, only } of config.checks) {
    const passed = await bun(EVALS.get(name)?.(only) ?? [], {
      ...process.env,
      FARSTEP_EVAL_WORKER: worker.address,
      FARSTEP_EVAL_KEY: worker.key,
    });

    if (!passed) failed.push(name);
  }

  if (failed.length > 0) throw new Error(`Failed: ${failed.join(", ")}`);
};

/** The guard lets no test make a token. */
const NEEDS_TOKEN = new Set(["preview"]);

const check = async (config: TestConfig, { stage, env }: Running) => {
  const failed: Array<string> = [];
  const results: Record<string, boolean> = {};

  for (const { name, optional, only } of config.checks) {
    if (guard !== "" && NEEDS_TOKEN.has(name)) {
      say(`not run  ${name}: it makes a Cloudflare token, so it runs only on main`);
      continue;
    }

    if (inCi) say(`::group::${name}`);

    const passed = await bun(
      [
        name === "first-run"
          ? "scripts/first-run.ts"
          : name === "backup"
            ? "scripts/backup-check.ts"
            : PLAYS.has(name)
              ? "scripts/play.ts"
              : "scripts/acceptance.ts",
        name,
        ...(name === "vault" || name === "preview" ? [stage] : [only]),
      ],
      {
        ...env,
        FARSTEP_MODELS: config.models.join(","),
        FARSTEP_DEBUG: name === "smoke" ? "1" : "",
      },
    );

    if (inCi) say("::endgroup::");

    say(`${passed ? "passed" : optional ? "failed (optional)" : "FAILED"}  ${name}`);

    results[name] = passed;

    if (!passed && !optional) failed.push(name);
  }

  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/checks.json", JSON.stringify(results));

  return failed;
};

const run = async (config: TestConfig, stage: string) => {
  if (config.checks.some(isEval)) return evaluate(config, stage).finally(() => down(stage));

  const deployment = await up(config, stage);
  let failed: ReadonlyArray<string> = [];

  try {
    failed = await check(config, deployment);
  } finally {
    if (config.keep) say(`Kept. Remove it with: bun scripts/test-deploy.ts down ${stage}`);
    else await down(stage);
  }

  if (failed.length > 0) throw new Error(`Failed: ${failed.join(", ")}`);
};

/* ---------- list and sweep ---------- */

const existing = async () => {
  const { applications, ...others } = await namesInAccount();

  return stagesIn(RESOURCE_PREFIX, [
    ...Object.values(others).flat(),
    ...applications.map(({ name }) => name),
  ]);
};

const list = async () => {
  const stages = await existing();

  if (stages.length === 0) say("No test deployment.");

  for (const stage of stages) say(`${stage}  until ${expiryOf(stage)?.toISOString() ?? "-"}`);
};

const sweep = async () => {
  const over = (await existing()).filter((stage) => (expiryOf(stage)?.getTime() ?? 0) < Date.now());

  if (over.length === 0) say("Nothing to remove.");

  const failed: Array<string> = [];

  for (const stage of over)
    try {
      await down(stage);
    } catch (error) {
      say(String(error));
      failed.push(stage);
    }

  if (failed.length > 0) throw new Error(`Not removed: ${failed.join(", ")}`);
};

/* ---------- the command ---------- */

const configOf = () => {
  const index = process.argv.indexOf("--config");
  const given = index === -1 ? "" : (process.argv[index + 1] ?? "").trim();
  const text = given === "" ? "{}" : existsSync(given) ? readFileSync(given, "utf8") : given;

  const config = Schema.decodeUnknownSync(TestConfig, { onExcessProperty: "error" })(
    JSON.parse(text),
  );

  if (startsUnclaimed(config) && (config.checks.length > 1 || config.keep))
    throw new Error("first-run needs a deployment with no owner: it runs alone, and is not kept.");

  if (config.checks.some(isEval) && (!config.checks.every(isEval) || config.keep))
    throw new Error("An eval deploys no Farstep: it runs alone, and is not kept.");

  // With the usual key in the environment, a model answers without a word in the settings.
  return (process.env["OPENROUTER_API_KEY"] ?? "") === ""
    ? config
    : { ...config, keys: { "openrouter-key": "OPENROUTER_API_KEY", ...config.keys } };
};

const main = async () => {
  const [command = "help", argument = ""] = process.argv.slice(2);

  if (guard !== "" && command === "down")
    useGuard(process.env["FARSTEP_TEST_KEY"] ?? "", accountId);
  else if (guard !== "" && (command === "list" || command === "sweep"))
    throw new Error("The test guard shows a test only its own deployment.");

  if (guard === "" && command !== "help" && (token === "" || accountId === ""))
    throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");

  // Cloudflare's names have 63 characters. A longer one is cut, and then does not say its stage.
  if (RESOURCE_PREFIX.length > 11)
    throw new Error(`FARSTEP_NAME can have 11 characters for a test, not "${STACK_NAME}".`);

  switch (command) {
    case "run": {
      const config = configOf();

      const stage = await stageFor(config.hours);

      removeOnStop(stage);

      return run(config, stage);
    }

    case "up": {
      const config = { ...configOf(), keep: true };

      const stage = await stageFor(config.hours);

      removeOnStop(stage);
      await up(config, stage);

      return;
    }

    case "down":
      return down(argument);
    case "list":
      return list();
    case "sweep":
      return sweep();
    default:
      say("commands: run, up, down <stage>, list, sweep (docs/test-deployments.md)");
  }
};

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
