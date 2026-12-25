import { expect, it } from "vitest";
import * as Fault from "./Fault.ts";

const E2BIG =
  "exec: ContainerError: Command `sh` could not be started because its arguments or environment variables are too large (E2BIG).";

it("keeps technical text out of what a person reads", () => {
  for (const message of [
    E2BIG,
    "exec: Error: Container connectivity was lost",
    "container: ContainerError: no instance",
    "The turn failed: TypeError: x is not a function",
    "one\ntwo",
  ]) {
    const fault = Fault.gaveUp(message);

    expect(Fault.textOf(fault)).not.toMatch(/Error|exec|\n/);
    expect(fault.detail).toBe(message);
  }

  expect(Fault.gaveUp(E2BIG).title).toContain("too long");
});
