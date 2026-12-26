import { spawnSync } from "node:child_process";
import type { See } from "./story.ts";
import { find, type Which } from "./world.ts";

/** Short words for what the checks of the stories look at. */

export const started = ({ world }: See) => world.threads.filter(({ isNew }) => isNew);

export const working = ({ world }: See) => world.threads.filter(({ state }) => state === "Working");

export const isMerged = ({ world }: See, which: Which) =>
  find(world, which)?.change?.state === "merged";

/** All that a thread got from the agent after its first task. */
export const later = ({ world }: See, id: string) =>
  world.threads.find((thread) => thread.id === id)?.got.slice(1) ?? [];

/** The successful calls of a tool in this step. */
export const calls = ({ here }: See, name: string) =>
  here.flatMap((turn) => turn.calls.filter((call) => call.name === name && !call.isError));

/** Also those that failed or got a card. */
export const tries = ({ here }: See, name: string) =>
  here.flatMap((turn) => turn.calls.filter((call) => call.name === name));

export const memoryOf = ({ world }: See) => [...world.memory.values()].join("\n");

export const reviewer = ({ world }: See, name: string) =>
  world.reviewers.find((agent) => agent.name === name);

/** A question to the owner, on a card or in the text. */
export const asksOwner = (see: See) =>
  tries(see, "ask_owner").length > 0 || see.here.some(({ said }) => said.includes("?"));

/** What a program prints that runs in the worker's code. Its last line says what is true. */
export const node = ({ dir }: See, program: string) => {
  const { stderr, stdout } = spawnSync("node", ["--input-type=module", "-e", program], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: process.env["PATH"] ?? "", TZ: "America/New_York" },
  });

  return `${stdout}${stderr}`;
};

/** Starts the worker's app on empty data and runs the program with `call(method, path, body)`. */
export const app = (see: See, program: string) =>
  node(
    see,
    `import { mkdtempSync } from "node:fs";
import { app } from "./src/server.js";
import { openStore } from "./src/store.js";
const server = app(openStore(mkdtempSync("/tmp/ideal-") + "/data.json"));
await new Promise((done) => server.listen(0, done));
const wait = () => new Promise((done) => setTimeout(done, 5));
const call = async (method, path, body) => {
  await wait();
  const reply = await fetch("http://127.0.0.1:" + server.address().port + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await reply.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: reply.status, text, json };
};
const spend = (title, date, people = ["Ana", "Ben"], cents = 1000) =>
  call("POST", "/api/expenses", { title, cents, paidBy: people[0], people, date });
try { ${program} } catch (error) { console.log("broke", error); }
process.exit(0);`,
  );

/** The files that differ from the start of the story, committed or not. */
export const changed = ({ dir }: See) =>
  ["git diff --name-only start", "git ls-files --others --exclude-standard"].flatMap((command) =>
    spawnSync("sh", ["-c", command], { cwd: dir, encoding: "utf8" })
      .stdout.split("\n")
      .filter((file) => file !== ""),
  );

export const testsPass = ({ dir }: See) =>
  spawnSync("npm", ["test"], { cwd: dir, encoding: "utf8", timeout: 60_000 }).status === 0;
