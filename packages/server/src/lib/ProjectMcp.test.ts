import { type Issue, withIds } from "@farstep/contract/Issue";
import type { Environment } from "@farstep/contract/Environment";
import {
  CredentialId,
  EnvironmentId,
  GoalId,
  IssueId,
  ProjectId,
  ThreadId,
} from "@farstep/contract/Ids";
import { DEFAULT_MERGE_RULES, MergeAllowed, type MergeRules } from "@farstep/contract/Merge";
import { type Review, REVIEW_PRESETS, VERIFIER } from "@farstep/contract/ReviewAgent";
import { type ThreadChange, type ThreadSummary, withChanges } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import * as GitHubHost from "./GitHubHost.ts";
import { noChecks } from "./Checks.ts";
import { sumUp } from "./GitHubCi.ts";
import { NO_PROOF } from "./MergeRule.ts";
import { changed } from "./OwnerTools.ts";
import type { Place } from "./PreviewTools.ts";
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
const PREVIEW_URL = "https://pr-notes.acme.workers.dev";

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
  size: "standard-1",
  setupScript: "",
  envVars: "MODE=quiet-value",
  network: "limited",
  packageManagers: true,
  allowedHosts: ["api.example.com"],
  webPages: true,
  secrets: [
    { name: "STRIPE_KEY", host: "api.stripe.com", header: "authorization", template: "{secret}" },
  ],
};

/** The verifier at work on the change of `thr_pr`. */
const RUNNING: Review = {
  id: "thr_pr:verify:acme/app",
  agentId: VERIFIER.id,
  agentName: VERIFIER.name,
  threadId: ThreadId.make("thr_pr"),
  reviewerId: ThreadId.make("thr_reviewer"),
  repository: "acme/app",
  head: SHA,
  state: "running",
  summary: "",
  problem: null,
  findings: [],
  rounds: 0,
  startedAt: Date.now(),
  endedAt: null,
};

