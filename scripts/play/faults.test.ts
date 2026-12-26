import { expect, it } from "vitest";
import { type Issue, type Result, bodyOf, learned } from "./faults.ts";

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

it("does not take a scenario from a stranger, or one that a person rejected", () => {
  expect(learned([issue(1, { user: { login: "stranger" } })])).toEqual([]);
  expect(learned([issue(1, { state: "closed", state_reason: "not_planned" })])).toEqual([]);

  expect(
    learned([issue(1, { user: { login: "casey" }, author_association: "OWNER" })]),
  ).toHaveLength(1);
});

it("names nobody in an issue", () => {
  expect(bodyOf(result("a", "failed"), "abc", "https://example.com")).not.toContain("@someone");
});
