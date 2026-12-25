import { AutomationId } from "@farstep/contract/Ids";
import { expect, it } from "vitest";
import { hasPrinciples } from "./Principles.ts";
import { offered, traitsOf } from "./Routines.ts";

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
