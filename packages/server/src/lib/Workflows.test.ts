import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import { type WorkflowRun, WorkflowStart } from "@farstep/contract/Workflow";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as WorkflowProgram from "./WorkflowProgram.ts";
import { type Deps, make, type Step } from "./Workflows.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: the project of this test needs nothing of the platform.
  Effect.runPromise(effect as Effect.Effect<A>);

/** A project whose agents end when the test says so. */
const project = () => {
  const stored = new Map<string, string>();
  const started: Array<Step> = [];
  const ended = new Map<string, string | null>();
  const stopped: Array<string> = [];
  const told: Array<WorkflowRun> = [];
  const due = new Set<string>();
  const sandbox = new CodemodeSandbox({});
  let made = 0;
  let clock = 1_800_000_000_000;

  const next = () => `${(made += 1)}`;

  const deps: Deps = {
    kv: {
      get: (schema, key) =>
        Effect.sync(() =>
          Option.flatMap(
            Option.fromUndefinedOr(stored.get(key)),
            Schema.decodeUnknownOption(Schema.fromJsonString(schema)),
          ),
        ),
      put: (schema, key, value) =>
        Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
          Effect.map((raw) => void stored.set(key, raw)),
          Effect.orDie,
        ),
      list: (schema, prefix) =>
        Effect.sync(() =>
          [...stored].flatMap(([key, raw]) =>
            key.startsWith(prefix)
              ? [[key, Schema.decodeUnknownSync(Schema.fromJsonString(schema))(raw)] as const]
              : [],
          ),
        ),
      remove: (key) => Effect.sync(() => void stored.delete(key)),
    },
    now: () => (clock += 1000),
    newRunId: () => `wfr_${next()}`,
    newThreadId: () => ThreadId.make(`thr_${next()}`),
    play: (_runId, program) => Effect.promise(() => WorkflowProgram.play(sandbox, program)),
    files: Effect.succeed([]),
    refresh: Effect.void,
    modelProblem: () => Effect.succeed(null),
    read: (step) => Effect.sync(() => void started.push(step)),
    remind: () => Effect.void,
    stepState: (id) =>
      Effect.sync(() => ({
        rest: ended.has(id),
        text: ended.get(id) ?? null,
        problem: ended.get(id) === null ? "It broke." : null,
      })),
    change: () => Effect.die("not used"),
    thread: () => Effect.succeed(null),
    stop: (id) => Effect.sync(() => void stopped.push(id)),
    erase: () => Effect.void,
    watch: () => Effect.succeed(null),
    tell: (item) => Effect.sync(() => void told.push(item)),
    ended: () => Effect.void,
    later: (key, runId) => Effect.sync(() => void (key.startsWith("go:") && due.add(runId))),
  };

  /** Each look is by a new server, as after a restart. */
  const settle = async () => {
    for (const id of due) {
      due.delete(id);
      await run(make(deps).advance(id));
    }
  };

  return {
    deps,
    started,
    stopped,
    told,
    workflows: make(deps),
    settle,
    /** The agents with these prompts end with this text; null: with an error. */
    end: async (answers: Readonly<Record<string, string | null>>) => {
      for (const [prompt, text] of Object.entries(answers))
        ended.set(started.findLast((step) => step.prompt === prompt)?.threadId ?? "", text);

      for (const id of new Set(started.map(({ requestId }) => requestId.split(":")[1] ?? "")))
        await run(make(deps).advance(id));

      await settle();
    },
    prompts: () => started.map(({ prompt }) => prompt),
  };
};

const SCRIPT = `export const meta = { name: 'audit', description: 'Look at each part' }
const list = await agent('list', { schema: { type: 'object', required: ['parts'], properties: { parts: { type: 'array', items: { type: 'string' } } } } })
const seen = await pipeline(list.parts, (part) => agent('look ' + part), (text, part) => agent('check ' + part + ' ' + text))
return { seen, args }`;

const parts = ["a", "b", "c", "d", "e", "f", "g", "h"];

const begun = (answer: Effect.Success<ReturnType<ReturnType<typeof make>["run"]>>) => {
  if (!answer.ok) throw new Error(answer.reason);

  return answer.run;
};

