import { expect, it } from "vitest";
import { checksResult } from "./Checks.ts";

const says = (...states: ReadonlyArray<"pending" | "success" | "failure" | "neutral">) =>
  checksResult(states.map((state) => ({ state })));

/** The same cases as in `changes.rs`. */
it("says what failed before what runs, and does not count a skipped check as passed", () => {
  expect(says("success", "pending", "failure")).toEqual({
    state: "failure",
    label: "1 of 3 failed",
  });

  expect(says("success", "pending")).toEqual({ state: "pending", label: "1 of 2 running" });

  expect(says("neutral", "neutral", "success", "success")).toEqual({
    state: "success",
    label: "2 passed, 2 skipped",
  });

  expect(says("neutral")).toEqual({ state: "neutral", label: "1 skipped" });

  // The deploy of a preview is no check that somebody waits for.
  const ship = { state: "pending", preview: true } as const;

  expect(checksResult([{ state: "success" }, ship])).toEqual({
    state: "success",
    label: "1 passed",
  });

  // Nor is a deploy that a person has to approve first.
  const approve = { state: "pending", waits: true } as const;

  expect(checksResult([{ state: "success" }, approve])).toEqual({
    state: "pending",
    label: "1 passed, 1 waits for approval",
  });

  expect(checksResult([{ state: "pending" }, approve]).label).toBe("1 of 2 running");
  expect(checksResult([ship])).toEqual({ state: "pending", label: "Deploying preview" });
});
