import { CheckSummary } from "./Checks.ts";
import { hasOpenChange } from "./Issue.ts";
import { MergeAllowed, type MergeRecord, type QueuedMerge, withMerged } from "./Merge.ts";
import { Review } from "./ReviewAgent.ts";
import { type ThreadChange, ThreadSummary } from "./Thread.ts";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { changeStatus, chipStatus, openChangeOf, threadStatus } from "./ChangeStatus.ts";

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

/** A commit whose test stands like this while its preview deploys. */
const during = (test: string) => [
  Schema.decodeUnknownSync(CheckSummary)({
    repository: "notes",
    sha: "abc",
    state: "pending",
    checks: [
      { name: "test", state: test, seconds: null },
      { name: "ship", state: "pending", seconds: null, preview: true },
    ],
    pipelineId: null,
    updatedAt: 1,
  }),
];

it("does not wait for the preview of a change, but for its tests", () => {
  expect(says(threadWith(null), during("success"), [], 2)).toBe("Ready for review");
  expect(says(threadWith(null), during("pending"), [], 2)).toBe("Checks running");
});

it("says that a deploy waits for an approval, and offers no merge before it", () => {
  const url = "https://github.com/acme/notes/pull/3";
  const thread = threadWith(url, { sha: "abc", state: "pending", at: 1, waits: true });

  expect(openChangeOf(thread, [], [], 2)).toMatchObject({
    status: "Waits for approval",
    tone: "signal",
    ready: false,
  });
  expect(chipStatus(thread, [], [], [], 2)?.text).toBe("Waits for approval");
});

it("says over the message box that a change merges, whatever its checks and reviews say", () => {
  const thread = threadWith(null);

  const queued = (state: QueuedMerge["state"]): QueuedMerge => ({
    id: "t:notes",
    threadId: thread.id,
    title: "t",
    repository: "notes",
    state,
    note: "Merges when its checks pass",
    allowed: MergeAllowed.cases.Rule.make({}),
    at: 1,
  });

  const chip = (queue: ReadonlyArray<QueuedMerge>, state: string) =>
    chipStatus(thread, checks(state), [], queue, 2)?.text;

  expect(chip([queued("merging")], "failure")).toBe("Merging");
  expect(chip([queued("waiting")], "success")).toBe("Waiting to merge");
  expect(chip([], "failure")).toBe("Checks failed");
  expect(chip([], "success")).toBeUndefined();
});

/** The same cases as in native/mac/src/changes.rs. */
it("says one thing about a thread: its words fit who has to act", () => {
  const thread = threadWith(null);

  const queue: ReadonlyArray<QueuedMerge> = [
    {
      id: "t:notes",
      threadId: thread.id,
      title: "t",
      repository: "notes",
      state: "merging",
      note: "",
      allowed: MergeAllowed.cases.Rule.make({}),
      at: 1,
    },
  ];

  const status = (more: Partial<ThreadSummary>, state: string, queued = false, now = 2) => {
    const { group, text } = threadStatus(
      { ...thread, ...more },
      checks(state),
      [],
      queued ? queue : [],
      now,
    );

    return `${group}: ${text}`;
  };

  const deploy = { kind: "deploy", title: "Waits for the deploy", startedAt: 1 } as const;

  expect(status({}, "success")).toBe("waiting: Ready to merge");
  expect(status({}, "failure")).toBe("waiting: Checks failed");
  expect(status({}, "pending")).toBe("working: Checks running");
  // The checks hang: the thread is the person's anyway.
  expect(status({}, "pending", false, 2 * 60 * 60_000)).toBe("waiting: Waiting on you");
  expect(status({}, "success", true)).toBe("working: Merging");
  expect(status({ state: "WaitingOnYou" }, "success", true)).toBe("waiting: Waiting on you");
  expect(status({ reminder: { at: 9, due: false } }, "success")).toBe("idle: Idle");
  // A wait for a deploy is no work.
  expect(status({ state: "Idle", now: deploy }, "none")).toBe("idle: Waits for the deploy");
  expect(status({ state: "Resolved", now: deploy }, "none")).toBe("resolved: Resolved");
});

it("does not offer a change again that has a record of its merge", () => {
  const url = "https://github.com/acme/notes/pull/3";
  const merged = threadWith(url);
  const next = threadWith("https://github.com/acme/notes/pull/4");

  const record: MergeRecord = {
    id: "m",
    threadId: merged.id,
    title: "t",
    repository: "notes",
    change: url,
    commit: "def",
    allowed: MergeAllowed.cases.Person.make({ by: null }),
    at: 1,
    after: "pending",
    problem: null,
    revertThreadId: null,
    dismissed: false,
  };

  expect(withMerged([merged, next], [record]).map(hasOpenChange)).toEqual([false, true]);
});
