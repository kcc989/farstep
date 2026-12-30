import type { Pipeline, PipelineStep } from "@farstep/contract/Checks";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  DEFAULT_MERGE_RULE,
  MergeAllowed,
  type MergeRule,
  type Merges,
} from "@farstep/contract/Merge";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import { type After, type Deps, make, MergeResult, type Ticket } from "./MergeQueue.ts";
import { NOT_DONE } from "./MergeRule.ts";

const AUTO: MergeRule = { ...DEFAULT_MERGE_RULE, mode: "auto" };

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const threadOf = (id: string, head: string): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("prj_a"),
  kind: "worker",
  title: id,
  state: "ReadyForReview",
  waitingReason: null,
  reauthUrl: null,
  branch: `farstep/${id}`,
  prUrl: null,
  model: null,
  report: {
    outcome: "done",
    summary: "",
    prUrl: null,
    branch: null,
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  },
  change: {
    repository: "notes",
    branch: `farstep/${id}`,
    base: "main",
    head,
    commits: 1,
    files: 1,
    insertions: 5,
    deletions: 1,
    state: "open",
  },
  updatedAt: 1,
});

/** A project whose threads take every ticket; the test says how each merge ends. */
const project = () => {
  const stored = new Map<string, unknown>();
  const threads = new Map<string, ThreadSummary>();
  const files = new Map<string, ReadonlyArray<string>>();
  const tickets: Array<{ readonly thread: string; readonly ticket: Ticket }> = [];
  const asked: Array<string> = [];
  const waits: Array<string> = [];
  const started: Array<string> = [];
  let proved = false;
  let problem: string | null = null;
  let reviewing = false;
  let code = "one";
  let hidden = false;
  let verdict: string | null = null;
  const compared: Array<string> = [];
  const stopped: Array<string> = [];
  let own: After = { state: "success", text: "" };
  let after: After = { state: "pending", text: "" };
  let tip = false;
  let takes = true;
  let now = 1_000_000;
  let ids = 0;

  const kv: Deps["kv"] = {
    get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
      // SAFETY: each key is read with the schema that wrote it.
      Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
    put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
    list: <S extends { readonly Type: unknown }>(_schema: S, prefix: string) =>
      Effect.sync(() =>
        [...stored].flatMap(([key, value]): Array<readonly [string, S["Type"]]> =>
          // SAFETY: each prefix is read with the schema that wrote it.
          key.startsWith(prefix) ? [[key, value as S["Type"]]] : [],
        ),
      ),
    remove: (key) => Effect.sync(() => void stored.delete(key)),
  };

  /** What else happens while the queue waits for another object, once. */
  const meanwhile = new Map<string, () => Promise<void>>();

  const wait = (call: "files" | "diff" | "start" | "look" | "reviews" | "checks", id: string) =>
    Effect.promise(async () => {
      const happens = meanwhile.get(`${call}:${id}`);

      meanwhile.delete(`${call}:${id}`);
      await happens?.();
    });

  const queue = make({
    kv,
    now: () => now,
    newId: () => `t${(ids += 1)}`,
    thread: (id) => Effect.sync(() => threads.get(id) ?? null),
    threads: Effect.sync(() => [...threads.values()]),
    changesOf: ({ change }) =>
      change === undefined || change.state !== "open"
        ? []
        : [
            {
              repository: change.repository,
              head: change.head ?? "",
              patch: change.patch ?? null,
              lines: change.insertions + change.deletions,
            },
          ],
    filesOf: (id) => Effect.map(wait("files", id), () => files.get(id) ?? ["src/app.ts"]),
    reviews: (id) =>
      Effect.map(wait("reviews", id), () => ({
        running: reviewing,
        problem: reviewing ? null : problem,
        finding: problem,
        proved,
      })),
    diffOf: (id) =>
      Effect.map(wait("diff", id), () =>
        hidden
          ? null
          : (files.get(id) ?? ["src/app.ts"]).map((path) => ({
              path,
              previousPath: null,
              status: "modified" as const,
              additions: 1,
              deletions: 0,
              patch: `@@ -1 +1,2 @@\n around ${threads.get(id)?.change?.head}\n+${code}`,
            })),
      ),
    saidSince: () => Effect.sync(() => []),
    substantial: (_id, { differences }) =>
      Effect.sync(() => {
        compared.push(differences.map(({ path }) => path).join());

        return differences.length === 0 ? null : verdict;
      }),
    stopped: (id) => Effect.sync(() => void stopped.push(id)),
    start: (thread, ticket) =>
      Effect.map(wait("start", thread), () => {
        if (takes) tickets.push({ thread, ticket });

        return takes;
      }),
    look: (id) => wait("look", id),
    ask: (id, _request, text) => Effect.sync(() => void asked.push(`${id}: ${text}`)),
    waitForOwner: (id) => Effect.sync(() => void waits.push(id)),
    checks: (id) => Effect.map(wait("checks", id), () => own),
    checksAfter: () => Effect.sync(() => after),
    tipPasses: () => Effect.sync(() => tip),
    startThread: (title) =>
      Effect.sync(() => {
        started.push(title);

        return ThreadId.make(`thr_revert${started.length}`);
      }),
    note: () => Effect.void,
    later: () => Effect.void,
  });

  /** The thread's turn ends with this commit. */
  const finish = async (id: string, head: string, more: Partial<ThreadSummary> = {}) => {
    const thread = { ...threadOf(id, head), ...more };

    threads.set(id, thread);
    await run(queue.threadChanged(thread));
    await run(queue.advance);
  };

  /** The thread is in this state with this commit, and did not report it as done. */
  const stop = async (id: string, head: string, state: ThreadSummary["state"]) => {
    const thread = { ...threadOf(id, head), state, report: null };

    threads.set(id, thread);
    await run(queue.threadChanged(thread));
    await run(queue.advance);
  };

  /** The merge that runs now ends so. */
  const end = async (result: MergeResult) => {
    const last = tickets.at(-1);

    if (last === undefined) throw new Error("no merge runs");

    const { thread, ticket } = last;

    const before = threads.get(thread);

    if (MergeResult.guards.Merged(result) && before?.change !== undefined)
      threads.set(thread, {
        ...before,
        state: "Resolved",
        change: { ...before.change, state: "merged" },
      });

    await run(queue.ended(ThreadId.make(thread), "notes", ticket.id, ticket.head, result));
    await run(queue.advance);
  };

  const state = (): Promise<Merges> => run(queue.state);

  return {
    queue,
    finish,
    /** The thread is different now, and the queue did not hear of it. */
    change: async (id: string, more: Partial<ThreadSummary>) => {
      threads.set(id, { ...(threads.get(id) ?? threadOf(id, "h")), ...more });
    },
    stop,
    end,
    state,
    files,
    tickets,
    asked,
    waits,
    started,
    pass: (ms: number) => (now += ms),
    now: () => now,
    prove: () => (proved = true),
    find: (text: string | null) => (problem = text),
    review: (on: boolean) => (reviewing = on),
    /** The next commits have this code, and the model says this about it. */
    write: (next: string, says: string | null) => {
      code = next;
      verdict = says;
    },
    hide: (on: boolean) => (hidden = on),
    compared,
    stopped,
    /** A person says yes to the commit that is there. */
    approve: async (id: string, head: string) => {
      await run(
        queue.queue(
          ThreadId.make(id),
          null,
          MergeAllowed.cases.Approval.make({ head, patch: null }),
        ),
      );
      await run(queue.advance);
    },
    /** One yes to these commits, in this order. */
    approveAll: async (...changes: ReadonlyArray<readonly [id: string, head: string]>) => {
      const refused = await run(
        queue.approve(
          changes.map(([id, head]) => ({
            threadId: ThreadId.make(id),
            repository: "notes",
            head,
            patch: null,
          })),
        ),
      );

      await run(queue.advance);

      return refused;
    },
    ownChecks: (next: After) => (own = next),
    press: (id: string, force = false) => run(queue.press(ThreadId.make(id), null, force)),
    checks: (next: After) => (after = next),
    fixTip: () => (tip = true),
    /** Whether a thread takes a ticket: not while a turn runs in it. */
    free: (on: boolean) => (takes = on),
    meanwhile,
    /** The thread is done with this commit, and the queue did not look yet. */
    ready: async (id: string, head: string) => {
      const thread = threadOf(id, head);

      threads.set(id, thread);
      await run(queue.threadChanged(thread));
    },
    leave: (id: string) => run(queue.leave(ThreadId.make(id))),
    /** The thread asks about its newest ticket. */
    may: (last = false) =>
      run(
        queue.mayMerge(
          ThreadId.make(tickets.at(-1)?.thread ?? ""),
          "notes",
          tickets.at(-1)?.ticket.id ?? "",
          last,
        ),
      ),
  };
};