const setup = (
  /** `afterReviews`: when the owner chose to merge after the reviews. */
  caller: Caller & { readonly afterReviews?: number },
  off = false,
  words: string | null = null,
  problem = "The merge rule asks each time.",
  place: Place = { account: "Acme", on: true },
  rules: MergeRules = DEFAULT_MERGE_RULES,
) => {
  const ran: Array<Review> = [];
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
  const proposed: Array<string> = [];
  const acts: Array<string> = [];
  const previews: Array<string> = [];
  const unused = Effect.die("not used in this test");

  const threads = Effect.succeed([
    thread("thr_chat", "orchestrator"),
    thread("thr_a", "worker"),
    { ...thread("thr_busy", "worker"), state: "Working" as const },
    { ...thread("thr_pr", "worker"), prUrl: "https://github.com/acme/app/pull/9" },
    withChanges(thread("thr_two", "worker"), [
      { ...STORED, repository: "notes", url: null, number: 12 },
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

  const change: Deps["change"] = {
    caller: caller.threadId,
    threads,
    remotes: [
      {
        slug: "acme/app",
        host: GitHubHost.make(github, "github.com", () => Effect.succeed("log")),
      },
    ],
    open: () => unused,
    storedDiff: () => unused,
    approve: (_tool, input) =>
      Effect.sync(() => {
        approvals.push(input);

        return approvals.length === 1 ? { ok: false, message: "Asked." } : { ok: true };
      }),
    asked: () => Effect.succeed(words),
    mergeProblem: () => Effect.succeed(problem),
    changedSince: () => Effect.succeed(null),
    mergeAllowed: (id) => Effect.sync(() => landed.some((item) => item.startsWith(`${id} `))),
    mergeAfterReviews: () => Effect.succeed(caller.afterReviews ?? null),
    goalAsks: () => Effect.succeed(false),
    queueMerge: (id, repository, allowed) =>
      Effect.sync(() => {
        landed.push(
          `${id} ${repository} ${MergeAllowed.guards.Approval(allowed) ? allowed.head : "rule"}`,
        );

        return null;
      }),
    stopMerge: (id) => Effect.sync(() => (landed.includes(`${id} acme/app ${SHA}`) ? 1 : 0)),
    mergePull: () => unused,
    reviews: () => Effect.sync(() => ran),
    reviewAgents: Effect.succeed(caller.reviews === true ? [VERIFIER] : []),
    requestReview: () =>
      Effect.sync(() => {
        ran.push(RUNNING);

        return { starts: "now" };
      }),
    checks: (repository, sha) => Effect.succeed(noChecks(repository, sha)),
    pipeline: () => unused,
    pipelineLog: () => unused,
    startPipeline: () => unused,
    watch: () => Effect.succeed(null),
  };

  const deps: Deps = {
    remember: ({ text, scope = "project" }) =>
      Effect.sync(() => {
        acts.push(`remember ${scope} ${text}`);

        return { ok: text !== "full", text: "Saved in MEMORY.md." };
      }),
    history: (query, event, page) => Effect.succeed(`${query} ${event} ${page}`),
    submitReview: () => Effect.succeed(null),
    submitProof: () => Effect.succeed(null),
    submitPlan: () => Effect.succeed(null),
    submitPlanResults: () => Effect.succeed("Give the plan first."),
    report: () => Effect.succeed(null),
    refusal: (tool) =>
      Effect.succeed(
        ["mcp__project__issue_start", "web_fetch"].includes(tool) && off ? "Turned off." : null,
      ),
    readPage: (url, question) => Effect.succeed(`${url}: ${question}`),
    change,
    preview: {
      now: () => 0,
      change,
      previewOf: (repository, line) =>
        Effect.sync(() => {
          previews.push(`${repository} ${line}`);

          return { state: "ready", sha: SHA, addresses: [PREVIEW_URL], left: [], note: null };
        }),
      place: Effect.succeed(place),
      deployed: unused,
      errors: () => Effect.succeed([]),
    },
    goals: {
      goal: Effect.succeed(null),
      propose: (draft) =>
        Effect.sync(() => {
          proposed.push(draft.outcome);

          return null;
        }),
      pause: () => Effect.succeed(null),
      submit: () => Effect.succeed(null),
      join: Effect.succeed({ ok: true, id: GoalId.make("goal_1") }),
      again: (number) => Effect.succeed(number === 99),
    },
    owner: {
      now: () => 0,
      remind: () => unused,
      said: () => Effect.succeed(words),
      grantMerges: (until, allPaths) =>
        Effect.sync(() => void acts.push(`grant ${until} ${allPaths}`)),
      endGrant: Effect.sync(() => void acts.push("end")),
      timeZone: Effect.succeed(null),
      automations: unused,
      saveAutomation: () => unused,
      setAutomation: () => unused,
      deleteAutomation: () => unused,
      automationRuns: () => unused,
      mcpEvents: () => unused,
      project: Effect.succeed({
        name: "App",
        instructions: "",
        repositories: [{ slug: "acme/app", defaultBranch: "main" }],
      }),
      merges: Effect.succeed({ rules, grant: null }),
      saveRule: (next) => Effect.sync(() => void acts.push(`rule ${JSON.stringify(next)}`)),
      saveMergeMethod: (next) => Effect.sync(() => void acts.push(`method ${next}`)),
      reviewAgents: Effect.succeed([VERIFIER, ...REVIEW_PRESETS]),
      saveReviewAgent: (next) =>
        Effect.sync(() => {
          acts.push(`reviewer ${next.id} ${next.enabled}`);

          return [next];
        }),
      place: Effect.succeed(place),
      setDeploys: (on) => Effect.sync(() => void acts.push(`deploys ${on}`)),
      deleteReviewAgent: (gone) => Effect.sync(() => void acts.push(`remove ${gone.id}`)),
      modelNamed: (name) =>
        Effect.succeed(
          name === "opus"
            ? { credentialId: CredentialId.make("cred_1"), model: "claude-opus-5-6" }
            : `Not saved: no model fits "${name}".`,
        ),
      checkPlanTrial: Effect.succeed(""),
      runNotes: Effect.succeed([
        { repository: "acme/app", text: "bun dev", byOwner: false, updatedAt: 0 },
      ]),
      saveRunNotes: (repository, notes) =>
        Effect.sync(() => void acts.push(`notes ${repository} ${notes}`)),
      learning: Effect.succeed(true),
      setLearning: (on) => Effect.sync(() => void acts.push(`learn ${on}`)),
      newEnvironment: () => ENVIRONMENT,
      environment: Effect.succeed(ENVIRONMENT),
      saveEnvironment: () => unused,
      allowHosts: (hosts) => Effect.sync(() => void acts.push(`allow ${hosts.join(" ")}`)),
      approve: (_tool, input, about) =>
        Effect.sync(() => {
          acts.push(`ask ${input}`);

          return about === undefined || !about.facts[0]?.text.includes("yes")
            ? { ok: false, message: "Asked." }
            : { ok: true };
        }),
      ask: () => unused,
      openAsks: Effect.succeed([]),
      withdraw: () => unused,
      react: () => unused,
      share: (paths) =>
        Effect.succeed(paths.includes("/tmp/none.png") ? "/tmp/none.png does not exist." : null),
    },
    edits: { customize: () => unused, read: () => unused, list: unused },
    threads,
    act: (id, action) =>
      Effect.sync(() => {
        acts.push(`${action} ${id}`);

        return action === "stop" ? ["Also do\nthe Mac app"] : [];
      }),
    rename: (id, title) => Effect.sync(() => void acts.push(`rename ${id} ${title}`)),
    start: (title, _task, wanted) =>
      Effect.sync(() => {
        if (started.length === 1) return { ok: false, reason: "the limit" };

        started.push([title, wanted.model, wanted.effort].filter(Boolean).join(" "));

        return { ok: true, id: "thr_new", title };
      }),
    conversation: (id, before) =>
      Effect.succeed({ text: `Owner: hello from ${id}`, before: before === null ? 7 : null }),
    message: (to, _text, question) =>
      Effect.sync(() => {
        if (question) acts.push(`ask ${to}`);

        return to === "thr_a" ? null : "no such thread";
      }),
    answerChat: (text) => Effect.sync(() => void acts.push(`answer ${text}`)).pipe(Effect.as(null)),
    issues: Effect.sync(() => issues),
    createIssue: (draft, goalId) =>
      Effect.sync(() => {
        const issue: Issue = {
          id: IssueId.make(`iss_${issues.length + 1}`),
          number: issues.length + 1,
          title: draft.title,
          body: draft.body,
          goalId,
          criteria: withIds(draft.criteria ?? []),
          blockedBy: draft.blockedBy ?? [],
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
    saveIssue: (number, { criteria, ...draft }) =>
      patch(number, criteria === undefined ? draft : { ...draft, criteria: withIds(criteria) }),
    setIssueState: (number, state) => patch(number, { state }),
    startIssue: () => Effect.succeed({ ok: true, id: "thr_new", title: "New" }),
  };

  const call = (name: string, args: Readonly<Record<string, Schema.Json>> = {}) =>
    Effect.runPromise(
      callTool(deps, caller, { name, arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  return { acts, approvals, call, issues, landed, previews, proposed, requests, started };
};

it("tells the agent at once when a thread did not start", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const task = { title: "Add dark mode", task: "Do it." };

  expect((await call("start_thread", task)).text).toContain("thr_new");

  const second = await call("start_thread", task);

  expect(second.isError).toBe(true);
  expect(second.text).toContain("the limit");
  expect((await call("message_thread", { to: "thr_x", text: "Hi" })).isError).toBe(true);
});

it("takes a tool's old name from a session that began before the change", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });

  expect((await call("thread_start", { title: "Add dark mode", task: "Do it." })).text).toContain(
    "thr_new",
  );
});

it("lets the project chat ask a thread, and only a worker answer there", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const worker = setup({ threadId: "thr_a", kind: "worker" });

  await chat.call("message_thread", { to: "thr_a", question: true });
  expect(chat.acts).toEqual(["ask thr_a"]);
  expect((await chat.call("chat_answer", { text: "Fine." })).isError).toBe(true);

  await worker.call("message_thread", { to: "thr_a", text: "Hi", question: true });
  expect((await worker.call("chat_answer", { text: " " })).isError).toBe(true);
  await worker.call("chat_answer", { text: "The web part is done." });
  expect(worker.acts).toEqual(["answer The web part is done."]);
});

it("lets only the project chat remember and search its history", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const worker = setup({ threadId: "thr_a", kind: "worker" });

  expect((await chat.call("remember", { text: "Use Neon." })).isError).toBe(false);
  expect(chat.acts).toEqual(["remember project Use Neon."]);
  expect((await chat.call("remember", { text: "full" })).isError).toBe(true);
  expect((await chat.call("search_history", { query: "neon" })).text).toBe("neon null 1");
  expect((await chat.call("search_history", { event: 7, page: 2 })).text).toBe(" 7 2");
  expect((await chat.call("search_history")).isError).toBe(true);
  expect((await worker.call("remember", { text: "x" })).isError).toBe(true);
  expect((await worker.call("search_history", { query: "x" })).isError).toBe(true);
});

it("takes a report from a worker only, and refuses one with a wrong outcome", async () => {
  const worker = setup({ threadId: "thr_a", kind: "worker" });
  const report = { outcome: "done", summary: "Fixed." };

  expect((await worker.call("work_report", report)).isError).toBe(false);
  expect((await worker.call("work_report", { ...report, outcome: "ok" })).isError).toBe(true);

  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });

  expect((await chat.call("work_report", report)).isError).toBe(true);
});

it("lets the project chat hand out work with no text of its own", async () => {
  const caller: Caller = { threadId: "thr_chat", kind: "orchestrator" };
  const { call, started } = setup(caller);

  expect((await call("start_thread", { title: "Read report blocks" })).isError).toBe(false);
  expect(started).toEqual(["Read report blocks"]);
  expect((await call("message_thread", { to: "thr_a", note: "The second ask." })).isError).toBe(
    false,
  );

  const tools = toolsFor(caller);

  expect(tools.map((tool) => tool.name)).not.toContain("change_open");
  expect(JSON.stringify(tools)).not.toContain("farstep-message");
});

it("lets only the project chat stop, resolve, reopen and rename threads", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });

  // The thread is idle and open, so these two have nothing to do.
  await chat.call("thread_update", { threadId: "thr_a", action: "stop" });
  await chat.call("thread_update", { threadId: "thr_a", action: "reopen" });
  expect(chat.acts).toEqual([]);

  await chat.call("thread_update", { threadId: "thr_a", action: "resolve", title: "Dark mode" });
  expect(chat.acts).toEqual(["rename thr_a Dark mode", "resolve thr_a"]);
  expect((await chat.call("thread_update", { threadId: "thr_chat", action: "stop" })).isError).toBe(
    true,
  );
  expect((await chat.call("thread_update", { threadId: "thr_a" })).isError).toBe(true);

  // The stop ends the turn, and what waits starts the next one: that is no pause.
  expect(
    (await chat.call("thread_update", { threadId: "thr_busy", action: "stop" })).text,
  ).toContain('it goes on now with what waited there: "Also do the Mac app"');

  expect((await chat.call("stop_thread", { threadId: "thr_busy" })).text).toContain(
    "it goes on now with what waited there",
  );

  const worker = setup({ threadId: "thr_a", kind: "worker" });

  expect((await worker.call("stop_thread", { threadId: "thr_busy" })).isError).toBe(true);
  expect(
    (await worker.call("thread_update", { threadId: "thr_pr", action: "resolve" })).isError,
  ).toBe(true);
});

