import { describe, expect, it } from "vitest";
import { type Event, type Line, initial, step } from "./TerminalLines.ts";

const run = (events: ReadonlyArray<Event>): ReadonlyArray<Line> =>
  events.reduce<{ state: ReturnType<typeof initial>; lines: Array<Line> }>(
    (acc, event) => {
      const [state, lines] = step(acc.state, event);

      return { state, lines: [...acc.lines, ...lines] };
    },
    { state: initial(), lines: [] },
  ).lines;

const text = (value: string): Event => ({ kind: "text", text: value });
const tick: Event = { kind: "tick" };

describe("TerminalLines", () => {
  it("splits closed lines across chunks", () => {
    expect(run([text("one\r"), text("\ntwo\nthr"), text("ee\n")])).toEqual([
      { text: "one", partial: false },
      { text: "", partial: false },
      { text: "two", partial: false },
      { text: "three", partial: false },
    ]);
  });

  it("sends a line left open for two ticks once, as partial", () => {
    expect(run([text("That code wasn't accepted"), tick, tick, tick, { kind: "end" }])).toEqual([
      { text: "That code wasn't accepted", partial: true },
    ]);
  });

  it("does not send an open line that is still growing", () => {
    expect(run([text("sk-ant-oat01-ab"), tick, text("cd\n"), tick, tick])).toEqual([
      { text: "sk-ant-oat01-abcd", partial: false },
    ]);
  });

  it("closes a partial line without sending it twice", () => {
    expect(run([text("prompt >"), tick, tick, text("\nnext\n")])).toEqual([
      { text: "prompt >", partial: true },
      { text: "next", partial: false },
    ]);
  });
});