const merged = MergeResult.cases.Merged.make({ commit: "c1" });

const stepOf = (
  name: string,
  kind: PipelineStep["kind"],
  state: PipelineStep["state"],
): PipelineStep => ({
  name,
  kind,
  state,
  command: "x",
  startedAt: 1,
  endedAt: 2,
  exitCode: null,
});

/** The pipeline of the merge, whose tests failed. */
const pipelineOf = (over: Partial<Pipeline>): Pipeline => ({
  id: "p1",
  repository: "notes",
  sha: "c1",
  branch: "main",
  trigger: "merge",
  state: "failure",
  steps: [stepOf("checks / test", "check", "failure")],
  note: null,
  createdAt: 1,
  startedAt: 1,
  endedAt: 2,
  ...over,
});

const after = async (
  first: Partial<Pipeline>,
  ...later: ReadonlyArray<Partial<Pipeline>>
): Promise<string | undefined> => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.press("a");
  await run(flow.queue.advance);
  await flow.end(merged);

  for (const over of [first, ...later]) {
    flow.pass(1000);
    await run(flow.queue.mainEnded(pipelineOf({ createdAt: flow.now(), ...over }), "it failed"));
  }

  return (await flow.state()).records[0]?.after;
};

const byHand = (action: string, steps: ReadonlyArray<PipelineStep>) =>
  ({ trigger: "manual", state: "success", action, steps }) as const;

