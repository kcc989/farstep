/** Names the code that was tested and the cases that tested it, so that an old result is seen. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");

const git = (tree: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", tree, ...args], { encoding: "utf8", maxBuffer: 1e9 });

const hashOf = (parts: ReadonlyArray<string>) => {
  const hash = createHash("sha256");

  for (const part of parts) hash.update(part).update("\0");

  return hash.digest("hex").slice(0, 8);
};

/** The commit of a tree, and a hash of what is not committed in its packages. */
export const revisionOf = (tree: string) => {
  const commit = git(tree, "rev-parse", "--short=12", "HEAD").trim();
  const changed = git(tree, "diff", "HEAD", "--", "packages");

  const files = git(tree, "ls-files", "--others", "--exclude-standard", "--", "packages")
    .split("\n")
    .filter((file) => file !== "" && existsSync(join(tree, file)));

  return changed === "" && files.length === 0
    ? commit
    : `${commit}+${hashOf([changed, ...files.flatMap((file) => [file, readFileSync(join(tree, file), "utf8")])])}`;
};

/** What decides the result of a suite, apart from the code that it tests. */
const SUITES = {
  offline: [
    "scripts/offline-eval/*.ts",
    "scripts/route-eval/{cases,score,tools}.ts",
    "scripts/native-eval/{tasks.ts,checks/*}",
    "scripts/agent-work/app/**/*.*",
  ],
  native: ["scripts/native-eval/{run,stand-ins,tasks}.ts", "scripts/native-eval/checks/*"],
  route: ["scripts/route-eval.ts", "scripts/route-eval/*.ts"],
};

export const suiteOf = (suite: keyof typeof SUITES) =>
  hashOf(
    SUITES[suite]
      .flatMap((pattern) => globSync(pattern, { cwd: ROOT }))
      .filter((file) => !file.endsWith(".test.ts"))
      .toSorted()
      .flatMap((file) => [file, readFileSync(join(ROOT, file), "utf8")]),
  );
