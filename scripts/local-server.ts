/**
 * The real Farstep server on this machine, with no cloud, no key and no cost (docs/local-server.md).
 *
 *   bun scripts/local-server.ts          start it, and leave it until Ctrl+C
 *   bun scripts/local-server.ts check    start it, run its checks, and stop it
 *   … check agents, … check backup       only one part of the checks, as each job of CI does
 *
 * The Workers, Durable Objects and the web app are the code of this folder, in Cloudflare's own
 * runtime (`alchemy dev`). A model with a script answers for OpenRouter. Each start is a new, empty
 * Farstep.
 */
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putArtifacts } from "./local-server/artifacts.ts";
import { putStandIn } from "./stand-in.ts";

const OWNER = "farstep-local-owner-0123456789abcdef";
const MODEL_KEY = "sk-or-v1-farstep-stand-in";

/** The only model on offer: the stand-in speaks OpenAI's format, and the Claude models use another. */
const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const START_MS = 120_000;
const LOG = "test-results/local-server.log";

const [command = "up", part = "all"] = process.argv.slice(2);

if ((command !== "up" && command !== "check") || !["all", "agents", "backup"].includes(part)) {
  console.error("commands: up, check, check agents, check backup");
  process.exit(1);
}

process.chdir(`${import.meta.dirname}/..`);

mkdirSync("test-results", { recursive: true });

mkdirSync(".alchemy", { recursive: true });

/** Each start removes the data of the last one, so two at a time would break each other. */
const LOCK = ".alchemy/local-server.pid";

const runs = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const other = existsSync(LOCK) ? Number(readFileSync(LOCK, "utf8")) : 0;

if (other > 0 && runs(other)) {
  console.error(`A local server of this folder runs already (process ${other}). Stop it first.`);
  process.exit(1);
}

writeFileSync(LOCK, String(process.pid));

writeFileSync(LOG, "");

for (const old of [".alchemy/state/Farstep/local", ".alchemy/local"])
  rmSync(old, { recursive: true, force: true });

const home = mkdtempSync(join(tmpdir(), "farstep-local-"));
const putBack = putStandIn(MODEL_KEY);
const stopArtifacts = putArtifacts(join(home, "artifacts"));

/**
 * A Docker with no containers and no images. An object that can have a workspace asks for its
 * container when it wakes, also when it never starts one. The real image takes minutes to build.
 */
const docker = Bun.serve({
  unix: join(home, "docker.sock"),
  fetch: () => Response.json({ message: "The local server has no workspaces." }, { status: 404 }),
});

const server = Bun.spawn(
  ["bun", "node_modules/alchemy/bin/alchemy.js", "dev", "--stage", "local"],
  {
    stdio: ["ignore", Bun.file(LOG), Bun.file(LOG)],
    // Nothing of the person's own settings: a `.env` or a token there belongs to a real deployment.
    env: {
      PATH: process.env["PATH"],
      HOME: home,
      CI: "true",
      BUN_OPTIONS: `--preload=${import.meta.dirname}/local-server/no-cloud.ts`,
      ALCHEMY_TELEMETRY_DISABLED: "1",
      CLOUDFLARE_ACCOUNT_ID: "0".repeat(32),
      CLOUDFLARE_API_TOKEN: "none",
      FARSTEP_STATE: "local",
      FARSTEP_NAME: "Farstep",
      FARSTEP_ACCESS: "off",
      FARSTEP_DOMAIN: "",
      FARSTEP_API_DOMAIN: "",
      FARSTEP_CLAIM_CODE: "",
      FARSTEP_WORKSPACE_IMAGE: "none",
      FARSTEP_SANDBOX_IMAGE: "none",
      DOCKER_BIN: "true",
      DOCKER_HOST: `unix://${join(home, "docker.sock")}`,
    },
  },
);

let stopped = false;

const stop = async (code: number) => {
  if (stopped) return;

  stopped = true;
  server.kill("SIGINT");

  const killed = setTimeout(() => server.kill("SIGKILL"), 10_000);

  await server.exited;
  clearTimeout(killed);
  await docker.stop(true);
  putBack();
  await stopArtifacts();
  rmSync(LOCK, { force: true });
  rmSync(home, { recursive: true, force: true });
  process.exit(code);
};

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop(130));

/** The addresses, from the last lines that Alchemy writes. */
const started = async () => {
  for (const end = Date.now() + START_MS; Date.now() < end; await Bun.sleep(250)) {
    const [, api, web] =
      /\{ api: '([^']+)', web: '([^']+)' \}/.exec(readFileSync(LOG, "utf8")) ?? [];

    if (api !== undefined && web !== undefined) return { api, web };

    if (server.exitCode !== null) break;
  }

  throw new Error("The server did not start.");
};

