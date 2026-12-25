import { describe, expect, it } from "vitest";
import { ThreadId } from "./Ids.ts";
import {
  briefOf,
  chatRuns,
  pickRun,
  type Proof,
  type Review,
  reviewLabel,
  type ReviewRun,
  runName,
  runOf,
  runsAbout,
  worstResult,
} from "./ReviewAgent.ts";

const review = (agentName: string, over: Partial<Review>): Review => ({
  id: agentName,
  agentId: agentName,
  agentName,
  threadId: ThreadId.make("t"),
  reviewerId: ThreadId.make("r"),
  repository: "a/b",
  head: "new",
  state: "done",
  summary: "",
  problem: null,
  findings: [],
  rounds: 1,
  startedAt: 0,
  endedAt: 1,
  ...over,
});

const proof = (result: Proof["result"]): Proof => ({
  id: result,
  title: "",
  text: "",
  source: "task",
  result,
  notes: "",
  output: "",
  shots: [],
});

const worst = (...reviews: ReadonlyArray<Review>) => worstResult(reviews, () => "new", 2);

describe("worstResult", () => {
  const good = review("Good", {});
  const stopped = review("Stopped", { state: "failed" });
  const bad = review("Bad", { proof: [proof("failed")], proofHead: "new" });

  it("puts a problem before a review with no result, and that before a good one", () => {
    expect(worst(good, stopped, bad)).toEqual({
      name: "Bad",
      label: "1 of 1 failed",
      good: false,
      more: 2,
    });
    expect(worst(good, stopped)?.name).toBe("Stopped");
    expect(worst(good)?.good).toBe(true);
  });

  it("does not call a result good that is about an older commit", () => {
    const old = review("Old", { proof: [proof("passed")], proofHead: "before" });

    expect(worst(good, old)).toMatchObject({ label: "1 passed, older commit", good: false });
  });

  it("says nothing before a review ended", () => {
    expect(
      worst(review("Now", { state: "running" }), review("No", { state: "skipped" })),
    ).toBeNull();
  });
});

const says = (...results: ReadonlyArray<Proof["result"]>) =>
  reviewLabel(review("Verifier", { proof: results.map(proof) }), 2);

it("says what passed when a scenario could not run", () => {
  expect(says("passed", "blocked", "passed")).toBe("2 passed, 1 not run");
  expect(says("blocked")).toBe("1 not run");
  expect(says("passed", "blocked", "failed")).toBe("1 of 3 failed");
});

it("says how a run ended, also one that newer work stopped", () => {
  const failed = review("Verifier", { proof: [proof("failed")] });

  expect(runOf(failed, 2)).toMatchObject({ label: "1 of 1 failed", result: "failed" });
  // Until it ends, a run shows the proof of the one before it.
  expect(runOf({ ...failed, state: "running" }, 2)).toMatchObject({
    label: "Stopped for newer work",
    result: "partial",
  });
  expect(runOf(review("No", { state: "skipped" }), 2)).toBeNull();
});

const ran = (head: string, change?: string): ReviewRun => ({
  ...(change === undefined ? undefined : { change }),
  head,
  label: "Passed",
  result: "passed",
  startedAt: 0,
});

it("lists the runs of each change apart, newest first", () => {
  const now = review("Verifier", {
    change: "#2",
    runs: [ran("old"), ran("a", "#1"), ran("b", "#2"), ran("c", "#2")],
  });

  const heads = (key: string, newest: boolean) =>
    runsAbout(now, key, newest, 2).map(({ head }) => head);

  // The run on show is not one of the earlier ones.
  expect(heads("#2", true)).toEqual(["c", "b", "old"]);
  expect(heads("#1", false)).toEqual(["a"]);

  // The next change has no run yet, so the last one is of the change before it.
  expect(heads("#2", false)).toEqual(["new", "c", "b"]);
});

it("takes the task of a reviewer apart, so that no tag hides text", () => {
  const message = [
    'Check the change "Add import" of the thread thr_a1b2 in kcc989/notes.',
    "The commit abc is checked out in /workspace/notes.",
    "What the author was asked to do:\n<task>\nImport notes:\n<b>\n\n```sh\nbun dev\n</task>",
    "Your notes:\n<how-to-run>\n- `bun dev`\n</how-to-run>",
    "Open findings:\n- f1",
  ].join("\n\n");

  expect(briefOf(message)).toEqual({
    title: 'Check the change "Add import" in kcc989/notes.',
    parts: [
      { heading: null, text: "The commit abc is checked out in /workspace/notes." },
      {
        heading: "What the author was asked to do",
        text: "Import notes:\n<b>\n\n```sh\nbun dev",
      },
      { heading: "Your notes", text: "- `bun dev`" },
      { heading: null, text: "Open findings:\n- f1" },
    ],
  });
});

const url = (number: number) => `https://github.com/a/b/pull/${number}`;

const task = (id: string, at: number, commit: string) => ({
  id,
  at,
  text: `Check the change.\n\nThe commit ${commit} is checked out in /workspace/b.`,
});

describe("the runs in a reviewer's chat", () => {
  const tasks = [
    task("t1", 0, "aaaaaaaa"),
    task("t2", 20, "bbbbbbbb"),
    task("t3", 90_000, "bbbbbbbb"),
  ];

  const stored = review("Verifier", {
    head: "bbbbbbbbbb",
    change: url(2),
    startedAt: 90_000,
    runs: [
      {
        change: url(2),
        head: "bbbbbbbbbb",
        label: "1 of 2 failed",
        result: "failed",
        startedAt: 10,
      },
    ],
  });

  // The first run is from before runs were kept, so only its commit tells which change it read.
  const runs = chatRuns(tasks, stored, [{ url: url(1), head: "aaaaaaaaaa" }], 90_001);

  it("says of each run what is known about it", () => {
    expect(runs.map(runName)).toEqual([
      "Run 1 · #1 · aaaaaaa",
      "Run 2 · #2 · bbbbbbb · 1 of 2 failed",
      "Run 3 · #2 · bbbbbbb · Passed",
    ]);
  });

  it("gives the entries of one run: the one that is asked for, else the newest", () => {
    const entries = ["t1", "x", "t2", "y", "t3", "z"].map((id) => ({ id }));

    const ids = (wanted: string | number | null) =>
      pickRun(runs, entries, wanted).entries.map(({ id }) => id);

    expect(ids(null)).toEqual(["t3", "z"]);
    expect(ids(10)).toEqual(["t2", "y"]);
    expect(ids("x")).toEqual(["t1", "x"]);
    expect(ids("gone")).toEqual(["t3", "z"]);
    expect(pickRun([], entries, null).entries).toHaveLength(6);
  });
});
