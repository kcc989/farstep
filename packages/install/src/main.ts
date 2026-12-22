#!/usr/bin/env node
/**
 * `npx farstep`: installs, updates and removes a person's own Farstep.
 *
 * It holds only what must happen before a checkout exists: get the code, get
 * Bun, name the copy. The deploy itself is scripts/setup.ts in that checkout,
 * so a published version of this package keeps working as the deploy changes.
 *
 * Runs on Node (npx) and Bun (bunx), with no dependencies. Each copy is a
 * checkout with its own .env in ~/.farstep/copies/<name>.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { atLeast, childEnv, nameProblem, parseEnv } from "./Copies.ts";

const HOME = process.env["FARSTEP_HOME"] || join(homedir(), ".farstep");
const COPIES = join(HOME, "copies");
const REPOSITORY = process.env["FARSTEP_REPOSITORY"] || "https://github.com/kcc989/farstep";

/** The Bun version the repository pins (package.json, packageManager). */
const BUN_VERSION = "1.4.4";
const STAGE = "prod";

const HELP = `farstep: your own Farstep, on your own Cloudflare account

  npx farstep            install a copy, or finish an install that stopped
  npx farstep list       the copies on this machine
  npx farstep update     move a copy to the newest version
  npx farstep remove     delete a copy and all its data

  --name <name>    the copy (default for an install: farstep)
  --ref <branch>   install a branch or tag in place of the newest version
  --check          run every check, but do not deploy
  --yes            ask nothing (remove always asks)
`;

const bold = (text: string) => `\x1b[1m${text}\x1b[0m`;
const say = (text = "") => console.log(text);

const fail = (text: string): never => {
  console.error(`\n${bold("✗")} ${text}`);
  process.exit(1);
};

const parse = () => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        name: { type: "string" },
        ref: { type: "string" },
        check: { type: "boolean", default: false },
        yes: { type: "boolean", short: "y", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    return fail(`${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
  }
};

const { values: options, positionals } = parse();
const canAsk = process.stdin.isTTY === true;

const ask = async (question: string) => {
  // One reader per question: a reader left open would take the input of the setup it starts.
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await reader.question(question);

  reader.close();

  return answer.trim();
};

const works = (command: string, ...args: ReadonlyArray<string>) =>
  spawnSync(command, args, { stdio: "ignore" }).status === 0;

/** Runs a step the person can watch. */
const run = (
  folder: string,
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
) => spawnSync(command, args, { cwd: folder, stdio: "inherit", env }).status === 0;

const folderOf = (name: string) => join(COPIES, name);

const envOf = (name: string) => {
  const file = join(folderOf(name), ".env");

  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : new Map<string, string>();
};

const copies = () =>
  existsSync(COPIES)
    ? readdirSync(COPIES).filter((name) => existsSync(join(folderOf(name), "package.json")))
    : [];

/** The folder of a Bun that is new enough: the person's own, else a private one under ~/.farstep. */
const bunFolder = () => {
  const own = [...(process.env["PATH"] ?? "").split(delimiter), join(homedir(), ".bun", "bin")];
  const tools = join(HOME, "tools");
  const kept = join(tools, "node_modules", ".bin");

  const find = () =>
    [...own, kept].find((folder) => {
      if (folder === "" || !existsSync(join(folder, "bun"))) return false;

      const version = spawnSync(join(folder, "bun"), ["--version"], { encoding: "utf8" });

      return version.status === 0 && atLeast(version.stdout.trim(), BUN_VERSION);
    });

  const found = find();

  if (found !== undefined) return found;

  say(`\n${bold("›")} Getting Bun ${BUN_VERSION} (kept in ${tools})`);
  mkdirSync(tools, { recursive: true });
  run(tools, "npm", [
    "install",
    "--prefix",
    tools,
    "--no-fund",
    "--no-audit",
    `bun@${BUN_VERSION}`,
  ]);

  return find() ?? fail("Could not get Bun. Install it from https://bun.sh, then try again.");
};

/** The environment for a command in a copy's checkout: that copy's settings and a Bun on the PATH. */
const environment = (name: string) => ({
  ...childEnv(process.env, envOf(name), name),
  PATH: `${bunFolder()}${delimiter}${process.env["PATH"] ?? ""}`,
});

const setup = (name: string, command: string, flags: ReadonlyArray<string>) => {
  const folder = folderOf(name);
  const env = { ...environment(name), FARSTEP_SETUP_COMMAND: command };

  say(`\n${bold("›")} Installing the packages`);

  if (!run(folder, "bun", ["install", "--frozen-lockfile"], env))
    fail("Could not install the packages. See the error above.");

  if (!run(folder, "bun", ["scripts/setup.ts", "--stage", STAGE, ...flags], env)) process.exit(1);
};

const checkName = (name: string) => {
  const problem = nameProblem(name);

  return problem === undefined ? name : fail(`"${name}" is not a usable name. ${problem}`);
};

const pickCopy = async (verb: string) => {
  const list = copies();

  if (list.length === 0) return fail(`There is no Farstep in ${COPIES}.`);

  if (options.name !== undefined)
    return list.includes(options.name)
      ? options.name
      : fail(`There is no copy named "${options.name}". You have: ${list.join(", ")}.`);

  const [only] = list;

  if (only !== undefined && list.length === 1) return only;

  if (!canAsk) return fail(`Say which copy with --name: ${list.join(", ")}.`);

  const answer = await ask(`Which copy do you want to ${verb} (${list.join(", ")})? `);

  return list.includes(answer) ? answer : fail(`There is no copy named "${answer}".`);
};

const install = async () => {
  say(`${bold("Farstep")}: install your own copy on your Cloudflare account.\n`);

  const asked =
    options.name ??
    (canAsk && !options.yes
      ? await ask("Name for this copy, used in every Cloudflare resource name [farstep]: ")
      : "");

  const name = checkName((asked || "farstep").toLowerCase());
  const folder = folderOf(name);

  if (copies().includes(name)) {
    say(`\n  Going on with ${folder}. To get the newest version, use \`npx farstep update\`.`);
  } else {
    say(`\n${bold("›")} Getting the code (into ${folder})`);
    mkdirSync(dirname(folder), { recursive: true });

    const ref = options.ref === undefined ? [] : ["--branch", options.ref];

    if (!run(COPIES, "git", ["clone", "--quiet", "--depth", "1", ...ref, REPOSITORY, folder]))
      fail("Could not get the code. See the error above.");
  }

  setup(name, `npx farstep --name ${name}`, [
    ...(options.check ? ["--check"] : []),
    ...(options.yes ? ["--yes"] : []),
  ]);

  if (options.check) return;

  say(`\n  Update it:  npx farstep update --name ${name}`);
  say(`  Remove it:  npx farstep remove --name ${name}`);
  say(`  Its settings are in ${folder}. Keep that folder.`);
};