it("passes on the model and effort only for the project chat", async () => {
  const wanted = { title: "Fix login", task: "Do it.", model: "opus", effort: "high" };
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const worker = setup({ threadId: "thr_a", kind: "worker" });

  await chat.call("start_thread", wanted);
  await worker.call("start_thread", wanted);
  expect(chat.started).toEqual(["Fix login opus high"]);
  expect(worker.started).toEqual(["Fix login"]);
});

it("tells a worker that its thread's result comes back, only when it waits for it", async () => {
  const task = { title: "Fix login", task: "Do it." };
  const waits = setup({ threadId: "thr_a", kind: "worker" });
  const leaves = setup({ threadId: "thr_a", kind: "worker" });

  expect((await waits.call("start_thread", { ...task, wait: true })).text).toContain(
    "comes to you as your next message",
  );
  expect((await leaves.call("start_thread", task)).text).toContain("reports to the project chat");
});

it("reads what was written in another thread, in pieces", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const first = await call("thread_read", { threadId: "thr_pr" });

  expect(first.text).toContain("Owner: hello from thr_pr");
  expect(first.text).toContain("before 7");
  expect((await call("thread_read", { threadId: "thr_pr", before: 7 })).text).not.toContain(
    "older",
  );
  expect((await call("thread_read", { threadId: "thr_none" })).isError).toBe(true);
});

