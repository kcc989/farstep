import { DEFAULT_MERGE_RULE, DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { REVIEW_PRESETS, VERIFIER } from "@farstep/contract/ReviewAgent";
import { expect, it } from "vitest";
import { askReviewer, askRule, type MergeArgs } from "./ProjectRules.ts";

const AGENTS = [VERIFIER, ...REVIEW_PRESETS];

const rule = (args: MergeArgs, rules = DEFAULT_MERGE_RULES) =>
  Object(askRule(rules, ["acme/app"], args, "You asked."));

const said = (asked: ReturnType<typeof rule>): string => JSON.stringify(asked.card);

it("changes only what the call names, and the card names every file that asks", () => {
  const asked = rule({ mode: "auto", maxLines: 0, addAskPaths: ["billing/**"] });

  expect(asked.next).toEqual({
    repository: null,
    rule: {
      ...DEFAULT_MERGE_RULE,
      mode: "auto",
      maxLines: null,
      askPaths: [...DEFAULT_MERGE_RULE.askPaths, "billing/**"],
    },
  });

  for (const path of asked.next.rule.askPaths) expect(said(asked)).toContain(path);
});

it("shows on the card each file that no longer asks, also while every merge asks", () => {
  const asked = rule({ removeAskPaths: ["**/auth/**"] });

  expect(said(asked)).toContain("no longer ask");
  expect(said(asked)).toContain("**/auth/**");
  expect(asked.next.rule.mode).toBe("ask");
});

it("asks again when the rule is another one than on the card", () => {
  const changed = { ...DEFAULT_MERGE_RULES, project: { ...DEFAULT_MERGE_RULE, maxLines: 5 } };

  expect(rule({ mode: "auto" }).input).not.toBe(rule({ mode: "auto" }, changed).input);
});

it("gives a repository its own rule, and takes it away", () => {
  const own = rule({ mode: "auto", repository: "acme/app" });

  expect(own.next.repository).toBe("acme/app");

  const rules = { ...DEFAULT_MERGE_RULES, repositories: { "acme/app": own.next.rule } };
  const back = { repository: "acme/app", followProject: true };

  expect(rule(back, rules).next).toEqual({ repository: "acme/app", rule: null });
});

const problem = (args: MergeArgs) => askRule(DEFAULT_MERGE_RULES, ["acme/app"], args, "");

it("says why a rule cannot be", () => {
  expect(problem({ mode: "ask" })).toContain("already");
  expect(problem({ maxLines: -1 })).toContain("whole number");
  expect(problem({ mode: "auto", repository: "acme/other" })).toContain("not in the project");
  expect(problem({ removeAskPaths: ["nothing/**"] })).toContain("not in the list");
  expect(problem({ repository: "acme/app", followProject: true })).toContain("already");
});

const ask = (args: Parameters<typeof askReviewer>[1]) =>
  askReviewer(AGENTS, args, "You asked.", () => "agent-new");

it("finds a review agent by its name, and adds one only with instructions", () => {
  expect(ask({ name: "code review", enabled: true })).toMatchObject({
    next: { id: "code-review", enabled: true, instructions: REVIEW_PRESETS[0]?.instructions },
  });
  expect(ask({ name: "Verifier", enabled: true })).toContain("already");
  expect(ask({ name: "Wording", enabled: true })).toContain("There are: Verifier");
  expect(ask({ name: "Wording", instructions: "Find hard words." })).toMatchObject({
    next: { id: "agent-new", name: "Wording", enabled: true },
  });
});
