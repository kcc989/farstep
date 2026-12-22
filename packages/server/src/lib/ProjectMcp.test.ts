import type { Issue } from "@farstep/contract/Issue";
import { IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import type { ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import { callTool, toolsFor, type Caller, type Deps } from "./ProjectMcp.ts";

const testContext = {
  Type: "test",
  id: "test",
  env: {},
  get: () => Effect.succeed(undefined),
  set: (id: string) => Effect.succeed(id),
};

const thread = (id: string, kind: ThreadSummary["kind"]): ThreadSummary => ({
  id: ThreadId.make(id),
  projectId: ProjectId.make("prj_1"),
  kind,
  title: `Title of ${id}`,
  state: "Idle",
  waitingReason: null,
  reauthUrl: null,
  branch: null,
  prUrl: null,
  model: null,
  report: null,
  updatedAt: 0,
});

const GITHUB_ISSUE = {
  number: 7,
  title: "Crash on start",
  body: null,
  state: "open",
  html_url: "https://github.com/acme/app/issues/7",
  user: { login: "sam" },
  comments: 0,
  labels: [{ name: "bug" }],
};

const setup = (caller: Caller) => {
  const issues: Array<Issue> = [];
  const started: Array<string> = [];
  const requests: Array<string> = [];

  const patch = (number: number, change: Partial<Issue>) =>
    Effect.sync(() => {
      const index = issues.findIndex((issue) => issue.number === number);
      const issue = issues[index];

      if (issue === undefined) return null;

      const next = { ...issue, ...change };

      issues[index] = next;

      return next;
    });

  const deps: Deps = {
    threads: Effect.succeed([thread("thr_chat", "orchestrator"), thread("thr_a", "worker")]),
    start: (title) =>
      Effect.sync(() => {
        if (started.length === 1) return { ok: false, reason: "the limit" };

        started.push(title);

        return { ok: true, id: "thr_new", title };
      }),
    message: (to) => Effect.succeed(to === "thr_a" ? null : "no such thread"),
    issues: Effect.sync(() => issues),
    createIssue: (draft) =>
      Effect.sync(() => {
        const issue: Issue = {
          id: IssueId.make(`iss_${issues.length + 1}`),
          number: issues.length + 1,
          ...draft,
          state: "open",
          threadId: null,
          createdAt: 0,
          updatedAt: 0,
        };

        issues.push(issue);

        return issue;
      }),
    countIssue: Effect.succeed(null),
    githubRepos: ["acme/app"],
    github: (method, path) =>
      Effect.sync(() => {
        requests.push(`${method} ${path}`);

        return path.endsWith("/issues/7")
          ? { status: 200, text: JSON.stringify(GITHUB_ISSUE) }
          : { status: 403, text: JSON.stringify({ message: "Not allowed" }) };
      }),
    startGithubIssue: (key, title) => Effect.succeed({ ok: true, id: key, title }),
    saveIssue: patch,
    setIssueState: (number, state) => patch(number, { state }),
    startIssue: () => Effect.succeed({ ok: true, id: "thr_new", title: "New" }),
  };

  const call = (name: string, args: Readonly<Record<string, string | number>> = {}) =>
    Effect.runPromise(
      callTool(deps, caller, { name, arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  return { call, issues, requests, started };
};

it("tells the agent at once when a thread did not start", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const task = { title: "Add dark mode", task: "Do it." };

  expect((await call("thread_start", task)).text).toContain("thr_new");

  const second = await call("thread_start", task);

  expect(second.isError).toBe(true);
  expect(second.text).toContain("the limit");
  expect((await call("thread_message", { to: "thr_x", text: "Hi" })).isError).toBe(true);
});

it("keeps thread starts and messages from the project chat, which routes with blocks", async () => {
  const caller: Caller = { threadId: "thr_chat", kind: "orchestrator" };
  const { call, started } = setup(caller);

  expect(toolsFor(caller).map((tool) => tool.name)).not.toContain("thread_start");
  expect((await call("thread_start", { title: "A", task: "B" })).isError).toBe(true);
  expect(started).toEqual([]);
});

it("changes only the parts of an issue that the call gives", async () => {
  const { call, issues } = setup({ threadId: "thr_a", kind: "worker" });

  await call("issue_create", { title: "Broken link", body: "On the home page." });
  await call("issue_update", { number: 1, state: "closed" });

  expect(issues[0]).toMatchObject({ body: "On the home page.", state: "closed" });
  expect((await call("issue_list")).text).toContain("No open issues.");
  expect((await call("issue_update", { number: 1, title: " " })).isError).toBe(true);
  expect((await call("issue_read", { number: 9 })).isError).toBe(true);
});

it("uses GitHub issues only of the project's own repositories", async () => {
  const { call, requests } = setup({ threadId: "thr_a", kind: "worker" });

  const other = await call("issue_read", { repository: "other/repo", number: 7 });

  expect(other.isError).toBe(true);
  expect(requests).toEqual([]);

  expect((await call("issue_read", { repository: "Acme/App", number: 7 })).text).toContain(
    "Crash on start",
  );
  expect((await call("issue_start", { repository: "acme/app", number: 7 })).text).toContain(
    "acme/app#7",
  );

  const refused = await call("issue_create", { repository: "acme/app", title: "New" });

  expect(refused).toEqual({ text: "GitHub answered 403: Not allowed", isError: true });
});

it("still lists the project's issues when GitHub refuses", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });

  await call("issue_create", { title: "Broken link" });

  const listed = await call("issue_list");

  expect(listed.text).toContain("#1 [Open] Broken link");
  expect(listed.text).toContain("acme/app: GitHub answered 403");
});