it("says that nothing was shown when a file is not there", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });

  expect((await call("share_files", { paths: ["/tmp/page.png"] })).isError).toBe(false);
  expect((await call("share_files", { paths: ["/tmp/none.png"] })).text).toContain("Nothing");
  expect((await call("share_files", {})).isError).toBe(true);
});

it("lets the project chat plan a goal, and a checker only judge", async () => {
  const chat: Caller = { threadId: "thr_chat", kind: "orchestrator" };
  const { call, issues, proposed } = setup(chat);

  expect((await call("goal_propose", { outcome: "Ship it", criteria: [" "] })).isError).toBe(true);
  expect((await call("goal_propose", { outcome: "Ship it", criteria: ["It runs"] })).isError).toBe(
    false,
  );
  expect(proposed).toEqual(["Ship it"]);

  await call("issue_create", { title: "First", goal: true, criteria: ["It runs"] });
  await call("issue_create", { title: "Second", goal: true, blockedBy: [1] });

  expect(issues[0]).toMatchObject({ goalId: "goal_1", criteria: [{ id: "c1", text: "It runs" }] });
  expect(issues[1]?.blockedBy).toEqual([1]);

  const worker = setup({ threadId: "thr_a", kind: "worker" });

  expect((await worker.call("goal_propose", { outcome: "A", criteria: ["B"] })).isError).toBe(true);
  expect((await worker.call("goal_check", {})).isError).toBe(true);

  const names = toolsFor({ threadId: "thr_a", kind: "worker", checks: true }).map((t) => t.name);

  expect(names).toContain("goal_check");
  expect(names).not.toContain("goal_propose");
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

  // The change is in the queue now: the owner gets no second card about it.
  expect((await call("change_merge", { change: "thr_pr" })).text).toContain("merge queue");
  expect([approvals.length, landed.length]).toEqual([2, 1]);
});

