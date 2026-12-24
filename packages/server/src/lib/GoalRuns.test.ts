import type { EventDraft } from "@farstep/contract/Automation";
import { GoalId, IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Issue } from "@farstep/contract/Issue";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { type Deps, make } from "./GoalRuns.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const PROJECT = ProjectId.make("proj_a");

const summaryOf = (id: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: PROJECT,
  kind: "worker",
  title: id,
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
  ...over,
});

/** A project that keeps what the goal does in it. */
const projectOf = () => {
  const stored = new Map<string, unknown>();
  const issues = new Map<string, Issue>();
  const threads = new Map<string, ThreadSummary>();
  const plans: Array<string> = [];
  const events: Array<EventDraft["name"]> = [];
  const time = { now: 0 };

  const kv: Deps["kv"] = {
    get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
      // SAFETY: the test reads each key with the schema that wrote it.
      Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
    put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
    list: <S extends { readonly Type: unknown }>(
      _schema: S,
      prefix: string,
      options?: { readonly reverse?: boolean },
    ) =>
      Effect.sync(() => {
        const rows = [...stored]
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .flatMap(([key, value]): Array<readonly [string, S["Type"]]> =>
            // SAFETY: the test reads each prefix with the schema that wrote it.
            key.startsWith(prefix) ? [[key, value as S["Type"]]] : [],
          );

        return options?.reverse === true ? rows.toReversed() : rows;
      }),
  };

  const startThread = (id: string) =>
    Effect.sync(() => {
      threads.set(id, summaryOf(id));

      return ThreadId.make(id);
    });

  const runs = make({
    kv,
    now: () => time.now,
    newId: () => "goal_1",
    projectId: Effect.succeed(PROJECT),
    issues: Effect.sync(() => [...issues.values()]),
    closeIssue: (id) => close(id),
    threads: Effect.sync(() => [...threads.values()]),
    startIssue: (id) =>
      Effect.tap(startThread(`thr_${id}`), (threadId) =>
        Effect.sync(() => {
          const issue = issues.get(id);

          if (issue !== undefined) issues.set(id, { ...issue, threadId });
        }),
      ),
    startCheck: () => startThread("thr_check"),
    plan: (requestId) =>
      Effect.sync(() => {
        plans.push(requestId);
      }),
    say: () => Effect.void,
    notify: () => Effect.void,
    emit: ({ name }) =>
      Effect.sync(() => {
        events.push(name);
      }),
    mergesChanged: Effect.void,
    stopThread: () => Effect.void,
    reviewedBy: () => Effect.succeed(null),
    later: () => Effect.void,
  });

  const close = (id: string) =>
    Effect.sync(() => {
      const issue = issues.get(id);

      if (issue !== undefined) issues.set(id, { ...issue, state: "closed" });
    });

  const addIssue = (number: number, blockedBy: ReadonlyArray<number>) => {
    const id = IssueId.make(`iss_${number}`);

    issues.set(id, {
      id,
      number,
      title: `Step ${number}`,
      body: "",
      state: "open",
      threadId: null,
      goalId: GoalId.make("goal_1"),
      blockedBy,
      createdAt: 0,
      updatedAt: 0,
    });
  };

  /** The thread reports that it is done, and has nothing to merge. */
  const finish = (id: string) =>
    threads.set(
      id,
      summaryOf(id, {
        state: "Idle",
        report: {
          outcome: "done",
          summary: "Done.",
          prUrl: null,
          branch: null,
          testsPassed: null,
          testsFailed: null,
          failureCause: null,
        },
      }),
    );

  const planned = (id: string) =>
    runs.runEnded({
      id,
      threadId: ThreadId.make("thr_chat"),
      threadKind: "orchestrator",
      outcome: "completed",
      error: null,
      costUsd: 1,
    });

  return { addIssue, events, finish, planned, plans, runs, threads, time };
};

const draft = {
  outcome: "Notes import from a file.",
  criteria: ["A CSV file imports."],
  limits: { costUsd: 25, hours: 4, threads: 3 },
};

it("goes from a proposal to a goal that is met, without a person after the start", async () => {
  const { addIssue, events, finish, planned, plans, runs, threads } = projectOf();

  expect(await run(runs.propose(draft))).toBeNull();
  await run(runs.advance);
  expect(plans).toEqual([]);

  await run(runs.save(GoalId.make("goal_1"), draft, true));
  await run(runs.advance);
  expect(plans).toEqual(["goal:goal_1:1"]);

  addIssue(1, []);
  addIssue(2, [1]);
  await run(planned("goal:goal_1:1"));
  await run(runs.advance);
  expect([...threads.keys()]).toEqual(["thr_iss_1"]);

  finish("thr_iss_1");
  await run(runs.advance);
  expect([...threads.keys()]).toEqual(["thr_iss_1", "thr_iss_2"]);

  finish("thr_iss_2");
  await run(runs.advance);
  expect(threads.has("thr_check")).toBe(true);

  const passed = [{ id: "c1", result: "passed" as const, evidence: "Imported a file." }];

  // Only the thread that checks may judge.
  expect(await run(runs.submit("thr_iss_1", passed))).not.toBeNull();
  expect(await run(runs.submit("thr_check", passed))).toBeNull();
  expect(await run(runs.get)).toMatchObject({ state: "done", spentUsd: 1 });
  expect(events).toEqual(["goal.finished"]);
});

it("stops the clock and starts nothing while a person paused it", async () => {
  const { addIssue, planned, runs, threads, time } = projectOf();
  const id = GoalId.make("goal_1");

  await run(runs.save(null, draft, true));
  await run(runs.advance);
  addIssue(1, []);
  await run(planned("goal:goal_1:1"));
  await run(runs.advance);

  time.now = 60_000;
  await run(runs.act(id, "pause"));
  addIssue(2, []);
  time.now = 600_000;
  await run(runs.advance);

  expect(await run(runs.get)).toMatchObject({ state: "paused", workedMs: 60_000 });
  expect(threads.size).toBe(1);

  await run(runs.act(id, "resume"));
  await run(runs.advance);
  expect(threads.size).toBe(2);
});

it("allows merges only for its own threads, while it is active and until a person ends it", async () => {
  const { addIssue, planned, runs } = projectOf();
  const id = GoalId.make("goal_1");
  const own = ThreadId.make("thr_iss_1");

  await run(runs.save(null, draft, true));
  await run(runs.advance);
  addIssue(1, []);
  await run(planned("goal:goal_1:1"));
  await run(runs.advance);
  expect(await run(runs.mergesOf(own))).toBe("ask");

  await run(runs.allowMerges(ThreadId.make("thr_other"), null));
  expect(await run(runs.mergesOf(own))).toBe("ask");

  await run(runs.allowMerges(own, null));
  expect(await run(runs.mergesOf(own))).toMatchObject({ by: null });
  expect(await run(runs.mergesOf(ThreadId.make("thr_other")))).toBeNull();

  await run(runs.act(id, "pause"));
  expect(await run(runs.mergesOf(own))).toBeNull();

  await run(runs.act(id, "resume"));
  expect(await run(runs.mergesOf(own))).toMatchObject({ by: null });

  await run(runs.act(id, "ask"));
  expect(await run(runs.mergesOf(own))).toBe("ask");
});
