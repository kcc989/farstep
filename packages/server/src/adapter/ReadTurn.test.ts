import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as Fault from "../lib/Fault.ts";
import { HUNG_TEXT, KILLED_TEXT } from "../lib/Stalled.ts";
import { eventsOfLine, exitMessage, parseTurnRead } from "./Cli.ts";

/* `read-turn` and `stop-turn` on a real shell, with a turn whose CLI hangs. */
const dir = mkdtempSync(join(tmpdir(), "farstep-read-"));

for (const name of ["read-turn", "stop-turn", "agy-mail"]) {
  copyFileSync(new URL(`../../workspace/bin/${name}`, import.meta.url), join(dir, name));
  chmodSync(join(dir, name), 0o755);
}

const env = {
  ...process.env,
  FARSTEP_TURN_DIR: dir,
  FARSTEP_TURN_IDLE_SECONDS: "60",
};

/** As `chat-turn` gives it to the CLI, and not to `read-turn`. */
const agentEnv = { ...env, FARSTEP_AGENT: dir };

const read = (id: string) =>
  parseTurnRead(spawnSync(join(dir, "read-turn"), [id, "1"], { env, encoding: "utf8" }).stdout);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
};

/** A turn like `turn` starts: a session of its own, with a hung command in a group of its own. */
const hungTurn = (id: string) => {
  const cli = spawn(
    "setsid",
    ["sh", "-c", 'echo $$ > "$1"; sh -mc "sleep 300 & wait"', "turn", join(dir, `turn-${id}.pid`)],
    { stdio: "ignore" },
  );

  writeFileSync(join(dir, `turn-${id}.jsonl`), '{"type":"system"}\n');

  return cli;
};

it("leaves a turn alone that wrote a line lately", () => {
  const cli = hungTurn("fresh");

  expect(read("fresh")).toEqual({ lines: ['{"type":"system"}'], exit: null });
  cli.kill("SIGKILL");
});

/** A command as Claude Code runs it with "&": in a session of its own, and its shell has ended. */
const leftBuild = () => {
  const pidFile = join(dir, "build.pid");

  spawnSync("setsid", ["sh", "-c", 'sleep 300 > /dev/null 2>&1 & echo $! > "$1"', "x", pidFile], {
    env: agentEnv,
    stdio: "ignore",
  });

  return Number(readFileSync(pidFile, "utf8"));
};

it("ends a build that a hung turn left running, and nothing of another agent", () => {
  const build = leftBuild();
  const other = spawn("sleep", ["300"], { env: { ...env, FARSTEP_AGENT: "/other" } });

  writeFileSync(join(dir, "turn-left.jsonl"), "");
  utimesSync(join(dir, "turn-left.jsonl"), 1, 1);

  expect(read("left").exit).toContain("124");
  expect(alive(build)).toBe(false);
  expect(alive(other.pid ?? 0)).toBe(true);
  other.kill("SIGKILL");
});

it("ends a turn at once when its process is gone", () => {
  writeFileSync(join(dir, "turn-gone.jsonl"), "");
  writeFileSync(join(dir, "turn-gone.pid"), "99999999\n");

  const got = read("gone");

  expect(eventsOfLine(got.exit ?? "")).toMatchObject([{ error: KILLED_TEXT }]);
});

it("says at the end which messages the agent did not read", () => {
  writeFileSync(join(dir, "turn-held.jsonl"), "");
  writeFileSync(join(dir, "turn-held.exit"), "137\n");
  writeFileSync(join(dir, "turn-held.held"), '["m1"]');
  expect(eventsOfLine(read("held").exit ?? "")).toMatchObject([
    { error: KILLED_TEXT, unread: ["m1"] },
  ]);

  // As `agy-mail` has them.
  for (const kind of ["mail", "given"]) mkdirSync(join(dir, `turn-mail.${kind}`));

  writeFileSync(join(dir, "turn-mail.exit"), "137\n");
  writeFileSync(join(dir, "turn-mail.mail", "000000000000001-abc"), "hello");
  writeFileSync(join(dir, "turn-mail.given", "abc.id"), "m2");
  expect(eventsOfLine(read("mail").exit ?? "")).toMatchObject([{ unread: ["m2"] }]);
});

it("ends a turn whose log did not change for the idle time, with all it started", async () => {
  hungTurn("hung");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const pid = Number(readFileSync(join(dir, "turn-hung.pid"), "utf8"));
  const sleeper = spawnSync("pgrep", ["-s", String(pid), "sleep"], { encoding: "utf8" });
  const old = Date.now() / 1000 - 61;

  utimesSync(join(dir, "turn-hung.jsonl"), old, old);

  const got = read("hung");

  expect(got.exit).toBe('{"type":"farstep_exit","code":124}');
  expect(eventsOfLine(got.exit ?? "")).toMatchObject([
    { stopReason: "interrupted", error: HUNG_TEXT },
  ]);
  // The owner reads the cause, not the last words of the CLI.
  expect(Fault.ended(exitMessage(HUNG_TEXT, "SIGTERM"))).toMatchObject({
    hint: HUNG_TEXT,
    detail: null,
  });
  expect(alive(pid)).toBe(false);
  expect(alive(Number(sleeper.stdout.trim()))).toBe(false);
});

it("ends what a turn left running when a person stops the thread after it", async () => {
  const cli = hungTurn("left");
  const build = leftBuild();

  // The turn is over, and its CLI stays open for the build.
  await vi.waitFor(() => readFileSync(join(dir, "turn-left.pid")));
  writeFileSync(join(dir, "turn-left.exit"), "0\n");
  mkdirSync(join(dir, "chat"), { recursive: true });
  writeFileSync(join(dir, "chat", "pid"), `${cli.pid}\n`);

  spawnSync(join(dir, "stop-turn"), ["left"], { env });
  expect(alive(build)).toBe(true);

  spawnSync(join(dir, "stop-turn"), ["--open"], { env });
  expect(alive(build)).toBe(false);
  expect(alive(cli.pid ?? 0)).toBe(false);
}, 20_000);