it("has a tool for a review only when a review agent is on", async () => {
  for (const kind of ["worker", "orchestrator"] as const) {
    const none = setup({ threadId: "thr_a", kind });
    const some = setup({ threadId: "thr_a", kind, reviews: true });

    expect((await none.call("change_review", { change: "thr_pr" })).text).toContain("No tool");
    expect((await some.call("change_review", { change: "thr_pr" })).text).toContain(
      "still running",
    );
    expect(some.approvals).toEqual([]);
  }
});

it("gets missing proof from the verifier, and asks the owner only when there is none", async () => {
  const caller: Caller = { threadId: "thr_a", kind: "worker" };
  const on = setup({ ...caller, reviews: true }, false, null, NO_PROOF);

  expect((await on.call("change_merge", { change: "thr_pr" })).text).toContain("needs proof");
  expect(on.approvals).toEqual([]);

  const none = setup(caller, false, null, NO_PROOF);

  await none.call("change_merge", { change: "thr_pr" });
  expect(none.approvals).toHaveLength(1);
});

it("merges with no card when the owner asked for it in words", async () => {
  const { approvals, call, landed } = setup(
    { threadId: "thr_a", kind: "worker" },
    false,
    "merge it when it passes",
  );

  const said = await call("change_merge", { change: "acme/app#9" });

  expect(said.text).toContain("merge it when it passes");
  expect(landed).toEqual([`thr_pr acme/app ${SHA}`]);
  expect(approvals).toEqual([]);

  // "Wait after all" takes it out and asks nothing.
  const stopped = await call("change_merge", { change: "acme/app#9", stop: true });

  expect(stopped.text).toContain("out of the merge queue");
  expect(landed).toHaveLength(1);
});