it("takes a run by hand as the repair of a failed merge only when it deploys what failed", async () => {
  const lint = [stepOf("lint / lint", "check", "success")];
  const ship = [stepOf("api / ship", "deploy", "success")];

  const failedShip = [
    stepOf("checks / test", "check", "success"),
    stepOf("api / ship", "deploy", "failure"),
  ];

  // The deploy failed: checks and another deploy do not repair it, and its own deploy does.
  expect(await after({ steps: failedShip }, byHand("lint", lint))).toBe("failed");
  expect(
    await after({ steps: failedShip }, byHand("web", [stepOf("web / ship", "deploy", "success")])),
  ).toBe("failed");
  expect(await after({ steps: failedShip }, byHand("api", ship))).toBe("passed");

  // The tests failed: a deploy by hand did not run them, and the whole pipeline does.
  expect(await after({}, byHand("api", ship))).toBe("failed");
  expect(await after({}, { state: "success", steps: ship })).toBe("passed");

  // With no list of actions, a deploy by hand runs the tests too. "Checks" leaves the deploy out.
  const whole = (test: PipelineStep["state"], deploy: PipelineStep["state"]) => [
    stepOf("test", "check", test),
    stepOf("deploy", "deploy", deploy),
  ];

  const noTests = { steps: [stepOf("test", "check", "failure")] } as const;
  const noDeploy = { steps: whole("success", "failure") };
  const flaky = { ...byHand("deploy", noTests.steps), state: "failure" } as const;
  const good = byHand("deploy", whole("success", "success"));

  expect(await after(noTests, good)).toBe("passed");
  expect(await after(noDeploy, flaky, good)).toBe("passed");
  expect(await after(noDeploy, byHand("checks", whole("success", "skipped")))).toBe("failed");

  // Checks by hand that fail do not break a merge, and a deploy by hand does not pass it.
  expect(
    await after({
      ...byHand("lint", [stepOf("lint / lint", "check", "failure")]),
      state: "failure",
    }),
  ).toBe("pending");
  expect(await after(byHand("api", ship))).toBe("pending");
});

it("names the files that words must cover, and wants a card for a commit that a person took out", async () => {
  const flow = project();
  const id = ThreadId.make("thr_a");

  await flow.finish("thr_a", "h1");
  expect(await run(flow.queue.askingFiles(id, "notes"))).toEqual({ files: [] });

  flow.files.set("thr_a", [".github/workflows/ci.yml", "a.ts"]);
  expect(await run(flow.queue.askingFiles(id, "notes"))).toEqual({
    files: [".github/workflows/ci.yml"],
  });
  flow.files.delete("thr_a");

  await run(flow.queue.queue(id, null, MergeAllowed.cases.Person.make({ by: null })));
  await run(flow.queue.leave(id));
  expect(await run(flow.queue.askingFiles(id, "notes"))).toBeNull();

  await flow.finish("thr_a", "h2");
  expect(await run(flow.queue.askingFiles(id, "notes"))).toEqual({ files: [] });
});

it("asks for each merge until a person changes the rule", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  expect(flow.tickets).toHaveLength(0);

  await run(flow.queue.saveRule(null, AUTO));
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(1);
});

it("merges one change of a repository at a time", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  await flow.finish("b", "h2");
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a"]);

  await flow.end(merged);
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a", "b"]);
});

it("leaves risky paths to a person, also under a grant that does not name them", async () => {
  const flow = project();

  flow.files.set("a", ["db/migrations/002.sql"]);
  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  expect((await flow.state()).held[0]?.reason).toContain("db/migrations/002.sql");

  const grant = { until: flow.now() + 60_000, allPaths: false, by: null, at: flow.now() };

  await run(flow.queue.giveGrant(grant));
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(0);

  await run(flow.queue.giveGrant({ ...grant, allPaths: true }));
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(1);
});

