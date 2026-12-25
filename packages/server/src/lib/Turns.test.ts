import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { PART } from "./Recent.ts";
import * as Turns from "./Turns.ts";

const LIMITS = { over: 60_000, keep: 25_000 };

/** A turn of about 5,000 tokens, with a tool call. */
const turn = (n: number) => {
  const id = (step: number) => String(n * 4 + step);
  const callId = `c${n}`;

  return [
    Entry.cases.User.make({ id: id(1), at: 0, text: `ask ${n} ${"x".repeat(16_000)}` }),
    Entry.cases.ToolCall.make({ id: id(2), at: 0, callId, name: "read", input: "{}" }),
    Entry.cases.ToolResult.make({
      id: id(3),
      at: 0,
      callId,
      output: "y".repeat(3_000),
      isError: false,
    }),
    Entry.cases.Assistant.make({ id: id(4), at: 0, text: "Done." }),
  ];
};

const turns = (count: number) =>
  Turns.turnsOf(Array.from({ length: count }, (_, n) => turn(n)).flat());

const NONE: Turns.Cut = { after: 0, saved: 0 };

const parts = (count: number) => Turns.contextOf(turns(count), "list").split(PART).slice(0, -1);

const trim = (count: number, answers: ReadonlyArray<boolean>, cut = NONE) => {
  const saved: Array<number> = [];
  const noted: Array<Turns.Cut> = [];

  const result = Effect.runSync(
    Turns.trim(
      turns(count),
      cut,
      LIMITS,
      (part) => Effect.sync(() => answers[saved.push(part[0]?.last ?? 0) - 1] ?? true),
      (next) => Effect.sync(() => void noted.push(next)),
    ),
  );

  return { ...result, saved, noted };
};

describe("cutting the turns of the project chat", () => {
  it("cuts nothing up to the limit, then whole turns until few enough stay", () => {
    expect(trim(11, []).cut).toEqual(NONE);

    const { cut } = trim(13, []);
    const left = turns(13).filter(({ last }) => last > cut.after);

    expect(left.every(({ entries: [first] }) => first && Entry.guards.User(first))).toBe(true);
    expect(left.reduce((sum, { tokens }) => sum + tokens, 0)).toBeLessThanOrEqual(LIMITS.keep);
    expect(left).toHaveLength(5);
  });

  it("cuts nothing when a save fails, and does not save a part again", () => {
    const first = trim(13, [true, false]);

    expect(first.failed).toBe(true);
    expect(first.cut.after).toBe(0);
    expect(first.cut.saved).toBeGreaterThan(0);

    const next = trim(13, [], first.cut);

    expect(next.failed).toBe(false);
    expect(next.saved[0]).toBeGreaterThan(first.cut.saved);
    expect(next.cut.after).toBe(next.cut.saved);
  });

  it("keeps the newest turn, however long it is", () => {
    const long = Turns.turnsOf([
      ...turn(0),
      Entry.cases.User.make({ id: "9", at: 0, text: "z".repeat(400_000) }),
    ]);

    expect(Turns.toCut(long, LIMITS)).toHaveLength(1);
  });

  it("keeps a message that came during a turn with that turn", () => {
    const [ask, call, result, answer] = turn(0);
    const late = Entry.cases.User.make({ id: "3", at: 0, text: "Also this" });

    if (!ask || !call || !result || !answer) throw new Error("no turn");

    expect(Turns.turnsOf([ask, call, late, result, answer])).toHaveLength(1);
  });

  it("counts a log as more tokens than text of the same length", () => {
    const log = "src/a/render.ts:14: check 3 took 212 ms, ok\n".repeat(100);
    const text = "The owner wants the export to keep its old name\n".repeat(100);

    expect(Turns.tokensOf(log) / log.length).toBeGreaterThan(
      (1.4 * Turns.tokensOf(text)) / text.length,
    );
  });

  it("keeps the turns short enough for a prompt that is one argument", () => {
    const text = Turns.contextOf(turns(30), "", true);

    expect(text.length).toBeLessThan(80_000);
    expect(text).toContain("ask 29 ");
    expect(Turns.contextOf(turns(30), "").length).toBeGreaterThan(400_000);
  });

  it("keeps each part as it was when the next turn comes, for the provider's cache", () => {
    expect(parts(3)).toHaveLength(3);
    expect(parts(4).slice(0, 3)).toEqual(parts(3));
  });

  it("uses the default for limits that make no sense", () => {
    expect(Turns.limitsOf("", "")).toEqual(LIMITS);
    expect(Turns.limitsOf("10", "20")).toEqual(LIMITS);
    expect(Turns.limitsOf("1000", "500")).toEqual({ over: 1000, keep: 500 });
  });
});
