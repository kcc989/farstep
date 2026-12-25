import { describe, expect, it } from "vitest";
import { AgentEvent } from "../adapter/Adapter.ts";
import {
  begin,
  close,
  goOn,
  ID_LIMIT,
  MAX_OPEN,
  MAX_SEEN,
  NONE,
  type State,
  step,
  WINDOW,
} from "./RepeatedCalls.ts";

const call = (callId: string, name = "read", input = '{"path":"a.ts"}') =>
  AgentEvent.cases.ToolCall.make({ callId, name, input });

const result = (callId: string, output = "text", isError = false) =>
  AgentEvent.cases.ToolResult.make({ callId, output, isError });

/** Ids that no other call has. */
let ids = 0;

/** A call and its result, with nothing between them. */
const done = (name: string, input: string, output = "text", isError = false) => {
  ids += 1;

  return [call(`id_${ids}`, name, input), result(`id_${ids}`, output, isError)];
};

/** One read for each letter: the same letter is the same file with the same text. */
const reads = (letters: string) =>
  [...letters].flatMap((letter) => done("read", JSON.stringify({ path: letter }), `is ${letter}`));

const play = (events: ReadonlyArray<AgentEvent>, from: State = begin("run")) =>
  events.reduce(step, from);

const countsOf = (events: ReadonlyArray<AgentEvent>) => close(play(events));

describe("repeated blocks", () => {
  it.each([
    ["AA", 0, 0],
    ["AAA", 1, 3],
    ["AAAAAA", 1, 6],
    ["ABAB", 0, 0],
    ["ABABAB", 1, 3],
    ["ABABABABA", 1, 4],
    ["ABCABC", 0, 0],
    ["ABCABCABC", 1, 3],
    ["AABAABAAB", 1, 3],
    // Four different reads are too long a block.
    ["ABCDABCDABCD", 0, 0],
    // Longer than the window, and still one episode.
    ["A".repeat(40), 1, 40],
    ["AAABBBB", 2, 4],
    // The reads of the first episode are not used again for a second one.
    ["ABABABAA", 1, 3],
  ])("counts %s", (letters, episodes, maxDepth) => {
    expect(countsOf(reads(letters))).toEqual({
      ...NONE,
      eligible: letters.length,
      episodes,
      maxDepth,
    });
  });
});

describe("what starts the comparison again", () => {
  it("is an edit, also when the read after it gives the same", () => {
    const edit = done("edit", '{"path":"A"}', "edited");

    expect(countsOf([...reads("AA"), ...edit, ...reads("A")])).toEqual({
      ...NONE,
      eligible: 3,
      ineligible: 1,
    });

    const changed = done("read", '{"path":"A"}', "is new");

    expect(countsOf([...reads("AA"), ...edit, ...changed]).episodes).toBe(0);
  });
});

describe("calls that can be right to repeat", () => {
  it.each([
    "bash",
    "Bash",
    "web_fetch",
    "WebFetch",
    "mcp__github__get_check_runs",
    "github__get_check_runs",
    "mcp__files__read",
    "BashOutput",
    "a_tool_of_tomorrow",
  ])("never makes an episode of %s", (name) => {
    const polls = Array.from({ length: 5 }, () => done(name, '{"command":"gh pr checks"}')).flat();

    expect(countsOf(polls)).toEqual({ ...NONE, ineligible: 5 });
  });
});

describe("a run that is picked up again", () => {
  it("keeps the counts from before", () => {
    const after = play(reads("BBB"), goOn("run", play(reads("AAAA")).counts));

    expect(after.counts).toEqual({
      ...NONE,
      eligible: 7,
      episodes: 2,
      maxDepth: 4,
      incomplete: true,
    });
  });
});

describe("limits", () => {
  it("keeps few calls and results, however long the run is", () => {
    const open = Array.from({ length: 1000 }, (_, n) => call(`open_${n}`));
    const state = play([...reads("ABCDE".repeat(400)), ...open]);

    expect(state.history.length).toBeLessThanOrEqual(WINDOW);
    expect(state.seen.length).toBeLessThanOrEqual(MAX_SEEN);
    expect(state.open.size).toBeLessThanOrEqual(MAX_OPEN);
    expect(state.counts.incomplete).toBe(true);
    expect(play([call("x".repeat(ID_LIMIT + 1))]).open.size).toBe(0);
  });
});
