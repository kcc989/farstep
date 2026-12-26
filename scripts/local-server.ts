/**
 * The real Farstep server on this machine, with no cloud, no key and no cost (docs/local-server.md).
 *
 *   bun scripts/local-server.ts          start it, and leave it until Ctrl+C
 *   bun scripts/local-server.ts check    start it, run the check `smoke`, and stop it
 *
 * The Workers, Durable Objects and the web app are the code of this folder, in Cloudflare's own
 * runtime (`alchemy dev`). A model with a script answers for OpenRouter. Each start is a new, empty
 * Farstep.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { putStandIn } from "./stand-in.ts";

const OWNER = "farstep-local-owner-0123456789abcdef";
const MODEL_KEY = "sk-or-v1-farstep-stand-in";

/** The only model on offer: the stand-in speaks OpenAI's format, and the Claude models use another. */
const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const START_MS = 120_000;
const LOG = "test-results/local-server.log";

const [command = "up"] = process.argv.slice(2);

if (command !== "up" && command !== "check") {
  console.error("commands: up, check");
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

const run = async (api: string, args: ReadonlyArray<string>) => {
  const child = Bun.spawn(["bun", "scripts/acceptance.ts", ...args], {
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      FARSTEP_API: api,
      FARSTEP_TOKEN: OWNER,
      FARSTEP_MODEL_KEY: MODEL_KEY,
      FARSTEP_MODELS: MODEL,
      FARSTEP_SMOKE_PROVIDERS: "",
    },
  });

  if ((await child.exited) !== 0) throw new Error(`Failed: ${args.join(" ")}`);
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
    await run(api, ["smoke"]);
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
