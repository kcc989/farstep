/**
 * Stack check: fails when the repo holds a file or dependency the spec forbids,
 * the banned vocabulary word, a menu, select or dialog of the browser or the system, or
 * another design fault that the owner corrected before (`design-rules.ts`).
 */
import { readFileSync } from "node:fs";
import { Glob } from "bun";
import * as Schema from "effect/Schema";
import { designProblems } from "./design-rules.ts";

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

// Design rule (DESIGN.md, "Menus and windows"): the apps draw their own menus, selects and dialogs,
// never those of the browser or the system.
const nativeInWeb = [
  /\bh\s*\.\s*(?:select|option|optgroup|datalist)\b/,
  /<(?:select|datalist)\b/,
  /createElement\(\s*["'`](?:select|datalist)["'`]/,
  /(?<![\w.$]|function )(?:alert|confirm|prompt)\(/,
  /\b(?:window|globalThis|self)\s*\.\s*(?:alert|confirm|prompt)\b/,
  /\btype["'`]?\s*[=:,]\s*\{?\s*["'`](?:date|datetime-local|time|month|week|color|range)["'`]/,
  /\bshowPicker\b/,
];

const nativeInMac = [
  /\bNS(?:Menu|Alert|Popover|PopUpButton|ComboBox|DatePicker|ColorPanel|SharingServicePicker)\b/,
  /\.in_window_popup_menus\(\s*false\s*\)/,
  /\.system_context_menu(?:_handler)?\(/,
  /\btx\s*\.\s*share\(/,
  /\bdisplay (?:dialog|alert)\b/,
];

const nativeUses: ReadonlyArray<readonly [string, ReadonlyArray<RegExp>]> = [
  ["packages/{web,site,docs}/src/**/*.{ts,tsx,js,astro,html,mdx}", nativeInWeb],
  ["native/mac/src/**/*.rs", nativeInMac],
];

const isComment = (line: string) => /^\s*(?:\/\/|\/?\*)/.test(line);

for (const [pattern, uses] of nativeUses) {
  for (const path of new Glob(pattern).scanSync()) {
    if (isSkipped(path) || path.includes(".test.")) continue;

    const lines = readFileSync(path, "utf8").split("\n");

    lines.forEach((line, index) => {
      if (!isComment(line) && uses.some((use) => use.test(line)))
        problems.push(
          `native menu, select or dialog at ${path}:${index + 1}: use Farstep's own (DESIGN.md)`,
        );
    });
  }
}

// Rune opens the system's menus in each app that does not take them over. `with_look` does that for
// all windows, so no other file makes an app. The two here are self-tests with no menu.
const makesApps = ["main.rs", "mcp_app.rs", "page.rs"].map((name) => `native/mac/src/${name}`);

for (const path of new Glob("native/mac/src/**/*.rs").scanSync()) {
  if (!makesApps.includes(path) && /\bApp::new\(/.test(readFileSync(path, "utf8")))
    problems.push(`${path} makes an app of its own: use with_look, which draws the menus`);
}

const look = readFileSync("native/mac/src/main.rs", "utf8");

for (const call of [".in_window_popup_menus(true)", ".on_popup_menu(menu::opened)"]) {
  if (!look.includes(call))
    problems.push(`native/mac/src/main.rs has no ${call}: Rune would open menus of the system`);
}

problems.push(...designProblems());

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}

console.log("stack check: ok");
