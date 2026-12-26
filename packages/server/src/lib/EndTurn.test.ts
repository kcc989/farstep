import type * as Schema from "effect/Schema";
import { expect, it } from "vitest";
import { lastCallsIn } from "./EndTurn.ts";
import { isCallOf, QUIET_TOOL } from "./ProjectMcp.ts";

const call = (id: string, name: string, args: Schema.JsonObject = {}) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

it("lets the calls beside the last one of a turn end it too", () => {
  const note = call("a", "memory__memory_append");
  const start = call("b", "project__start_thread", { last: true });

  expect(lastCallsIn([note, start])).toEqual(["a", "b"]);
  expect(lastCallsIn([note, call("b", "project__work_report")])).toEqual(["a", "b"]);
  expect(lastCallsIn([note, call("b", "project__start_thread")])).toEqual([]);
  // The same word in the tool of another server means something else.
  expect(lastCallsIn([note, call("b", "acme__list", { last: true })])).toEqual([]);
});

it("knows a silent turn on each harness, so that the owner gets no error for it", () => {
  expect(isCallOf(QUIET_TOOL, "mcp__project__stay_quiet")).toBe(true);
  expect(isCallOf(QUIET_TOOL, "project__stay_quiet")).toBe(true);
  expect(isCallOf(QUIET_TOOL, "acme__stay_quiet")).toBe(false);
});
