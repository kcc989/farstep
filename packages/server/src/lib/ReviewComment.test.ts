import { ThreadId } from "@farstep/contract/Ids";
import type { Review } from "@farstep/contract/ReviewAgent";
import { expect, it } from "vitest";
import { MARKER } from "./AutoFix.ts";
import * as ReviewComment from "./ReviewComment.ts";

const REVIEW: Review = {
  id: "thr_a:verify:acme/app",
  agentId: "verify",
  agentName: "Verifier",
  threadId: ThreadId.make("thr_a"),
  reviewerId: ThreadId.make("thr_b"),
  repository: "acme/app",
  head: "a".repeat(40),
  state: "done",
  summary: "Ran it at https://preview.example.dev/x?key=1.",
  problem: null,
  findings: [
    {
      id: "f1",
      severity: "high",
      title: "No sign-in check",
      explanation: "Anybody can read it.",
      path: "src/a.ts",
      side: "new",
      line: 3,
      code: "",
      status: "open",
      note: null,
    },
  ],
  proof: [
    {
      id: "own-1",
      title: "Export @sam's list",
      text: "",
      source: "task",
      result: "failed",
      notes: "/merge <img src=x> The file is empty.",
      output: "TOKEN=abc",
      shots: [],
    },
  ],
  rounds: 0,
  startedAt: 0,
  endedAt: 1,
};

it("tells the result, and on a public repository no detail that can do harm", () => {
  const open = ReviewComment.textOf(REVIEW, true, 1) ?? "";
  const closed = ReviewComment.textOf(REVIEW, false, 1) ?? "";

  // Auto-fix must not send the same findings to the thread again.
  for (const text of [open, closed]) {
    expect(text).toContain("1 of 1 failed");
    expect(text).toContain(MARKER);
    expect(text).not.toMatch(/https?:|TOKEN|@sam|<img|^\s*\/merge/m);
  }

  expect(open).not.toMatch(/sign-in|file is empty|Ran it|Export/);
  expect(closed).toMatch(/No sign-in check[\s\S]*Anybody can read it/);
  expect(closed).toContain("The file is empty.");
  expect(ReviewComment.textOf({ ...REVIEW, state: "failed" }, false, 1)).toBeNull();
});
