import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { eventsOfLine } from "./Cli.ts";

/*
 * `chat-turn` with a CLI that acts like Claude Code: it works for a moment on a message,
 * reads the messages that came meanwhile after its step, and starts on a later one by itself.
 */
const FAKE = `
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const text = (line) => line.message.content[0].text;
const waiting = [];
let busy = false;
const start = (line) => say({ type: "command_lifecycle", state: "started", command_uuid: line.uuid });
const next = () => {
  const line = waiting.shift();
  if (line === undefined) return;
  busy = true;
  start(line);
  const read = [text(line)];
  setTimeout(() => {
    for (const more of waiting.splice(0)) { start(more); read.push(text(more)); }
    setTimeout(() => {
      say({ type: "result", result: read.join("+") });
      busy = false;
      next();
    }, 700);
  }, 700);
};
require("node:readline").createInterface({ input: process.stdin }).on("line", (raw) => {
  const line = JSON.parse(raw);
  say({ type: "command_lifecycle", state: "queued", command_uuid: line.uuid });
  waiting.push(line);
  if (!busy) next();
});
`;

const dir = mkdtempSync(join(tmpdir(), "farstep-turn-"));
const script = join(dir, "chat-turn");
const cli = join(dir, "cli.cjs");
const env = { ...process.env, FARSTEP_TURN_DIR: dir };

// Outside the package, as in the image: here Node reads a file with no extension as a module.
copyFileSync(new URL("../../workspace/bin/chat-turn", import.meta.url), script);

chmodSync(script, 0o755);

writeFileSync(cli, FAKE);

const run = (...args: ReadonlyArray<string>) =>
  spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterAll(() => {
  execFileSync(process.execPath, [script, "--end"], { env });
});

it("gives a running turn each message once, and ends it after the last answer", async () => {
  run("t1", "first", "", process.execPath, cli);
  await sleep(200);

  expect(run("--join", "t1", "m1", "during").status).toBe(0);
  expect(run("--join", "t1", "m1", "during").status).toBe(0);
  await sleep(700);
  expect(run("--join", "t1", "m2", "late").status).toBe(0);

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t1.exit")); tries++)
    await sleep(100);

  expect(run("--join", "t1", "m3", "too late").status).toBe(1);

  const lines = readFileSync(join(dir, "turn-t1.jsonl"), "utf8").trim().split("\n");

  expect(lines.map((line) => JSON.parse(line).result)).toEqual(["first+during", "late"]);
  // The first answer is not the end of the turn.
  expect(lines.map((line) => eventsOfLine(line).length)).toEqual([0, 1]);
}, 20_000);

it("takes a prompt from stdin that is too long for an argument", async () => {
  const long = "x".repeat(200_000);

  spawnSync(process.execPath, [script, "--stdin", "t2", "", process.execPath, cli], {
    env,
    encoding: "utf8",
    input: long,
  });

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t2.exit")); tries++)
    await sleep(100);

  const line = readFileSync(join(dir, "turn-t2.jsonl"), "utf8").trim();

  expect(JSON.parse(line).result).toBe(long);
}, 20_000);

it("goes on in a copy of a conversation that ends at a message", async () => {
  const says = `process.stdin.once("data", () => console.log(JSON.stringify({ type: "result", result: process.argv.slice(2).join(" ") })))`;
  const args = join(dir, "args.cjs");

  writeFileSync(args, says);
  run("t3", "go", "s1@u1", process.execPath, args);

  for (let tries = 0; tries < 80 && !existsSync(join(dir, "turn-t3.exit")); tries++)
    await sleep(100);

  const line = readFileSync(join(dir, "turn-t3.jsonl"), "utf8").trim();

  expect(JSON.parse(line).result).toBe("--resume s1 --fork-session --resume-session-at u1");
}, 20_000);
