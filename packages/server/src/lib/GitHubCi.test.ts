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
