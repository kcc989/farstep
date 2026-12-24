/**
 * Fails when a pull request changes what people use and says nothing in the changelog
 * (changelog/README.md). `bun scripts/changelog-check.ts <base>` compares HEAD with that commit.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { entryOf } from "../packages/server/src/lib/Changelog.ts";

/** What people use. A test, a doc or a script is not. */
const APPS = [
  /^packages\/(web|server|contract|design|install)\/src\//,
  /^packages\/server\/workspace\//,
  /^native\/mac\/src\//,
];

const TESTS = /\.test\.ts$/;

const NONE = /^Changelog: none\b/im;

/** Null when all is well, or what to do. */
export const missing = (
  changed: ReadonlyArray<string>,
  added: ReadonlyArray<string>,
  messages: string,
) => {
  const apps = changed.filter((path) => !TESTS.test(path) && APPS.some((app) => app.test(path)));

  if (apps.length === 0 || added.length > 0 || NONE.test(messages)) return null;

  return `This changes ${apps[0]}, but has no entry in changelog/. Say in one what a person notices (changelog/README.md). If nobody notices a difference, write the line "Changelog: none" in a commit message.`;
};

const git = (...args: ReadonlyArray<string>) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64_000_000 });

if (import.meta.main) {
  const base = process.argv[2] ?? "origin/main";

  const files = (options: ReadonlyArray<string>, paths: ReadonlyArray<string>) =>
    git("diff", "--name-only", ...options, `${base}...HEAD`, "--", ...paths)
      .split("\n")
      .filter((path) => path !== "");

  // An entry that was there can be corrected, when a change goes on over several pull requests.
  const entries = files(["--diff-filter=AM"], ["changelog"]).filter(
    (path) => entryOf(path.replace("changelog/", ""), readFileSync(path, "utf8")) !== null,
  );

  const problem = missing(files([], []), entries, git("log", "--format=%B", `${base}..HEAD`));

  if (problem !== null) {
    console.error(problem);
    process.exit(1);
  }

  console.log("changelog: ok");
}
