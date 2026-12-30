import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import type { HostRefused, Pull } from "./GitHost.ts";
import type * as GitHubWork from "./GitHubWork.ts";
import * as GitLabHost from "./GitLabHost.ts";

const request = {
  iid: 7,
  title: "Add search",
  description: null,
  state: "opened",
  draft: false,
  sha: "abc",
  source_branch: "farstep/search",
  target_branch: "main",
  source_project_id: 1,
  target_project_id: 1,
  web_url: "https://gitlab.example.com/group/app/-/merge_requests/7",
  author: { username: "robin" },
  merge_when_pipeline_succeeds: false,
  detailed_merge_status: "mergeable",
  head_pipeline: { id: 55 },
};

const pull: Pull = {
  slug: "group/app",
  number: 7,
  title: "Add search",
  body: "",
  state: "open",
  url: request.web_url,
  author: "robin",
  branch: "farstep/search",
  head: "abc",
  base: "main",
  mergeCommit: null,
};

const testContext: RuntimeContext["Service"] = {
  Type: "Test",
  id: "GitLabHostTest",
  env: {},
  get: () => Effect.succeed(undefined),
  set: Effect.succeed,
};

interface Asked {
  readonly at: string;
  readonly body: Schema.JsonObject | null;
}

/** A GitLab that answers each "METHOD path" with the next of its answers. */
const lab = (answers: Record<string, ReadonlyArray<readonly [number, unknown]>>) => {
  const asked: Array<Asked> = [];
  const left = new Map(Object.entries(answers).map(([key, list]) => [key, [...list]]));

  const call: GitHubWork.Call = (method, path, body) =>
    Effect.sync(() => {
      const at = `${method} ${path.replace("/projects/group%2Fapp", "").replace(/\?.*$/, "")}`;
      const list = left.get(at) ?? [];
      const [status, answer] = (list.length > 1 ? list.shift() : list[0]) ?? [404, {}];

      asked.push({ at, body });

      return { status, text: JSON.stringify(answer) };
    });

  return { host: GitLabHost.make(call, "gitlab.example.com"), asked };
};

const run = <A>(effect: Effect.Effect<A, HostRefused, RuntimeContext>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(RuntimeContext, testContext),
      Effect.catch((error) => Effect.succeed(`refused: ${error.message}`)),
    ),
  );

const MERGE = "PUT /merge_requests/7/merge";
const READ = "GET /merge_requests/7";

const status = (name: string, state: string, more = {}) => ({ name, status: state, ...more });

const page = (id: number) => `https://gitlab.example.com/group/app/-/jobs/${id}`;

const note = (id: number, username: string) => ({
  id,
  body: "Rename this",
  author: { id, username },
  created_at: "2026-12-20T11:00:00Z",
  system: false,
});

