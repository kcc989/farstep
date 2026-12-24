import { AutomationId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { hasPrinciples } from "./Principles.ts";
import { offered, traitsOf } from "./Routines.ts";

const idsFor = (paths: ReadonlyArray<string>) => offered(traitsOf(paths), []).map(({ id }) => id);

it("offers the routines that the code can use", () => {
  expect(idsFor(["README.md"])).not.toContain("dead-code");

  const library = idsFor(["src/lib.rs", "Cargo.toml"]);

  expect(library).toContain("dead-code");
  expect(library).not.toContain("ci-speed");
  expect(library).not.toContain("bundle-size");

  expect(idsFor(["src/a.ts", "src/a.test.ts", ".github/workflows/ci.yml"])).toEqual(
    expect.arrayContaining(["flaky-tests", "ci-speed"]),
  );
});

it("does not offer a routine that the project has, also one that was made from an idea", () => {
  const traits = traitsOf(["src/a.ts"]);
  const [first, second] = offered(traits, []);

  const left = offered(traits, [
    { id: AutomationId.make(`routine-${first?.id}`), title: "My own name" },
    { id: AutomationId.make("auto_1"), title: second?.draft.title ?? "" },
  ]).map(({ id }) => id);

  expect(left).not.toContain(first?.id);
  expect(left).not.toContain(second?.id);
});

it("knows a repository that has principles", () => {
  expect(hasPrinciples(["docs/PRODUCT.md"])).toBe(true);
  // This file alone is often only an address for reports.
  expect(hasPrinciples(["SECURITY.md", "src/PRODUCT.md"])).toBe(false);
});
