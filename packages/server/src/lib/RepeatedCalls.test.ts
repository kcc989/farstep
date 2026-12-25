import { describe, expect, it } from "vitest";
import { AgentEvent, PICTURE_NOTE } from "../adapter/Adapter.ts";
import { eventsOfLine } from "../adapter/Cli.ts";
import {
  begin,
  close,
  goOn,
  ID_LIMIT,
  INPUT_LIMIT,
  MAX_OPEN,
  MAX_SEEN,
  MIN_REPEATS,
  newInput,
  NONE,
  PERIODS,
  restart,
  RESULT_LIMIT,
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

const episodesOf = (events: ReadonlyArray<AgentEvent>) => countsOf(events).episodes;

/** Two reads at the same time, and the second ends first. */
const sideBySide = (n: number) => [
  call(`a${n}`, "read", '{"path":"A"}'),
  call(`b${n}`, "read", '{"path":"B"}'),
  result(`b${n}`, "is B"),
  result(`a${n}`, "is A"),
];

/** A read that ends after a shell that ran beside it. */
const besideShell = (n: number) => [
  call(`a${n}`),
  call(`s${n}`, "bash"),
  result(`s${n}`),
  result(`a${n}`),
];

/** A call and its result as Claude Code writes them. */
const claude = (id: string, input: Readonly<Record<string, string | number>>, content: string) =>
  [
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name: "Read", input }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
    },
  ].flatMap((line) => eventsOfLine(JSON.stringify(line)));

describe("repeated blocks", () => {
  it("has the defaults that the measurement was designed with", () => {
    expect([WINDOW, PERIODS, MIN_REPEATS]).toEqual([16, [1, 2, 3], 3]);
  });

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

  it("prefers the shortest block", () => {
    expect(play(reads("AAAAAA")).episode).toEqual({ period: 1, reads: 6 });
    expect(play(reads("ABABAB")).episode).toEqual({ period: 2, reads: 6 });
  });
});

