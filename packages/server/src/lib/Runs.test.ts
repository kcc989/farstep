import type { MessageSource } from "@farstep/contract/Run";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import { describe, expect, it } from "vitest";
import { AgentEvent } from "../adapter/Adapter.ts";
import * as Runs from "./Runs.ts";
import { sourceOf } from "./Source.ts";

const thread: ThreadSummary = {
  id: ThreadId.make("thr_1"),
  projectId: ProjectId.make("prj_1"),
  kind: "worker",
  title: "Fix export",
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
};

const begin = (requestId: string, source: MessageSource = "person") =>
  Runs.start({
    requestId,
    source,
    text: "  Fix the export button  ",
    model: "claude-opus-5-5",
    credentialId: "cred_1",
    startedAt: 1000,
    lastEntryId: 4,
  });

const usage = AgentEvent.cases.Usage.make({
  inputTokens: 10,
  outputTokens: 5,
  cacheReadTokens: 100,
  cacheWriteTokens: 20,
  costUsd: 0.25,
});

const call = (name: string) => AgentEvent.cases.ToolCall.make({ callId: "c", name, input: "{}" });

const after = (draft: Runs.Draft, events: ReadonlyArray<AgentEvent>) =>
  events.reduce((current, event) => Runs.note(current, event) ?? current, draft);

describe("Runs", () => {
  it("says where a run came from, whatever its id looks like", () => {
    const end = { thread, endedAt: 2000, lastEntryId: 4, stopped: false };

    expect(Runs.finish(begin("conflict:abc", "conflict"), end)).toMatchObject({
      source: "conflict",
      trigger: "auto-fix",
    });
    expect(Runs.finish(begin("sched:mine", "person"), end).source).toBe("person");
  });

  it("reads the source of an older record from its id", () => {
    expect(sourceOf({ requestId: "sched:task_1:2026-12-21T09:00" })).toBe("schedule");
    expect(sourceOf({ requestId: "github-issue:o/r#1:first" })).toBe("issue");
    expect(sourceOf({ requestId: "mcptask:1" })).toBe("tool-result");
    expect(sourceOf({ requestId: "0f6c1c1e-owner-message" })).toBe("person");
  });

  it("sums usage and tool calls into the finished record", () => {
    const draft = after(begin("route:req_1", "route"), [
      usage,
      call("bash"),
      call("read"),
      call("bash"),
      AgentEvent.cases.ToolResult.make({ callId: "c", output: "no", isError: true }),
      usage,
      AgentEvent.cases.TurnEnded.make({ stopReason: "end", error: null }),
    ]);

    const run = Runs.finish(draft, { thread, endedAt: 9000, lastEntryId: 12, stopped: false });

    expect(run).toMatchObject({
      trigger: "route",
      prompt: "Fix the export button",
      outcome: "completed",
      inputTokens: 20,
      cacheReadTokens: 200,
      costUsd: 0.5,
      calls: 2,
      toolErrors: 1,
      firstEntryId: 5,
      lastEntryId: 12,
    });
    expect(run.tools).toEqual([
      { name: "bash", count: 2 },
      { name: "read", count: 1 },
    ]);
  });

  it("marks failed and stopped runs", () => {
    const failed = after(begin("r"), [
      AgentEvent.cases.TurnEnded.make({ stopReason: "error", error: "rate limited" }),
    ]);

    const end = { thread, endedAt: 2000, lastEntryId: 4 };

    expect(Runs.finish(failed, { ...end, stopped: false })).toMatchObject({
      outcome: "failed",
      error: "rate limited",
      lastEntryId: 5,
    });
    expect(Runs.finish(failed, { ...end, stopped: true })).toMatchObject({
      outcome: "stopped",
      error: null,
    });
  });

  it("orders run keys by end time", () => {
    const early = Runs.runKey({ endedAt: 999, id: "z" });
    const late = Runs.runKey({ endedAt: 1000, id: "a" });

    expect(early < late).toBe(true);
    expect(Runs.runKeyBefore(1000) > early).toBe(true);
    expect(Runs.runKeyBefore(1000) < late).toBe(true);
  });
});