it("stops a merge that is not ready when its grant ends", async () => {
  const flow = project();

  await run(
    flow.queue.giveGrant({
      until: flow.now() + 60_000,
      allPaths: false,
      by: null,
      at: flow.now(),
    }),
  );
  await flow.finish("a", "h1");

  const ticket = flow.tickets[0]?.ticket.id ?? "";
  const may = () => run(flow.queue.mayMerge(ThreadId.make("a"), "notes", ticket, true));

  // The agent asks for the merge that runs already: the grant still allows it.
  await run(flow.queue.queue(ThreadId.make("a"), null, MergeAllowed.cases.Rule.make({})));
  expect(await may()).toBeNull();
  // Its commit passed already: newer work of the base would start all checks again.
  expect(flow.tickets[0]?.ticket.direct).toBe(true);

  // Another one does not wait for the checks of the first.
  await flow.finish("b", "h2");
  expect(flow.tickets.map(({ thread }) => thread)).toEqual(["a", "b"]);

  flow.pass(60_000);
  expect(await may()).not.toBeNull();
  expect((await flow.state()).held).toHaveLength(1);
});

it("needs the owner's words for a thread that is not done, also under a grant", async () => {
  const flow = project();
  const id = ThreadId.make("a");
  const problem = () => run(flow.queue.problemOf(id, "notes", true));

  await run(
    flow.queue.giveGrant({ until: flow.now() + 60_000, allPaths: false, by: null, at: flow.now() }),
  );
  await flow.stop("a", "h1", "WaitingOnYou");
  expect(await problem()).toBe(NOT_DONE);

  await flow.approve("a", "h1");
  expect(flow.tickets.map(({ ticket }) => ticket.head)).toEqual(["h1"]);

  // Without words it stays with the person, with the reason, until the thread is done.
  await flow.stop("b", "h2", "ReadyForReview");
  await run(flow.queue.queue(ThreadId.make("b"), null, MergeAllowed.cases.Rule.make({})));
  await run(flow.queue.advance);
  expect((await flow.state()).held.map(({ reason }) => reason)).toEqual([NOT_DONE]);

  await flow.finish("b", "h2");
  expect(flow.tickets.map(({ ticket }) => ticket.head)).toEqual(["h1", "h2"]);
});

it("does not ask again about a finished change that a grant allows", async () => {
  const flow = project();

  await flow.stop("a", "h1", "Working");
  await flow.approve("a", "h1");
  await run(
    flow.queue.giveGrant({ until: flow.now() + 60_000, allPaths: false, by: null, at: flow.now() }),
  );
  flow.write("two", "It does something else.");
  await flow.finish("a", "h2");
  await run(flow.queue.advance);
  expect((await flow.state()).held).toEqual([]);
  expect(
    (await flow.state()).queue.map(({ allowed }) => MergeAllowed.guards.Grant(allowed)),
  ).toEqual([true]);
});

const conflict = MergeResult.cases.Conflict.make({ base: "main" });

it("keeps a yes through newer work of the base and minor changes", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  await flow.end(conflict);
  // Only the lines around the change are new.
  await flow.finish("a", "h2");
  expect(flow.compared).toEqual([""]);
  expect(flow.tickets.at(-1)?.ticket.head).toBe("h2");

  await flow.end(conflict);
  flow.write("one, renamed", null);
  await flow.finish("a", "h3");
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.ticket.head).toBe("h3");
  // One look for each commit.
  expect(flow.compared).toEqual(["", "src/app.ts"]);
  expect(flow.stopped).toEqual([]);
});

it("asks again when the change is substantially different, until a new yes", async () => {
  const flow = project();
  const id = ThreadId.make("a");
  const since = () => run(flow.queue.changedSince(id, "notes"));

  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  await flow.end(conflict);
  flow.pass(60_000);
  flow.write("two", "It also deletes notes.");
  await flow.finish("a", "h2");
  expect(flow.tickets).toHaveLength(1);
  expect((await flow.state()).held[0]?.reason).toContain("It also deletes notes.");
  expect(flow.stopped).toEqual(["a"]);
  // Older words say nothing of the new work.
  expect(await since()).toEqual({ reason: "It also deletes notes.", since: flow.now() });

  await flow.approve("a", "h2");
  expect(await since()).toBeNull();
  expect(flow.tickets.at(-1)?.ticket.head).toBe("h2");
});

