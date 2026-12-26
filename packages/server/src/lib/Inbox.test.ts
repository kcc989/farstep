import { ProjectId } from "@farstep/contract/Ids";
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

it("shows each unread answer once, also of a thread with a change or one that is closed", () => {
  const project = source("a", [
    thread("review", "ReadyForReview", { changes: [change], unread: 4 }),
    thread("merged", "Resolved", { changes: [{ ...change, state: "merged" }], unread: 3 }),
    thread("answer", "Idle", { unread: 2 }),
    thread("read", "Idle"),
    thread("works", "Working", { unread: 1 }),
  ]);

  const list = items([project]);

  expect(list.map((item) => [item.threadId, item.unread, item.unreadAt])).toEqual([
    ["review", true, 4],
  ]);
  expect(Inbox.unreadOf([project], list).map((one) => one.threadId)).toEqual(["merged", "answer"]);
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
