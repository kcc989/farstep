import {
  type Automation,
  type AutomationDraft,
  type EventDraft,
  Trigger,
} from "@farstep/contract/Automation";
import { AutomationId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";
import { type Deps, type Job, listens, make, type Work } from "./Automations.ts";
import * as Events from "./Events.ts";

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const summaryOf = (id: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("proj_a"),
  kind: "worker",
  title: "Add import",
  state: "Idle",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 1,
  ...over,
});

const on = (event: string, where: Readonly<Record<string, string>> = {}) =>
  Trigger.cases.Event.make({
    event,
    where: Object.entries(where).map(([fact, like]) => ({ fact, like })),
  });

const draftOf = (over: Partial<AutomationDraft>): AutomationDraft => ({
  title: "Fix it",
  prompt: "Find the cause.",
  on: on("deploy.failed"),
  target: "thread",
  maxPerDay: 20,
  ...over,
});

const happened = (
  name: EventDraft["name"],
  key: string,
  over: Partial<EventDraft> = {},
): EventDraft => ({
  name,
  key,
  title: `${name} ${key}`,
  text: "",
  url: null,
  threadId: null,
  facts: {},
  ...over,
});

/** A project with no presets, where each job runs at once. `threads`: how a thread is now. */
const project = (threads: ReadonlyMap<string, Partial<ThreadSummary>> = new Map()) => {
  const stored = new Map<string, unknown>([["automations-ready", true]]);
  const jobs: Array<Job> = [];
  const started: Array<Work> = [];
  const told: Array<Work> = [];
  const armed = new Map<string, string | null>();
  let clock = 1_800_000_000_000;
  let made = 0;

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
    remove: (key) => Effect.sync(() => void stored.delete(key)),
  };

  const automations = make({
    kv,
    now: () => clock,
    newId: () => AutomationId.make(`auto_${(made += 1)}`),
    thread: (id) => Effect.succeed(summaryOf(id, threads.get(id))),
    isConversation: Effect.succeed(false),
    start: (work) =>
      Effect.gen(function* () {
        started.push(work);
        const id = ThreadId.make(`thr_${started.length}`);

        yield* automations.setChain(id, work.chain);

        return id;
      }),
    tellChat: (work) =>
      Effect.sync(() => {
        told.push(work);

        return ThreadId.make("thr_chat");
      }),
    tellThread: (id, work) =>
      Effect.sync(() => {
        told.push(work);

        return id;
      }),
    later: (job) => Effect.sync(() => void jobs.push(job)),
    arm: (id, schedule) => Effect.sync(() => void armed.set(id, schedule?.cron ?? null)),
    mcp: {
      listen: () => Effect.succeed(null),
      keep: () => Effect.void,
      problems: Effect.succeed(new Map()),
      adopt: Effect.succeed([]),
    },
  });

  const add = async (draft: Partial<AutomationDraft>) => {
    const saved = await run(automations.save(null, draftOf(draft), "person", true));

    // SAFETY: a valid draft below the limit is always saved.
    return saved as Automation;
  };

  const emit = async (draft: EventDraft) => {
    clock += 1000;
    await run(automations.emit(draft));

    for (const job of jobs.splice(0)) await run(automations.fire(job));
  };

  return { automations, add, emit, stored, started, told, armed };
};