it("asks again for a file that always asks, and when a change cannot be read", async () => {
  const paths = project();

  await paths.finish("a", "h1");
  await paths.approve("a", "h1");
  await paths.end(conflict);
  paths.files.set("a", ["src/app.ts", ".github/workflows/ci.yml"]);
  await paths.finish("a", "h2");
  expect((await paths.state()).held[0]?.reason).toContain(".github/workflows/ci.yml");
  // No model is asked about it.
  expect(paths.compared).toEqual([]);

  const hidden = project();

  hidden.hide(true);
  await hidden.finish("a", "h1");
  await hidden.approve("a", "h1");
  hidden.hide(false);
  await hidden.end(conflict);
  await hidden.finish("a", "h2");
  expect(hidden.tickets).toHaveLength(1);
});

it("does not wait for a review after a yes, but stops for what it found", async () => {
  const flow = project();

  flow.review(true);
  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  expect(flow.tickets).toHaveLength(1);

  expect(await flow.may()).toBeNull();
  flow.find("It deletes all notes.");
  expect(await flow.may()).not.toBeNull();
  await flow.end(MergeResult.cases.Stopped.make({}));
  expect(flow.tickets).toHaveLength(1);

  // The review sent it to the agent, and the yes lasts through that repair.
  flow.find(null);
  await flow.finish("a", "h2");
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.ticket.head).toBe("h2");
  expect(flow.stopped).toEqual([]);
});

it("does not merge what a person wanted verified when a review finds a problem", async () => {
  const flow = project();
  const id = ThreadId.make("a");
  const byPerson = MergeAllowed.cases.Person.make({ by: null });

  flow.review(true);
  await flow.finish("a", "h1");
  await run(flow.queue.queue(id, null, byPerson, true));

  // The agent repairs it. The new work waits for its review too.
  flow.find("It deletes all notes.");
  await run(flow.queue.advance);
  expect((await flow.state()).queue[0]?.note).toBe("Its thread fixes what a review found");
  flow.find(null);
  await flow.finish("a", "h2");
  expect(flow.tickets).toHaveLength(0);

  // The review ends with a problem that the agent does not repair: the person hears of it.
  flow.review(false);
  flow.find("It deletes all notes.");
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(0);
  expect((await flow.state()).held[0]?.reason).toBe("It deletes all notes.");
  expect(flow.stopped).toEqual(["a"]);
});

it("puts a yes on a card in the queue at once, for the commit on the card", async () => {
  const flow = project();
  const threadId = ThreadId.make("a");
  const card = { threadId, repository: "notes", head: "h1", patch: null };
  const allowed = () => run(flow.queue.allowed(threadId, "notes"));

  await flow.finish("a", "h1");
  expect(await run(flow.queue.approve([{ ...card, head: "h0" }]))).toContain("new commit");
  expect([(await flow.state()).queue.length, await allowed()]).toEqual([0, false]);

  expect(await run(flow.queue.approve([card]))).toBeNull();
  expect([(await flow.state()).queue[0]?.threadId, await allowed()]).toEqual(["a", true]);
});

it("sends a conflict to the thread, lets others go on, and stops after three repairs", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  await flow.finish("b", "h2");
  await flow.end(conflict);
  expect(flow.asked).toHaveLength(1);
  expect(flow.tickets.at(-1)?.thread).toBe("b");
  await flow.end(merged);

  for (const head of ["h3", "h4", "h5"]) {
    await flow.finish("a", head);
    await flow.end(conflict);
  }

  expect(flow.asked).toHaveLength(3);
  expect(flow.waits).toEqual(["a"]);
});

it("reverts a merge that broke the default branch, and holds the others until then", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  await flow.end(merged);
  flow.checks({ state: "failure", text: "test failed" });
  await run(flow.queue.advance);
  expect(flow.started).toEqual(['Revert "a"']);

  await flow.finish("b", "h2");
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a"]);

  await flow.finish("thr_revert1", "h3");
  expect(flow.tickets.at(-1)?.thread).toBe("thr_revert1");
  flow.pass(1);
  flow.checks({ state: "success", text: "" });
  await flow.end(MergeResult.cases.Merged.make({ commit: "c2" }));
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.thread).toBe("b");
});

it("only offers a revert when a person merged the change", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.press("a");
  await run(flow.queue.advance);
  await flow.end(merged);
  flow.checks({ state: "failure", text: "test failed" });
  await run(flow.queue.advance);
  expect(flow.started).toHaveLength(0);

  const [record] = (await flow.state()).records;

  expect(record?.after).toBe("failed");
  await run(flow.queue.answerBroken(record?.id ?? "", "revert"));
  expect(flow.started).toHaveLength(1);
});

