import { RuntimeContext } from "alchemy/RuntimeContext";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { Notification } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { afterEach, expect, it, vi } from "vitest";

import * as PushStore from "./PushStore.ts";
import * as WebPush from "./WebPush.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runPromise(Effect.provideService(effect, RuntimeContext, testContext));

const read = <S extends Schema.Codec<unknown, unknown>>(schema: S, raw: string | undefined) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(schema))(raw);

const memory = () => {
  const rows = new Map<string, string>();

  const store = PushStore.make(
    {
      get: (schema, key) => Effect.sync(() => read(schema, rows.get(key))),
      put: (schema, key, value) =>
        Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
          Effect.map((raw) => void rows.set(key, raw)),
          Effect.orDie,
        ),
      list: (schema, prefix) =>
        Effect.sync(() =>
          [...rows].flatMap(([key, raw]) =>
            key.startsWith(prefix)
              ? Option.toArray(Option.map(read(schema, raw), (value) => [key, value] as const))
              : [],
          ),
        ),
      remove: (key) => Effect.sync(() => void rows.delete(key)),
    },
    () => Redacted.make("ab".repeat(32)),
  );

  return { store, rows };
};

const note: Notification = {
  id: "ntf_1",
  kind: "WaitingOnYou",
  projectId: ProjectId.make("proj_1"),
  threadId: ThreadId.make("thr_1"),
  title: "Export",
  body: "Which format?",
  at: 1,
};

/** A browser's own keys, as `PushSubscription` gives them. */
const device = async (name: string, change: Partial<PushStore.PushDevice> = {}) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  p256dh: (await WebPush.newPushKey()).publicKey,
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  kinds: ["WaitingOnYou", "ReadyForReview"] as const,
  deviceId: name,
  at: 1,
  ...change,
});

/** Records who was called, and answers with a status for each address. */
const service = (statusOf: (url: string) => number) => {
  const called: Array<string> = [];

  vi.stubGlobal("fetch", async (url: string) => {
    called.push(url.split("/").at(-1) ?? "");

    return new Response(null, { status: statusOf(url) });
  });

  return called;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends to the devices that want this kind, and forgets one that ended", async () => {
  const { store } = memory();

  await run(store.savePush(await device("a")));
  await run(store.savePush(await device("b", { kinds: ["ReadyForReview"] })));
  await run(store.savePush(await device("gone")));

  const called = service((url) => (url.endsWith("gone") ? 410 : 201));

  await run(store.push(note));
  expect(called.toSorted()).toEqual(["a", "gone"]);

  called.length = 0;
  await run(store.push(note));
  expect(called).toEqual(["a"]);
});

it("keeps a device whose push service fails once", async () => {
  const { store } = memory();

  await run(store.savePush(await device("a")));

  const called = service(() => 500);

  await run(store.push(note));
  await run(store.push(note));
  expect(called).toEqual(["a", "a"]);
});

it("sends nothing to a device that was signed out", async () => {
  const { store } = memory();

  await run(store.savePush(await device("a")));
  await run(store.savePush(await device("b")));
  await run(store.forgetPush("a"));

  const called = service(() => 201);

  await run(store.push(note));
  expect(called).toEqual(["b"]);

  await run(store.forgetPush(null));
  await run(store.push(note));
  expect(called).toEqual(["b"]);
});

it("refuses an address that is not a push service, and keys of a wrong size", async () => {
  const { store, rows } = memory();

  expect(await run(store.savePush(await device("a", { endpoint: "https://10.0.0.1/a" })))).toBe(
    false,
  );
  expect(await run(store.savePush(await device("a", { auth: "AAAA" })))).toBe(false);
  expect(rows.size).toBe(0);
});

it("gives all devices one key, and keeps the private half sealed", async () => {
  const { store, rows } = memory();
  const [one, two] = await Promise.all([run(store.pushKey()), run(store.pushKey())]);

  expect(two).toBe(one);
  expect(await run(store.pushKey())).toBe(one);
  expect([...rows.values()].join()).not.toContain(one);
});
