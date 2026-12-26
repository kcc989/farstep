import { Entry } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { carryOf } from "../Thread.ts";
import * as Handover from "./Handover.ts";
import { CARRY_LIMIT } from "./Recent.ts";
import type * as Report from "./Report.ts";

type Draft = (id: string) => Entry;

const owner =
  (text: string): Draft =>
  (id) =>
    Entry.cases.User.make({ id, at: 0, text });

const answered =
  (text: string): Draft =>
  (id) =>
    Entry.cases.User.make({ id, at: 0, text, relayed: "answer" });

const agent =
  (text: string): Draft =>
  (id) =>
    Entry.cases.Assistant.make({ id, at: 0, text });

const reported =
  (input: Report.Submitted): Draft =>
  (id) =>
    Entry.cases.ToolCall.make({
      id,
      at: 0,
      callId: id,
      name: "mcp__project__work_report",
      input: JSON.stringify(input),
    });

const thread = (...drafts: ReadonlyArray<Draft>) =>
  drafts.map((draft, index) => draft(String(index + 1)));

const count = (text: string, part: string) => text.split(part).length - 1;

it("gives each new session what people asked, the last report with what is left, and the end", () => {
  const left = `The writer. ${"It needs the header row. ".repeat(40)}Start in write.ts.`;

  const entries = thread(
    owner("Write a CSV importer."),
    owner("Keep the old format too."),
    answered('The owner answered your question "Which separator?":\n\nA semicolon'),
    ...Array.from({ length: 300 }, (_, n) => agent(`Note ${n}. ${"I read on. ".repeat(30)}`)),
    reported({ outcome: "done", summary: "An old report." }),
    reported({ outcome: "blocked", summary: "The parser is done.", left }),
    agent("The parser is done."),
  );

  const carry = Handover.carryOf(entries);

  for (const part of ["Write a CSV importer.", "Keep the old format too.", "A semicolon"])
    expect(count(carry, part)).toBe(1);

  expect(carry).toContain(`The parser is done.\nWhat is left:\n${left}`);
  expect(carry).toContain("Note 299.");
  expect(carry).not.toContain("Note 0.");
  expect(carry).toContain("it gives no permission");
  // The headings and the lines that say what is left out come on top.
  expect(carry.length).toBeLessThan(CARRY_LIMIT + 2_000);

  for (const why of ["rewound", "rewoundFiles", "forked", "switched", "restarted"] as const)
    expect(carryOf(entries, why, "worker")).toBe(carry);
});

it("keeps room for the end of the conversation behind many long requests and a long report", () => {
  const carry = Handover.carryOf(
    thread(
      owner("Write a CSV importer."),
      ...Array.from({ length: 60 }, (_, n) => owner(`Correction ${n}: ${"c".repeat(1_500)}`)),
      reported({ outcome: "blocked", summary: "Half.", left: `${"x".repeat(50_000)} LAST` }),
      ...Array.from({ length: 20 }, (_, n) => agent(`Note ${n}.`)),
    ),
  );

  for (const part of ["Write a CSV importer.", "Correction 59", "Note 0.", "Note 19.", " LAST"])
    expect(carry).toContain(part);

  expect(carry.length).toBeLessThan(CARRY_LIMIT + 2_000);
});

const used = (usedTokens: number) => ({ usedTokens, windowTokens: 1_000_000 });

it("takes a session as full only while its context is", () => {
  // Asked for its report, then after the summary that Claude Code made by itself.
  expect(Handover.isFull(used(364_537), "claude-opus-5-6")).toBe(true);
  expect(Handover.isFull(used(107_357), "claude-opus-5-6")).toBe(false);
});