it("waits for proof when the rule needs it, and goes on when the verifier ends", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, { ...AUTO, needsProof: true }));
  await flow.finish("a", "h1");
  expect(flow.tickets).toHaveLength(0);
  expect((await flow.state()).held).toHaveLength(1);

  flow.prove();
  await run(flow.queue.reviewEnded(ThreadId.make("a")));
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(1);
});

it("lets a person merge a change with a problem that they saw, and no other", async () => {
  const good = project();

  await good.finish("a", "h1");
  await good.press("a");
  await run(good.queue.advance);
  expect(good.tickets.at(-1)?.ticket.asIs).toBe(false);

  const failed = project();

  await failed.finish("a", "h1");
  failed.ownChecks({ state: "failure", text: "- test failed" });
  await failed.press("a");
  await run(failed.queue.advance);
  expect(failed.tickets.at(-1)?.ticket.asIs).toBe(true);
  // Nobody saw what the repair of a conflict made of it.
  await failed.end(MergeResult.cases.Conflict.make({ base: "main" }));
  await failed.finish("a", "h2");
  expect(failed.tickets.at(-1)?.ticket).toMatchObject({ head: "h2", asIs: false });

  const found = project();

  await found.finish("a", "h1");
  await found.finish("b", "h2");
  await found.press("b");
  await run(found.queue.advance);
  found.find("A review found a problem.");
  // It does not wait for the merge that runs.
  await found.press("a");
  await run(found.queue.advance);
  expect(found.tickets.map((item) => item.thread)).toEqual(["b", "a"]);

  const refused = project();

  await refused.finish("a", "h1");
  await refused.press("a");
  await run(refused.queue.advance);
  await refused.end(MergeResult.cases.Refused.make({ reason: "A review is missing." }));
  await refused.press("a");
  await run(refused.queue.advance);
  expect(refused.tickets.at(-1)?.ticket.asIs).toBe(true);
});

it("forces a merge that waits for checks, and only the commit that the person saw", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  flow.ownChecks({ state: "pending", text: "" });
  flow.review(true);
  await flow.press("a");
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.ticket.asIs).toBe(false);

  expect(await flow.press("a", true)).toBeNull();
  // The ticket that waits for the checks holds no more.
  expect(await flow.may()).not.toBeNull();
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(2);
  expect(flow.tickets.at(-1)?.ticket).toMatchObject({ head: "h1", asIs: true });
  expect(await flow.may(true)).toBeNull();

  // A turn came between, with new work.
  flow.write("two", null);
  await flow.finish("a", "h2");
  await flow.end(MergeResult.cases.Moved.make({}));
  expect(flow.tickets.at(-1)?.ticket).toMatchObject({ head: "h2", asIs: false });

  await flow.stop("b", "h3", "Working");
  expect(await flow.press("b", true)).toContain("works on this change");
  expect(await waiting(flow)).not.toContain("b");
});

const waiting = async (flow: ReturnType<typeof project>) =>
  (await flow.state()).queue.map((item) => item.threadId);

it("keeps out what a person took out, whatever rule or grant changes", async () => {
  const flow = project();
  const id = ThreadId.make("a");

  await run(flow.queue.saveRule(null, AUTO));
  flow.review(true);
  await flow.finish("a", "h1");
  await flow.leave("a");
  await run(flow.queue.saveRule("another", AUTO));
  await run(
    flow.queue.giveGrant({ until: flow.now() + 60_000, allPaths: true, by: null, at: flow.now() }),
  );
  await run(flow.queue.giveGrant(null));
  flow.review(false);
  await run(flow.queue.advance);
  expect(await waiting(flow)).toEqual([]);
  // Nor does an agent that asks, with no new words of the person.
  expect(await run(flow.queue.problemOf(id, "notes", true))).not.toBeNull();

  await flow.press("a");
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(1);
});

it("keeps out what a person took out while the queue waited for another object", async () => {
  // The files of the change before it.
  const files = project();

  await run(files.queue.saveRule(null, AUTO));
  files.files.set("a", [".github/workflows/ci.yml"]);
  await files.ready("a", "h1");
  await files.ready("b", "h2");
  files.meanwhile.set("files:a", async () => {
    await files.leave("b");
    files.review(true);
  });
  await run(files.queue.advance);
  expect(files.meanwhile.size).toBe(0);
  expect(await waiting(files)).toEqual([]);

  // Its own diff, which the queue keeps for a yes from while the thread worked.
  const diff = project();

  await diff.stop("a", "h1", "Working");
  await diff.press("a");
  diff.meanwhile.set("diff:a", async () => void (await diff.leave("a")));
  await diff.finish("a", "h1");
  expect(diff.meanwhile.size).toBe(0);
  expect(await waiting(diff)).toEqual([]);
  expect(diff.tickets).toEqual([]);

  // The thread before it, when a grant ends.
  const look = project();

  await run(
    look.queue.giveGrant({ until: look.now() + 60_000, allPaths: true, by: null, at: look.now() }),
  );
  await look.finish("a", "h1");
  await look.finish("b", "h2");
  expect(look.tickets).toHaveLength(2);
  look.meanwhile.set("look:a", async () => void (await look.leave("b")));
  await run(look.queue.giveGrant(null));
  expect(look.meanwhile.size).toBe(0);
  expect(await waiting(look)).toEqual(["a"]);
});

