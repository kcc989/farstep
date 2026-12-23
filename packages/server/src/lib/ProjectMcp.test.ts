import type { Issue } from "@farstep/contract/Issue";
import type { Environment } from "@farstep/contract/Environment";
import { EnvironmentId, IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import { type ThreadChange, type ThreadSummary, withChanges } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import * as GitHubHost from "./GitHubHost.ts";
import { sumUp } from "./GitHubCi.ts";
import { changed } from "./OwnerTools.ts";
import { parseEnv } from "@farstep/contract/Environment";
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

const SHA = "a".repeat(40);

const STORED: Omit<ThreadChange, "repository" | "url"> = {
  branch: "b",
  base: "main",
  head: SHA,
  commits: 1,
  files: 1,
  insertions: 1,
  deletions: 0,
  state: "open",
};

/** What GitHub answers, by a part of the path. The first that fits wins. */
const GITHUB = new Map<string, object>([
  ["/issues/7", GITHUB_ISSUE],
  [
    `/commits/${SHA}/check-runs`,
    {
      check_runs: [
        {
          name: "test",
          status: "completed",
          conclusion: "success",
          details_url: "https://github.com/acme/app/actions/runs/1/job/2",
        },
      ],
    },
  ],
  [`/commits/${SHA}/status`, { statuses: [] }],
  [
    "/pulls/9",
    {
      number: 9,
      node_id: "PR_9",
      title: "Add search",
      body: null,
      state: "open",
      merged: false,
      draft: false,
      html_url: "https://github.com/acme/app/pull/9",
      user: { login: "sam" },
      head: { sha: SHA, ref: "search" },
      base: { ref: "main" },
    },
  ],
]);

const ENVIRONMENT: Environment = {
  id: EnvironmentId.make("env_1"),
  name: "Default",
  image: "",
  setupScript: "",
  envVars: "MODE=quiet-value",
  network: "limited",
  packageManagers: true,
  allowedHosts: ["api.example.com"],
  secrets: [
    { name: "STRIPE_KEY", host: "api.stripe.com", header: "authorization", template: "{secret}" },
  ],
};

const setup = (caller: Caller, off = false) => {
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

  const approvals: Array<string> = [];
  const landed: Array<string> = [];
  const unused = Effect.die("not used in this test");

  const threads = Effect.succeed([
    thread("thr_chat", "orchestrator"),
    thread("thr_a", "worker"),
    { ...thread("thr_pr", "worker"), prUrl: "https://github.com/acme/app/pull/9" },
    withChanges(thread("thr_two", "worker"), [
      { ...STORED, repository: "notes", url: null },
      { ...STORED, repository: "acme/app", url: "https://github.com/acme/app/pull/10" },
    ]),
  ]);

  const github: Deps["github"] = (method, path) =>
    Effect.sync(() => {
      requests.push(`${method} ${path}`);

      const found = [...GITHUB].find(([end]) => path.includes(end))?.[1];

      return found === undefined
        ? { status: 403, text: JSON.stringify({ message: "Not allowed" }) }
        : { status: 200, text: JSON.stringify(found) };
    });

  const deps: Deps = {
    submitReview: () => Effect.succeed(null),
    report: () => Effect.succeed(null),
    refusal: (tool) =>
      Effect.succeed(tool === "mcp__project__issue_start" && off ? "Turned off." : null),
    change: {
      caller: caller.threadId,
      threads,
      remotes: [{ slug: "acme/app", host: GitHubHost.make(github) }],
      mergeMethod: "auto",
      jobLog: () => Effect.succeed("log"),
      open: () => unused,
      storedDiff: () => unused,
      approve: (_tool, input) =>
        Effect.sync(() => {
          approvals.push(input);

          return approvals.length === 1 ? { ok: false, message: "Asked." } : { ok: true };
        }),
      land: (id, repository, head) =>
        Effect.sync(() => {
          landed.push(`${id} ${repository} ${head}`);

          return null;
        }),
      reviews: () => Effect.succeed([]),
      checks: () => unused,
      pipeline: () => unused,
      pipelineLog: () => unused,
      startPipeline: () => unused,
      watch: () => Effect.succeed(null),
    },
    owner: {
      now: () => 0,
      remind: () => unused,
      schedules: unused,
      createSchedule: () => unused,
      pauseSchedule: () => unused,
      deleteSchedule: () => unused,
      project: Effect.succeed({ name: "App", instructions: "", repositories: [] }),
      environment: Effect.succeed(ENVIRONMENT),
      saveEnvironment: () => unused,
      saveInstructions: () => unused,
      approve: () => unused,
      ask: () => unused,
      react: () => unused,
    },
    threads,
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
    github,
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

  return { approvals, call, issues, landed, requests, started };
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

it("takes a report from a worker only, and refuses one with a wrong outcome", async () => {
  const worker = setup({ threadId: "thr_a", kind: "worker" });
  const report = { outcome: "done", summary: "Fixed." };

  expect((await worker.call("work_report", report)).isError).toBe(false);
  expect((await worker.call("work_report", { ...report, outcome: "ok" })).isError).toBe(true);

  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });

  expect((await chat.call("work_report", report)).isError).toBe(true);
});

it("lets the project chat hand out work, also a task that quotes a fence", async () => {
  const caller: Caller = { threadId: "thr_chat", kind: "orchestrator" };
  const { call, started } = setup(caller);
  const task = 'Read the block ```farstep-report {"outcome": "done"}``` right.';

  expect((await call("thread_start", { title: "Read report blocks", task })).isError).toBe(false);
  expect(started).toEqual(["Read report blocks"]);
  expect((await call("thread_message", { to: "thr_a", text: task })).isError).toBe(false);

  const tools = toolsFor(caller);

  expect(tools.map((tool) => tool.name)).not.toContain("change_open");
  expect(JSON.stringify(tools)).not.toContain("farstep-message");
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

it("merges only after the owner approved exactly the commit that has green checks", async () => {
  const { approvals, call, landed } = setup({ threadId: "thr_a", kind: "worker" });

  // A pull request by its number is the same change as its thread.
  expect((await call("change_merge", { change: "acme/app#9" })).isError).toBe(true);
  expect(landed).toEqual([]);
  expect(approvals[0]).toContain(SHA);

  expect((await call("change_merge", { change: "thr_pr" })).isError).toBe(false);
  expect(landed).toEqual([`thr_pr acme/app ${SHA}`]);
});

it("asks which change is meant when a thread has several", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const vague = await call("change_read", { change: "thr_two" });

  expect(vague.isError).toBe(true);
  expect(vague.text).toContain("thr_two:notes, acme/app#10");
  expect((await call("change_list", {})).text).toContain("thr_two:notes");
});

it("reads one state from many checks", () => {
  expect(sumUp([])).toBe("none");
  expect(sumUp([{ state: "failure" }, { state: "pending" }])).toBe("pending");
  expect(sumUp([{ state: "failure" }, { state: "neutral" }])).toBe("failure");
  expect(sumUp([{ state: "success" }, { state: "neutral" }])).toBe("success");
});

it("shows names of variables and secrets, never a value", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const { text } = await call("settings_read");

  expect(text).toContain("MODE");
  expect(text).toContain("STRIPE_KEY for api.stripe.com");
  expect(text).not.toContain("quiet-value");
});

it("adds variables whose values read back as they were", () => {
  const values = { JSON_TEXT: '{"a": "$HOME \\ b"}\nend', SAID: "it's $5 \\ day" };
  const next = changed(ENVIRONMENT, { setVariables: values });

  expect(parseEnv(Object(next).envVars).vars.slice(1)).toEqual(
    Object.entries(values).map(([name, value]) => ({ name, value })),
  );
  expect(changed(ENVIRONMENT, { setVariables: { BOTH: `'"` } })).toContain("quotes");
});

it("holds the chat's controls for an agent that asks no one, and gives a plain chat no project tools", async () => {
  const limited = setup({ threadId: "thr_a", kind: "worker" }, true);

  expect((await limited.call("issue_start", { number: 1 })).text).toBe("Turned off.");

  const names = toolsFor({ threadId: "thr_a", kind: "chat" }).map((tool) => tool.name);

  expect(names).toContain("ask_owner");
  expect(names).not.toContain("settings_update");
});

it("a reviewer can only read checks and give its result", () => {
  const names = toolsFor({ threadId: "thr_r", kind: "reviewer" }).map((tool) => tool.name);

  expect(names).toEqual(["review_submit", "ci_status", "ci_log"]);
});