it("lets a merge wait for its reviews until the owner asks for it at once", async () => {
  const caller = { threadId: "thr_a", kind: "worker", afterReviews: 5 } as const;
  const queued = `thr_pr acme/app ${SHA}`;

  const quiet = setup(caller);

  quiet.landed.push(queued);
  expect((await quiet.call("change_merge", { change: "thr_pr" })).text).toContain(
    "Merge when verified",
  );
  expect([quiet.approvals.length, quiet.landed.length]).toEqual([0, 1]);

  const asked = setup(caller, false, "merge it now");

  asked.landed.push(queued);
  await asked.call("change_merge", { change: "thr_pr" });
  expect(asked.landed).toEqual([queued, queued]);
});

it("asks which change is meant when a thread has several", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const vague = await call("change_read", { change: "thr_two" });

  expect(vague.isError).toBe(true);
  expect(vague.text).toContain("thr_two:notes, acme/app#10");
  expect((await call("change_list", {})).text).toContain("thr_two:notes #12");
});

it("finds a change stored in Farstep by its number", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });

  for (const change of ["#12", "notes#12"])
    expect((await call("change_read", { change })).text).toContain("(change request #12, open)");

  expect(await call("change_read", { change: "#7" })).toMatchObject({ isError: true });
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

it("removes a variable, and keeps the others with their values", () => {
  const values = { JSON_TEXT: '{"a": "$HOME"}\nend', GONE: "1" };
  const before = Object(changed(ENVIRONMENT, { setVariables: values }));
  const names = parseEnv(ENVIRONMENT.envVars).vars;

  expect(parseEnv(Object(changed(before, { removeVariables: ["GONE"] })).envVars).vars).toEqual([
    ...names,
    { name: "JSON_TEXT", value: values.JSON_TEXT },
  ]);
  expect(changed(before, { removeVariables: ["NONE"] })).toContain("There is no variable NONE");
});

it("asks once for all blocked hosts, and opens them only after a yes", async () => {
  const { acts, call } = setup({ threadId: "thr_a", kind: "chat" });
  const hosts = ["files.example.org", "api.example.org", "github.com"];
  const input = '{"hosts":["api.example.org","files.example.org"],"environment":"Default"}';

  await call("network_request", { hosts, reason: "The invoices are there." });
  expect(acts).toEqual([`ask ${input}`]);

  await call("network_request", { hosts, reason: "In other words, with a yes." });
  expect(acts.slice(1)).toEqual([`ask ${input}`, "allow api.example.org files.example.org"]);

  for (const wrong of [["*.example.com"], ["https://a.dev/"], []])
    await call("network_request", { hosts: wrong, reason: "yes" });

  await call("network_request", { hosts });
  await call("network_request", { hosts: ["github.com"], reason: "yes" });
  expect(acts).toHaveLength(3);
});

