import type { Repository } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import * as WorkflowPush from "./WorkflowPush.ts";
import * as WorkTree from "./WorkTree.ts";

const root = mkdtempSync(join(tmpdir(), "farstep-workflows-"));

afterAll(() => {
  rmSync(root, { recursive: true });
});

const repo: Repository = { slug: "acme/app", defaultBranch: "main" };

const place: WorkTree.Place = { repo, dir: "app", first: true };

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@b.c", ...args], {
    cwd: join(root, "app"),
    encoding: "utf8",
  }).trim();

const write = (path: string, text: string) => {
  const full = join(root, "app", path);

  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
};

const commit = () => {
  git("add", "-A");
  git("commit", "-q", "-m", "x");

  return git("rev-parse", "HEAD");
};

const shell = (script: string) =>
  execFileSync("bash", ["-c", script.replaceAll("/workspace/", `${root}/`)], { encoding: "utf8" });

const CI = ".github/workflows/ci.yml";

const trees = (head: string) => shell(WorkTree.workflowTrees(place, "main", head));

const read = (head: string, output: string) =>
  Effect.runPromise(WorkflowPush.filesAt(head, output));

it("reads workflow files only when the hash of the commit proves them", async () => {
  mkdirSync(join(root, "app"));
  git("init", "-q", "-b", "main");
  write("a.txt", "a");
  write(CI, "on: push\n");
  write(".github/workflows/old.yml", "on: push\n# old\n");

  const first = commit();

  write(CI, "on: push\n# é\n");

  const second = commit();

  const before = await read(first, trees(first));
  const after = await read(second, trees(second));

  if (before === null || after === null) throw new Error("The files were not read.");

  expect(WorkflowPush.changedFrom([before], after)).toEqual([CI]);

  const hash = after.get(CI) ?? "";
  const printed = shell(WorkTree.blobs(place, "main", [hash], 100));

  expect(await Effect.runPromise(WorkflowPush.textsOf([hash], printed))).toEqual([
    "on: push\n# é\n",
  ]);

  // What a program in the workspace could print in place of the real commit.
  expect(await read(second, trees(first))).toBeNull();

  const mixed = [...trees(second).split("\n").slice(0, 3), trees(first).split("\n")[3]].join("\n");

  expect(await read(second, mixed)).toBeNull();
  expect(
    await Effect.runPromise(
      WorkflowPush.textsOf(
        [hash],
        shell(WorkTree.blobs(place, "main", [before.get(CI) ?? ""], 100)),
      ),
    ),
  ).toBeNull();

  // Cut short: the rest is not read, so it is not known.
  expect(
    await Effect.runPromise(
      WorkflowPush.textsOf([hash], shell(WorkTree.blobs(place, "main", [hash], 3))),
    ),
  ).toBeNull();

  git("rm", "-rq", ".github");

  const none = commit();
  const gone = await read(none, trees(none));

  expect(gone?.size).toBe(0);
  expect(WorkflowPush.changedFrom([after], gone ?? after)).toEqual([
    CI,
    ".github/workflows/old.yml",
  ]);
});

it("takes newer work of the default branch as no change, and a mix with new text as one", () => {
  const main = new Map([["a", "2"]]);

  const own = new Map([
    ["a", "1"],
    ["b", "1"],
  ]);

  expect(WorkflowPush.changedFrom([main, own], new Map([...main, ["b", "1"]]))).toEqual([]);
  expect(WorkflowPush.changedFrom([main, own], new Map([["a", "3"]]))).toEqual(["a"]);
});

it("shows every line of both files to the models, also one behind an odd line end", () => {
  expect(WorkflowPush.marked("a\nb\nc\n", "a\nx\nc\n# y\rz\n")).toBe(
    ["  a", "- b", "+ x", "  c", "+ # y", "+ z"].join("\n"),
  );
});
