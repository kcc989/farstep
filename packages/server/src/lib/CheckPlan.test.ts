import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as CheckPlan from "./CheckPlan.ts";
import { shows } from "./SystemOne.ts";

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

const problem = (...claims: ReadonlyArray<CheckPlan.Claim>) =>
  CheckPlan.planProblem({ claims }, FILES);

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

const taken = (claim: CheckPlan.Claim, ...files: ReadonlyArray<string>) =>
  CheckPlan.planProblem({ claims: [claim] }, files);

it("asks for no claim about a test, also when its name is like the name of a page", () => {
  expect(taken(COUNT, "src/rows.ts", "src/rows.test.tsx")).toBeNull();
  expect(taken(COLOR, "src/list.css", "src/List.test.tsx")).toBeNull();
  expect(taken(COUNT, "src/rows.ts", "src/Rows.tsx")).toContain("src/Rows.tsx");
});

it("takes a plan only when each file has a claim and each claim a check that can show it", () => {
  expect(problem(COLOR, COUNT)).toBeNull();
  expect(problem(COLOR)).toContain("src/rows.ts");
  expect(problem({ ...COLOR, check: "test" }, COUNT)).toContain("picture, steps");
  expect(problem({ ...COLOR, kind: "rule", check: "test" }, COUNT)).toContain("part of a page");
  expect(problem(COLOR, { ...COUNT, id: "plan-1" })).toContain("id of its own");
  expect(problem(COLOR, { ...COUNT, how: " " })).toContain("how you check it");
});

const seen = { id: "plan-1", result: "passed", notes: "Green.", files: ["/tmp/a.png"] } as const;

const tested = {
  id: "plan-2",
  result: "passed",
  notes: "It passes.",
  output: "1 passed",
  output_before: "expected 2 to be 3",
} as const;

const given = (...results: CheckPlan.Results["results"]) =>
  CheckPlan.resultsProblem([COLOR, COUNT], { results });

it("takes a test only with its failure on the code before the change", () => {
  expect(given(seen, tested)).toBeNull();
  expect(given(seen)).toContain("plan-2");
  expect(given(seen, { ...tested, output_before: "" })).toContain("before the change");
  expect(
    given(seen, { ...tested, result: "failed", output: "expected 2 to be 3", output_before: "" }),
  ).toBeNull();
  expect(given({ ...seen, files: [], output: "color: green" }, tested)).toContain("picture");
  expect(given({ id: "plan-1", result: "blocked", notes: "No browser." }, tested)).toBeNull();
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

it("keeps a claim that failed in the wide run, and counts what only the wide run found", () => {
  const broken = { ...seen, result: "failed" } as const;
  const one = CheckPlan.takeResults(planned.kept, { results: [broken, tested] }, 60_000).kept;

  expect(CheckPlan.proofProblem(one, { summary: "", scenarios: [] })).toContain("plan-1");
  expect(
    CheckPlan.proofProblem(one, {
      summary: "",
      scenarios: [{ id: "plan-1", result: "failed", notes: "Blue." }],
    }),
  ).toBeNull();

  const about = { id: "thr_a notes", title: "Green counts" };
  const wide = [{ id: "own-1", title: "Dark mode", result: "failed" }];

  // The plan refused the change too, perhaps in other words.
  expect(CheckPlan.compare(about, one, wide, 0, 300_000).missed).toEqual([]);

  const good = CheckPlan.takeResults(planned.kept, { results: [seen, tested] }, 60_000).kept;
  const compared = CheckPlan.compare(about, good, wide, 0, 300_000);

  expect(compared).toMatchObject({ failed: 0, planMs: 60_000, wideMs: 240_000 });
  expect(CheckPlan.summaryOf(compared)).toBe(
    "Trial of the short check plan: 2 checks, in 1 minute. The wide run took 4 minutes more and found what the plan missed: Dark mode.",
  );
  expect(CheckPlan.describe({ compared: [compared], wide: ["thr_b notes"] })).toContain(
    "missed a failure in 1 of 1",
  );
});

const ask = (answers: Readonly<Record<string, { readonly noul: number }>>) =>
  Effect.runPromise(shows(() => Effect.succeed({ answers }), [COLOR, COUNT]));

it("asks System One one question for each claim, and takes no part of an answer", async () => {
  expect(await ask({ claim0: { noul: 0.9 }, claim1: { noul: 0.2 } })).toEqual([0.9, 0.2]);
  expect(await ask({ claim0: { noul: 0.9 } })).toBeNull();
});
