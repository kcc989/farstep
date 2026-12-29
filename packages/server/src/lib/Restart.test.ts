import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { entrypoint } from "./Box.ts";
import * as Restart from "./Restart.ts";

const MINUTE = 60_000;

const at = (now: number, savedAt: number, stoppingAt: number | null) =>
  Restart.next({
    now: now * MINUTE,
    savedAt: savedAt * MINUTE,
    stoppingAt: stoppingAt === null ? null : stoppingAt * MINUTE,
  });

it("saves long work, and moves it after a save before Cloudflare ends the workspace", () => {
  expect(at(9, 0, null)).toBe("wait");
  expect(at(10, 0, null)).toBe("save");
  // The warning came after the last save.
  expect(at(5, 4, 4.5)).toBe("save");
  expect(at(6, 5, 4.5)).toBe("wait");
  expect(at(7, 5, 4.5)).toBe("save");
  // The platform waits 15 minutes.
  expect(at(16.5, 16, 4.5)).toBe("move");
});

it("keeps a workspace up after the warning, and notes when it came", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "farstep-stop-")), "stopping");
  const [command = "", ...args] = entrypoint(file);
  // A group of its own, so that the `sleep` it starts ends with it.
  const first = spawn(command, args, { detached: true, stdio: "ignore" });

  try {
    execFileSync("sleep", ["0.3"]);
    first.kill("SIGTERM");

    for (let tries = 0; !existsSync(file) && tries < 50; tries++)
      await new Promise((done) => setTimeout(done, 50));

    expect(existsSync(file)).toBe(true);
    expect(first.exitCode).toBeNull();
    expect(first.signalCode).toBeNull();
  } finally {
    if (first.pid !== undefined) process.kill(-first.pid, "SIGKILL");
  }
});