it("goes on after a restart, starts each agent once, and takes up a run that failed in part", async () => {
  const test = project();
  const first = begun(await run(test.workflows.run(SCRIPT, '{"deep":true}', null, [])));

  await test.settle();
  expect(test.prompts()).toEqual(["list"]);

  const reader = test.started[0]?.threadId ?? "";

  expect(await run(test.workflows.submit(reader, { parts: 3 }))).toContain("does not fit");
  expect(await run(test.workflows.submit(reader, { parts }))).toBeNull();
  await test.settle();

  // Six at a time.
  expect(test.prompts().slice(1)).toEqual(parts.slice(0, 6).map((part) => `look ${part}`));

  // The results come in another order than the calls.
  await test.end({ "look c": "C", "look a": "A" });
  expect(test.prompts().slice(7)).toEqual(["look g", "look h"]);

  await test.end({
    "look b": null,
    "look d": "D",
    "look e": "E",
    "look f": "F",
    "look g": "G",
    "look h": "H",
  });
  await test.end({ "check c C": "ok c", "check a A": "ok a", "check d D": "ok d" });
  await test.end(
    Object.fromEntries(["e E", "f F", "g G", "h H"].map((part) => [`check ${part}`, "ok"])),
  );

  expect(new Set(test.prompts()).size).toBe(test.prompts().length);
  expect(test.told).toHaveLength(1);
  expect(test.told[0]).toMatchObject({ id: first.id, state: "done" });
  expect(JSON.parse(test.told[0]?.result ?? "")).toEqual({
    seen: ["ok a", null, "ok c", "ok d", "ok", "ok", "ok", "ok"],
    args: { deep: true },
  });

  // Again, with what it has: only the part that failed runs.
  const before = test.started.length;

  begun(
    await run(
      test.workflows.again(
        WorkflowStart.cases.Again.make({ runId: first.id, keep: true }),
        null,
        [],
      ),
    ),
  );
  await test.settle();
  expect(test.prompts().slice(before)).toEqual(["look b"]);
  await test.end({ "look b": "B" });
  expect(test.prompts().slice(before)).toEqual(["look b", "check b B"]);
});

const closed = (id: ThreadId, state: "open" | "merged"): ThreadSummary => ({
  id,
  projectId: ProjectId.make("prj_a"),
  kind: "worker",
  title: "Fix it",
  state: "Resolved",
  waitingReason: null,
  reauthUrl: null,
  branch: "fix",
  prUrl: null,
  changes: [
    {
      repository: "acme/app",
      branch: "fix",
      base: "main",
      commits: 1,
      files: 1,
      insertions: 1,
      deletions: 0,
      state,
      url: "https://github.com/acme/app/pull/1",
    },
  ],
  model: null,
  report: {
    outcome: "done",
    summary: "Fixed.",
    prUrl: null,
    branch: "fix",
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  },
  updatedAt: 1,
});

it("takes the work of an agent whose change merged, also from another attempt at it", async () => {
  const test = project();
  const lost = ThreadId.make("thr_lost");
  const kept = ThreadId.make("thr_kept");

  const threads = [closed(lost, "open"), closed(kept, "merged")];

  Object.assign(test.deps, {
    change: () => Effect.succeed(lost),
    thread: (id) => Effect.succeed(threads.find((thread) => thread.id === id) ?? null),
  } satisfies Partial<Deps>);

  begun(
    await run(
      test.workflows.run(
        "export const meta = { name: 'x' }\nreturn await agent('fix', { change: true })",
        "",
        null,
        [],
      ),
    ),
  );
  await test.settle();
  await run(test.workflows.threadReplaced(lost, kept));
  await test.settle();

  expect(test.told[0]).toMatchObject({ state: "done", agents: [{ state: "done" }] });
  expect(test.told[0]?.result).toContain("Fixed.");
});

it("ends a run that can never end by itself, and stops its agents", async () => {
  const test = project();
  const meta = "export const meta = { name: 'x' }\n";

  begun(await run(test.workflows.run(`${meta}await new Promise(() => {})`, "", null, [])));
  await test.settle();
  expect(test.told[0]).toMatchObject({ state: "failed" });

  begun(
    await run(
      test.workflows.run(
        `${meta}await Promise.all(Array.from({ length: 101 }, (_, n) => agent('one of ' + n)))`,
        "",
        null,
        [],
      ),
    ),
  );
  await test.settle();
  expect(test.started).toHaveLength(0);
  expect(test.told[1]).toMatchObject({ state: "failed" });

  const loose = begun(await run(test.workflows.run(`${meta}await agent('one')`, "", null, [])));

  await test.settle();
  await run(test.workflows.stop(loose.id, "The owner"));
  await test.settle();
  expect(test.stopped).toEqual([test.started.at(-1)?.threadId]);
  expect(test.told[2]).toMatchObject({ state: "stopped" });
});
