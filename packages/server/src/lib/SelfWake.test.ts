import type { Entry } from "@farstep/contract/Thread";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as SelfWake from "./SelfWake.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(RuntimeContext, testContext)));

const setup = () => {
  const stored = new Map<string, string>();
  const heard: Array<string> = [];
  const shown: Array<Entry | null> = [];
  let now = 0;
  let ci: SelfWake.CiNow | null = null;

  const kv: SelfWake.Deps["kv"] = {
    get: (schema, key) =>
      Effect.sync(() => Schema.decodeUnknownOption(Schema.fromJsonString(schema))(stored.get(key))),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => void stored.set(key, raw)),
        Effect.orDie,
      ),
    remove: (key) => Effect.sync(() => void stored.delete(key)),
    list: (schema, prefix) =>
      Effect.sync(() =>
        [...stored].flatMap(([key, raw]) =>
          key.startsWith(prefix)
            ? [[key, Schema.decodeUnknownSync(Schema.fromJsonString(schema))(raw)] as const]
            : [],
        ),
      ),
  };

  const wake = SelfWake.make({
    kv,
    now: () => now,
    append: () => Effect.void,
    enqueue: (_source, _id, text, entry) =>
      Effect.sync(() => {
        heard.push(text);
        shown.push(entry);
      }),
    scheduleReminder: () => Effect.void,
    startCi: Effect.void,
    stopCi: Effect.void,
    autoFixes: () => Effect.succeed(false),
    ciNow: () => Effect.sync(() => ci),
  });

  const at = (minutes: number, state: SelfWake.CiNow["state"]) => {
    now = minutes * 60_000;
    ci = { state, text: state };
  };

  return { at, heard, shown, stored, wake };
};

it("stops a thread that wakes itself again and again, until the owner writes", async () => {
  const { stored, wake } = setup();
  let refused: string | null = null;
  let set = 0;

  while (refused === null) {
    refused = await run(wake.remind(5, "Look again"));

    if (refused === null) set += 1;

    for (const key of stored.keys())
      if (key.startsWith("wake:")) await run(wake.ring(key.slice("wake:".length)));
  }

  expect(set).toBe(20);

  await run(wake.ownerWrote);

  expect(await run(wake.remind(5, "Look again"))).toBeNull();
});

it("counts a wait for another thread as a wake, once for each thread", async () => {
  const { wake } = setup();

  for (let n = 0; n < 20; n++) {
    expect(await run(wake.awaitThread(`thr_${n}`))).toBeNull();
    expect(await run(wake.awaitThread(`thr_${n}`))).toBeNull();
  }

  expect(await run(wake.awaitThread("thr_more"))).toContain("limit");

  await run(wake.forget("thr_0"));
  expect(await run(wake.awaited)).toHaveLength(19);
});

it("gives a reminder's note to the agent, and shows it to nobody", async () => {
  const { heard, shown, stored, wake } = setup();

  await run(wake.remind(5, "Read ci_status for acme/app#9"));

  for (const key of stored.keys())
    if (key.startsWith("wake:")) await run(wake.ring(key.slice("wake:".length)));

  expect(heard[0]).toContain("Read ci_status for acme/app#9");
  expect(shown).toEqual([null]);
});

it("tells the agent of a failed check of the commit it handed in, once, and of nothing else", async () => {
  const { at, heard, wake } = setup();

  await run(wake.follow("acme/app#9", "one"));
  at(2, "success");
  await run(wake.lookAtCi);

  expect(heard).toEqual([]);

  for (const minutes of [4, 6]) {
    await run(wake.follow("acme/app#9", "two"));
    at(minutes, "failure");
    await run(wake.lookAtCi);
  }

  expect(heard).toHaveLength(1);
});

it("wakes the thread once, when CI ends, and not for a commit whose checks did not start yet", async () => {
  const { at, heard, wake } = setup();

  await run(wake.watch("acme/app#9"));

  for (const [minutes, state] of [
    [1, "none"],
    [2, "pending"],
  ] as const) {
    at(minutes, state);
    await run(wake.lookAtCi);
  }

  expect(heard).toEqual([]);

  at(9, "failure");
  await run(wake.lookAtCi);
  await run(wake.lookAtCi);

  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("ci_log");
});

it("closes a question that something else answered, with a turn only when there is news", async () => {
  const { heard, stored, wake } = setup();
  const secret = { name: "KEY", host: "api.acme.com" };

  await run(wake.ask("Add the secret?", [], secret));
  await run(wake.ask("Which color?", []));

  const [first, second] = await run(wake.questions);

  expect(first?.secret).toEqual(secret);

  await run(
    wake.settle([
      { id: first?.inputId ?? "", done: true, how: "", tell: "It is there." },
      { id: second?.inputId ?? "", done: false, how: "", tell: null },
    ]),
  );

  expect(heard).toEqual(["It is there."]);
  expect(await run(wake.questions)).toEqual([]);
  expect(stored.size).toBe(0);
});