describe("GitLab", () => {
  it("merges the reviewed commit, and says squash only when the project chose", async () => {
    const auto = lab({
      [READ]: [[200, request]],
      [MERGE]: [[200, { ...request, state: "merged" }]],
    });

    expect(await run(auto.host.merge(pull, "auto", "abc"))).toBe("merged");
    expect(auto.asked.at(-1)?.body).toEqual({ sha: "abc", should_remove_source_branch: true });

    const squash = lab({
      [READ]: [[200, request]],
      [MERGE]: [[200, { ...request, state: "merged" }]],
    });

    await run(squash.host.merge(pull, "squash", "abc"));
    expect(squash.asked.at(-1)?.body).toMatchObject({ squash: true });
  });

  it("does not wait for a merge that cannot happen, or of an older commit", async () => {
    const conflict = lab({
      [READ]: [[200, { ...request, detailed_merge_status: "conflict" }]],
      [MERGE]: [[405, { message: "405 Method Not Allowed" }]],
    });

    expect(await run(conflict.host.merge(pull, "auto", "abc"))).toContain("(conflict)");
    expect(conflict.asked.filter(({ at }) => at === MERGE)).toHaveLength(1);

    const moved = lab({
      [READ]: [[200, { ...request, sha: "def", detailed_merge_status: "ci_must_pass" }]],
      [MERGE]: [[409, { message: "SHA does not match HEAD of source branch" }]],
    });

    expect(await run(moved.host.merge(pull, "auto", "abc"))).toContain("SHA does not match");
    expect(moved.asked.filter(({ at }) => at === MERGE)).toHaveLength(1);
  });

  it("ends a merge that waits for its pipeline, and only such a one", async () => {
    const CANCEL = "POST /merge_requests/7/cancel_merge_when_pipeline_succeeds";

    const waits = lab({
      [READ]: [
        [200, { ...request, merge_when_pipeline_succeeds: true }],
        [200, request],
      ],
      [CANCEL]: [[201, request]],
    });

    await run(waits.host.notLater("group/app", 7));
    expect(waits.asked.map(({ at }) => at)).toEqual([READ, CANCEL, READ]);

    const rests = lab({ [READ]: [[200, request]] });

    await run(rests.host.notLater("group/app", 7));
    expect(rests.asked.map(({ at }) => at)).toEqual([READ]);
  });

  it("tells the comments of members from those of strangers", async () => {
    const { host } = lab({
      "GET /merge_requests/7/notes": [[200, [note(2, "stranger"), note(1, "robin")]]],
      "GET /members/all/1": [[200, { id: 1 }]],
    });

    expect(await run(host.remarks("group/app", 7, "2026-12-20T10:00:00Z"))).toMatchObject([
      { who: "robin", outside: false },
      { who: "stranger", outside: true },
    ]);
  });

  it("reads jobs and other services as checks, and a job that may fail as neutral", async () => {
    const job = "https://gitlab.example.com/group/app/-/jobs/91";

    const { host } = lab({
      "GET /repository/commits/abc/statuses": [
        [
          200,
          [
            status("test", "failed", { target_url: job }),
            status("audit", "failed", { allow_failure: true }),
            status("deploy", "manual"),
          ],
        ],
      ],
    });

    const ci = await run(host.ci("group/app", "abc"));

    expect(ci).toMatchObject({
      state: "failure",
      checks: [{ state: "failure", job: "91" }, { state: "neutral" }, { state: "neutral" }],
    });
  });

  it("finds the pipeline of a merge result, which runs on another commit", async () => {
    const { host } = lab({
      "GET /repository/commits/abc/statuses": [[200, []]],
      "GET /repository/commits/abc/merge_requests": [[200, [{ iid: 7, state: "opened" }]]],
      [READ]: [[200, request]],
      "GET /pipelines/55/jobs": [
        [200, [{ id: 3, name: "test", status: "running", web_url: "https://x/-/jobs/3" }]],
      ],
    });

    expect(await run(host.ci("group/app", "abc"))).toMatchObject({ state: "pending" });
  });

  it("reads that pipeline also when the commit has statuses, and counts no job twice", async () => {
    const { host } = lab({
      "GET /repository/commits/abc/statuses": [
        [200, [status("scan", "success"), status("lint", "success", { target_url: page(3) })]],
      ],
      "GET /repository/commits/abc/merge_requests": [[200, [{ iid: 7, state: "opened" }]]],
      [READ]: [[200, { ...request, head_pipeline: { id: 55, sha: "merged" } }]],
      "GET /pipelines/55/jobs": [
        [
          200,
          [
            { id: 3, name: "lint", status: "success", web_url: page(3) },
            { id: 4, name: "test", status: "failed", web_url: page(4) },
          ],
        ],
      ],
    });

    const ci = await run(host.ci("group/app", "abc"));

    expect(ci).toMatchObject({
      state: "failure",
      checks: [{ name: "scan" }, { name: "lint" }, { name: "test", state: "failure" }],
    });
  });
});
