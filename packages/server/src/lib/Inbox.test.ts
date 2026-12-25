import { ProjectId } from "@farstep/contract/Ids";
import { inboxCount } from "@farstep/contract/Inbox";
import { EMPTY_MERGES } from "@farstep/contract/Merge";
import { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as Fault from "./Fault.ts";
import * as Inbox from "./Inbox.ts";

const thread = (id: string, state: string, more: Partial<typeof ThreadSummary.Encoded> = {}) =>
  Schema.decodeUnknownSync(ThreadSummary)({
    id,
    projectId: "p",
    kind: "worker",
    title: id,
    state,
    waitingReason: null,
    reauthUrl: null,
    branch: null,
    prUrl: null,
    model: null,
    report: null,
    updatedAt: 1,
    ...more,
  });

const change = {
  repository: "notes",
  branch: "b",
  base: "main",
  head: "abc",
  commits: 1,
  files: 1,
  insertions: 4,
  deletions: 2,
  state: "open" as const,
  url: null,
};

const source = (projectId: string, threads: ReadonlyArray<ThreadSummary>): Inbox.Source => ({
  projectId: ProjectId.make(projectId),
  name: projectId,
  threads,
  merges: EMPTY_MERGES,
  edits: [],
  reviews: [],
  checks: [],
});

const NAMES = new Map([["/settings#credential-1", "Codex"]]);

const items = (sources: ReadonlyArray<Inbox.Source>, put: ReadonlyArray<Inbox.Later> = []) =>
  Inbox.itemsOf(sources, NAMES, put, 10);

it("shows one item for a sign-in that stops threads of several projects", () => {
  const lost = { reauthUrl: "/settings#credential-1", waitingReason: "The credential failed" };

  const found = items([
    source("a", [thread("1", "WaitingOnYou", lost), thread("2", "WaitingOnYou", lost)]),
    source("b", [thread("3", "WaitingOnYou", { ...lost, updatedAt: 5 })]),
  ]);

  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({
    kind: "signin",
    projectId: "b",
    title: "Sign in to Codex again",
    text: "3 threads wait for it.",
    threads: 3,
  });
});

it("has a finished change until the person puts it in the merge queue", () => {
  const done = thread("1", "ReadyForReview", { changes: [change] });
  const project = source("a", [done, thread("2", "Working"), thread("3", "Idle")]);

  expect(items([project]).map((item) => [item.id, item.group])).toEqual([["thread:1", "review"]]);

  const queued = {
    id: "q",
    threadId: done.id,
    title: "1",
    repository: "notes",
    state: "waiting" as const,
    note: "",
    allowed: { _tag: "Rule" as const },
    at: 1,
  };

  expect(items([{ ...project, merges: { ...EMPTY_MERGES, queue: [queued] } }])).toEqual([]);
});

it("says what the person decides about a finished change", () => {
  const checked = (state: "failure" | "success") =>
    thread("1", "ReadyForReview", {
      changes: [{ ...change, checks: { sha: "abc", state, at: 1 } }],
    });

  expect(items([source("a", [checked("success")])])[0]).toMatchObject({
    asks: "Merge this change into main? The checks passed.",
    opens: "See the changes",
    merges: "Merge into main",
  });

  expect(items([source("a", [checked("failure")])])[0]?.asks).toContain("The checks failed.");

  const several = thread("1", "ReadyForReview", {
    changes: [change, { ...change, repository: "site" }],
  });

  expect(items([source("a", [several])])[0]).toMatchObject({
    opens: "See the changes",
    merges: "Merge 2 changes",
  });
});

it("says that a blocked agent waits for an answer, but not when something else stopped it", () => {
  const report = {
    outcome: "blocked" as const,
    summary: "Which plan do you have?",
    prUrl: null,
    branch: null,
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  };

  const found = (waitingReason: string) =>
    items([source("a", [thread("1", "WaitingOnYou", { report, waitingReason })])])[0];

  expect(found(report.summary)?.opens).toBe("Reply in the thread");
  expect(found("The merge was refused.")?.asks).toContain("Tell the agent what to do next.");
});

const stopped = (more: Partial<typeof ThreadSummary.Encoded>) =>
  items([source("a", [thread("1", "WaitingOnYou", more)])])[0];

it("says what the person can do about each thread that stopped", () => {
  const error = stopped({ waitingReason: "The agent stopped on an error.", retry: true });

  expect(error).toMatchObject({ retry: true, opens: "Reply in the thread" });
  expect(error?.asks).toContain("Try again");

  // The same turn would fail again.
  const limit = stopped({ waitingReason: Fault.textOf(Fault.limited("limit", null, false)) });

  expect(limit).toMatchObject({ opens: "Choose another model" });
  expect(limit?.retry).toBeUndefined();
});

it("has a change when its checks end, or when they take too long", () => {
  const pending = thread("1", "ReadyForReview", {
    updatedAt: 1,
    changes: [{ ...change, checks: { sha: "abc", state: "pending", at: 1 } }],
  });

  const at = (now: number) => Inbox.itemsOf([source("a", [pending])], NAMES, [], now);

  expect(at(60_000)).toEqual([]);
  expect(at(2 * 60 * 60_000)[0]?.asks).toContain("more than an hour");
});

it("does not count what is put away, until it changes or the day is over", () => {
  const waits = (reason: string) =>
    items(
      [source("a", [thread("1", "WaitingOnYou", { waitingReason: reason })])],
      [{ id: "thread:1", version: "No tests", until: 20 }],
    );

  expect(inboxCount(waits("No tests"))).toBe(0);
  expect(inboxCount(waits("No access"))).toBe(1);

  const over = Inbox.itemsOf(
    [source("a", [thread("1", "WaitingOnYou", { waitingReason: "No tests" })])],
    NAMES,
    [{ id: "thread:1", version: "No tests", until: 20 }],
    21,
  );

  expect(inboxCount(over)).toBe(1);
});

it("leaves out a thread that is set aside, until its reminder is due", () => {
  const at = 5;
  const aside = { reminder: { at, due: false } };
  const due = { reminder: { at, due: true } };

  const project = source("a", [
    thread("1", "WaitingOnYou", { ...aside, waitingReason: "Which color?" }),
    thread("2", "ReadyForReview", { ...aside, changes: [change] }),
    thread("3", "Idle", aside),
    thread("4", "Idle", due),
    // It is there with its change, and not twice.
    thread("5", "ReadyForReview", { ...due, changes: [change] }),
  ]);

  expect(items([project]).map((item) => [item.id, item.kind])).toEqual([
    ["thread:4", "reminder"],
    ["thread:5", "change"],
  ]);
});
