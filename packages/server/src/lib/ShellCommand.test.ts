import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as ShellCommand from "./ShellCommand.ts";

/** The scripts with their files in a folder of this test. */
const dir = mkdtempSync(join(tmpdir(), "shell-"));
const here = (script: string) => script.replaceAll("/var/farstep/", `${dir}/`);

const run = (command: string) => {
  const out = spawnSync("sh", ["-c", here(ShellCommand.run(command))], { encoding: "utf8" });

  return { command, exitCode: out.status ?? -1, output: out.stdout };
};

const hasSetsid = spawnSync("sh", ["-c", "command -v setsid && command -v timeout"]).status === 0;

describe.runIf(hasSetsid)("a command by the owner", () => {
  it("does not wait for a server that the command leaves behind", () => {
    const from = Date.now();

    expect(run("sleep 20 & echo started").output).toBe("started\n");
    expect(Date.now() - from).toBeLessThan(10_000);
  });

  it("stops with all that it started", async () => {
    const flag = join(dir, "late");

    mkdirSync(dir, { recursive: true });

    const child = spawn("sh", ["-c", here(ShellCommand.run(`(sleep 2; touch ${flag}) & wait`))]);
    const ended = new Promise((resolve) => child.on("exit", resolve));

    await new Promise((resolve) => setTimeout(resolve, 500));
    execFileSync("sh", ["-c", here(ShellCommand.STOP)]);

    expect(await ended).not.toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(existsSync(flag)).toBe(false);
  });
});