describe("automations", () => {
  it("starts a thread for the event that it listens to, once", async () => {
    const { add, emit, started, automations } = project();
    const { id } = await add({ on: on("deploy.failed", { branch: "main" }) });
    const failed = happened("deploy.failed", "p1", { facts: { branch: "main" }, text: "exit 1" });

    await emit(failed);
    await emit(failed);
    await emit(happened("deploy.failed", "p2", { facts: { branch: "other" } }));
    await emit(happened("deploy.finished", "p3", { facts: { branch: "main" } }));

    expect(started).toHaveLength(1);
    expect(started[0]?.text).toContain("Find the cause.");
    expect(started[0]?.text).toContain("exit 1");
    expect(await run(automations.runs(id))).toMatchObject([
      { outcome: "started", threadId: "thr_1" },
    ]);
  });

  it("does not run on what its own work caused", async () => {
    const { add, emit, started, automations } = project();
    const first = await add({ on: on("thread.finished") });

    await emit(happened("thread.finished", "a"));
    await emit(happened("thread.finished", "b", { threadId: ThreadId.make("thr_1") }));

    expect(started).toHaveLength(1);
    expect(await run(automations.runs(first.id))).toMatchObject([
      { outcome: "skipped" },
      { outcome: "started" },
    ]);
  });

  it("stops two automations that start each other", async () => {
    const { add, emit, started } = project();

    await add({ title: "A", on: on("issue.opened") });
    await add({ title: "B", on: on("thread.finished") });

    await emit(happened("issue.opened", "1"));

    // Each thread that starts opens an issue and finishes.
    for (let index = 0; index < started.length && index < 20; index += 1) {
      const threadId = ThreadId.make(`thr_${index + 1}`);

      await emit(happened("thread.finished", `t${index}`, { threadId }));
      await emit(happened("issue.opened", `i${index}`, { threadId }));
    }

    expect(started).toHaveLength(2);
  });

  it("tries a failure again, up to the limit", async () => {
    const { add, emit, started, automations } = project();
    const { id } = await add({});

    await emit(happened("deploy.failed", "0"));

    for (const index of [1, 2, 3])
      await emit(
        happened("deploy.failed", String(index), { threadId: ThreadId.make(`thr_${index}`) }),
      );

    expect(started).toHaveLength(3);
    expect((await run(automations.runs(id)))[0]?.reason).toContain("tried 3 times");
  });

  it("stops at its runs in a day, and when a person turns it off", async () => {
    const { add, emit, started, automations } = project();
    const { id } = await add({ maxPerDay: 2, on: on("issue.opened") });

    for (const key of ["1", "2", "3"]) await emit(happened("issue.opened", key));

    expect(started).toHaveLength(2);
    expect((await run(automations.runs(id)))[0]?.reason).toContain("its limit");

    await add({ title: "Other", on: on("issue.closed") });
    await run(automations.setEnabled(id, false));
    await emit(happened("issue.opened", "4"));

    expect(await run(automations.runs(id))).toHaveLength(3);
  });

  it("holds all automations of a project to one limit", async () => {
    const { add, emit, started } = project();

    await add({ maxPerDay: 100, on: on("issue.opened") });

    for (let index = 0; index < 25; index += 1) await emit(happened("issue.opened", String(index)));

    expect(started).toHaveLength(20);
  });

  it("listens to people outside the team only when it says so", () => {
    const issue = { name: "issue.opened", facts: { title: "It crashes (again)", from: "outside" } };

    expect(listens(on("issue.opened"), issue)).toBe(false);
    expect(listens(on("issue.opened", { from: "*" }), issue)).toBe(true);
    expect(listens(on("issue.opened", { from: "outside", title: "*CRASHES (*" }), issue)).toBe(
      true,
    );
    expect(listens(on("issue.opened", { from: "team" }), issue)).toBe(false);
  });

  it("takes over scheduled tasks with their ids, and adds the presets", async () => {
    const { automations, stored } = project();

    stored.delete("automations-ready");
    stored.set("sched:sch_1", {
      id: "sch_1",
      title: "Triage",
      prompt: "Read new issues.",
      cron: "0 9 * * *",
      timeZone: "UTC",
      paused: true,
      createdAt: 1,
      runs: 4,
      lastRunAt: 2,
      lastThreadId: null,
      lastError: null,
    });

    const all = await run(automations.list);

    expect(all.map((item) => [item.id, item.enabled])).toEqual([
      ["sch_1", false],
      ["preset-failed-deploy", true],
      ["preset-failed-merge", true],
    ]);
    expect(all[0]).toMatchObject({
      runs: 4,
      on: Trigger.cases.Schedule.make({ cron: "0 9 * * *", timeZone: "UTC" }),
    });
  });

  it("has a routine once, and waits for the work of its last run", async () => {
    const threads = new Map<string, Partial<ThreadSummary>>([["thr_1", { state: "Working" }]]);
    const { automations, started } = project(threads);

    const weekly = draftOf({
      on: Trigger.cases.Schedule.make({ cron: "0 6 * * 2", timeZone: "UTC" }),
    });

    const turnOn = () => run(automations.save(null, weekly, "person", true, "dead-code"));

    await turnOn();
    await turnOn();

    const [routine, ...others] = await run(automations.list);

    expect(others).toEqual([]);

    // SAFETY: the list has the routine that was just saved.
    const { id } = routine as Automation;

    await run(automations.tick(id));
    await run(automations.tick(id));
    expect(started).toHaveLength(1);
    expect((await run(automations.runs(id)))[0]).toMatchObject({ outcome: "skipped" });

    threads.set("thr_1", { state: "Resolved" });
    await run(automations.tick(id));
    expect(started).toHaveLength(2);
  });

  it("keeps the timer in step with a schedule", async () => {
    const { add, automations, armed } = project();

    const { id } = await add({
      on: Trigger.cases.Schedule.make({ cron: "0 9 * * *", timeZone: "UTC" }),
    });

    expect(armed.get(id)).toBe("0 9 * * *");
    await run(automations.setEnabled(id, false));
    expect(armed.get(id)).toBe(null);
  });
});

