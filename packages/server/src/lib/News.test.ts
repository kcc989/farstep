import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary, WorkerReport } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it } from "vitest";
import type { After } from "./MergeQueue.ts";
import { ALONE_LIMIT, type Deps, HOUR_LIMIT, make } from "./News.ts";

const MINUTE = 60_000;

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const working = (id: string): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("prj_a"),
  kind: "worker",
  title: `Title of ${id}`,
  state: "Working",
  waitingReason: null,
  reauthUrl: null,
  branch: `farstep/${id}`,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 1,
});

const reported = (id: string, summary: string): ThreadSummary => ({
  ...working(id),
  state: "Idle",
  report: {
    outcome: "done",
    summary,
    prUrl: null,
    branch: null,
    testsPassed: null,
    testsFailed: null,
    failureCause: null,
  },
});

const finished = (id: string, head = "a1"): ThreadSummary => ({
  ...reported(id, "The export works."),
  state: "ReadyForReview",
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
});

const project = () => {
  const stored = new Map<string, unknown>();
  const threads = new Map<string, ThreadSummary>();
  const turns: Array<string> = [];
  /** The reports in the chat: their words, then their files. */
  const shown: Array<ReadonlyArray<string>> = [];

  /** After how long each next look was planned. */
  const planned: Array<number> = [];

  const pending: After = { state: "pending", text: "" };

  const world = {
    now: 1_000_000,
    checks: pending,
    reviewing: false,
    queued: false,
    held: "",
    found: "",
    /** Happens while a look reads the reviews. */
    onRead: () => {},
  };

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

  const news = make({
    kv,
    now: () => world.now,
    thread: (id) => Effect.sync(() => threads.get(id) ?? null),
    threads: Effect.sync(() => [...threads.values()]),
    checks: () => Effect.sync(() => world.checks),
    reviews: () =>
      Effect.sync(() => {
        world.onRead();

        return { running: world.reviewing, problem: null };
      }),
    foundInMerged: () => Effect.sync(() => (world.found === "" ? null : world.found)),
    merging: () =>
      Effect.sync(() => ({ queued: world.queued, held: world.held === "" ? null : world.held })),
    authorOf: () => Effect.sync(() => undefined),
    show: (_id, report, files) =>
      Effect.sync(() => void shown.push([report.summary, ...files.map(({ name }) => name)])),
    wake: (_requestId, text) => Effect.sync(() => void turns.push(text)),
    later: (after) => Effect.sync(() => void planned.push(after)),
  });

  const change = async (next: ThreadSummary) => {
    const previous = threads.get(next.id) ?? null;

    threads.set(next.id, next);
    await run(news.threadChanged(previous, next));
  };

  /** A whole turn of the thread. */
  const turn = async (end: ThreadSummary) => {
    await change(working(end.id));
    await change(end);
  };

  const look = async (after = MINUTE) => {
    world.now += after;
    await run(news.look);
  };

  const ended = (id: string, source: "person" | "route", outcome: "completed" | "stopped") =>
    run(news.runEnded({ threadId: ThreadId.make(id), source, outcome }));

  return { news, turns, shown, planned, world, change, turn, look, ended };
};

const says = (thread: ThreadSummary, summary: string): ThreadSummary =>
  thread.report === null ? thread : { ...thread, report: { ...thread.report, summary } };

it("delivers all parallel thread results to the project chat once", async () => {
  const { turn, look, turns, shown } = project();
  const tasks = ["export", "search", "import"];
  await Promise.all(tasks.map((task) => turn(reported(`thr_${task}`, `Finished ${task}`))));
  await look();
  await look();
  expect(shown).toHaveLength(tasks.length);

  for (const task of tasks) {
    expect(shown).toContainEqual([`Finished ${task}`]);
    expect(turns.filter((text) => text.includes(`Finished ${task}`))).toHaveLength(1);
  }
});

