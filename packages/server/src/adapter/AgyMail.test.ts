import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";

/* `agy-mail` as the hook of the Antigravity CLI. The real CLI runs it in scripts/agent-check.ts. */

let dir = "";
let script = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "farstep-mail-"));
  // Outside the package, as in the image: here Node reads a file with no extension as a module.
  script = join(dir, "agy-mail");
  copyFileSync(new URL("../../workspace/bin/agy-mail", import.meta.url), script);
  mkdirSync(join(dir, "logs"));
  mkdirSync(join(dir, "messages"));
});

const env = () => ({ ...process.env, FARSTEP_TURN_DIR: dir, FARSTEP_TURN: "t1" });

const give = (message: string, text: string) =>
  spawnSync(process.execPath, [script, "--join", "t1", message, text], { env: env() }).status;

interface HookFields {
  readonly conversationId?: string;
  readonly fullyIdle?: boolean;
}

const inputOf = (hookEventName: string, more: HookFields = {}) =>
  JSON.stringify({
    hookEventName,
    conversationId: "c1",
    rootConversationId: "c1",
    transcriptPath: join(dir, "logs/transcript.jsonl"),
    ...more,
  });

/** The messages that the turn took and its agent did not read. */
const held = () =>
  spawnSync(process.execPath, [script, "--held", "t1"], {
    env: env(),
    encoding: "utf8",
  }).stdout.trim();

const hook = (hookEventName: string, more?: HookFields) =>
  spawnSync(process.execPath, [script], {
    env: env(),
    input: inputOf(hookEventName, more),
    encoding: "utf8",
  }).stdout.trim();

/** The Stop hook while something runs in the background. */
const rest = () => {
  const child = spawn(process.execPath, [script], { env: env() });
  let out = "";

  child.stdout.on("data", (data) => (out += String(data)));
  child.stdin.end(inputOf("Stop", { fullyIdle: false }));

  return new Promise<string>((resolve) => child.on("close", () => resolve(out.trim())));
};

const MESSAGE = '{"injectSteps":[{"userMessage":"hello"}]}';

it("gives a message once, only to the main agent, and takes none after the end", () => {
  hook("PreInvocation");
  expect(give("m1", "hello")).toBe(0);
  expect(give("m1", "hello")).toBe(0);
  expect(hook("PreInvocation", { conversationId: "helper" })).toBe("{}");

  expect(held()).toBe('["m1"]');

  // It came after the last look: the turn must not end without it.
  expect(hook("Stop", { fullyIdle: true })).toContain('"continue"');
  expect(hook("PreInvocation")).toBe(MESSAGE);
  expect(held()).toBe("[]");
  expect(hook("PreInvocation")).toBe("{}");
  expect(give("m1", "hello")).toBe(0);

  expect(hook("Stop", { fullyIdle: true })).toBe("{}");
  expect(give("m2", "too late")).toBe(1);
}, 20_000);

it("rests until a message comes or the background work ends", async () => {
  hook("PreInvocation");

  const first = rest();

  expect(give("m1", "hello")).toBe(0);
  expect(await first).toContain('"continue"');
  expect(hook("PreInvocation")).toBe(MESSAGE);

  const second = rest();

  await new Promise((resolve) => setTimeout(resolve, 1000));
  writeFileSync(join(dir, "messages/ended.json"), "{}");
  expect(await second).toBe("{}");
  expect(existsSync(join(dir, "turn-t1.mail"))).toBe(true);
}, 20_000);