it("does not merge what a person took out while its reviews and checks were read", async () => {
  // The queue is about to start the merge.
  const start = project();

  await start.ready("a", "h1");
  await start.press("a");
  start.meanwhile.set("reviews:a", async () => void (await start.leave("a")));
  await run(start.queue.advance);
  expect(start.meanwhile.size).toBe(0);
  expect(await waiting(start)).toEqual([]);
  expect(start.tickets).toEqual([]);

  // The thread asks for the last time before it merges.
  const last = project();

  await last.finish("a", "h1");
  await last.press("a");
  await run(last.queue.advance);
  last.meanwhile.set("reviews:a", async () => {
    await last.leave("a");
    last.find("It deletes all notes.");
  });
  expect(await last.may(true)).not.toBeNull();
  expect(await waiting(last)).toEqual([]);

  // The person pressed Merge, and then took it out before that was in the queue.
  const press = project();

  await press.finish("a", "h1");
  press.meanwhile.set("checks:a", async () => void (await press.leave("a")));
  expect(await press.press("a")).not.toBeNull();
  await run(press.queue.advance);
  expect(press.tickets).toEqual([]);

  // Neither a rule nor words that were read before put it back.
  const back = project();
  const id = ThreadId.make("a");

  await back.finish("a", "h1");
  await back.press("a");

  const heardAt = back.now();

  back.pass(1);
  await back.leave("a");

  for (const allowed of [
    MergeAllowed.cases.Rule.make({}),
    MergeAllowed.cases.Approval.make({ head: "h1", patch: null }),
  ])
    expect(await run(back.queue.queue(id, "notes", allowed, false, heardAt))).not.toBeNull();

  expect(await waiting(back)).toEqual([]);
});

it("keeps a forced merge forced, whatever comes at the same moment", async () => {
  // Merge, then force: the ticket of the first still waits for its checks.
  const twice = project();

  await twice.finish("a", "h1");
  await twice.press("a");
  await run(twice.queue.advance);
  twice.ownChecks({ state: "failure", text: "- test failed" });
  await twice.press("a");
  await twice.press("a", true);
  await run(twice.queue.advance);
  expect(twice.tickets.map(({ ticket }) => ticket.asIs)).toEqual([false, true]);

  // The old try ends while the queue keeps what the person said yes to.
  const ends = project();

  await ends.finish("a", "h1");
  await ends.press("a");
  await run(ends.queue.advance);
  ends.meanwhile.set(
    "diff:a",
    async () =>
      void (await ends.end(MergeResult.cases.ChecksFailed.make({ text: "- test failed" }))),
  );
  await ends.press("a", true);
  await run(ends.queue.advance);
  expect(ends.asked).toEqual([]);
  expect(ends.tickets.at(-1)?.ticket.asIs).toBe(true);

  // An agent repeats the plain yes to the same commit.
  const again = project();

  await again.finish("a", "h1");
  await again.press("a", true);
  await again.approve("a", "h1");
  expect(again.tickets.at(-1)?.ticket.asIs).toBe(true);

  // Its force counts, and not a finding that was on its way.
  again.meanwhile.set("reviews:a", async () => {
    again.find("It deletes all notes.");
  });
  expect(await again.may(true)).toBeNull();
});

it("keeps a yes that comes while the thread refuses the ticket", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  flow.free(false);
  flow.meanwhile.set("start:a", async () => void (await flow.press("a")));
  await flow.finish("a", "h1");
  expect((await flow.state()).queue).toMatchObject([
    { state: "waiting", allowed: MergeAllowed.cases.Person.make({ by: null }) },
  ]);
});

it("stops a merge of the rule for what a review found meanwhile", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  expect(await flow.may()).toBeNull();
  flow.find("It deletes all notes.");
  expect(await flow.may(true)).not.toBeNull();
  await flow.end(MergeResult.cases.Stopped.make({}));
  expect((await flow.state()).held).toHaveLength(1);
});

