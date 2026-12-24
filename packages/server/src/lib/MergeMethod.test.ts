import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { gitSteps, pick } from "./MergeMethod.ts";

// These run real git many times, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const AS = "git -c user.name=Ada -c user.email=ada@example.com";

it("follows the project's choice only where the repository allows it", () => {
  const noSquash = {
    allow_squash_merge: false,
    allow_merge_commit: true,
    allow_rebase_merge: true,
  };

  expect(pick({}, [], "auto")).toBe("squash");
  expect(pick({}, [], "rebase")).toBe("rebase");
  expect(pick(noSquash, [], "auto")).toBe("merge");
  expect(pick(noSquash, [], "squash")).toBe("merge");
  expect(pick(noSquash, [{ type: "required_linear_history" }], "auto")).toBe("rebase");
  expect(
    pick(
      {},
      [{ type: "pull_request", parameters: { allowed_merge_methods: ["rebase"] } }],
      "merge",
    ),
  ).toBe("rebase");
});

/** From here on Git knows no author but the one it is given, as in the container of a merge. */
const NO_AUTHOR =
  "git config --unset user.name && git config --unset user.email && git config user.useConfigOnly true && export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1";

/** A repository whose `main` and `work` each have a commit since they parted. */
const land = (way: "squash" | "merge" | "rebase", clash: boolean) => {
  const at = mkdtempSync(join(tmpdir(), "merge-"));

  const script = [
    "exec 2>&1",
    "git init -q -b main . && git config user.name T && git config user.email t@t",
    "echo a > a && git add . && git commit -q -m first",
    "git checkout -q -b work && echo b > b && git add . && git commit -q -m one",
    `echo c > ${clash ? "a" : "c"} && git add . && git commit -q -m two`,
    "git checkout -q main && echo d >> a && git commit -q -am other",
    "git fetch -q . work",
    NO_AUTHOR,
    ...gitSteps(way, AS, "main", "'Land it'"),
    "git branch --show-current",
    "git log --first-parent --format=%s main",
  ].join("\n");

  return execFileSync("sh", ["-c", script], { cwd: at, encoding: "utf8" }).trim().split("\n");
};

it("puts a change into the branch in each way", () => {
  expect(land("squash", false)).toEqual(["main", "Land it", "other", "first"]);
  expect(land("merge", false)).toEqual(["main", "Land it", "other", "first"]);
  expect(land("rebase", false)).toEqual(["main", "two", "one", "other", "first"]);
});

it("squashes a branch that a rebase would make conflict again", () => {
  const at = mkdtempSync(join(tmpdir(), "merge-"));

  const script = [
    "exec 2>&1",
    "git init -q -b main . && git config user.name T && git config user.email t@t",
    "echo a > a && git add . && git commit -q -m first",
    "git checkout -q -b work && echo mine > a && git commit -q -am one",
    "git checkout -q main && echo theirs > a && git commit -q -am other",
    "git checkout -q work && git merge -q main >/dev/null; echo both > a && git commit -q -am fixed",
    "git checkout -q main && git fetch -q . work",
    NO_AUTHOR,
    ...gitSteps("rebase", AS, "main", "'Land it'"),
    "cat a && git log --format=%s main",
  ].join("\n");

  expect(
    execFileSync("sh", ["-c", script], { cwd: at, encoding: "utf8" }).trim().split("\n"),
  ).toEqual(["both", "Land it", "other", "first"]);
});

it.each(["squash", "merge", "rebase"] as const)("stops a %s that conflicts", (way) => {
  expect(() => land(way, true)).toThrow(expect.objectContaining({ status: 4 }));
});
