import { globSync, readFileSync } from "node:fs";
import { configDefaults, defineConfig } from "vitest/config";

const TESTS = "{packages,scripts}/**/*.test.ts";

/** A test that changes what other files can see: globals, the environment, modules, the clock. */
const CHANGES_SHARED =
  /\bvi\.(?:stub|spyOn|mock|doMock|hoisted|reset|useFake|setSystemTime)|\bprocess\.(?:env|chdir|on\b)|\bglobalThis\b/;

const alone = globSync(TESTS, { cwd: import.meta.dirname, exclude: configDefaults.exclude }).filter(
  (file) => CHANGES_SHARED.test(readFileSync(`${import.meta.dirname}/${file}`, "utf8")),
);

// Each worker loads Effect once and keeps it for its next test files, which halves the run.
// The files that could disturb the others keep a worker each.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "shared",
          include: [TESTS],
          exclude: [...configDefaults.exclude, ...alone],
          isolate: false,
        },
      },
      { test: { name: "alone", include: alone } },
    ],
  },
});
