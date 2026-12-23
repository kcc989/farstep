import { expect, it } from "vitest";
import { type Issue, MAX_NEW, type Result, bodyOf, learned, planOf, verdict } from "./faults.ts";

const result = (id: string, outcome: Result["result"]): Result => ({
  id,
  title: `About ${id}`,
  text: "Make a project.\n\n### Then\nIts name shows.",
  result: outcome,
  saw: "No name shows. cc @someone",
  steps: ["click {}"],
  errors: [],
  from: "search",
});

const issue = (number: number, more: Partial<Issue> = {}): Issue => ({
  number,
  title: `Issue ${number}`,
  body: bodyOf(result(`found/${number}`, "failed"), "abc", "https://example.com"),
  state: "open",
  author_association: "NONE",
  user: { login: "github-actions[bot]" },
  ...more,
});

const run = (...results: ReadonlyArray<Result>) => ({ commit: "abc", results });

it("counts a failure only when two players see it", () => {
  expect(verdict(["failed", "failed"])).toBe("failed");
  expect(verdict(["failed", "passed"])).toBe("unsteady");
  expect(verdict(["passed"])).toBe("passed");
  expect(verdict([])).toBe("blocked");
});

it("plays the scenario of an issue again, word for word", () => {
  expect(learned([issue(1)])).toEqual([
    {
      id: "found/1",
      title: "Issue 1",
      text: "Make a project.\n\n### Then\nIts name shows.",
      source: "project",
    },
  ]);
});

it("does not take a scenario from a stranger, or one that a person rejected", () => {
  expect(learned([issue(1, { user: { login: "stranger" } })])).toEqual([]);
  expect(learned([issue(1, { state: "closed", state_reason: "not_planned" })])).toEqual([]);

  expect(
    learned([issue(1, { user: { login: "casey" }, author_association: "OWNER" })]),
  ).toHaveLength(1);
});

it("opens an issue for a new fault, and not more than a person can read", () => {
  const many = Array.from({ length: MAX_NEW + 3 }, (_, index) => result(`new/${index}`, "failed"));

  expect(planOf(run(...many), [])).toHaveLength(MAX_NEW);
  expect(planOf(run(result("a", "unsteady"), result("b", "blocked")), [])).toEqual([]);
});

it("closes what passes, reopens what comes back, and leaves a rejected one alone", () => {
  const closed = { state: "closed", state_reason: "completed" } as const;
  const rejected = { state: "closed", state_reason: "not_planned" } as const;

  const plan = planOf(
    run(
      result("found/1", "passed"),
      result("found/2", "failed"),
      result("found/3", "failed"),
      result("found/4", "failed"),
    ),
    [issue(1), issue(2, closed), issue(3, rejected), issue(4)],
  );

  expect(plan.map((step) => [step.do, step.do === "open" ? 0 : step.issue])).toEqual([
    ["close", 1],
    ["reopen", 2],
  ]);
});

it("names nobody in an issue", () => {
  expect(bodyOf(result("a", "failed"), "abc", "https://example.com")).not.toContain("@someone");
});
