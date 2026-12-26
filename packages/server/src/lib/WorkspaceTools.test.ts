import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  awaitCommandsScript,
  commandScript,
  commandText,
  editScript,
  endCommandScript,
  thenTypeErrors,
  endedIn,
} from "./WorkspaceTools.ts";

/** As `Box.sh` runs a script. */
const sh = (script: string) => {
  const out = spawnSync("sh", ["-c", script], { encoding: "utf8" });

  return { exitCode: out.status ?? -1, output: `${out.stdout}${out.stderr}` };
};

const scriptOf = (command: string, asked?: number) =>
  commandScript(crypto.randomUUID(), command, asked);

const fileWith = (text: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "tools-")), "it's a file.ts");

  writeFileSync(path, text);

  return path;
};

describe("a command", () => {
  it("runs in bash and keeps its exit code", () => {
    expect(sh(scriptOf(`[[ "it's" == it* ]] && echo {a,b}; exit 3`))).toEqual({
      exitCode: 3,
      output: "a b\n",
    });
  });

  it("ends at its time limit, and says how to go on", () => {
    const out = sh(scriptOf("echo up; sleep 20", 1));

    expect(commandText(out, 1)).toMatch(/^exit 124\nup\n[\s\S]*Stopped after 1 seconds/);
  });

  it("tells how it ended to an agent that did not wait, also when it was cut off", () => {
    const id = crypto.randomUUID();
    const lost = crypto.randomUUID();

    spawn("sh", ["-c", commandScript(id, "sleep 1; echo up; exit 3")], { stdio: "ignore" });
    // It has a file, or it would be the lost one.

    while (!existsSync(`/tmp/running-${id}`)) sh("sleep 0.05");

    expect(endedIn(sh(awaitCommandsScript([id])).output)).toEqual({
      id,
      exitCode: 3,
      output: "up\n",
    });
    expect(endedIn(sh(awaitCommandsScript([lost])).output)).toMatchObject({ exitCode: null });
  }, 15_000);

  it("is ended with what it started, and leaves the servers of earlier commands", async () => {
    const folder = mkdtempSync(join(tmpdir(), "ends-"));
    const server = Number(sh(scriptOf("sleep 30 & echo $!")).output);
    const id = crypto.randomUUID();

    // The child ignores the polite signal, in a group of its own.
    const stubborn = `set -m; bash -c 'trap "" TERM; touch ${folder}/up; sleep 4; touch ${folder}/late' & wait`;
    const run = spawn("sh", ["-c", commandScript(id, stubborn)], { stdio: "ignore" });
    const over = new Promise((resolve) => run.on("exit", resolve));

    await expect.poll(() => existsSync(`${folder}/up`), { timeout: 5000 }).toBe(true);
    sh(endCommandScript(id));
    await over;
    await new Promise((resolve) => setTimeout(resolve, 2500));

    expect(existsSync(`${folder}/late`)).toBe(false);
    expect(() => process.kill(server, 0)).not.toThrow();
    process.kill(server);
  }, 15_000);
});

describe("an edit", () => {
  it("changes one place, with any characters", () => {
    const path = fileWith(`const a = "x";\r\n// é 🎉 \\n\n`);

    expect(sh(editScript(path, `"x";\r\n// é 🎉 \\n`, `'$HOME' + "PY"`, false)).exitCode).toBe(0);
    expect(readFileSync(path, "utf8")).toBe(`const a = '$HOME' + "PY"\n`);
  });

  it("leaves a file alone when the text is there twice, unless all are meant", () => {
    const path = fileWith("a\nb\na\n");

    expect(sh(editScript(path, "a", "c", false))).toEqual({
      exitCode: 1,
      output: expect.stringContaining("2 times, at lines 1, 3"),
    });
    expect(sh(editScript(path, "a", "c", true)).output).toBe("Changed 2 places.\n");
    expect(readFileSync(path, "utf8")).toBe("c\nb\nc\n");
  });
});

describe("the check of types after a change", () => {
  it("leaves a failed change failed, and never fails a good one", () => {
    const path = fileWith("const a = 1;\n");
    const change = (from: string) => sh(thenTypeErrors(path, editScript(path, from, "2", false)));

    expect(change("3").exitCode).toBe(1);
    expect(change("1")).toEqual({ exitCode: 0, output: "Changed 1 place.\n" });
  });
});
