import type { ThreadChange, ThreadSummary, WorkerReport } from "@farstep/contract/Thread";
import { ThreadId, ProjectId } from "@farstep/contract/Ids";
import { withChanges } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import * as Events from "./Events.ts";
import { isOldWork, nextOf } from "./PullNews.ts";

const url = "https://github.com/acme/app/pull/7";

const change: ThreadChange = {
  repository: "acme/app",
  branch: "farstep/fix",
  base: "main",
  head: "a1",
  patch: "p1",
  commits: 1,
  files: 1,
  insertions: 1,
  deletions: 0,
  state: "open",
  url,
};

const closed: ThreadChange = { ...change, state: "closed" };

const report: WorkerReport = {
  outcome: "done",
  summary: "Fixed.",
  prUrl: url,
  branch: "farstep/fix",
  testsPassed: null,
  testsFailed: null,
  failureCause: null,
};

const thread: ThreadSummary = {
  id: ThreadId.make("thr_1"),
  projectId: ProjectId.make("proj_1"),
  kind: "worker",
  title: "Fix it",
  state: "Idle",
  waitingReason: null,
  reauthUrl: null,
  branch: "farstep/fix",
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
};

const hook = (action: string) =>
  Events.ofGithub(
    "pull_request",
    JSON.stringify({
      action,
      pull_request: {
        title: "Fix it",
        html_url: url,
        merged: false,
        head: { ref: "farstep/fix", sha: "a1" },
      },
      repository: { full_name: "acme/app" },
    }),
  )?.draft.key;

it("does not wait for the person any more when all of its work merged", () => {
  const merged: ThreadChange = { ...change, state: "merged" };
  const waiting = { ...withChanges(thread, [merged]), report, state: "WaitingOnYou" as const };

  const ask: ThreadSummary["ask"] = {
    kind: "question",
    id: "ask:1",
    text: "Which color?",
    options: [],
    detail: null,
    reason: null,
    whole: false,
  };

  expect(nextOf({ state: "merged" }, waiting, false)).toBe("land");
  // The merge says nothing about a question or a sign-in.
  expect(nextOf({ state: "merged" }, { ...waiting, ask }, false)).toBeNull();
  expect(nextOf({ state: "merged" }, { ...waiting, reauthUrl: "/settings" }, false)).toBeNull();
});

it("opens a new pull request after a close only for new work", () => {
  // The turn took in newer work of the base: another commit, the same change.
  expect(isOldWork(closed, { files: 1, head: "a2", patch: "p1" })).toBe(true);
  expect(isOldWork(closed, { files: 1, head: "a2", patch: "p2" })).toBe(false);
  expect(isOldWork(change, { files: 1, head: "a1", patch: "p1" })).toBe(false);
  expect(isOldWork(undefined, { files: 1, head: "a1" })).toBe(false);
});

it("gives a close and a new opening the keys of the webhook, so each is one event", () => {
  const before = withChanges(thread, [change]);
  const after = withChanges(thread, [closed]);

  expect(Events.ofThread(before, after)).toMatchObject([
    { name: "change.closed", key: hook("closed") },
  ]);
  expect(Events.ofThread(after, before)).toMatchObject([
    { name: "change.opened", key: hook("reopened") },
  ]);
});
