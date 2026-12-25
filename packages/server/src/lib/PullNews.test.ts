import type { ThreadChange, ThreadSummary, WorkerReport } from "@farstep/contract/Thread";
import { ThreadId, ProjectId } from "@farstep/contract/Ids";
import { withChanges } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import * as Events from "./Events.ts";
import { checksDue, isNewResult, isOldWork, newsOf, nextOf } from "./PullNews.ts";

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

const says = (was: ThreadChange["state"], is: "open" | "draft" | "merged" | "closed") =>
  newsOf({ state: was }, { state: is, url }, "pull request")?.state ?? null;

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

it("tells only what the thread does not know", () => {
  expect(says("open", "closed")).toBe("closed");
  expect(says("open", "merged")).toBe("merged");
  expect(says("closed", "draft")).toBe("open");
  expect(says("open", "draft")).toBeNull();
  expect(says("closed", "closed")).toBeNull();
});

it("takes the offer to merge away after a close, and leaves a thread that works or asks", () => {
  const next = (
    news: ThreadChange["state"],
    state: ThreadSummary["state"],
    changes = [closed],
    busy = false,
    stuck = false,
  ) => nextOf({ state: news }, { ...withChanges(thread, changes), report, state }, busy, stuck);

  expect(next("closed", "ReadyForReview")).toBe("Idle");
  // The change to another repository still waits for the owner.
  expect(
    next("closed", "ReadyForReview", [closed, { ...change, repository: "acme/b" }]),
  ).toBeNull();
  expect(next("open", "Idle", [change])).toBe("ReadyForReview");
  expect(next("merged", "ReadyForReview")).toBe("land");
  expect(next("closed", "ReadyForReview", [closed], true)).toBeNull();
  expect(next("closed", "WaitingOnYou")).toBeNull();
  expect(next("merged", "Resolved")).toBeNull();
  // It waited only because its change could not go on.
  expect(next("closed", "WaitingOnYou", [closed], false, true)).toBe("Idle");
});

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

const known = (state: "none" | "pending" | "success") => ({ sha: "a1", state, at: 0 });

it("reads the checks of a pull request again only when they can be different", () => {
  const minute = 60_000;

  const due = (state: "none" | "pending" | "success", sha = "a1", told = false, now = minute) =>
    checksDue(known(state), sha, told, 0, now);

  expect(due("success")).toBe(false);
  expect(due("success", "a2")).toBe(true);
  expect(due("success", "a1", true)).toBe(true);
  expect(due("success", "a1", false, 11 * minute)).toBe(true);
  expect(due("pending")).toBe(true);
  // Right after a push the host has no checks yet.
  expect(due("none")).toBe(true);
  expect(checksDue(known("none"), "a1", false, -20 * minute, minute)).toBe(false);
});

const read = (state: "pending" | "success", minutes: number, sha = "a1") => ({
  sha,
  state,
  at: minutes * 60_000,
});

it("keeps the result of a read only when it says something new", () => {
  expect(isNewResult(undefined, read("pending", 0))).toBe(true);
  expect(isNewResult(known("pending"), read("success", 1))).toBe(true);
  expect(isNewResult(known("success"), read("success", 1, "a2"))).toBe(true);
  // The merge queue asks each 15 seconds: the lists need not hear the same each time.
  expect(isNewResult(known("pending"), read("pending", 30))).toBe(false);
  expect(isNewResult(known("success"), read("success", 1))).toBe(false);
  // Else each look at the lists would ask the host again.
  expect(isNewResult(known("success"), read("success", 11))).toBe(true);
});
