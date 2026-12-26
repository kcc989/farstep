import { expect, it } from "vitest";
import { startProblem } from "./StartLimits.ts";

const worker = { fromChat: false, depth: 0, own: 0, all: 0 };

it("stops threads that start threads without end", () => {
  expect(startProblem({ ...worker, depth: 2, own: 19, all: 59 })).toBeNull();
  // One after the other, so slowly that no limit of an hour holds them.
  expect(startProblem({ ...worker, depth: 3 })).toContain("in a row");
  expect(startProblem({ ...worker, own: 20 })).toContain("this thread started 20");
  expect(startProblem({ ...worker, all: 60 })).toContain("this project started 60");
  expect(startProblem({ ...worker, fromChat: true, own: 59, all: 59 })).toBeNull();
  expect(startProblem({ ...worker, fromChat: true, all: 60 })).toContain("this project");
});
