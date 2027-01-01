import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import * as Prompt from "./Prompt.ts";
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

  it("keeps a message that came during a turn with that turn", () => {
    const [ask, call, result, answer] = turn(0);
    const late = Entry.cases.User.make({ id: "3", at: 0, text: "Also this" });

    if (!ask || !call || !result || !answer) throw new Error("no turn");

    expect(Turns.turnsOf([ask, call, late, result, answer])).toHaveLength(1);
  });

  it("bounds a fresh session as history and project data grow while memory is down", () => {
    for (const count of [15, 60]) {
      const { cut, failed } = trim(count, [false]);
      const history = turns(count).filter(({ last }) => last > cut.after);
      const large = "🌍".repeat(count * 4_000);

      const sections = [
        { key: "role", text: "Coordinate this project." },
        { key: "memory-chat", text: large },
        ...Array.from({ length: count }, (_, i) => ({
          key: `pinned:${i}`,
          text: large.slice(0, 5_000),
        })),
        { key: "project", text: "Owner instructions" },
      ];

      expect(failed).toBe(true);
      expect(history).toHaveLength(count);

      for (const cli of [false, true]) {
        const system = Prompt.render(Prompt.projectSections(sections, cli));
        const ahead = Turns.contextOf(history, large, cli);
        const input = Turns.inputOf(ahead, large, "Next question", cli);
        const prompt = Prompt.inMessage(system, input ?? "");

        expect(new TextEncoder().encode(prompt).length).toBeLessThan(cli ? 128 * 1024 : 385_000);
        expect(system).toContain("Owner instructions");
        expect(ahead).toContain(`ask ${count - 1} `);
        expect(ahead).not.toContain("ask 0 ");
        expect(prompt.endsWith("Next question")).toBe(true);
      }
    }
  });

  it("keeps both ends of a single oversized turn without splitting characters", () => {
    const history = Turns.turnsOf([
      Entry.cases.User.make({ id: "1", at: 0, text: `Question: ${"🌍".repeat(100_000)}` }),
      Entry.cases.Assistant.make({ id: "2", at: 0, text: "Outcome" }),
    ]);

    const ahead = Turns.contextOf(history, "");

    expect(new TextEncoder().encode(ahead).length).toBeLessThan(193_000);
    expect(ahead).toContain("Question:");
    expect(ahead).toContain("Outcome");
    expect(ahead).not.toContain("�");
  });
});
