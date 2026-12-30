import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, test } from "vitest";
import { allAfter, partFrom } from "./Replay.ts";

test("a long thread is replayed up to its newest entry", async () => {
  const stored = Array.from({ length: 2500 }, (_, index) =>
    Entry.cases.Assistant.make({ id: String(index + 1), at: 0, text: "" }),
  );

  const read = (after: number, limit: number) =>
    Effect.succeed(stored.filter(({ id }) => Number(id) > after).slice(0, limit));

  const idsAfter = (after: number) =>
    Effect.runPromise(
      Stream.runCollect(allAfter(read, after)).pipe(
        Effect.map((entries) => Array.from(entries, ({ id }) => Number(id))),
      ),
    );

  expect(await idsAfter(0)).toEqual(stored.map(({ id }) => Number(id)));
  expect(await idsAfter(2499)).toEqual([2500]);
  expect(await idsAfter(2500)).toEqual([]);
});

test("a part starts with a turn, some messages above the place", async () => {
  // Each turn is a question, two steps and an answer.
  const stored = Array.from({ length: 400 }, (_, index) => {
    const id = String(index + 1);

    if (index % 4 === 0) return Entry.cases.User.make({ id, at: 0, text: "" });

    return index % 4 === 3
      ? Entry.cases.Assistant.make({ id, at: 0, text: "" })
      : Entry.cases.Thinking.make({ id, at: 0, text: "" });
  });

  const read = (after: number, limit: number) =>
    Effect.succeed(stored.filter(({ id }) => Number(id) > after).slice(0, limit));

  const from = (place: number) => Effect.runPromise(partFrom(read, place));

  expect(await from(400)).toEqual({ from: 361, older: true });
  expect(await from(200)).toEqual({ from: 161, older: true });
  expect(await from(12)).toEqual({ from: 1, older: false });
});
