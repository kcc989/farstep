import { CheckSummary } from "./Checks.ts";
import { Review } from "./ReviewAgent.ts";
import { type ThreadChange, ThreadSummary } from "./Thread.ts";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { changeStatus, openChangeOf, storedCommits } from "./ChangeStatus.ts";

const threadWith = (url: string | null, checks: ThreadChange["checks"] | null = null) =>
  Schema.decodeUnknownSync(ThreadSummary)({
    id: "t",
    projectId: "p",
    kind: "worker",
    title: "t",
    state: "ReadyForReview",
    waitingReason: null,
    reauthUrl: null,
    branch: "b",
    prUrl: url,
    model: null,
    report: null,
    updatedAt: 1,
    changes: [
      {
        ...(checks && { checks }),
        repository: "notes",
        branch: "b",
        base: "main",
        head: "abc",
        commits: 1,
        files: 1,
        insertions: 1,
        deletions: 0,
        state: "open",
        url,
      },
    ],
  });

const checks = (state: string) => [
  Schema.decodeUnknownSync(CheckSummary)({
    repository: "notes",
    sha: "abc",
    state,
    checks: [],
    pipelineId: null,
    updatedAt: 1,
  }),
];

const review = (severity: string, state = "done") =>
  Schema.decodeUnknownSync(Review)({
    id: "r",
    agentId: "code",
    agentName: "Code review",
    threadId: "t",
    reviewerId: "v",
    repository: "notes",
    head: "abc",
    state,
    summary: "",
    problem: null,
    findings: [
      {
        id: "f",
        severity,
        title: "",
        explanation: "",
        path: "a.ts",
        side: "new",
        line: 1,
        code: "",
        status: "open",
        note: null,
      },
    ],
    rounds: 1,
    startedAt: 1,
    endedAt: null,
  });

const says = (...args: Parameters<typeof changeStatus>) => changeStatus(...args)?.text;

it("says ready to merge only when the checks passed and no serious problem is open", () => {
  const stored = threadWith(null);

  expect(says(stored, checks("success"), [review("medium")], 2)).toBe("Ready to merge");
  expect(says(stored, checks("success"), [review("high")], 2)).toBe("1 open problem");
  expect(says(stored, checks("success"), [review("low", "running")], 2)).toBe("In review");
  expect(says(stored, checks("failure"), [], 2)).toBe("Checks failed");
  expect(says(stored, checks("none"), [], 2)).toBe("Ready for review");
});

it("reads the checks of a pull request from the change, and only those of its commit", () => {
  const url = "https://github.com/acme/notes/pull/3";

  const pull = (sha: string, state: "success" | "failure") =>
    threadWith(url, { sha, state, at: 1 });

  expect(says(threadWith(url), [], [], 2)).toBe("Ready for review");
  expect(says(pull("abc", "success"), [], [], 2)).toBe("Ready to merge");
  expect(says(pull("abc", "failure"), [], [], 2)).toBe("Checks failed");
  expect(says(pull("old", "success"), [], [], 2)).toBe("Ready for review");
});

it("names a change stored in Farstep by its number, and asks for the checks of open ones only", () => {
  const thread = threadWith(null);
  const [change] = thread.changes ?? [];

  if (change === undefined) throw new Error("no change");

  const counted = { ...thread, changes: [{ ...change, number: 12 }] };

  expect(openChangeOf(counted, [], [], 0)).toMatchObject({ url: null, number: 12 });
  expect(
    openChangeOf({ ...counted, changes: [change, ...counted.changes] }, [], [], 0),
  ).not.toHaveProperty("number");
  expect(storedCommits(counted)).toEqual([{ repository: "notes", sha: "abc" }]);
  expect(storedCommits({ ...counted, changes: [{ ...change, state: "merged" }] })).toEqual([]);
  expect(storedCommits(threadWith("https://github.com/acme/notes/pull/3"))).toEqual([]);
});
