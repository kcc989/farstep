import type { GoalDraft } from "@farstep/contract/Goal";
import { GoalId, IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Issue } from "@farstep/contract/Issue";
import type { ThreadSummary, WorkerReport } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import * as Goals from "./Goals.ts";
import { waitingReasonOf } from "./Report.ts";

const HOUR = 3_600_000;

const draft: GoalDraft = {
  outcome: "Notes import from a file.",
  criteria: ["A CSV file imports.", "A failed line is listed."],
  limits: { costUsd: 10, hours: 2, threads: 2 },
};

const proposed = Goals.create(GoalId.make("goal_1"), ProjectId.make("prj_1"), draft, 0);

/** Started, and its plan is written. */
const active: Goals.Stored = { ...Goals.started(proposed), replan: null };

const issue = (number: number, change: Partial<Issue> = {}): Issue => ({
  id: IssueId.make(`iss_${number}`),
  number,
  title: `Step ${number}`,
  body: "",
  state: "open",
  threadId: null,
  goalId: active.id,
  createdAt: 0,
  updatedAt: 0,
  ...change,
});

const taken = (number: number, change: Partial<Issue> = {}) =>
  issue(number, { threadId: ThreadId.make(`thr_${number}`), ...change });

const thread = (number: number, change: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: ThreadId.make(`thr_${number}`),
  projectId: ProjectId.make("prj_1"),
  kind: "worker",
  title: `Step ${number}`,
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
  ...change,
});

const reported = (outcome: WorkerReport["outcome"]): WorkerReport => ({
  outcome,
  summary: "What happened.",
  prUrl: null,
  branch: null,
  testsPassed: null,
  testsFailed: null,
  failureCause: null,
});

const failedReport = reported("failed");

const failed = (number: number) =>
  thread(number, {
    state: "WaitingOnYou",
    report: failedReport,
    waitingReason: waitingReasonOf(failedReport),
  });

const next = (
  goal: Goals.Stored,
  issues: ReadonlyArray<Issue>,
  threads: ReadonlyArray<ThreadSummary> = [],
  now = 0,
) => Goals.next(goal, issues, threads, now);

it("does nothing before a person starts it, then asks for a plan", () => {
  expect(next(proposed, [issue(1)])._tag).toBe("Wait");
  expect(next(Goals.started(proposed), [])._tag).toBe("Plan");
});

it("starts what is ready, up to the limit, and holds what waits for another issue", () => {
  const later = issue(3, { blockedBy: [1] });

  expect(next(active, [taken(1), issue(2), later], [thread(1)])).toMatchObject({
    _tag: "Start",
    issueId: "iss_2",
  });
  expect(next(active, [taken(1), taken(2), issue(4)], [thread(1), thread(2)])._tag).toBe("Wait");
  expect(next(active, [taken(1), later], [thread(1)])._tag).toBe("Wait");
  expect(next(active, [issue(1, { state: "closed" }), later])).toMatchObject({ issueId: "iss_3" });
  expect(next(active, [issue(1, { goalId: GoalId.make("goal_2") }), later])).toMatchObject({
    _tag: "Pause",
  });
});

it("closes finished work without a change, and waits for a merge of the rest", () => {
  const report = reported("done");
  const idle = thread(1, { state: "Idle", report });

  expect(next(active, [taken(1)], [idle])).toMatchObject({ _tag: "Close", issueId: "iss_1" });

  const open = thread(1, {
    state: "ReadyForReview",
    report,
    prUrl: "https://github.com/acme/app/pull/1",
  });

  expect(next(active, [taken(1)], [open])._tag).toBe("Wait");
});

it("lets the planner look at a failure once, and asks a person after the second", () => {
  const first = next(active, [taken(1)], [failed(1)]);

  expect(first).toMatchObject({ _tag: "Plan", failures: { iss_1: { count: 1 } } });

  if (first._tag !== "Plan") return;

  const known = { ...active, failures: first.failures, ended: { thr_1: "run_2" } };

  expect(next(known, [taken(1)], [failed(1)])._tag).toBe("Pause");
});

it("stops at the limits for money and time", () => {
  const spent = { ...active, otherUsd: 10 };
  const long = { ...active, workedMs: HOUR, busySince: 0 };

  expect(next(spent, [issue(1)])._tag).toBe("Pause");
  expect(next(long, [issue(1)], [], HOUR / 2)._tag).toBe("Start");
  expect(next(long, [issue(1)], [], HOUR)._tag).toBe("Pause");
});

it("runs the clock only while an agent works", () => {
  const issues = [taken(1)];
  const busy = Goals.clocked(active, issues, [thread(1)], 100);

  expect(busy.busySince).toBe(100);

  const asks = thread(1, { state: "WaitingOnYou", waitingReason: "Which color?" });

  expect(Goals.clocked(busy, issues, [asks], 300)).toMatchObject({
    busySince: null,
    workedMs: 200,
  });
});

it("is done only when a check passed every criterion", () => {
  const closed = [issue(1, { state: "closed" })];

  expect(next(active, closed)).toMatchObject({ _tag: "Check", closed: 1, tries: 1 });

  const checking = {
    ...active,
    check: { threadId: ThreadId.make("thr_9"), closed: 1, tries: 1 },
  };

  const verdicts = (second: Goals.Verdict["result"]): ReadonlyArray<Goals.Verdict> => [
    { id: "c1", result: "passed", evidence: "Imported a file." },
    { id: "c2", result: second, evidence: "Looked at the list." },
  ];

  expect(Goals.verdictProblem(checking, verdicts("passed").slice(1))).toContain("c1");
  expect(Goals.verdictProblem(checking, verdicts("passed"))).toBeNull();
  expect(Goals.judged(checking, verdicts("passed")).state).toBe("done");

  const back = Goals.judged(checking, verdicts("blocked"));

  expect(back.state).toBe("active");
  expect(next(back, closed)._tag).toBe("Plan");
  // The planner planned nothing new: a second check would say the same.
  expect(next({ ...back, replan: null }, closed)._tag).toBe("Pause");

  const again = Goals.judged({ ...back, check: checking.check }, verdicts("failed"));

  expect(Goals.judged({ ...again, check: checking.check }, verdicts("failed")).state).toBe(
    "paused",
  );
});

it("keeps the result of a criterion whose text did not change", () => {
  const passed: Goals.Stored = {
    ...active,
    criteria: active.criteria.map((item) => ({ ...item, result: "passed", evidence: "Seen." })),
  };

  const changed = Goals.edited(passed, { ...draft, criteria: ["A CSV file imports.", "New."] });

  expect(changed.criteria).toMatchObject([
    { id: "c1", result: "passed" },
    { id: "c3", result: "open", evidence: "" },
  ]);
  expect(changed.replan).not.toBeNull();
  expect(Goals.edited(passed, { ...draft, limits: { ...draft.limits, costUsd: 20 } }).replan).toBe(
    null,
  );
});