it("asks for a change of the environment only with a reason", async () => {
  const { acts, call } = setup({ threadId: "thr_a", kind: "worker" });

  expect((await call("settings_update", { setupScript: "ls" })).text).toContain("Give a reason");
  expect(acts).toEqual([]);

  await call("settings_update", { setupScript: "ls", reason: "Threads start sooner." });
  expect(acts).toEqual(['ask {"environment":"Default","setupScript":"ls"}']);
});

it("saves a merge rule, a merge method and a reviewer only after a yes", async () => {
  const { acts, call } = setup({ threadId: "thr_a", kind: "orchestrator" });

  const calls = [
    { merge: { mode: "auto" } },
    { mergeMethod: "squash" },
    { reviewAgent: { name: "security", enabled: true } },
  ];

  for (const change of calls) await call("settings_update", { ...change, reason: "You asked." });

  expect(acts.map((act) => act.split(" ")[0])).toEqual(["ask", "ask", "ask"]);

  for (const change of calls) await call("settings_update", { ...change, reason: "The yes." });

  expect(acts.filter((act) => !act.startsWith("ask "))).toEqual([
    `rule ${JSON.stringify({ repository: null, rule: { ...DEFAULT_MERGE_RULES.project, mode: "auto" } })}`,
    "method squash",
    "reviewer security true",
  ]);

  const both = { mergeMethod: "squash", deploys: true, reason: "The yes." };

  expect(await call("settings_update", both)).toMatchObject({ isError: true });
  expect((await call("settings_read")).text).toContain("Security (off)");
});

it("needs no card for a merge permission or a rule that the owner asked for in words", async () => {
  const until = new Date(6 * 3_600_000).toISOString();
  const rule = { merge: { mode: "auto" }, reason: "You asked." };
  const caller = { threadId: "thr_a", kind: "orchestrator" } as const;
  const clear = setup(caller, false, "free to merge PRs for the next 6 hours");

  await clear.call("merge_grant", { until });
  await clear.call("settings_update", rule);

  expect(clear.acts.map((act) => act.split(" ")[0])).toEqual(["grant", "rule"]);

  // Words are not enough for what costs money or opens the network.
  await clear.call("settings_update", { setupScript: "ls", reason: "You asked." });

  expect(clear.acts.at(-1)).toMatch(/^ask /);

  const unclear = setup(caller);

  expect(await unclear.call("merge_grant", { until })).toMatchObject({ isError: true });
  expect(unclear.acts).toEqual([`ask ${JSON.stringify({ until, allPaths: false })}`]);
});

it("does in words what has no form in the settings", async () => {
  const caller = { threadId: "thr_a", kind: "orchestrator" } as const;
  const { acts, call } = setup(caller, false, "do it");

  const change = (args: Readonly<Record<string, Schema.Json>>) =>
    call("settings_update", { ...args, reason: "You asked." });

  await change({ reviewAgent: { name: "Slop", remove: true } });
  await change({ reviewAgent: { name: "Security", model: "opus", enabled: true } });
  await change({ runNotes: { text: "Run bun start." } });
  await change({ learnFromThreads: false });

  expect(acts).toEqual([
    "remove slop",
    "reviewer security true",
    "notes acme/app Run bun start.",
    "learn false",
  ]);

  expect((await change({ reviewAgent: { name: "Slop", model: "none" } })).text).toContain(
    "no model",
  );
  expect((await change({ learnFromThreads: true })).text).toContain("on already");
});