it("says that a merge is on its way, and keeps what allowed it", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("a", "h1");
  await flow.may(true);
  // The host did not take it, so the thread looks again.
  await flow.may();
  expect(await flow.leave("a")).toEqual({ count: 1, sent: false });

  await flow.finish("b", "h2");
  await flow.may(true);
  expect(await flow.leave("b")).toEqual({ count: 1, sent: true });
  await flow.end(merged);
  expect((await flow.state()).records).toMatchObject([
    { allowed: MergeAllowed.cases.Rule.make({}) },
  ]);

  // So its revert starts by itself.
  await run(flow.queue.mainEnded(pipelineOf({ createdAt: flow.now() }), "test failed"));
  expect(flow.started).toHaveLength(1);
});

it("merges the changes of one yes in their order, and holds the rest when one goes out", async () => {
  const flow = project();

  for (const id of ["a", "b", "c"]) await flow.finish(id, `${id}1`);

  // A new commit in one of them stops the whole yes.
  expect(await flow.approveAll(["a", "a1"], ["b", "b0"])).toContain("new commit");
  expect(flow.tickets).toEqual([]);

  expect(await flow.approveAll(["a", "a1"], ["b", "b1"], ["c", "c1"])).toBeNull();
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a"]);

  await flow.end(merged);
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a", "b"]);

  await flow.leave("b");
  await run(flow.queue.advance);

  expect(flow.tickets.map((item) => item.thread)).toEqual(["a", "b"]);
  expect((await flow.state()).held.find((item) => item.threadId === "c")?.reason).toContain(
    "did not merge",
  );
});

it("keeps the yes of a change when only the one before it left its lines", async () => {
  const flow = project();

  flow.write("one", null);
  flow.files.set("a", ["src/first.ts"]);
  // The second change was built on the first, so it shows the lines of both.
  flow.files.set("b", ["src/first.ts", "src/second.ts"]);
  await flow.finish("a", "a1");
  await flow.finish("b", "b1");
  await flow.approveAll(["a", "a1"], ["b", "b1"]);
  flow.free(false);
  await flow.end(merged);

  // With the first one in the base, only its own lines are left.
  flow.files.set("b", ["src/second.ts"]);
  flow.write("one", "It removes the first file.");
  flow.free(true);
  await flow.finish("b", "b2");

  expect(flow.tickets.at(-1)).toMatchObject({ thread: "b", ticket: { head: "b2" } });
});

it("merges in the newest order, and no two changes wait for each other", async () => {
  const flow = project();

  for (const id of ["a", "b", "c"]) await flow.finish(id, `${id}1`);

  flow.free(false);
  await flow.approveAll(["a", "a1"], ["b", "b1"]);
  await flow.approveAll(["b", "b1"], ["c", "c1"], ["a", "a1"]);
  flow.free(true);
  await run(flow.queue.advance);

  for (const _ of ["b", "c", "a"]) await flow.end(merged);

  expect(flow.tickets.map((item) => item.thread)).toEqual(["b", "c", "a"]);

  // A change that waits for one outside the new order goes on waiting for it.
  for (const id of ["d", "e", "f"]) await flow.finish(id, `${id}1`);

  flow.free(false);
  await flow.approveAll(["d", "d1"], ["e", "e1"]);
  await flow.approveAll(["e", "e1"], ["f", "f1"]);
  flow.free(true);
  await run(flow.queue.advance);

  expect(flow.tickets.slice(3).map((item) => item.thread)).toEqual(["d"]);
});

const attempt = (number: number, kept?: boolean) => ({
  attempt: { group: "g", number, ...(kept === undefined ? undefined : { kept }) },
});

it("merges none of several attempts by a rule before a person keeps one", async () => {
  const flow = project();

  await run(flow.queue.saveRule(null, AUTO));
  await flow.change("b", { ...attempt(2), state: "Working" });
  await flow.finish("a", "h1", attempt(1));
  await flow.finish("b", "h2", attempt(2));
  expect(flow.tickets).toHaveLength(0);

  // The second one started while the first was on its way.
  await flow.finish("c", "h3");
  await flow.change("c", { attempt: { group: "h", number: 1 } });
  await flow.change("d", { attempt: { group: "h", number: 2 }, state: "Working" });
  expect(await flow.may(true)).toContain("one of several attempts");

  await flow.change("a", { ...attempt(1, false), state: "Resolved" });
  await flow.change("b", attempt(2, true));
  await run(flow.queue.look(ThreadId.make("b")));
  await run(flow.queue.advance);
  expect(flow.tickets.map((item) => item.thread)).toEqual(["c", "b"]);
});
