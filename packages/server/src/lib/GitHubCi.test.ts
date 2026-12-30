import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as GitHubCi from "./GitHubCi.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

/** `answers` by a part of the path; a path that is not in it gets a 403. */
const read = (answers: ReadonlyArray<readonly [string, object]>) =>
  Effect.runPromise(
    GitHubCi.read(
      (_method, path) => {
        const found = answers.find(([part]) => path.includes(part))?.[1];

        return Effect.succeed(
          found === undefined
            ? { status: 403, text: `{"message":"Not allowed"}` }
            : { status: 200, text: JSON.stringify(found) },
        );
      },
      "acme/app",
      "abc",
    ).pipe(Effect.provideService(RuntimeContext, testContext)),
  );

const run = (name: string, conclusion: string | null) => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
});

it("sees a failure that a service reports as a commit status", async () => {
  const ci = await read([
    ["/check-runs", { check_runs: [run("lint", "success"), run("docs", "skipped")] }],
    [
      "/status",
      { statuses: [{ context: "jenkins", state: "error", description: "3 tests failed" }] },
    ],
  ]);

  expect(ci.state).toBe("failure");
  expect(ci.problem).toBeNull();
  expect(ci.checks.map((check) => check.state)).toEqual(["success", "neutral", "failure"]);
  expect(ci.checks[2]?.title).toBe("3 tests failed");
});

it("does not call a deploy that waits for an approval running, and lets a failure show beside it", async () => {
  const waiting = { name: "ship", status: "waiting", conclusion: null };

  const ciWith = (...others: ReadonlyArray<object>) =>
    read([
      ["/check-runs", { check_runs: [waiting, ...others] }],
      ["/status", { statuses: [] }],
    ]);

  expect(await ciWith(run("test", "success"))).toMatchObject({ state: "pending", waits: true });
  expect(await ciWith(run("test", null))).toMatchObject({ state: "pending", waits: false });
  expect((await ciWith(run("test", "failure"))).state).toBe("failure");
  expect((await ciWith(run("test", "failure"), run("lint", null))).state).toBe("pending");
});

const job = (name: string, runId: number, conclusion: string | null) => ({
  ...run(name, conclusion),
  id: runId * 10,
  head_sha: "abc",
  app: { id: 15368 },
  details_url: `https://github.com/acme/app/actions/runs/${runId}/job/${runId * 10}`,
});

const workflowRun = (id: number, workflow_id: number, more = {}) => ({
  id,
  workflow_id,
  event: "pull_request",
  status: "completed",
  conclusion: "success",
  run_started_at: `2026-12-28T14:38:0${id}Z`,
  ...more,
});

const ciOf = async (jobs: ReadonlyArray<object>, runs: ReadonlyArray<object> | null) => {
  const { state, checks } = await read([
    ["/check-runs", { check_runs: jobs }],
    ["/status", { statuses: [] }],
    ...(runs === null ? [] : [["/actions/runs?head_sha=abc", { workflow_runs: runs }] as const]),
  ]);

  return [state, checks.length];
};

it("drops a cancelled check only when a newer run of its own workflow has it", async () => {
  const jobs = [job("test", 2, "success"), job("test", 1, "cancelled")];

  expect(await ciOf(jobs, [workflowRun(2, 7), workflowRun(1, 7)])).toEqual(["success", 1]);
  // Another workflow with a job of the same name, and runs that the token may not read.
  expect(await ciOf(jobs, [workflowRun(2, 8), workflowRun(1, 7)])).toEqual(["failure", 2]);
  expect(await ciOf(jobs, null)).toEqual(["failure", 2]);

  // The newest one was cancelled.
  const both = [workflowRun(2, 7), workflowRun(1, 7)];

  expect(await ciOf([job("test", 1, "success"), job("test", 2, "cancelled")], both)).toEqual([
    "failure",
    2,
  ]);

  // The conditions of a run that passed left the job out, but a run that did nothing, or one for
  // another event, says nothing about it.
  const skipped = [job("test", 2, "skipped"), job("test", 1, "cancelled")];

  const after = (more: Partial<ReturnType<typeof workflowRun>>) =>
    ciOf(skipped, [workflowRun(2, 7, more), workflowRun(1, 7)]);

  expect(await after({})).toEqual(["success", 1]);
  expect(await after({ conclusion: "skipped" })).toEqual(["failure", 2]);
  expect(await after({ event: "workflow_dispatch" })).toEqual(["failure", 2]);

  // The newer run has no jobs yet.
  expect(
    await ciOf(
      [job("test", 1, "cancelled")],
      [workflowRun(2, 7, { status: "pending", conclusion: null }), workflowRun(1, 7)],
    ),
  ).toEqual(["pending", 1]);
});

it("reads every page", async () => {
  const ci = await read([
    [
      "/check-runs?per_page=100&page=1",
      { check_runs: Array.from({ length: 100 }, (_, index) => run(`job ${index}`, "success")) },
    ],
    ["/check-runs?per_page=100&page=2", { check_runs: [run("last", "failure")] }],
    ["/status", { statuses: [] }],
  ]);

  expect(ci.checks).toHaveLength(101);
  expect(ci.state).toBe("failure");
});

it("says what it could not read, and fails when it could read nothing", async () => {
  const ci = await read([["/check-runs", { check_runs: [run("lint", "success")] }]]);

  expect(ci.checks).toHaveLength(1);
  expect(ci.problem).toContain("Commit statuses could not be read");
  await expect(read([])).rejects.toThrow("Not allowed");
});
