import { ThreadId } from "@farstep/contract/Ids";
import type { Review } from "@farstep/contract/ReviewAgent";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import { MARKER } from "./AutoFix.ts";
import * as GitHubHost from "./GitHubHost.ts";
import * as ReviewComment from "./ReviewComment.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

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

it("changes its comment, and writes a new one when somebody deleted it", async () => {
  const asked: Array<string> = [];
  let answer = 200;

  const host = GitHubHost.make((method, path) => {
    asked.push(`${method} ${path}`);

    return Effect.succeed(
      method === "PATCH" && answer !== 200
        ? { status: answer, text: `{"message":"No"}` }
        : { status: 200, text: method === "GET" ? `{"private":true}` : `{"id":5}` },
    );
  });

  const post = (before: number | null) =>
    Effect.runPromise(
      ReviewComment.post(host, "acme/app", 7, REVIEW, before).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  expect(await post(null)).toBe(5);
  expect(await post(5)).toBe(5);
  answer = 404;
  expect(await post(4)).toBe(5);
  answer = 502;
  await expect(post(3)).rejects.toThrow("502");
  expect(asked.filter((line) => !line.startsWith("GET"))).toEqual([
    "POST /repos/acme/app/issues/7/comments",
    "PATCH /repos/acme/app/issues/comments/5",
    "PATCH /repos/acme/app/issues/comments/4",
    "POST /repos/acme/app/issues/7/comments",
    "PATCH /repos/acme/app/issues/comments/3",
  ]);
});
