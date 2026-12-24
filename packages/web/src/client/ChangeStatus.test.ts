import { CheckSummary } from "@farstep/contract/Checks";
import { Review } from "@farstep/contract/ReviewAgent";
import { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { changeStatus } from "./ChangeStatus.ts";

const threadWith = (url: string | null) =>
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

it("does not promise a merge for a pull request, whose checks it does not know", () => {
  const pull = threadWith("https://github.com/acme/notes/pull/3");

  expect(says(pull, [], [], 2)).toBe("Ready for review");
});
