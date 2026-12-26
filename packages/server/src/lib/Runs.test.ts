import { type MessageSource, Run } from "@farstep/contract/Run";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { AgentEvent } from "../adapter/Adapter.ts";
import * as Repeats from "./RepeatedCalls.ts";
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
});

const read = (callId: string, path = "/workspace/SECRET-path") => [
  AgentEvent.cases.ToolCall.make({
    callId,
    name: "read",
    input: JSON.stringify({ path }),
  }),
  AgentEvent.cases.ToolResult.make({ callId, output: "SECRET-text", isError: false }),
];

/** What the thread does with each event: the draft it stores, and each time that it does. */
const follow = (
  events: ReadonlyArray<AgentEvent>,
  from: Runs.Draft = begin("r"),
  memory: Repeats.State | null = Repeats.begin(from.id),
) => {
  let draft = from;
  let watched = memory;
  let writes = 0;

  for (const event of events) {
    const next = Runs.follow(draft, watched, event);

    watched = next.watched;

    if (next.draft === null) continue;

    draft = next.draft;
    writes += 1;
  }

  return { draft, watched, writes };
};

describe("Repeated calls in a run", () => {
  const end = { thread, endedAt: 9000, lastEntryId: 12, stopped: false };
  const encode = Schema.encodeSync(Schema.fromJsonString(Run));
  const encodeDraft = Schema.encodeSync(Schema.fromJsonString(Runs.Draft));

  const ended = ({ draft, watched }: ReturnType<typeof follow>) =>
    Runs.finish(Runs.counted(draft, watched), end);

  const long = Array.from({ length: 2500 }, (_, n) => [
    ...read(`id_${n}`),
    usage,
    AgentEvent.cases.ToolResult.make({ callId: `odd_${n}`, output: "no", isError: true }),
  ]).flat();

  it("stores counts of a small size, with nothing that a tool read", () => {
    expect(long).toHaveLength(10_000);

    const whole = follow(long);
    const record = ended(whole);

    expect(encodeDraft(whole.draft).length).toBeLessThan(1000);
    expect(JSON.stringify(record.repeatedCalls).length).toBeLessThan(200);

    for (const stored of [encodeDraft(whole.draft), encode(record)]) {
      expect(stored).not.toContain("SECRET");
      expect(stored).not.toContain("id_");
    }
  });

  it("reads an older record, whose missing count is not zero", () => {
    const { repeatedCalls: _none, ...older } = begin("r");
    const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Run));
    const record = decode(JSON.stringify(Runs.finish(older, end)));

    expect(record).not.toHaveProperty("repeatedCalls");
    expect(decode(encode(ended(follow([])))).repeatedCalls).toEqual(Repeats.NONE);
    // The older version started this run, and this one ends it.
    expect(follow(read("1"), older, null).draft.repeatedCalls?.incomplete).toBe(true);
  });
});
