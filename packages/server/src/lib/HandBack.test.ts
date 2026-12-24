import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary, WorkerReport } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { handBackOf } from "./HandBack.ts";

const report = (outcome: WorkerReport["outcome"], summary: string): WorkerReport => ({
  outcome,
  summary,
  prUrl: null,
  branch: null,
  testsPassed: null,
  testsFailed: null,
  failureCause: null,
});

const thread = (more: Partial<ThreadSummary>): ThreadSummary => ({
  id: ThreadId.make("thr_a"),
  projectId: ProjectId.make("prj_a"),
  kind: "worker",
  title: "Find the cause",
  state: "Idle",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 1,
  ...more,
});

it("ends the wait only when the thread is done or closed", () => {
  const blocked = report("blocked", "Which key?");

  expect(handBackOf(thread({ report: report("done", "Found it.") }), true)).toMatchObject({
    text: expect.stringContaining("Found it."),
    final: true,
  });
  expect(
    handBackOf(
      thread({ state: "WaitingOnYou", waitingReason: "Which key?", report: blocked }),
      true,
    ),
  ).toMatchObject({ final: false });
  expect(handBackOf(thread({ state: "Resolved" }), true)).toMatchObject({ final: true });
});

it("takes a quiet thread as stopped only when nothing is left to run", () => {
  expect(handBackOf(thread({ state: "Working" }), false)).toBeNull();
  expect(handBackOf(thread({}), false)).toBeNull();
  expect(handBackOf(thread({}), true)).toMatchObject({ final: false });
});