it("shows one report for one piece of work, also when it merges by itself", async () => {
  const { news, shown, world, turn, look, ended } = project();
  const merged = (id: string) => run(news.merged(ThreadId.make(id), `notes@${id}`));

  // Its checks run, and a repair gives another report.
  await turn(finished("thr_a"));
  await look();
  await turn(says(finished("thr_a", "b2"), "The export works, and its test too."));
  await look();
  expect(shown).toEqual([]);

  world.checks = { state: "success", text: "" };
  await look();
  expect(shown).toEqual([["The export works, and its test too."]]);

  // A conflict on the way to the merge.
  world.queued = true;
  await turn(says(finished("thr_a", "c3"), "The conflict is gone."));
  await merged("thr_a");
  await look();
  expect(shown).toHaveLength(1);

  // The owner allowed the merge ahead of time, so the merge is the first news of it.
  await turn(finished("thr_b"));
  await look();
  expect(shown).toHaveLength(1);
  await merged("thr_b");
  await look();
  expect(shown.slice(1)).toEqual([["The export works."]]);

  // The owner reads the answer in the thread.
  await turn(reported("thr_c", "It is blue now."));
  await ended("thr_c", "person", "completed");
  await look();
  expect(shown).toHaveLength(2);
});

const picture = (name: string) => ({
  path: `attachments/${name}`,
  name,
  contentType: "image/png",
  size: 1,
});

const withReport = (thread: ThreadSummary, more: Partial<WorkerReport>): ThreadSummary =>
  thread.report === null ? thread : { ...thread, report: { ...thread.report, ...more } };

const plan = (id: string, city: string, decisions: string[] = []) =>
  withReport(reported(id, "Updated the delivery plan."), {
    handoff: { result: `Deliver to ${city}`, decisions, openQuestions: [], files: [] },
  });

it("delivers a changed handoff once even when both workers keep the same summary", async () => {
  const { turn, look, turns, shown, ended } = project();

  await turn(plan("thr_a", "Paris"));
  await turn(plan("thr_b", "Madrid"));
  await look();
  expect(turns[0]).toContain("Deliver to Paris");
  expect(turns[0]).toContain("Deliver to Madrid");

  for (const decisions of [[], ["By train"], ["By train"]]) {
    await turn(plan("thr_a", "Lisbon", decisions));
    await ended("thr_a", "route", "completed");
    await look();
    await look();
  }

  expect(shown).toHaveLength(4);
  expect(turns).toHaveLength(3);
  expect(turns[1]).toContain("Deliver to Lisbon");
  expect(turns[2]).toContain("Decisions: By train");
});

it("shows the answer to a wish from the project chat, also when the work did not change", async () => {
  const { shown, turns, world, turn, look, ended } = project();

  world.checks = { state: "success", text: "" };
  await turn(finished("thr_a"));
  await look();

  // The same commit and other words.
  await turn(
    withReport(finished("thr_a"), { summary: "So it looks.", files: [picture("phone.png")] }),
  );
  await ended("thr_a", "route", "completed");
  await look();
  expect(shown.slice(1)).toEqual([["So it looks.", "phone.png"]]);
  expect(turns).toHaveLength(1);

  // Only a reply: the summary stays as it was.
  await turn(reported("thr_b", "The button is green."));
  await look();

  const answered = withReport(reported("thr_b", "The button is green."), {
    reply: "Here it is.",
    files: [picture("button.png")],
  });

  await turn(answered);
  await ended("thr_b", "route", "completed");
  await look();
  expect(shown.slice(3)).toEqual([["Here it is.", "button.png"]]);

  // Farstep starts the next turn, and nothing is new.
  await turn(answered);
  await look();
  expect(shown).toHaveLength(4);
});

it("tells of a finished change when its checks and reviews ended, once", async () => {
  const { turns, world, turn, look } = project();

  world.reviewing = true;
  await turn(finished("thr_a"));
  await look();
  expect(turns).toEqual([]);

  world.checks = { state: "success", text: "" };
  await look();
  expect(turns).toEqual([]);

  world.reviewing = false;
  await look();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain('"Title of thr_a" (thr_a)');
  expect(turns[0]).toContain("Its checks passed.");

  // A turn that only confirms the same commit is no news.
  await turn(finished("thr_a"));
  await look();
  expect(turns).toHaveLength(1);

  await turn(finished("thr_a", "b2"));
  await look();
  expect(turns).toHaveLength(2);
});

