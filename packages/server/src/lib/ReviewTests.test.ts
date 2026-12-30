import { REVIEW_PRESETS, VERIFIER } from "@farstep/contract/AgentFile";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { type Case, type Deps, make } from "./ReviewTests.ts";
import * as Tools from "./ReviewTestTools.ts";

const AGENT = REVIEW_PRESETS[0] ?? VERIFIER;

const thread = ThreadId.make("thr_owner");

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  // SAFETY: nothing here reaches a Durable Object, so no runtime context is needed.
  Effect.runPromise(effect as Effect.Effect<A>);

const change = (number: number, isBug: boolean): Case => ({
  repository: "notes",
  commit: String(number).padStart(40, "0"),
  title: `Change ${number}`,
  task: "Import notes.",
  fault: isBug ? { path: "a.ts", text: "Loses a row.", fixedBy: "f".repeat(40) } : null,
});

const summaryOf = (id: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("proj_a"),
  kind: "reviewer",
  title: "",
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

/** A project with a test set, where each review does what the test says. */
const project = async (cases: ReadonlyArray<Case>) => {
  const stored = new Map<string, unknown>();
  const open: Array<string> = [];
  const stopped: Array<string> = [];
  const erased: Array<string> = [];
  const told: Array<string> = [];
  let clock = 1;
  let made = 0;
  let waits = true;

  const kv: Deps["kv"] = {
    get: <S extends { readonly Type: unknown }>(_schema: S, key: string) =>
      // SAFETY: the test reads each key with the schema that wrote it.
      Effect.sync(() => Option.fromUndefinedOr(stored.get(key) as S["Type"] | undefined)),
    put: (_schema, key, value) => Effect.sync(() => void stored.set(key, value)),
    list: <S extends { readonly Type: unknown }>(_schema: S, prefix: string) =>
      Effect.sync(() =>
        [...stored].flatMap(([key, value]): Array<readonly [string, S["Type"]]> =>
          // SAFETY: the test reads each prefix with the schema that wrote it.
          key.startsWith(prefix) ? [[key, value as S["Type"]]] : [],
        ),
      ),
    remove: (key) => Effect.sync(() => void stored.delete(key)),
  };

  const tests = await run(
    make({
      kv,
      now: () => clock,
      newId: (prefix) => `${prefix}_${(made += 1)}`,
      repositories: Effect.succeed([{ slug: "notes", defaultBranch: "main", host: "farstep" }]),
      agents: Effect.succeed([AGENT, VERIFIER]),
      usualUsd: () => Effect.succeed(null),
      open: (id) => Effect.sync(() => (open.push(id), summaryOf(id))),
      send: () => Effect.void,
      stop: (id) => Effect.sync(() => void stopped.push(id)),
      erase: (id) => Effect.sync(() => void erased.push(id)),
      judge: () => Effect.succeed({ verdict: "high" }),
      await: () => Effect.succeed(null),
      show: () => Effect.sync(() => waits),
      tell: (_thread, _test, text) => Effect.sync(() => void told.push(text)),
      later: () => Effect.void,
    }),
  );

  expect(await run(tests.saveCases(cases))).toBeNull();

  return {
    tests,
    open,
    stopped,
    erased,
    told,
    pass: (ms: number) => void (clock += ms),
    stopThread: () => void (waits = false),
    begin: async (limitUsd: number, instructions?: string) => {
      const asked = { agent: AGENT.name, limitUsd, repeats: 1, instructions };
      const plan = await run(tests.plan(asked));

      if (Schema.is(Schema.String)(plan)) throw new Error(plan);

      const started = await run(tests.start(thread, asked, plan));

      if (!started.ok) throw new Error(started.reason);

      await run(tests.advance(started.id));

      return started.id;
    },
    /** A review costs this much until now. */
    cost: (id: string, usd: number, state: ThreadSummary["state"] = "Working") =>
      run(
        tests.readerChanged(
          summaryOf(id, {
            state,
            spend: { costUsd: usd, inputTokens: 0, outputTokens: 0, runs: 1 },
          }),
        ),
      ),
    answer: (id: string, finds: boolean) =>
      run(
        tests.submit(id, {
          summary: "",
          findings: finds
            ? [
                {
                  severity: "high",
                  title: "Loses a row",
                  explanation: "It does.",
                  path: "a.ts",
                  line: 1,
                  code: "",
                },
              ]
            : [],
        }),
      ),
  };
};

it("stops the reviews that run when the limit is reached, and starts no more", async () => {
  const flow = await project([1, 2, 3, 4, 5, 6].map((number) => change(number, number < 4)));
  const id = await flow.begin(2);

  expect(flow.open).toHaveLength(3);

  for (const reader of flow.open) await flow.cost(reader, 0.7);

  await run(flow.tests.advance(id));
  expect(flow.stopped).toEqual(flow.open);
  expect(flow.told).toHaveLength(1);
  expect(flow.told[0]).toContain("The limit of $2.00 was reached.");

  // What comes late counts, and starts nothing.
  await flow.cost(flow.open[0] ?? "", 0.9);
  flow.pass(10 * 60_000);
  await run(flow.tests.advance(id));
  expect(flow.open).toHaveLength(3);
  expect(flow.told).toHaveLength(1);
  expect(flow.erased).toEqual(flow.open);
  expect(await run(flow.tests.result(id))).toContain("$2.30");
});

it("starts no review that would go over the limit, from what the first ones cost", async () => {
  const flow = await project([1, 2, 3, 4, 5, 6].map((number) => change(number, true)));
  const id = await flow.begin(4);

  for (const reader of flow.open.slice()) {
    await flow.cost(reader, 1);
    await flow.answer(reader, true);
    await flow.cost(reader, 1, "WaitingOnYou");
  }

  await run(flow.tests.advance(id));
  expect(flow.open).toHaveLength(4);
});

it("ends with its thread, and when no review gives a result", async () => {
  const cases = [1, 2, 3, 4, 5].map((number) => change(number, true));
  const flow = await project(cases);
  const id = await flow.begin(5);

  flow.stopThread();
  await run(flow.tests.advance(id));
  expect(flow.stopped).toEqual(flow.open);
  expect(await run(flow.tests.advance(id).pipe(Effect.andThen(flow.tests.tests)))).toMatchObject([
    { state: "stopped" },
  ]);

  const broken = await project(cases);
  const other = await broken.begin(5);

  for (const reader of broken.open.slice()) {
    await broken.cost(reader, 0);
    await broken.cost(reader, 0, "WaitingOnYou");
  }

  await run(broken.tests.advance(other));
  expect(broken.open).toHaveLength(3);
  expect(broken.told[0]).toContain("3 reviews in a row gave no result");
});

it("suggests only rules that found more in a whole test of the same changes", async () => {
  const flow = await project([1, 2, 3].map((number) => change(number, number < 3)));

  const whole = async (finds: boolean, instructions?: string) => {
    const from = flow.open.length;
    const id = await flow.begin(5, instructions);

    for (const reader of flow.open.slice(from)) {
      await flow.answer(reader, finds);
      await flow.cost(reader, 0.1);
      await flow.cost(reader, 0.1, "WaitingOnYou");
    }

    await run(flow.tests.advance(id));

    return id;
  };

  await expect(whole(true, "Look at rows.")).rejects.toThrow("Test the agent with its rules");

  const base = await whole(false);

  expect(await run(flow.tests.suggestion(base))).toContain("new rules");
  expect(await run(flow.tests.suggestion(await whole(false, "Look at rows.")))).toContain(
    "did not find more",
  );
  expect(await run(flow.tests.suggestion(await whole(true, "Look at each row.")))).toMatchObject({
    instructions: "Look at each row.",
    comparison: { before: { caught: 0 }, after: { caught: 2 }, moreThanChance: false },
  });
});

it("spends nothing without the owner's yes, or on words that name no amount", async () => {
  const flow = await project([change(1, true)]);
  const cards: Array<string> = [];
  let words: string | null = "Yes, test the reviewers";
  let started = 0;

  const deps: Tools.Deps = {
    ...flow.tests,
    now: () => 1,
    agents: Effect.succeed([AGENT]),
    start: (asked, agreed) =>
      Effect.andThen(
        Effect.sync(() => void (started += 1)),
        flow.tests.start(thread, asked, agreed),
      ),
    stop: () => Effect.succeed(false),
    saveAgent: () => Effect.succeed(null),
    approve: (_tool, _input, card) =>
      Effect.sync(() => {
        cards.push(card?.question ?? "");

        return { ok: false, message: "The owner has this question." };
      }),
    said: () => Effect.sync(() => words),
  };

  const start = () =>
    run(Tools.call(deps, Tools.START_TOOL, { agent: AGENT.name, limitUsd: 10, reason: "To see." }));

  await start();
  expect(started).toBe(0);
  expect(cards).toEqual([`Test “${AGENT.name}” on past bugs, for at most $10.00?`]);

  words = "Test it for up to $10";
  await start();
  expect(started).toBe(1);

  // The same words are no yes to the next test.
  await run(flow.tests.stop((await run(flow.tests.tests))[0]?.id ?? "", "Stopped."));
  await start();
  expect(started).toBe(1);
  expect(cards).toHaveLength(2);
});
