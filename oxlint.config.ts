import { defineConfig } from "oxlint";

// Every rule is an error. CI runs `oxlint --deny-warnings`.
// No rule is turned off without a written reason next to it.
export default defineConfig({
  ignorePatterns: [
    ".agent/**",
    ".agents/**",
    ".claude/**",
    ".alchemy/**",
    "**/dist/**",
    "tools/oxlint/anti-slop/**",
  ],
  plugins: ["typescript", "oxc", "unicorn", "import", "promise", "vitest"],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "anti-slop-effect", specifier: "./tools/oxlint/anti-slop/effect/index.ts" },
  ],
  categories: {
    correctness: "error",
    suspicious: "error",
  },
  rules: {
    "oxc/no-accumulating-spread": "error",
    "anti-slop/no-array-filter-map": "error",
    "anti-slop/no-reduce-accumulator-copy": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
    "anti-slop-effect/no-manual-effect-error-tag": "error",
    "anti-slop-effect/no-manual-tag-comparison": "error",
    "anti-slop-effect/no-manual-tagged-construction": "error",
    "anti-slop-effect/no-service-constructor-imports": "error",
    "anti-slop-effect/prefer-effect-match": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-non-null-assertion": "error",
    "no-console": "error",
  },
  overrides: [
    {
      // Scripts, the CLI client and the installer write to stdout on purpose.
      files: ["scripts/**", "packages/cli/**", "packages/install/**"],
      rules: { "no-console": "off" },
    },
    {
      // Vite bundles the web stylesheet through a side-effect import in the entry module only.
      files: ["packages/web/src/entry.ts"],
      rules: { "import/no-unassigned-import": "off" },
    },
  ],
});
