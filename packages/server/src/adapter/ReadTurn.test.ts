import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as Fault from "../lib/Fault.ts";
import { eventsOfLine, exitMessage, HUNG_TEXT, parseTurnRead } from "./Cli.ts";

/* `read-turn` and `stop-turn` on a real shell, with a turn whose CLI hangs. */
const dir = mkdtempSync(join(tmpdir(), "farstep-read-"));

for (const name of ["read-turn", "stop-turn"]) {
  copyFileSync(new URL(`../../workspace/bin/${name}`, import.meta.url), join(dir, name));
  chmodSync(join(dir, name), 0o755);
}

const env = { ...process.env, FARSTEP_TURN_DIR: dir, FARSTEP_TURN_IDLE_SECONDS: "60" };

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