const checked = (state: "pending" | "success"): ThreadSummary => {
  const thread = finished("thr_a");

  return thread.change === undefined
    ? thread
    : {
        ...thread,
        changes: [
          {
            ...thread.change,
            url: "https://github.com/me/notes/pull/1",
            checks: { sha: "a1", state, at: 1 },
          },
        ],
      };
};

it("looks again soon when checks or a review end, and each minute for what it missed", async () => {
  const { change, look, news, planned, turn, world } = project();
  const id = ThreadId.make("thr_a");
  const next = () => planned.at(-1);

  // Nothing waits for them.
  await run(news.settled(id));
  expect(planned).toEqual([]);

  await turn(checked("pending"));
  await look();
  expect(next()).toBe(MINUTE);

  await run(news.settled(id));
  expect(next()).toBe(10_000);

  // The thread read them at the Git host of its pull request.
  await look();
  expect(next()).toBe(MINUTE);
  await change(checked("success"));
  expect(next()).toBe(10_000);

  // One that ends while a look runs keeps its time.
  world.onRead = () => {
    world.onRead = () => {};

    void run(news.settled(id));
  };

  await look();
  expect(next()).toBe(10_000);
  await look();
  expect(next()).toBe(MINUTE);
});

it("tells of a merge by hand too, and of each merge once", async () => {
  const { news, turns, turn, look, ended } = project();
  const merged = (merge: string) => run(news.merged(ThreadId.make("thr_a"), merge));

  // The owner talks with the thread, and merged on the Git host: what comes after it still must.
  await turn(reported("thr_a", "It is merged."));
  await ended("thr_a", "person", "completed");
  await merged("notes@a1");
  await look();
  expect(turns).toHaveLength(1);

  // The queue, the thread and the Git host can each tell it, also much later.
  await merged("notes@a1");
  await look();
  expect(turns).toHaveLength(1);

  await merged("docs@b2");
  await look();
  expect(turns).toHaveLength(2);
});

it("stops after many turns with no word from a person", async () => {
  const { turns, turn, look, ended } = project();

  for (let count = 0; count < HOUR_LIMIT + 1; count += 1) {
    await turn(reported("thr_a", `Answer ${count}`));
    await look(1);
  }

  expect(turns).toHaveLength(HOUR_LIMIT);

  // The hour is over: the one that waited is told.
  await look(61 * MINUTE);
  expect(turns).toHaveLength(HOUR_LIMIT + 1);

  for (let count = 0; count < ALONE_LIMIT; count += 1) {
    await turn(reported("thr_a", `Later answer ${count}`));
    await look(10 * MINUTE);
  }

  expect(turns).toHaveLength(ALONE_LIMIT);

  await ended("thr_chat", "person", "completed");
  await turn(reported("thr_a", "The last answer."));
  await look(10 * MINUTE);
  expect(turns).toHaveLength(ALONE_LIMIT + 1);
});

it("tells at once why a merge stopped that the owner said yes to", async () => {
  const { news, turns, world, change, look } = project();

  await change(finished("thr_a"));
  world.reviewing = true;
  world.held = "GitHub refused it.";
  await run(news.stopped(ThreadId.make("thr_a")));
  await look();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain("GitHub refused it.");

  // Its agent put it back before the chat heard of it.
  await run(news.stopped(ThreadId.make("thr_a")));
  world.queued = true;
  await look();
  expect(turns).toHaveLength(1);
});

const attempt = (number: number) => ({ attempt: { group: "g", number } });

it("tells of several attempts at one task together, when the last one ended", async () => {
  const { change, look, turn, turns, world } = project();

  world.checks = { state: "success", text: "" };
  await change({ ...working("thr_b"), ...attempt(2) });
  await turn({ ...finished("thr_a"), ...attempt(1) });
  await look();
  expect(turns).toEqual([]);

  await change({ ...finished("thr_b"), ...attempt(2) });
  await look();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toContain("Title of thr_a");
  expect(turns[0]).toContain("Title of thr_b");
  expect(turns[0]).toContain("attempt_keep");
});