const names = (before: ThreadSummary, after: ThreadSummary) =>
  Events.ofThread(before, after).map((event) => event.name);

const report = (id: string) =>
  JSON.stringify({ data: { event: { title: `Row ${id} not found` } } });

describe("events", () => {
  const change = {
    repository: "shop",
    branch: "farstep/import",
    base: "main",
    head: "c1",
    commits: 1,
    files: 1,
    insertions: 1,
    deletions: 0,
    state: "open" as const,
  };

  it("reads the steps of a thread and its change", () => {
    const idle = summaryOf("thr_1");
    const open = summaryOf("thr_1", { change });

    expect(names(idle, open)).toEqual(["change.opened"]);
    expect(names(open, { ...open, change: { ...change, head: "c2" } })).toEqual(["change.updated"]);
    expect(names(open, { ...open, change: { ...change, baseState: "conflict" } })).toEqual([
      "change.conflict",
    ]);
    expect(
      names(open, { ...open, state: "Resolved", change: { ...change, state: "merged" } }),
    ).toEqual(["change.merged"]);
    expect(names(open, { ...open, state: "Resolved" })).toEqual(["change.closed"]);
    expect(names(open, open)).toEqual([]);
    expect(names(idle, { ...idle, state: "WaitingOnYou" })).toEqual(["thread.waiting"]);
  });

  it("gives a pull request the same event from its thread and from GitHub", () => {
    const prUrl = "https://github.com/acme/shop/pull/7";

    const hook = (action: string, merged: boolean) =>
      JSON.stringify({
        action,
        pull_request: {
          title: "Import",
          body: null,
          html_url: prUrl,
          merged,
          author_association: "NONE",
          head: { ref: "farstep/import", sha: "c1" },
        },
        repository: { full_name: "acme/shop" },
      });

    const [mine] = Events.ofThread(summaryOf("thr_1"), summaryOf("thr_1", { prUrl, prHead: "c1" }));
    const theirs = Events.ofGithub("pull_request", hook("opened", false));

    expect(theirs?.draft.name).toBe("change.opened");
    expect(theirs?.draft.key).toBe(mine?.key);
    expect(theirs?.draft.facts["from"]).toBe("outside");
    expect(Events.ofGithub("pull_request", hook("closed", true))?.draft.name).toBe("change.merged");
    expect(Events.ofGithub("pull_request", hook("closed", false))?.draft.name).toBe(
      "change.closed",
    );
    expect(Events.ofGithub("pull_request", hook("labeled", false))).toBe(null);
  });

  it("tells of each repository that a thread changed", () => {
    const url = "https://github.com/acme/api/pull/3";
    const first = { ...change, url: null };
    const second = { ...change, repository: "acme/api", url };
    const before = summaryOf("thr_1", { changes: [first, second] });

    const after = summaryOf("thr_1", { changes: [first, { ...second, state: "merged" }] });

    expect(Events.ofThread(summaryOf("thr_1"), before).map(({ url: at }) => at)).toEqual([
      null,
      url,
    ]);
    // The key that the webhook of the same merge has, so it counts once.
    expect(Events.ofThread(before, after).map(({ name, key }) => [name, key])).toEqual([
      ["change.merged", `${url}@c1`],
    ]);
  });

  it("counts reports of one error as one event", () => {
    const first = Events.ofError(report("812"), "sentry", 0);

    expect(first.facts["title"]).toBe("Row 812 not found");
    expect(Events.ofError(report("97"), "sentry", 1000).key).toBe(first.key);
    expect(Events.ofError("disk full\nat main", "", 0).facts["title"]).toBe("disk full");
  });
});
