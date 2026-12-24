import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, test } from "vitest";
import { allAfter } from "./Replay.ts";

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
