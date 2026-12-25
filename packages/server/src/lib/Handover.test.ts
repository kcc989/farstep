import { Entry, type WorkerReport } from "@farstep/contract/Thread";
import { expect, it } from "vitest";
import { lacksCheckpoint } from "./Checkpoints.ts";
import * as Handover from "./Handover.ts";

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
