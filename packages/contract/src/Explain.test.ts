import { expect, it } from "vitest";
import { isLarge } from "./Explain.ts";

const files = (lines: number, ...paths: ReadonlyArray<string>) =>
  paths.map((path) => ({ path, additions: lines, deletions: 0 }));

it("counts the code that a person has to understand, not tests and generated files", () => {
  expect(isLarge(files(125, "a.ts", "b.ts", "c.ts", "d.ts"))).toBe(true);
  expect(isLarge(files(124, "a.ts", "b.ts", "c.ts", "d.ts"))).toBe(false);
  expect(isLarge(files(900, "a.ts", "b.ts", "c.ts"))).toBe(false);

  const other = files(
    900,
    "bun.lock",
    "Cargo.lock",
    "go.sum",
    "src/a.test.ts",
    "pkg/a_test.go",
    "tests/a.py",
    "src/generated/api.rs",
  );

  expect(isLarge([...files(50, "a.ts", "b.ts", "c.ts", "d.ts"), ...other])).toBe(false);
});
