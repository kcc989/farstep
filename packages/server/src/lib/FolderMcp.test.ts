import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { expect, test } from "vitest";
import * as FolderMcp from "./FolderMcp.ts";

const run = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer()), Effect.scoped));

test("the Mac gets each call once, and the agent its answer", () =>
  run(
    Effect.gen(function* () {
      const calls = FolderMcp.makeCalls();
      const listening = yield* Effect.forkChild(calls.take);

      yield* Effect.yieldNow;

      const asked = yield* Effect.forkChild(calls.ask("Mac", "bash", "{}"));
      const call = yield* Fiber.join(listening);
      const again = yield* Effect.forkChild(calls.take);

      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(again)).toBeNull();

      yield* calls.answer(call?.id ?? "", { text: "done", isError: false });
      expect((yield* Fiber.join(asked)).text).toBe("done");
    }),
  ));

test("a call that nobody took in time does not run later", () =>
  run(
    Effect.gen(function* () {
      const calls = FolderMcp.makeCalls();
      const asked = yield* Effect.forkChild(calls.ask("Mac", "bash", "{}"));

      yield* TestClock.adjust("20 seconds");
      expect((yield* Fiber.join(asked)).isError).toBe(true);

      const late = yield* Effect.forkChild(calls.take);

      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(late)).toBeNull();
    }),
  ));

test("no call runs after the folder is taken away", () =>
  run(
    Effect.gen(function* () {
      const calls = FolderMcp.makeCalls();
      const asked = yield* Effect.forkChild(calls.ask("Mac", "bash", "{}"));

      yield* Effect.yieldNow;
      yield* calls.close;
      expect((yield* Fiber.join(asked)).isError).toBe(true);

      const late = yield* Effect.forkChild(calls.take);

      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(late)).toBeNull();
    }),
  ));
