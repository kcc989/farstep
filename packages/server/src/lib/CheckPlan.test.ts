import { expect, it } from "vitest";
import * as CheckPlan from "./CheckPlan.ts";

const FILES = ["src/list.css", "src/rows.ts", "docs/list.md"];

const COLOR: CheckPlan.Claim = {
  id: "plan-1",
  claim: "The count of added lines is green.",
  kind: "see",
  check: "picture",
  how: "The list of changes.",
  files: ["src/list.css"],
};

const COUNT: CheckPlan.Claim = {
  id: "plan-2",
  claim: "An empty line is not counted.",
  kind: "rule",
  check: "test",
  how: "rows.test.ts, the test for empty lines.",
  files: ["src/rows.ts"],
};

it("gives no plan to a risky change, a large one, or one with nothing to run", () => {
  for (const file of [
    "src/SignIn.ts",
    "src/sign-in/page.tsx",
    "packages/server/src/lib/MergeQueue.ts",
    "db/migrations/004.sql",
    "package.json",
    "bun.lock",
    "native/mac/Cargo.toml",
  ])
    expect([file, CheckPlan.wideOnly(["src/list.css", file])]).toEqual([file, true]);

  expect(CheckPlan.wideOnly(["docs/auth.md"])).toBe(true);
  expect(CheckPlan.wideOnly(Array.from({ length: 41 }, (_, index) => `src/${index}.ts`))).toBe(
    true,
  );

  // Words that only hold a risky one, a test and a document do not count.
  expect(CheckPlan.wideOnly(["src/author.ts", "src/design/tokens.ts", "src/auth.test.ts"])).toBe(
    false,
  );
});

const planned = CheckPlan.takePlan(CheckPlan.fresh("run"), { claims: [COLOR, COUNT] }, FILES, null);

it("wants the plan before the wide run, but never lets a bad plan hold it up", () => {
  const wide = { summary: "", scenarios: [] };

  expect(CheckPlan.proofProblem(CheckPlan.fresh("run"), wide)).toContain("check plan first");
  expect(CheckPlan.proofProblem(planned.kept, wide)).toContain("check plan first");

  let kept = CheckPlan.fresh("run");
  let last: string | null = null;

  for (let count = 0; count < 4; count += 1) {
    const step = CheckPlan.takePlan(kept, { claims: [] }, FILES, null);

    ({ kept } = step);
    last = step.problem;
  }

  expect(last).toContain("wide run now");
  expect(CheckPlan.proofProblem(kept, wide)).toBeNull();
  expect(CheckPlan.playedOf(kept)).toBeNull();
});
