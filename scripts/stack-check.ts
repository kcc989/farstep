/**
 * Stack check: fails when the repo holds a file or dependency the spec forbids,
 * or the banned vocabulary word.
 */
import { readFileSync } from "node:fs";
import { Glob } from "bun";
import * as Schema from "effect/Schema";

const forbiddenFiles = [
  "**/wrangler.toml",
  "**/wrangler.json",
  "**/wrangler.jsonc",
  "**/.eslintrc*",
  "**/eslint.config.*",
  "**/.prettierrc*",
  "**/prettier.config.*",
];

const forbiddenPackages = [
  "wrangler",
  "eslint",
  "prettier",
  "react",
  "react-dom",
  "@types/react",
  "preact",
];

const skipped = [
  "node_modules/",
  ".git/",
  "dist/",
  ".alchemy/",
  ".agents/",
  "tools/oxlint/",
  "target/",
];

const isSkipped = (path: string) => skipped.some((prefix) => path.includes(prefix));

const PackageJson = Schema.Struct({
  dependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  devDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
});

const problems: Array<string> = [];

for (const pattern of forbiddenFiles) {
  for (const path of new Glob(pattern).scanSync({ dot: true })) {
    if (!isSkipped(path)) problems.push(`forbidden file: ${path}`);
  }
}

for (const path of new Glob("**/package.json").scanSync()) {
  if (isSkipped(path)) continue;

  const manifest = Schema.decodeUnknownSync(PackageJson)(JSON.parse(readFileSync(path, "utf8")));

  const names = [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ];

  for (const name of names) {
    if (forbiddenPackages.includes(name)) problems.push(`forbidden dependency ${name} in ${path}`);
  }
}

// Vocabulary rule: environment, workspace, container. The banned word is built
// at runtime so this file does not match itself.
const banned = new RegExp(["com", "puter"].join(""), "i");

for (const path of new Glob("**/*.{ts,md,json,yml,yaml,html,css}").scanSync({ dot: true })) {
  if (isSkipped(path) || path === "bun.lock") continue;

  const lines = readFileSync(path, "utf8").split("\n");

  lines.forEach((line, index) => {
    if (banned.test(line)) problems.push(`banned word at ${path}:${index + 1}`);
  });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

console.log("stack check: ok");
