import { DEFAULT_MERGE_RULE, DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { REVIEW_PRESETS, VERIFIER } from "@farstep/contract/ReviewAgent";
import { expect, it } from "vitest";
import {
  askRemoval,
  askReviewer,
  askRule,
  isSaved,
  type MergeArgs,
  ownRulesLeft,
} from "./ProjectRules.ts";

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

it("asks again in every repository when the project asks again", () => {
  const auto = { ...DEFAULT_MERGE_RULE, mode: "auto" } as const;
  const own = { ...auto, maxLines: 200 };
  const repositories = { "acme/api": own, "acme/app": { ...own, mode: "ask" } as const };
  const alsoAsk = [{ repository: "acme/api", rule: { ...own, mode: "ask" } }];

  for (const project of [auto, DEFAULT_MERGE_RULE]) {
    const asked = rule({ mode: "ask" }, { project, repositories });

    expect(asked.next).toMatchObject({ rule: DEFAULT_MERGE_RULE, alsoAsk });
    expect(said(asked)).toContain("acme/api");

    const now = { mergeMethod: "auto", reviewAgents: [], runNotes: [], learning: true } as const;
    const rules = { project: DEFAULT_MERGE_RULE, repositories };

    expect(isSaved(asked.input, { ...now, rules })).toBe(false);

    const ended = { ...rules, repositories: { "acme/api": { ...own, mode: "ask" } as const } };

    expect(isSaved(asked.input, { ...now, rules: ended })).toBe(true);
  }

  // Another change of the project leaves them, and the agent hears of it.
  const other = rule({ mode: "auto" }, { ...DEFAULT_MERGE_RULES, repositories });

  expect(other.next.alsoAsk).toBeUndefined();
  expect(ownRulesLeft({ ...DEFAULT_MERGE_RULES, repositories }, other.next).join()).toContain(
    "acme/app keeps its own rule: You say yes",
  );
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

it("names a reviewer's model on the card, and closes the card when the reviewer has it", () => {
  const asked = Object(
    askReviewer(AGENTS, { name: "Security" }, "You asked.", () => "new", {
      model: null,
      otherVendor: true,
    }),
  );

  const now = { rules: DEFAULT_MERGE_RULES, mergeMethod: "auto", runNotes: [], learning: true };

  expect(JSON.stringify(asked.card)).toContain("not from the vendor");
  expect(isSaved(asked.input, Object({ ...now, reviewAgents: AGENTS }))).toBe(false);
  expect(isSaved(asked.input, Object({ ...now, reviewAgents: [asked.next] }))).toBe(true);
});

it("deletes a reviewer, but never the Verifier", () => {
  const asked = Object(askRemoval(AGENTS, "slop", "You asked."));
  const now = { rules: DEFAULT_MERGE_RULES, mergeMethod: "auto", runNotes: [], learning: true };

  expect(asked.next.id).toBe("slop");
  expect(isSaved(asked.input, Object({ ...now, reviewAgents: AGENTS }))).toBe(false);
  expect(isSaved(asked.input, Object({ ...now, reviewAgents: [VERIFIER] }))).toBe(true);
  expect(askRemoval(AGENTS, "Verifier", "You asked.")).toContain("cannot be deleted");
});
