import { ProjectId } from "@farstep/contract/Ids";
import { inboxCount } from "@farstep/contract/Inbox";
import { EMPTY_MERGES } from "@farstep/contract/Merge";
import { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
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

const question = (id: string) =>
  thread("1", "WaitingOnYou", {
    ask: {
      kind: "question",
      id,
      text: "Which copy wins?",
      options: ["The newest", "Keep both"],
      detail: null,
      reason: null,
      whole: true,
    },
  });

it("keeps a dismissed question away, still open, until the agent asks another one", () => {
  const put = [Inbox.laterFrom("thread:1", "q1", 5, true)];

  expect(items([source("a", [question("q1")])], put)[0]).toMatchObject({
    later: true,
    dismissed: { at: 5 },
  });

  expect(items([source("a", [question("q2")])], put)[0]).toMatchObject({ later: false });
});

const stoppedAt = (updatedAt: number) =>
  source("a", [thread("1", "WaitingOnYou", { waitingReason: "No report", updatedAt })]);

it("shows a dismissed thread again when it stops again for the same reason", () => {
  const put = [{ ...Inbox.laterFrom("thread:1", "No report", 5, true), itemAt: 1 }];

  expect(items([stoppedAt(1)], put)[0]?.later).toBe(true);
  expect(items([stoppedAt(2)], put)[0]?.later).toBe(false);
});

it("moves what leaves the list to the history, with what the person did", () => {
  const [asked] = items([source("a", [question("q1")])]);
  const [next] = items([source("a", [question("q2")])]);

  if (asked === undefined || next === undefined) throw new Error("no item");

  const first = Inbox.follow([], [], [asked], 1);

  const act = Inbox.inputAct("1", "q1", {
    answer: { action: "accept", content: { answer: "Keep both" } },
  });

  const how = Inbox.howOf(asked, act);

  expect(how).toBe('You answered "Keep both".');
  expect(Inbox.howOf(next, act)).toBeNull();

  const second = Inbox.follow([{ item: asked, how }], first.ended, [next], 2);

  expect(second.seen).toEqual([{ item: next, how: null }]);
  expect(second.ended).toEqual([{ item: asked, how, endedAt: 2 }]);

  // Two lists crossed: the older one still has the question.
  const crossed = Inbox.follow(second.seen, second.ended, [asked], 3);

  expect(crossed.seen).toEqual([{ item: asked, how }]);
  expect(crossed.ended).toEqual([{ item: next, how: null, endedAt: 3 }]);
});

it("lists an unread answer apart from what needs the person, and only when it needs nothing", () => {
  const report = {
    outcome: "done" as const,
    summary: "It works.",
    branch: null,
    prUrl: null,
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  };

  const sources = [
    source("a", [
      thread("read", "Idle", { report }),
      thread("old", "Idle", { report, unread: 3 }),
      thread("new", "Idle", { report, unread: 7 }),
      // These are in the list already, or not at rest.
      thread("asks", "WaitingOnYou", { waitingReason: "Which one?", unread: 4 }),
      thread("done", "ReadyForReview", { changes: [change], unread: 4 }),
      thread("works", "Working", { unread: 4 }),
      thread("aside", "Idle", { reminder: { at: 90, due: false }, unread: 4 }),
      thread("closed", "Resolved", { unread: 4 }),
    ]),
  ];

  expect(Inbox.unreadOf(sources).map(({ threadId }) => threadId)).toEqual(["new", "old"]);
  expect(Inbox.unreadOf(sources)[0]).toMatchObject({ projectId: "a", text: "It works.", at: 7 });
  expect(items(sources).map(({ threadId }) => threadId)).toEqual(["asks", "done"]);
});
