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
  it("gives the output of both streams and the exit code", () => {
    const ran = run("echo 'it'\\''s' out; echo err >&2; exit 3");

    expect(ran).toMatchObject({ exitCode: 3, output: "it's out\nerr\n" });
    expect(ShellCommand.shown(ran)).toBe("```text\nit's out\nerr\n```\n\nExit code 3.");
    expect(ShellCommand.told(ran)).toContain("$ echo");
  });

  it("does not wait for a server that the command leaves behind", () => {
    const from = Date.now();

    expect(run("sleep 20 & echo started").output).toBe("started\n");
    expect(Date.now() - from).toBeLessThan(10_000);
  });

  it("keeps the start and the end of long output", () => {
    const { output } = run("echo first; seq 1 20000; echo last");

    expect(output.length).toBeLessThan(10_100);
    expect(output.startsWith("first\n") && output.endsWith("last\n")).toBe(true);
    expect(output).toContain("left out");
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

describe("the output in the chat", () => {
  it("has no colors, a safe fence, and words when it is empty", () => {
    const ran = { command: "x", exitCode: 0 };

    expect(ShellCommand.shown({ ...ran, output: "\u001B[31mred\u001B[0m\n10%\r100%\n" })).toBe(
      "```text\nred\n100%\n```",
    );
    expect(ShellCommand.shown({ ...ran, output: "```" })).toBe("````text\n```\n````");
    expect(ShellCommand.shown({ ...ran, output: "" })).toBe("No output.");
  });
});
