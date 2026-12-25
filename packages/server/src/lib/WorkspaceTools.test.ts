import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  commandScript,
  commandText,
  editScript,
  endCommandScript,
  globScript,
  leftOutIn,
  readScript,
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

  it("can end a server by its name, and not itself", () => {
    const out = sh(
      scriptOf('pkill -f "no-such-server-$((40 + 2)).js|no-such-server"; echo "code $?"'),
    );

    expect(out).toEqual({ exitCode: 0, output: "code 1\n" });
  });

  it("does not wait for a server that it leaves in the background", () => {
    const from = Date.now();

    expect(sh(scriptOf("sleep 20 & echo started")).output).toBe("started\n");
    expect(Date.now() - from).toBeLessThan(5000);
  });

  it("ends at its time limit, and says how to go on", () => {
    const out = sh(scriptOf("echo up; sleep 20", 1));

    expect(commandText(out, 1)).toMatch(/^exit 124\nup\n[\s\S]*Stopped after 1 seconds/);
  });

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

  it("does not start when its end came first", () => {
    const id = crypto.randomUUID();

    sh(endCommandScript(id));

    expect(sh(commandScript(id, "echo started")).output).toBe("");
  });

  it("names the file with the whole of a long output", () => {
    const { output } = sh(scriptOf("seq 1 20000"));
    const file = /whole output is in (\S+)\]/.exec(output)?.[1] ?? "";

    expect(output.startsWith("1\n2\n")).toBe(true);
    expect(output.endsWith("20000\n")).toBe(true);
    expect(readFileSync(file, "utf8").split("\n")).toHaveLength(20_001);
    expect(leftOutIn(commandText({ exitCode: 0, output }))?.log).toBe(file);
  });
});

describe("finding files", () => {
  it("takes the patterns that models write", () => {
    const top = mkdtempSync(join(tmpdir(), "glob-"));

    mkdirSync(join(top, "src/lib"), { recursive: true });
    mkdirSync(join(top, "node_modules/x"), { recursive: true });

    for (const name of ["README.md", "src/a.ts", "src/lib/b.ts", "node_modules/x/c.ts"])
      writeFileSync(join(top, name), "");

    const found = (pattern: string) =>
      sh(globScript(pattern, top))
        .output.trim()
        .split("\n")
        .map((path) => path.replace(`${top}/`, ""));

    expect(found("**/*")).toEqual(["README.md", "src/a.ts", "src/lib/b.ts"]);
    expect(found("*.ts")).toEqual(["src/a.ts", "src/lib/b.ts"]);
    expect(found("src/*.ts")).toEqual(["src/a.ts"]);
    expect(found("**/*.{md,js}")).toEqual(["README.md"]);
    expect(found("*/*")).toEqual(["src/a.ts"]);
    expect(sh(readScript(top)).output).toContain("README.md\nnode_modules/\nsrc/");
  });
});

describe("reading a file", () => {
  it("numbers the lines and says how to read on", () => {
    const path = fileWith("a\nb\nc\nd\n");

    expect(sh(readScript(path)).output).toBe("     1\ta\n     2\tb\n     3\tc\n     4\td\n");
    expect(sh(readScript(path, 2, 2)).output).toBe(
      "     2\tb\n     3\tc\n\n[Lines 2 to 3 of 4. Read on with offset 4.]\n",
    );
  });

  it("fails for a file that is not there", () => {
    expect(sh(readScript("/none/x.ts"))).toEqual({
      exitCode: 1,
      output: "There is no file /none/x.ts.\n",
    });
  });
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

  it("shows the lines that differ only in their spaces", () => {
    const path = fileWith("if (a) {\n\treturn b;\n}\n");
    const { exitCode, output } = sh(editScript(path, "  return b;", "return c;", false));

    expect(exitCode).toBe(1);
    expect(output).toContain("lines 2 to 2, which are:\n\treturn b;");
  });
});
