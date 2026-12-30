import { Entry } from "@farstep/contract/Thread";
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
  const appended: Array<Entry> = [];
  let now = 0;
  let ci: SelfWake.CiNow | null = null;
  let open = false;
  const looks = { started: 0 };
  /** What happens while the host answers, once. */
  let meanwhile: Effect.Effect<void, never, RuntimeContext> = Effect.void;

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
    append: (entry) => Effect.sync(() => void appended.push(entry)),
    enqueue: (_source, _id, text, entry) =>
      Effect.sync(() => {
        heard.push(text);
        shown.push(entry);
      }),
    scheduleReminder: () => Effect.void,
    startCi: Effect.sync(() => void looks.started++),
    stopCi: Effect.void,
    unmerged: () => Effect.sync(() => open),
    autoFixes: () => Effect.succeed(false),
    ciNow: () =>
      Effect.andThen(
        Effect.suspend(() => meanwhile),
        Effect.sync(() => ci),
      ),
    mergeNow: () =>
      Effect.sync(() => (ci === null ? null : { ...ci, running: ci.state === "pending" })),
  });

  const at = (minutes: number, state: SelfWake.CiNow["state"]) => {
    now = minutes * 60_000;
    ci = { state, text: state };
  };

  const setOpen = (next: boolean) => {
    open = next;
  };

  const during = (effect: typeof meanwhile) => {
    meanwhile = effect;
  };

  return { appended, at, during, heard, looks, setOpen, shown, stored, wake };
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

it("waits for nothing after a restore but a deploy that needs a merge, and can wait anew", async () => {
  const { looks, setOpen, stored, wake } = setup();

  await run(wake.remind(5, "Look again"));
  await run(wake.awaitThread("thr_a"));
  await run(wake.watch("acme/app#9"));
  setOpen(true);
  await run(wake.watch("acme/app#9", true));

  expect(await run(wake.reset)).toBe(true);
  expect([...stored.keys()].filter((key) => key !== "self-wakes")).toEqual([
    "ci:deploy:acme/app#9",
  ]);

  const { started } = looks;

  await run(wake.watch("acme/app#9"));
  expect(looks.started).toBe(started + 1);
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

it("waits for the attempt that the owner kept, but not after a stop", async () => {
  const { wake } = setup();

  await run(wake.awaitThread("thr_lost"));

  expect(await run(wake.awaitInstead("thr_lost", "thr_kept"))).toBe(true);
  // The same move again, after a restart in the middle of it.
  expect(await run(wake.awaitInstead("thr_lost", "thr_kept"))).toBe(true);
  expect(await run(wake.awaited)).toEqual(["thr_kept"]);

  await run(wake.forget("thr_kept"));
  expect(await run(wake.awaitInstead("thr_kept", "thr_other"))).toBe(false);
  expect(await run(wake.awaited)).toEqual([]);
});

it("wakes the thread once to ask about a merge, when two looks say that all ended", async () => {
  const { at, heard, stored, wake } = setup();
  const asking = [{ change: "acme/app#9", commit: "h1" }];

  expect(await run(wake.askLater(asking))).toBeNull();

  for (const [minutes, state] of [
    [1, "pending"],
    [2, "success"],
    // A review started.
    [3, "pending"],
    [4, "success"],
  ] as const) {
    at(minutes, state);
    await run(wake.lookAtCi);
  }

  expect(heard).toEqual([]);

  await run(wake.lookAtCi);
  await run(wake.lookAtCi);

  expect(heard).toHaveLength(1);
  expect(heard[0]).toContain("change_merge");
  expect(await run(wake.watching)).toBe(false);

  // The same commit waits no second time, so the agent cannot wake itself for ever.
  expect(await run(wake.askLater(asking))).not.toBeNull();
  expect(await run(wake.askLater([{ change: "acme/app#9", commit: "h2" }]))).toBeNull();
  expect(stored.size).toBeGreaterThan(0);
});

it("wakes the thread once, when CI ends, and not for a commit whose checks did not start yet", async () => {
  const { at, heard, wake } = setup();

  expect(await run(wake.watching)).toBe(false);
  await run(wake.watch("acme/app#9"));
  expect(await run(wake.watching)).toBe(true);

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
  // Else a thread shows as working for ever.
  expect(await run(wake.watching)).toBe(false);
});

it("waits for the deploy only after the merge, and then wakes the thread once", async () => {
  const { at, heard, setOpen, wake } = setup();

  setOpen(true);
  await run(wake.watch("acme/app#9", true));

  // Days can pass before a person merges it, and the thread must be there to merge.
  at(5000, "none");
  await run(wake.lookAtCi);
  expect(heard).toEqual([]);
  expect(await run(wake.watching)).toBe(false);

  setOpen(false);
  expect(await run(wake.merged)).toBe(true);

  at(5001, "pending");
  await run(wake.lookAtCi);
  expect(heard).toEqual([]);
  expect((await run(wake.waitsFor))?.kind).toBe("deploy");

  at(5003, "success");
  await run(wake.lookAtCi);
  await run(wake.lookAtCi);
  expect(heard).toHaveLength(1);
  expect(await run(wake.watching)).toBe(false);
});

it("does not wake a thread that a person stopped while the host was asked", async () => {
  const { at, during, heard, wake } = setup();

  await run(wake.watch("acme/app#1"));
  at(5, "success");
  during(wake.unwatch);
  await run(wake.lookAtCi);

  expect(heard).toHaveLength(0);
});

it("drops a key that an older app sends as an answer, and still hears a choice", async () => {
  const { appended, heard, shown, stored, wake } = setup();
  const choice = "Go on without it";

  const secret = {
    name: "ACME_KEY",
    host: "api.example.com",
    header: "authorization",
    template: "Bearer {secret}",
  };

  const reply = async (words: string) => {
    await run(wake.ask("Add the key ACME_KEY", [{ label: choice, says: "" }], secret));

    const entry = appended.at(-1);
    const inputId = entry !== undefined && Entry.guards.McpInput(entry) ? entry.inputId : "";

    const send = () =>
      run(wake.answer(inputId, { answer: { action: "accept", content: { answer: words } } }));

    return { first: await send(), again: await send() };
  };

  // Not kept, and not when it comes once more to the closed card: the inbox has a history.
  expect(await reply("sk-pasted-by-hand")).toEqual({ first: false, again: false });
  expect(heard).toHaveLength(1);
  expect(JSON.stringify([heard, shown, appended, ...stored])).not.toContain("sk-pasted-by-hand");

  expect(await reply(choice)).toEqual({ first: true, again: false });
  expect(heard.at(-1)).toContain(choice);
});
