import type { EntryRecord } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { AgentEvent } from "./Adapter.ts";
import { type ConversationId, make } from "./PiSubagents.ts";

// SAFETY: ids are plain numbers with a brand, and only the harness makes real ones.
const child = 7 as ConversationId;

const cost = (costUsd: number) =>
  AgentEvent.cases.Usage.make({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd,
  });

// SAFETY: the reader looks at the id only.
const entry = (id: number) => ({ id }) as EntryRecord;

/** A reader of a subagent with these entries, each of which cost its own id in dollars. */
const reader = (ids: ReadonlyArray<number>) =>
  make({
    entries: async (_id, after, limit) =>
      ids.flatMap((id) => (id >= Number(after ?? 0) ? [entry(id)] : [])).slice(0, limit),
    eventsOf: ({ id }) => [cost(id)],
  });

const spent = async (one: ReturnType<typeof reader>) =>
  (await one.read(one.open())).flatMap(({ events }) =>
    events.flatMap((event) => (AgentEvent.guards.Usage(event) ? [event.costUsd] : [])),
  );

it("counts what a subagent spent once, also when the Durable Object starts again", async () => {
  const first = reader([10, 11]);

  first.begin([]);
  first.started(child, "t1", "Explore");
  expect(await spent(first)).toEqual([10, 11]);
  expect(await spent(first)).toEqual([]);

  // The call runs again before the turn is read, or it had ended and does not.
  const again = reader([10, 11, 12]);

  again.started(child, "t1", "Explore");
  again.begin(first.kept());
  expect(await spent(again)).toEqual([12]);

  const ended = reader([10, 11, 12]);

  ended.begin(first.kept());
  expect(await spent(ended)).toEqual([12]);
  expect(ended.open()).toEqual([]);
});
