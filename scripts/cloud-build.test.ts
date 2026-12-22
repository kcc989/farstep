import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { contextFiles, contextTag } from "./cloud-build.ts";

describe("the build context", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "farstep-context-"));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "Dockerfile"), "FROM a\n");
    writeFileSync(join(root, "bin", "turn"), "#!/bin/sh\n");
    chmodSync(join(root, "bin", "turn"), 0o755);
  });

  afterEach(() => rmSync(root, { recursive: true }));

  it("keeps paths and the executable bit, and leaves out Finder files", () => {
    writeFileSync(join(root, "bin", ".DS_Store"), "x");

    expect(contextFiles(root).map(({ path, mode }) => [path, mode])).toEqual([
      ["Dockerfile", 0o644],
      ["bin/turn", 0o755],
    ]);
  });

  it("gives a new tag only when a file changes", () => {
    const tag = contextTag(contextFiles(root));

    expect(contextTag(contextFiles(root))).toBe(tag);
    writeFileSync(join(root, "Dockerfile"), "FROM b\n");
    expect(contextTag(contextFiles(root))).not.toBe(tag);
  });
});
