import type * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { lastCallsIn } from "./EndTurn.ts";

const call = (id: string, name: string, args: Schema.JsonObject = {}) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

it("lets the calls beside the last one of a turn end it too", () => {
  const note = call("a", "memory__memory_append");
  const start = call("b", "project__thread_start", { last: true });

  expect(lastCallsIn([note, start])).toEqual(["a", "b"]);
  expect(lastCallsIn([note, call("b", "project__work_report")])).toEqual(["a", "b"]);
  expect(lastCallsIn([note, call("b", "project__thread_start")])).toEqual([]);
  // The same word in the tool of another server means something else.
  expect(lastCallsIn([note, call("b", "acme__list", { last: true })])).toEqual([]);
});