describe("what makes two calls the same", () => {
  it("does not look at the order of object keys, at any depth", () => {
    expect(
      episodesOf([
        ...done("grep", '{"path":"a","options":{"x":1,"y":2}}'),
        ...done("grep", '{"options":{"y":2,"x":1},"path":"a"}'),
        ...done("grep", '{ "path": "a", "options": { "x": 1, "y": 2 } }'),
      ]),
    ).toBe(1);
  });

  it.each([
    ["the order of a list", '{"paths":["a","b"]}', '{"paths":["b","a"]}'],
    ["case", '{"path":"A.ts"}', '{"path":"a.ts"}'],
    ["white space in a text", '{"pattern":"a b"}', '{"pattern":"a  b"}'],
    ["the form of a path", '{"path":"./a.ts"}', '{"path":"a.ts"}'],
    ["a number and its text", '{"offset":1}', '{"offset":"1"}'],
  ])("looks at %s", (_what, one, other) => {
    expect(episodesOf([...done("read", one), ...done("read", one), ...done("read", other)])).toBe(
      0,
    );
  });

  it("looks at the tool, the result and the error flag", () => {
    const same = done("read", "{}");

    expect(episodesOf([...same, ...done("read", "{}"), ...done("grep", "{}")])).toBe(0);
    expect(episodesOf([...same, ...done("read", "{}"), ...done("read", "{}", "new")])).toBe(0);
    expect(episodesOf([...same, ...done("read", "{}"), ...done("read", "{}", "text", true)])).toBe(
      0,
    );
  });

  it("counts a read that fails in the same way each time", () => {
    const fails = [1, 2, 3].flatMap(() => done("read", "{}", "no such file", true));

    expect(episodesOf(fails)).toBe(1);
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

  it("is an edit with no result yet, or one that failed", () => {
    expect(countsOf([...reads("AA"), call("w", "write"), ...reads("A")]).episodes).toBe(0);
    expect(
      countsOf([...reads("AA"), ...done("edit", "{}", "no match", true), ...reads("A")]).episodes,
    ).toBe(0);
  });

  it("is a message that joined the run, also during a call", () => {
    expect(close(play(reads("A"), newInput(play(reads("AA"))))).episodes).toBe(0);

    const during = play([...reads("AA"), call("x", "read", '{"path":"A"}')]);

    expect(close(step(newInput(during), result("x", "is A")))).toMatchObject({
      eligible: 2,
      episodes: 0,
      inconclusive: 1,
    });
  });

  it("is a compaction: the model lost what it read", () => {
    const compacted = AgentEvent.cases.Compacted.make({ auto: true });

    expect(countsOf([...reads("AA"), compacted, ...reads("A")]).episodes).toBe(0);
  });

  it("is not the text, the usage or the thinking between two calls", () => {
    const talk = [
      AgentEvent.cases.Text.make({ text: "Again." }),
      AgentEvent.cases.Thinking.make({ text: "Hm." }),
    ];

    expect(countsOf([...reads("A"), ...talk, ...reads("A"), ...talk, ...reads("A")]).episodes).toBe(
      1,
    );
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

describe("evidence that is not clear", () => {
  it("does not compare calls that ran at the same time, in whatever order they end", () => {
    expect(countsOf([1, 2, 3].flatMap(sideBySide))).toEqual({ ...NONE, inconclusive: 6 });
  });

  it("does not trust a read that ran beside a shell", () => {
    expect(countsOf([1, 2, 3].flatMap(besideShell))).toEqual({
      ...NONE,
      ineligible: 3,
      inconclusive: 3,
    });
  });

  it("counts an event that comes again once", () => {
    const [first, second] = [call("x"), result("x")];
    const counts = countsOf([first, second, first, second, second, first, second]);

    expect(counts).toMatchObject({ eligible: 1, episodes: 0, maxDepth: 0 });
    expect(counts.inconclusive).toBe(2);
  });

  it("compares nothing when every call has the same id, or none", () => {
    const same = [1, 2, 3, 4].flatMap(() => [call("call_0"), result("call_0")]);
    const none = [1, 2, 3, 4].flatMap(() => [call(""), result("")]);

    expect(countsOf(same)).toMatchObject({ eligible: 1, episodes: 0 });
    expect(countsOf(none)).toMatchObject({ eligible: 0, episodes: 0, inconclusive: 8 });
  });

  it("does not use a call whose id is taken while it runs", () => {
    expect(countsOf([call("x"), call("x"), result("x"), result("x")])).toMatchObject({
      eligible: 0,
      episodes: 0,
    });
  });

  it("does not use a result that comes before its call", () => {
    const wrongWay = [1, 2, 3].flatMap((n) => [result(`x${n}`), call(`x${n}`)]);

    expect(countsOf(wrongWay)).toMatchObject({ eligible: 0, episodes: 0 });
    expect(countsOf([...reads("AA"), result("lost"), ...reads("A")]).episodes).toBe(0);
  });

  it.each([
    ["an empty result", "{}", ""],
    ["a cut result", "{}", "x".repeat(RESULT_LIMIT)],
    ["a picture that is not in the event", "{}", `${PICTURE_NOTE}\nIts name.`],
    ["an input that is not JSON", '{"path":', "text"],
    ["an input that is too long", JSON.stringify({ path: "x".repeat(INPUT_LIMIT) }), "text"],
  ])("does not use %s", (_what, input, output) => {
    const same = [1, 2, 3].flatMap(() => done("read", input, output));

    expect(countsOf(same)).toEqual({ ...NONE, inconclusive: 3 });
  });

  it("goes on with an input that is nested too deep to read", () => {
    const deep = `${"[".repeat(9000)}${"]".repeat(9000)}`;

    expect(countsOf([...done("read", deep), ...reads("AAA")]).episodes).toBe(1);
  });

  it("says how many calls never gave a result", () => {
    expect(countsOf([...reads("A"), call("stopped")])).toEqual({
      ...NONE,
      eligible: 1,
      inconclusive: 1,
    });
  });
});

describe("a run that is picked up again", () => {
  it("compares nothing with the time before, and says that the counts are not whole", () => {
    const before = play(reads("AA"));
    const after = goOn("run", before.counts);

    expect(close(play(reads("A"), after))).toEqual({ ...NONE, eligible: 3, incomplete: true });
  });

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

  it("knows the events from before while the object still has its memory", () => {
    const events = [...reads("AAA"), call("open")];
    const again = play([...events, result("open")], restart(play(events)));

    expect(again.counts).toMatchObject({ eligible: 3, episodes: 1, maxDepth: 3, incomplete: true });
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

  it("holds the episode when the reads fill the window", () => {
    expect(play(reads("ABC".repeat(20))).episode).toEqual({ period: 3, reads: 60 });
  });
});

describe("events from the adapters", () => {
  it("finds the cycle in the lines of Claude Code", () => {
    expect(
      countsOf([
        ...claude("t1", { file_path: "/a", offset: 1 }, "one"),
        ...claude("t2", { offset: 1, file_path: "/a" }, "one"),
        ...claude("t3", { file_path: "/a", offset: 1 }, "one"),
      ]),
    ).toEqual({ ...NONE, eligible: 3, episodes: 1, maxDepth: 3 });
  });

  it("does not compare a result that the adapter cut", () => {
    const long = [1, 2, 3].flatMap((n) =>
      claude(`l${n}`, { file_path: "/a" }, `${"x".repeat(20_000)}${n}`),
    );

    expect(countsOf(long)).toEqual({ ...NONE, inconclusive: 3 });
  });

  it("does not compare the calls of a CLI that sends no ids", () => {
    const bare = [1, 2, 3].flatMap(() => [
      ...eventsOfLine('{"type":"tool_use","tool_name":"read_file","parameters":{"path":"a"}}'),
      ...eventsOfLine('{"type":"tool_result","status":"success","output":"one"}'),
    ]);

    expect(bare).toHaveLength(6);
    expect(countsOf(bare)).toMatchObject({ eligible: 0, episodes: 0, inconclusive: 6 });
  });
});
