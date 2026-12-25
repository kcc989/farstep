import { Entry, type WorkerReport } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { lacksCheckpoint } from "./Checkpoints.ts";
import * as Handover from "./Handover.ts";
import { relatedTo } from "./Memory.ts";

const REPORT: WorkerReport = {
  outcome: "blocked",
  summary: "The parser is done.",
  prUrl: null,
  branch: null,
  testsPassed: null,
  testsFailed: null,
  failureCause: null,
};

const entries = [
  Entry.cases.User.make({ id: "1", at: 1, text: "Write a CSV importer." }),
  Entry.cases.Assistant.make({ id: "2", at: 2, text: "I found a strange header." }),
];

const at = (usedTokens: number, windowTokens: number | null, model = "") =>
  Handover.isFull({ usedTokens, windowTokens }, model);

it("gives a full thread its goal and last report, and not the conversation", () => {
  const carry = Handover.carryOf({
    goal: Handover.goalOf(entries),
    memory: "",
    report: REPORT,
    left: "The writer.",
  });

  expect(carry).toContain("Write a CSV importer.");
  expect(carry).toContain("The parser is done.");
  expect(carry).toContain("The writer.");
  expect(carry).not.toContain("strange header");
  // The checkpoint goes in when the turn starts.
  expect(lacksCheckpoint(carry)).toBe(true);
});

it("asks before the agent's own program would write a summary", () => {
  expect([at(149_000, null), at(150_000, null)]).toEqual([false, true]);
  expect([at(349_000, 1_000_000), at(350_000, 1_000_000)]).toEqual([false, true]);
  // The first turn of Claude Code: it did not say how large the window is.
  expect(at(200_000, null, "claude-opus-5-6")).toBe(false);
  expect(Handover.isFull(undefined, "")).toBe(false);
});

it("finds the notes that a goal is about, and no others", () => {
  const files = [
    { path: "MEMORY.md", content: "The CSV importer has rules." },
    { path: "importer.md", content: "Excel writes a byte mark." },
    { path: "deploys.md", content: "A deploy takes long.\nThe CSV parser fails on empty lines." },
    { path: "design.md", content: "Write short labels." },
  ];

  const found = relatedTo([{ scope: "project", files }], "Fix the CSV parser of the importer.");

  expect([...found.matchAll(/^## (\S+)/gm)].map(([, path]) => path)).toEqual([
    "deploys.md",
    "importer.md",
  ]);
  expect(relatedTo([{ scope: "project", files }], "Make the logo blue.")).toBe("");
});
