import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import * as Places from "./Places.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const run = <A>(effect: Effect.Effect<A, never, RuntimeContext>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(RuntimeContext, testContext)));

const setup = async (first: number | null) => {
  const stored = new Map<string, string>();
  const offered: Array<string> = [];
  const answers = new Map<string, boolean | null>();
  const working = new Set<string>();
  const world = { limit: first, now: 0, looks: 0 };

  const places = await run(
    Places.make({
      kv: {
        get: (schema, key) =>
          Effect.sync(() =>
            Schema.decodeUnknownOption(Schema.fromJsonString(schema))(stored.get(key)),
          ),
        put: (schema, key, value) =>
          Schema.encodeEffect(Schema.fromJsonString(schema))(value).pipe(
            Effect.map((raw) => void stored.set(key, raw)),
            Effect.orDie,
          ),
      },
      now: () => world.now,
      limit: Effect.sync(() => world.limit),
      offer: (id) =>
        Effect.sync(() => {
          offered.push(id);

          return answers.has(id) ? (answers.get(id) ?? null) : true;
        }),
      works: (id) => Effect.sync(() => working.has(id)),
      later: Effect.sync(() => void world.looks++),
    }),
  );

  return {
    answers,
    offered,
    places,
    working,
    world,
    take: (id: string, atOnce = false, begun = false) => run(places.take(id, atOnce, begun)),
  };
};

it("lets a thread that waits for the one it started give its place to it", async () => {
  const { offered, places, take } = await setup(1);

  expect(await take("parent")).toBeNull();
  expect(await take("child")).toBe(1);

  // The parent's turn ends: it waits for the child, and holds nothing.
  await run(places.leave("parent"));
  expect(offered).toEqual(["child"]);
  expect(await take("child")).toBeNull();

  // The child's result starts the parent's next turn, while the child still has its place.
  expect(await take("parent", false, true)).toBe(1);
  await run(places.leave("child"));
  expect(offered).toEqual(["child", "parent"]);
});

it("offers a place to begun work first, and passes over who wants none or does not answer", async () => {
  const { answers, offered, places, take, world } = await setup(1);

  await take("a");

  for (const id of ["stopped", "new"]) await take(id);

  await take("begun", false, true);
  await take("silent", false, true);
  answers.set("begun", false).set("silent", null);
  await run(places.leave("a"));

  expect(offered).toEqual(["begun", "silent"]);
  expect(world.looks).toBeGreaterThan(0);

  // The one that did not answer keeps no place, and gets the next offer once it answers.
  answers.set("silent", true).set("stopped", false);
  await run(places.look);
  expect(offered.slice(2)).toEqual(["silent"]);

  await run(places.leave("silent"));
  expect(offered.slice(3)).toEqual(["stopped", "new"]);
});

it("takes back the place of a thread that stopped without a word, but not of one that works", async () => {
  const { offered, places, take, working, world } = await setup(2);

  await take("works");
  await take("crashed");
  working.add("works");
  expect(await take("waits")).toBe(2);

  await run(places.look);
  expect(offered).toEqual([]);

  world.now += Places.LOOK_MS;
  await run(places.look);
  expect(offered).toEqual(["waits"]);
  expect(await take("later")).toBe(2);
});

it("holds nobody that a person wrote to, and starts all when the limit goes away", async () => {
  const { offered, places, take, world } = await setup(1);

  await take("a");
  expect(await take("person", true)).toBeNull();

  for (const id of ["b", "c"]) await take(id);

  // The limit holds until fewer than it work.
  await run(places.leave("a"));
  expect(offered).toEqual([]);

  world.limit = null;
  await run(places.settle);
  expect(offered).toEqual(["b", "c"]);
});
