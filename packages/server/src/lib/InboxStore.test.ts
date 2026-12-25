import { RuntimeContext } from "alchemy/RuntimeContext";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { InboxItem } from "@farstep/contract/Inbox";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";

import * as Inbox from "./Inbox.ts";
import * as InboxStore from "./InboxStore.ts";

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

/** Storage as `Kv.ts` has it: each value is JSON, and a list is in the order of its keys. */
const memory = () => {
  const rows = new Map<string, string>();
  let writes = 0;

  const store = InboxStore.make({
    get: (schema, key) => Effect.sync(() => read(schema, rows.get(key))),
    put: (schema, key, value) =>
      Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
        Effect.map((raw) => {
          writes += 1;
          rows.set(key, raw);
        }),
        Effect.orDie,
      ),
    list: (schema, prefix) =>
      Effect.sync(() =>
        [...rows]
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .flatMap(([key, raw]) =>
            key.startsWith(prefix)
              ? Option.toArray(Option.map(read(schema, raw), (value) => [key, value] as const))
              : [],
          ),
      ),
    remove: (key) => Effect.sync(() => void rows.delete(key)),
  });

  return { store, writes: () => writes };
};

const stopped: InboxItem = {
  id: "thread:1",
  version: "No report",
  group: "waiting",
  kind: "stopped",
  projectId: ProjectId.make("a"),
  threadId: ThreadId.make("1"),
  title: "Export",
  text: "No report",
  note: null,
  ask: null,
  change: null,
  url: null,
  ref: null,
  threads: 1,
  later: false,
  at: 1,
};

const act: Inbox.Act = { id: "thread:1", how: "You replied in the thread." };

it("keeps what the person did, before or after the list that misses the item", () =>
  Effect.gen(function* () {
    for (const late of [false, true]) {
      const { store } = memory();

      yield* store.sawInbox([stopped]);

      if (!late) yield* store.actedOnInbox(act);

      yield* store.sawInbox([]);

      if (late) yield* store.actedOnInbox(act);

      expect(yield* store.inboxEnded()).toMatchObject([
        { item: { title: "Export" }, how: "You replied in the thread." },
      ]);
    }
  }).pipe(run));

it("writes nothing when the list is the same", () =>
  Effect.gen(function* () {
    const { store, writes } = memory();

    yield* store.sawInbox([stopped]);
    yield* store.sawInbox([{ ...stopped }]);

    expect(writes()).toBe(1);
  }).pipe(run));

it("ends a dismissal when the thread goes on, so the next stop shows", () =>
  Effect.gen(function* () {
    const { store } = memory();
    const later = Inbox.laterFrom("thread:1", "No report", Date.now(), true);

    yield* store.sawInbox([stopped]);
    yield* store.setInboxLater(later, true);

    expect(yield* store.inboxLater()).toMatchObject([{ id: "thread:1", itemAt: 1 }]);

    yield* store.sawInbox([]);

    expect(yield* store.inboxLater()).toEqual([]);
  }).pipe(run));