it("ends the rule of each repository when the owner wants to be asked again", async () => {
  const auto = { ...DEFAULT_MERGE_RULES.project, mode: "auto" } as const;
  const rules = { project: auto, repositories: { "acme/app": { ...auto, maxLines: 200 } } };
  const caller = { threadId: "thr_a", kind: "orchestrator" } as const;
  const { acts, call } = setup(caller, false, "ask me again", undefined, undefined, rules);

  await call("settings_update", { merge: { mode: "ask" }, reason: "You asked." });

  expect(acts).toHaveLength(2);
  expect(acts.every((act) => act.startsWith("rule ") && act.includes('"mode":"ask"'))).toBe(true);
  expect(acts[1]).toContain('"repository":"acme/app"');

  const more = { merge: { maxLines: 50 }, reason: "You asked." };

  expect((await call("settings_update", more)).text).toContain("acme/app keeps its own rule");
});

it("says whether the account or the project's deploys are missing, and turns them on after a yes", async () => {
  const caller = { threadId: "thr_a", kind: "worker" } as const;
  const at = (place: Place) => setup(caller, false, null, undefined, place);

  const none = at({ account: null, on: false });

  expect((await none.call("settings_read")).text).toContain("No Cloudflare account is connected");
  expect((await none.call("settings_update", { deploys: true, reason: "yes" })).text).toContain(
    "Settings > Tools > Cloudflare",
  );
  expect(none.acts).toEqual([]);

  const off = at({ account: "Acme", on: false });

  expect((await off.call("settings_read")).text).toContain("deploys are off for this project");
  expect(
    (await off.call("settings_update", { deploys: true, setupScript: "ls", reason: "yes" }))
      .isError,
  ).toBe(true);
  await off.call("settings_update", { deploys: true, reason: "To see it live." });
  await off.call("settings_update", { deploys: true, reason: "To see it live, yes." });
  expect(off.acts).toEqual([
    'ask {"deploys":true,"account":"Acme"}',
    'ask {"deploys":true,"account":"Acme"}',
    "deploys true",
  ]);
});

it("holds the chat's controls for an agent that asks no one, and gives a plain chat no project tools", async () => {
  const limited = setup({ threadId: "thr_a", kind: "worker" }, true);

  expect((await limited.call("issue_start", { number: 1 })).text).toBe("Turned off.");

  const names = toolsFor({ threadId: "thr_a", kind: "chat" }).map((tool) => tool.name);

  expect(names).toContain("ask_owner");
  expect(names).not.toContain("settings_update");
});

it("gives a CLI agent the web fetch tool, under the chat's web rule", async () => {
  const caller = { threadId: "thr_a", kind: "worker", cli: true } as const;
  const page = { url: "https://a.dev/", question: "What is it?" };

  expect((await setup(caller).call("web_fetch", page)).text).toBe("https://a.dev/: What is it?");
  expect((await setup(caller, true).call("web_fetch", page)).text).toBe("Turned off.");
  expect(toolsFor({ ...caller, cli: false }).some((tool) => tool.name === "web_fetch")).toBe(false);
});

it("a reviewer can only read checks and give its result", () => {
  const names = toolsFor({ threadId: "thr_r", kind: "reviewer" }).map((tool) => tool.name);

  expect(names).toEqual(["review_submit", "ci_status", "ci_log"]);
});

const verifierAt = (head: string) =>
  setup({ threadId: "thr_v", kind: "reviewer", runs: { change: "thr_two:notes", head } });

it("the verifier gets the preview of its own change, only at the commit that it checks", async () => {
  const same = verifierAt(SHA);

  // It cannot name another change, and not production.
  expect((await same.call("preview_read", { change: "thr_pr" })).text).toContain(PREVIEW_URL);
  expect(same.previews).toEqual(["notes thr_two"]);
  expect((await same.call("app_errors", { app: "production" })).text).toContain("pr-notes");

  const other = await verifierAt("b".repeat(40)).call("preview_read");

  expect(other.text).toContain("no preview");
  expect(other.text).not.toContain(PREVIEW_URL);
});