const run = async (
  api: string,
  args: ReadonlyArray<string>,
  more: Readonly<Record<string, string>> = {},
) => {
  // A script of its own, or a check of the acceptance runs.
  const script = args[0]?.endsWith(".ts") === true ? [] : ["scripts/acceptance.ts"];

  const child = Bun.spawn(["bun", ...script, ...args], {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      FARSTEP_API: api,
      FARSTEP_TOKEN: OWNER,
      FARSTEP_MODEL_KEY: MODEL_KEY,
      FARSTEP_MODELS: MODEL,
      FARSTEP_SMOKE_PROVIDERS: "",
      ...more,
    },
  });

  if ((await child.exited) !== 0) throw new Error(`Failed: ${args.join(" ")}`);
};

const holds = (path: string, words: string) => readFileSync(path).includes(words);

/**
 * A key that a person gave to an agent's question is nowhere to read: not in what the model was sent,
 * not in the log, and not in a file of the server's storage, where it is only encrypted.
 */
const checkSecret = async (api: string) => {
  const key = `canary${crypto.randomUUID().replaceAll("-", "")}`;
  const typed = `typed${crypto.randomUUID().replaceAll("-", "")}`;

  await run(api, ["secret"], { FARSTEP_KEY_GIVEN: key, FARSTEP_KEY_TYPED: typed });

  const files = readdirSync(".alchemy/local", { recursive: true, encoding: "utf8" })
    .map((name) => join(".alchemy/local", name))
    .filter((path) => statSync(path).isFile());

  // The search can see what it looks at: the name of the key is in the storage, and the news of it in the log.
  if (!files.some((path) => holds(path, "FARSTEP_CHECK_KEY")))
    throw new Error("secret: the storage was not found, so the check says nothing");

  if (
    !readFileSync(LOG, "utf8")
      .split("\n")
      .some(
        (line) =>
          line.includes("MODEL-WAS-SENT") &&
          line.includes("The owner added the secret FARSTEP_CHECK_KEY"),
      )
  )
    throw new Error("secret: what the model was sent is not in the log, so the check says nothing");

  for (const words of [key, typed])
    for (const path of [LOG, ...files])
      if (holds(path, words)) throw new Error(`secret: the key can be read in ${path}`);

  console.log(`secret: the key is not in the log, the model's messages or ${files.length} files`);
};

/** A restore that ended without its last step left the deployment closed: the next call opens it. */
const checkOpens = async (api: string) => {
  const root = ".alchemy/local";
  const folder = readdirSync(root).find((name) => name.endsWith("-Users")) ?? "";

  for (const name of readdirSync(join(root, folder)).filter((file) => /^\w+\.sqlite$/.test(file))) {
    if (name === "metadata.sqlite") continue;

    const people = new Database(join(root, folder, name));

    people.run("PRAGMA busy_timeout = 3000");
    people.run(`insert or replace into "setting" ("key", "value") values ('restoring', '1')`);

    const { status } = await fetch(`${api}/push`, {
      headers: { authorization: `Bearer ${OWNER}` },
    });

    const left = people.query(`select * from "setting" where "key" = 'restoring'`).all().length;

    people.close();

    if (status !== 200 || left > 0)
      throw new Error(`backup: closed with no restore, and it stays so (HTTP ${status})`);

    return console.log("backup: a deployment that is closed with no restore opens again");
  }

  throw new Error("backup: the storage of the people was not found");
};

try {
  const { api, web } = await started();

  const claimed = await fetch(`${api}/claim`, {
    method: "POST",
    headers: { authorization: `Bearer ${OWNER}` },
  });

  if (!claimed.ok) throw new Error(`The server could not be claimed: HTTP ${claimed.status}`);

  await run(api, ["key"]);

  if (command === "check") {
    if (part !== "backup") {
      await run(api, ["smoke"]);
      await run(api, ["resolved"]);
      await run(api, ["fallback"]);
      await run(api, ["signed-out"]);
      await run(api, ["workflow"]);
      await checkSecret(api);
    }

    // Last: a restore replaces all that is there.
    if (part !== "agents") {
      await run(api, ["scripts/backup-check.ts"]);
      await checkOpens(api);
    }

    await stop(0);
  }

  console.log(`\n  App    ${web}\n  Api    ${api}\n  Token  ${OWNER}\n  Log    ${LOG}\n`);
  await server.exited;
  throw new Error("The server stopped.");
} catch (error) {
  if (!stopped) {
    console.error(`${String(error)}\nThe end of ${LOG}:\n`);

    const lines = readFileSync(LOG, "utf8")
      .split("\n")
      .filter((line) => !/^\s+at /.test(line));

    console.error(lines.slice(-60).join("\n"));
  }

  await stop(1);
}
