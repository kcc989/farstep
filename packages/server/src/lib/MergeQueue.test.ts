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
  /** Threads of a goal whose merges a person allowed. */
  const goal = new Set<string>();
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
    goalGrant: (id) => Effect.sync(() => (goal.has(id) ? { by: null, at: 0 } : null)),
    filesOf: (id) => Effect.sync(() => files.get(id) ?? ["src/app.ts"]),
    reviews: () =>
      Effect.sync(() => ({
        running: reviewing,
        problem: reviewing ? null : problem,
        finding: problem,
        proved,
      })),
    diffOf: (id) =>
      Effect.sync(() =>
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
      Effect.sync(() => {
        tickets.push({ thread, ticket });

        return true;
      }),
    look: () => Effect.void,
    ask: (id, _request, text) => Effect.sync(() => void asked.push(`${id}: ${text}`)),
    waitForOwner: (id) => Effect.sync(() => void waits.push(id)),
    checks: () => Effect.sync(() => own),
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
  const finish = async (id: string, head: string) => {
    const thread = threadOf(id, head);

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
    end,
    state,
    files,
    goal,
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
    ownChecks: (next: After) => (own = next),
    press: (id: string) => run(queue.press(ThreadId.make(id), null)),
    checks: (next: After) => (after = next),
    fixTip: () => (tip = true),
  };
};

const merged = MergeResult.cases.Merged.make({ commit: "c1" });

it("wants a card for a path that always asks, and for a commit that a person took out", async () => {
  const flow = project();
  const id = ThreadId.make("thr_a");

  await flow.finish("thr_a", "h1");
  expect(await run(flow.queue.needsCard(id, "notes"))).toBe(false);

  flow.files.set("thr_a", [".github/workflows/ci.yml"]);
  expect(await run(flow.queue.needsCard(id, "notes"))).toBe(true);
  flow.files.delete("thr_a");

  await run(flow.queue.queue(id, null, MergeAllowed.cases.Person.make({ by: null })));
  await run(flow.queue.leave(id));
  expect(await run(flow.queue.needsCard(id, "notes"))).toBe(true);

  await flow.finish("thr_a", "h2");
  expect(await run(flow.queue.needsCard(id, "notes"))).toBe(false);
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

it("lets what a person said yes to wait for no other merge, and the rule's changes wait for it", async () => {
  const flow = project();

  for (const id of ["a", "b"]) await flow.finish(id, "h1");

  await flow.press("a");
  await flow.press("b");
  await run(flow.queue.advance);
  expect(flow.tickets.map(({ thread, ticket }) => [thread, ticket.direct])).toEqual([
    ["a", true],
    ["b", true],
  ]);

  await run(flow.queue.saveRule(null, AUTO));
  await flow.finish("c", "h1");
  expect(flow.tickets).toHaveLength(2);

  for (const id of ["a", "b"]) {
    const ticket = flow.tickets.find((item) => item.thread === id)?.ticket.id ?? "";

    await run(flow.queue.ended(ThreadId.make(id), "notes", ticket, "h1", merged));
  }

  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)).toMatchObject({ thread: "c", ticket: { direct: false } });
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
  const may = () => run(flow.queue.mayMerge(ThreadId.make("a"), "notes", ticket));

  expect(await may()).toBeNull();
  flow.pass(60_000);
  expect(await may()).not.toBeNull();
  expect((await flow.state()).held).toHaveLength(1);
});

it("merges the changes of a goal that a person allowed, and no others", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.finish("b", "h2");
  flow.files.set("c", ["db/migrations/002.sql"]);
  await flow.finish("c", "h3");

  flow.goal.add("a").add("c");
  await run(flow.queue.goalChanged);
  await run(flow.queue.advance);
  expect(flow.tickets.map((item) => item.thread)).toEqual(["a"]);

  // The goal was paused, stopped, or asks again.
  const ticket = flow.tickets[0]?.ticket.id ?? "";
  const may = () => run(flow.queue.mayMerge(ThreadId.make("a"), "notes", ticket));

  expect(await may()).toBeNull();
  flow.goal.clear();
  expect(await may()).not.toBeNull();
});

it("keeps a change out that a person took out, also when its goal goes on", async () => {
  const flow = project();

  flow.goal.add("a");
  await flow.finish("a", "h1");
  await run(flow.queue.leave(ThreadId.make("a")));
  await run(flow.queue.goalChanged);
  await run(flow.queue.advance);
  expect((await flow.state()).queue).toHaveLength(0);
});

const conflict = MergeResult.cases.Conflict.make({ base: "main" });

const stillAllowed = (flow: ReturnType<typeof project>) =>
  run(flow.queue.allowed(ThreadId.make("a"), "notes"));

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

it("measures small steps from the first yes, also when the agent asks again in between", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  await flow.end(conflict);
  flow.write("two", null);
  await flow.finish("a", "h2");
  await flow.approve("a", "h2");
  await flow.end(conflict);
  // Back to the code of the first yes: nothing is different from it.
  flow.write("one", "It is something else.");
  await flow.finish("a", "h3");
  expect(flow.compared.at(-1)).toBe("");
  expect(await stillAllowed(flow)).toBe(true);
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

it("also compares a change that a person merged with the button", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  await flow.press("a");
  await run(flow.queue.advance);
  await flow.end(conflict);
  flow.write("two", "It has a new page.");
  await flow.finish("a", "h2");
  expect((await flow.state()).held[0]?.reason).toContain("It has a new page.");
});