const update = async () => {
  const name = await pickCopy("update");

  say(`\n${bold("›")} Getting the newest version of "${name}"`);

  if (!run(folderOf(name), "git", ["pull", "--ff-only", "--quiet"]))
    fail(`Could not update the code in ${folderOf(name)}. See the error above.`);

  // Every answer is in the copy's .env, so there is nothing to ask.
  setup(name, `npx farstep update --name ${name}`, [
    "--yes",
    ...(options.check ? ["--check"] : []),
  ]);
};

const remove = async () => {
  if (!canAsk) fail("`remove` deletes data, so it needs a person at a terminal.");

  const name = await pickCopy("remove");
  const folder = folderOf(name);
  const account = envOf(name).get("CLOUDFLARE_ACCOUNT_ID") ?? "";

  // Setup saves the account only when its checks pass, so without one nothing was deployed.
  if (account === "") {
    rmSync(folder, { recursive: true });
    say(`"${name}" was never deployed. Its folder is gone.`);

    return;
  }

  const env = environment(name);
  const destroy = ["alchemy", "destroy", "--stage", STAGE];

  say(`\n${bold("›")} Reading what "${name}" has in Cloudflare account ${account}`);

  if (!run(folder, "bun", ["install", "--frozen-lockfile"], env))
    fail("Could not install the packages. Nothing was deleted.");

  if (!run(folder, "bun", [...destroy, "--dry-run"], env))
    fail("Could not read what to delete. Nothing was deleted.");

  say(`\n  This deletes the Farstep whose resources start with "${name}-", in the account above:`);
  say("  its chats, projects, files, memory and stored code. You cannot undo it.");

  if ((await ask(`  Type ${bold(name)} to delete it: `)) !== name) fail("Nothing was deleted.");

  if (!run(folder, "bun", [...destroy, "--yes"], env))
    fail(`Not everything was deleted. Run \`npx farstep remove --name ${name}\` again.`);

  rmSync(folder, { recursive: true });
  say(`\n${bold("✓ Removed.")} Things you made by hand stay, such as API tokens and GitHub Apps.`);
};

const list = () => {
  const names = copies();

  if (names.length === 0) say("No Farstep on this machine. Install one: npx farstep");

  for (const name of names) {
    const env = envOf(name);
    const account = env.get("CLOUDFLARE_ACCOUNT_ID") ?? "";
    const place = account === "" ? "not set up yet" : `account ${account}`;

    say(`${bold(name)}  ${place}  ${folderOf(name)}`);
  }
};

const commands = new Map<string, () => void | Promise<void>>([
  ["install", install],
  ["update", update],
  ["remove", remove],
  ["list", list],
  ["help", () => say(HELP)],
]);

if (process.platform === "win32") fail("Run this in WSL. Windows itself is not supported yet.");

if (!works("git", "--version")) fail("git is not installed. Get it from https://git-scm.com.");

const command = commands.get(options.help ? "help" : (positionals[0] ?? "install"));

if (command === undefined) fail(`There is no command "${positionals[0]}".\n\n${HELP}`);
else await command();
