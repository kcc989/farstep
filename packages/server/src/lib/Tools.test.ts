import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOLS, writeTools } from "./Tools.ts";

const SOURCE = join(import.meta.dirname, "../../workspace");

const write = (dir: string) => {
  const [command = "", ...args] = writeTools(dir);

  execFileSync(command, args);
};

describe("the scripts of a workspace", () => {
  it("has every script of the folder", () => {
    const files = ["bin", "browser"].flatMap((folder) =>
      readdirSync(join(SOURCE, folder)).map((name) => `${folder}/${name}`),
    );

    expect(Object.keys(TOOLS).toSorted()).toEqual(files.toSorted());
  });

  it("writes them as they are, ready to run", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "tools-")), "farstep");

    write(dir);

    for (const path of Object.keys(TOOLS)) {
      expect(readFileSync(join(dir, path), "utf8")).toBe(readFileSync(join(SOURCE, path), "utf8"));
      expect(statSync(join(dir, path)).mode & 0o111).not.toBe(0);
    }
  });

  it("replaces an old script, and leaves the others alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "tools-"));

    write(dir);

    const same = statSync(join(dir, "bin/read-turn")).ino;

    writeFileSync(join(dir, "bin/turn"), "old");
    write(dir);

    expect(readFileSync(join(dir, "bin/turn"), "utf8")).toBe(TOOLS["bin/turn"]);
    expect(statSync(join(dir, "bin/read-turn")).ino).toBe(same);
    expect(readdirSync(join(dir, "bin")).filter((name) => name.includes(".new."))).toEqual([]);
  });

  it("fits in the arguments of one command", () => {
    // Linux: 128 KiB for one argument, with its end.
    for (const text of Object.values(TOOLS))
      expect(new TextEncoder().encode(text).byteLength).toBeLessThan(128 * 1024);
  });
});