it("does not wait for a review after a yes, but stops for what it found", async () => {
  const flow = project();

  flow.review(true);
  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  expect(flow.tickets).toHaveLength(1);

  const may = () =>
    run(flow.queue.mayMerge(ThreadId.make("a"), "notes", flow.tickets.at(-1)?.ticket.id ?? ""));

  expect(await may()).toBeNull();
  flow.find("It deletes all notes.");
  expect(await may()).not.toBeNull();
  await flow.end(MergeResult.cases.Stopped.make({}));
  expect(flow.tickets).toHaveLength(1);

  // The review sent it to the agent, and the yes lasts through that repair.
  flow.find(null);
  await flow.finish("a", "h2");
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.ticket.head).toBe("h2");
  expect(flow.stopped).toEqual([]);
});

it("waits for the reviews when a person chose that, and merges when they pass", async () => {
  const flow = project();
  const id = ThreadId.make("a");
  const byPerson = MergeAllowed.cases.Person.make({ by: null });

  flow.review(true);
  await flow.finish("a", "h1");
  await run(flow.queue.queue(id, null, byPerson, true));
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(0);
  expect((await flow.state()).queue[0]?.note).toBe("Merges when its review passes");
  expect(await run(flow.queue.afterReviewsSince(id, "notes"))).toBe(flow.now());

  flow.review(false);
  await run(flow.queue.reviewEnded(id));
  await run(flow.queue.advance);
  expect(flow.tickets.at(-1)?.ticket).toMatchObject({ head: "h1", direct: true, asIs: false });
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

it("ends the wait for the reviews when the person presses Merge now", async () => {
  const flow = project();
  const id = ThreadId.make("a");

  flow.review(true);
  await flow.finish("a", "h1");
  await run(flow.queue.queue(id, null, MergeAllowed.cases.Person.make({ by: null }), true));
  await run(flow.queue.advance);
  await flow.press("a");
  expect(await run(flow.queue.afterReviewsSince(id, "notes"))).toBeNull();
  await run(flow.queue.advance);
  expect(flow.tickets).toHaveLength(1);
});

it("stops an approved merge when the agent does not repair what a review found", async () => {
  const flow = project();

  await flow.finish("a", "h1");
  flow.find("It deletes all notes.");
  await flow.approve("a", "h1");
  expect(flow.tickets).toHaveLength(0);
  expect((await flow.state()).held[0]?.reason).toBe("It deletes all notes.");
  expect(flow.stopped).toEqual(["a"]);
});

it("lets an agent take a change out, and new words put it back", async () => {
  const flow = project();
  const id = ThreadId.make("a");

  await flow.finish("a", "h1");
  await flow.approve("a", "h1");
  expect(await run(flow.queue.leave(id, true))).toBe(1);
  expect(await run(flow.queue.leave(id, true))).toBe(0);
  expect(flow.stopped).toEqual([]);
  expect(await run(flow.queue.needsCard(id, "notes"))).toBe(false);
});

it("puts a yes on a card in the queue at once, for the commit on the card", async () => {
  const flow = project();
  const threadId = ThreadId.make("a");
  const card = { threadId, repository: "notes", head: "h1", patch: null };
  const allowed = () => run(flow.queue.allowed(threadId, "notes"));

  await flow.finish("a", "h1");
  expect(await run(flow.queue.approve({ ...card, head: "h0" }))).toContain("changed");
  expect([(await flow.state()).queue.length, await allowed()]).toEqual([0, false]);

  expect(await run(flow.queue.approve(card))).toBeNull();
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

const fixed = async (flow: ReturnType<typeof project>) =>
  (await flow.state()).records[0]?.after === "passed";

it("asks for no revert any more when the default branch passes again", async () => {
  const broken = async () => {
    const flow = project();

    await flow.finish("a", "h1");
    await flow.press("a");
    await run(flow.queue.advance);
    await flow.end(merged);
    flow.checks({ state: "failure", text: "test failed" });
    await run(flow.queue.advance);

    return flow;
  };

  const checks = await broken();

  // A deploy that works does not say that the checks pass.
  await run(checks.queue.mainEnded("notes", "c1", true, "", checks.now() + 1));
  await run(checks.queue.recheck);
  expect(await fixed(checks)).toBe(false);

  checks.fixTip();
  await run(checks.queue.recheck);
  expect(await fixed(checks)).toBe(true);

  const both = await broken();

  await run(both.queue.mainEnded("notes", "c1", false, "deploy failed", both.now()));
  both.fixTip();
  await run(both.queue.recheck);
  expect(await fixed(both)).toBe(false);

  // One from before the merge says nothing; one of newer work does.
  await run(both.queue.mainEnded("notes", "c0", true, "", both.now() - 1));
  expect(await fixed(both)).toBe(false);
  await run(both.queue.mainEnded("notes", "c2", true, "", both.now() + 1));
  expect(await fixed(both)).toBe(true);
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
