import { REVIEW_PRESETS, VERIFIER } from "@farstep/contract/AgentFile";
import type { Issue } from "@farstep/contract/Issue";
import type { Environment } from "@farstep/contract/Environment";
import { CredentialId, EnvironmentId, IssueId, ProjectId, ThreadId } from "@farstep/contract/Ids";
import {
  DEFAULT_MERGE_RULES,
  MergeAllowed,
  type MergeGrant,
  type MergeRules,
} from "@farstep/contract/Merge";
import { type Review } from "@farstep/contract/ReviewAgent";
import * as History from "./History.ts";
import { memorySql } from "./TestSql.ts";
import {
  Entry,
  type ThreadChange,
  type ThreadSummary,
  withChanges,
} from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { expect, it } from "vitest";
import * as GitHubHost from "./GitHubHost.ts";
import { noChecks } from "./Checks.ts";
import { NO_PROOF, NOT_DONE } from "./MergeRule.ts";
import { changed } from "./OwnerTools.ts";
import type { Place } from "./PreviewTools.ts";
import { mergesPrompt } from "./ProjectRules.ts";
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

const PULL = {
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
  ["/pulls/9", PULL],
  ["/pulls/19", { ...PULL, number: 19, node_id: "PR_19" }],
  ["/pulls/29", { ...PULL, number: 29, node_id: "PR_29" }],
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

const OPUS = { credentialId: CredentialId.make("cred_1"), model: "claude-opus-5-6" };

const SONNET = { credentialId: CredentialId.make("cred_1"), model: "claude-sonnet-5-6" };

const setup = (
  /** `afterReviews`: when the owner chose to merge after the reviews. */
  caller: Caller & { readonly afterReviews?: number; readonly grant?: MergeGrant },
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
  const cards: Array<Parameters<Deps["change"]["approve"]>[2]> = [];
  const landed: Array<string> = [];
  const acts: Array<string> = [];
  const previews: Array<string> = [];
  const unused = Effect.die("not used in this test");

  const threads = Effect.succeed([
    thread("thr_chat", "orchestrator"),
    thread("thr_a", "worker"),
    { ...thread("thr_busy", "worker"), state: "Working" as const },
    {
      ...thread("thr_pr", "worker"),
      branch: "search",
      prUrl: "https://github.com/acme/app/pull/9",
    },
    {
      ...thread("thr_busy_pr", "worker"),
      state: "Working" as const,
      prUrl: "https://github.com/acme/app/pull/19",
    },
    { ...thread("thr_later", "worker"), prUrl: "https://github.com/acme/app/pull/29" },
    {
      ...thread("thr_closed", "worker"),
      state: "Resolved" as const,
      prUrl: "https://github.com/acme/app/pull/9",
    },
    withChanges({ ...thread("thr_two", "worker"), branch: "b" }, [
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
    approve: (_tool, input, card) =>
      Effect.sync(() => {
        cards.push(card);
        approvals.push(input);

        return approvals.length === 1 ? { ok: false, message: "Asked." } : { ok: true };
      }),
    asked: () =>
      Effect.succeed(
        words === null ? null : { words, afterReviews: words.includes("Verifier"), heardAt: 1 },
      ),
    mergeProblem: () => Effect.succeed(problem),
    changedSince: () => Effect.succeed(null),
    reopenForMerge: (id) => Effect.sync(() => void acts.push(`reopen ${id}`)),
    mergeAllowed: (id) => Effect.sync(() => landed.some((item) => item.startsWith(`${id} `))),
    mergeAfterReviews: () => Effect.succeed(caller.afterReviews ?? null),
    queueMerge: (id, repository, allowed, afterReviews) =>
      Effect.sync(() => {
        landed.push(
          `${id} ${repository} ${MergeAllowed.guards.Approval(allowed) ? allowed.head : "rule"}${afterReviews ? " after reviews" : ""}`,
        );

        return null;
      }),
    queueMerges: (merges) =>
      Effect.sync(() => {
        landed.push(merges.map(({ threadId }) => threadId).join(" then "));

        return null;
      }),
    askLater: () =>
      Effect.sync(() => {
        acts.push("later");

        return acts.filter((act) => act === "later").length > 1 ? "waited" : null;
      }),
    stopMerge: (id) =>
      Effect.sync(() =>
        landed.includes(`${id} acme/app ${SHA}`)
          ? { count: 1, sent: false }
          : { count: 0, sent: false },
      ),
    mergePull: () => unused,
    reviews: () => Effect.sync(() => ran),
    reviewAgents: Effect.succeed(caller.reviews === true ? [VERIFIER] : []),
    merges: Effect.succeed({ records: [] }),
    requestReview: () =>
      Effect.sync(() => {
        ran.push(RUNNING);

        return { starts: "now" };
      }),
    checks: (repository, sha) => Effect.succeed(noChecks(repository, sha)),
    pipeline: () => unused,
    pipelines: () => unused,
    pipelineLog: () => unused,
    startPipeline: () => unused,
    watch: () => Effect.succeed(null),
  };

  const histories = new Map<string, ReturnType<typeof memorySql>>();

  const deps: Deps = {
    keepAttempt: () => Effect.succeed(null),
    remember: ({ text, scope = "project" }) =>
      Effect.sync(() => {
        acts.push(`remember ${scope} ${text}`);

        return { ok: text !== "full", text: "Saved in MEMORY.md." };
      }),
    history: (query, event, page, worker) => {
      const sql = histories.get(worker ?? "project");

      return Effect.succeed(
        sql === undefined
          ? History.NO_HITS
          : event === null
            ? History.search(sql, query, 300, worker !== undefined)
            : History.read(sql, event, page, worker !== undefined),
      );
    },
    workflows: {
      list: unused,
      find: () => unused,
      resultOf: () => unused,
      start: () => unused,
      save: () => unused,
      stop: () => unused,
      submit: () => unused,
    },
    submitReview: () => Effect.succeed(null),
    submitProof: () => Effect.succeed(null),
    submitFailure: () => Effect.succeed(null),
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
      cleanup: (repository, line, branch) =>
        Effect.sync(() => {
          previews.push(`remove ${repository} ${line} ${branch}`);

          return "scheduled";
        }),
      previewOf: (repository, line) =>
        Effect.sync(() => {
          previews.push(`${repository} ${line}`);

          return { state: "ready", sha: SHA, addresses: [PREVIEW_URL], left: [], note: null };
        }),
      place: Effect.succeed(place),
      deployed: unused,
      errors: () => Effect.succeed([]),
      usage: () => Effect.succeed([]),
    },
    deploy: {
      repositories: [],
      remotes: [],
      pipelines: () => unused,
      log: () => unused,
      live: () => unused,
      place: unused,
      said: () => unused,
      approve: () => unused,
      again: () => unused,
    },
    reviewTests: {
      now: () => 0,
      cases: Effect.succeed([]),
      tests: Effect.succeed([]),
      agents: Effect.succeed([]),
      saveCases: () => Effect.succeed(null),
      removeCases: () => Effect.void,
      plan: () => Effect.succeed("No test here."),
      start: () => Effect.succeed({ ok: false, reason: "No test here." }),
      stop: () => Effect.succeed(false),
      result: () => Effect.succeed(null),
      suggestion: () => Effect.succeed("No test here."),
      saveAgent: () => Effect.succeed(null),
      approve: () => Effect.succeed({ ok: false, message: "No." }),
      said: () => Effect.succeed(null),
    },
    owner: {
      feedbackAddress: Effect.succeed(null),
      extensions: Effect.succeed([]),
      lookAtExtension: (source, ref) =>
        Effect.succeed({
          extension: { source, commit: ref ?? "c1", files: [] },
          agents: [],
          actions: [{ name: "size", on: ["change.opened"], outside: false }],
          screens: [],
          before: null,
          screensBefore: [],
        }),
      installExtension: ({ commit, source }) =>
        Effect.sync(() => void acts.push(`install ${source} ${commit}`)),
      removeExtension: () => unused,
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
        model: SONNET,
        threadEffort: "low" as const,
      }),
      merges: Effect.succeed({ rules, grant: caller.grant ?? null }),
      saveRule: (next) => Effect.sync(() => void acts.push(`rule ${JSON.stringify(next)}`)),
      saveThreadLimit: () => Effect.void,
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
        Effect.succeed(name === "opus" ? OPUS : `Not saved: no model fits "${name}".`),
      setupNamed: ({ model, effort = null }) =>
        Effect.succeed({ model: model === undefined ? null : OPUS, effort }),
      saveDefaults: (next) => Effect.sync(() => void acts.push(`defaults ${JSON.stringify(next)}`)),
      runNotes: Effect.succeed([
        { repository: "acme/app", text: "bun dev", byOwner: false, updatedAt: 0 },
      ]),
      saveRunNotes: (repository, notes) =>
        Effect.sync(() => void acts.push(`notes ${repository} ${notes}`)),
      learning: Effect.succeed(true),
      setLearning: (on) => Effect.sync(() => void acts.push(`learn ${on}`)),
      newEnvironment: () => ENVIRONMENT,
      environment: Effect.succeed(ENVIRONMENT),
      editEnvironment: () => Effect.sync(() => (acts.push("environment"), null)),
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
    messageProject: () => Effect.succeed({ ok: true, message: "Sent." }),
    answerChat: (text) => Effect.sync(() => void acts.push(`answer ${text}`)).pipe(Effect.as(null)),
    issues: Effect.sync(() => issues),
    createIssue: (draft) =>
      Effect.sync(() => {
        const issue: Issue = {
          id: IssueId.make(`iss_${issues.length + 1}`),
          number: issues.length + 1,
          title: draft.title,
          body: draft.body,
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
    saveIssue: (number, draft) => patch(number, draft),
    setIssueState: (number, state) => patch(number, { state }),
    startIssue: () => Effect.succeed({ ok: true, id: "thr_new", title: "New" }),
  };

  const call = (name: string, args: Readonly<Record<string, Schema.Json>> = {}) =>
    Effect.runPromise(
      callTool(deps, caller, { name, arguments: args }).pipe(
        Effect.provideService(RuntimeContext, testContext),
      ),
    );

  return { acts, approvals, call, cards, histories, issues, landed, previews, requests, started };
};

it("takes a tool's old name from a session that began before the change", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });

  expect((await call("thread_start", { title: "Add dark mode", task: "Do it." })).text).toContain(
    "thr_new",
  );
});

it("lets only the project chat remember and search its history", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const worker = setup({ threadId: "thr_a", kind: "worker" });

  expect((await chat.call("remember", { text: "Use Neon." })).isError).toBe(false);
  expect(chat.acts).toEqual(["remember project Use Neon."]);
  expect((await chat.call("remember", { text: "full" })).isError).toBe(true);
  const log = memorySql();
  History.migrate(log);
  chat.histories.set("project", log);
  History.append(
    log,
    Entry.cases.User.make({ id: "1", at: 1, text: "The launch database is Neon." }),
  );

  for (let n = 2; n <= 201; n++)
    History.append(log, Entry.cases.User.make({ id: String(n), at: n, text: `Other task ${n}` }));
  expect((await chat.call("search_history", { query: "launch database" })).text).toContain("Neon");
  expect((await chat.call("search_history", { event: 1, page: 1 })).text).toContain("Neon");
  expect((await chat.call("search_history")).isError).toBe(true);
  expect((await worker.call("remember", { text: "x" })).isError).toBe(true);
  expect((await worker.call("search_history", { query: "x" })).isError).toBe(true);
});

it("finds the thread for a follow-up without disclosing tool output or starting new work", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const log = memorySql();
  History.migrate(log);
  chat.histories.set("thr_a", log);
  History.append(log, Entry.cases.User.make({ id: "1", at: 1, text: "Add monthly exports" }));
  History.append(
    log,
    Entry.cases.ToolResult.make({
      id: "2",
      at: 2,
      callId: "t",
      output: "private exports",
      isError: false,
    }),
  );
  const search = await chat.call("search_history", { threadId: "all", query: "exports" });
  expect(search.text).toContain("monthly exports");
  expect(search.text).not.toContain("private");
  const [to] = search.text.split(" ");
  expect(to).toBe("thr_a");
  expect((await chat.call("search_history", { threadId: "thr_a", event: 2 })).text).not.toContain(
    "private",
  );
  expect((await chat.call("search_history", { threadId: "thr_outside", event: 1 })).isError).toBe(
    true,
  );
  expect(
    (await chat.call("message_thread", { to: to ?? "", note: "Include December." })).isError,
  ).toBe(false);
  expect(chat.started).toEqual([]);
});

it("takes a report from a worker only, and refuses one with a wrong outcome", async () => {
  const worker = setup({ threadId: "thr_a", kind: "worker" });
  const report = { outcome: "done", summary: "Fixed." };

  expect((await worker.call("work_report", report)).isError).toBe(false);
  expect((await worker.call("work_report", { ...report, outcome: "ok" })).isError).toBe(true);

  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });

  expect((await chat.call("work_report", report)).isError).toBe(true);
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

it("gives the same merge card to project chat and worker without project instructions", async () => {
  for (const kind of ["orchestrator", "worker"] as const) {
    const { call, cards, landed } = setup({
      kind,
      threadId: kind === "worker" ? "thr_pr" : "thr_chat",
    });

    await call("change_merge", { change: "thr_pr" });
    expect(landed).toEqual([]);
    expect(cards).toMatchObject([
      {
        link: { url: PULL.html_url },
        once: { said: expect.stringContaining("Add search") },
        deny: { said: expect.stringContaining("Add search") },
      },
    ]);
  }
});

it("asks the owner about a merge only when nothing about it runs, but not for its own turn", async () => {
  const chat = setup({ threadId: "thr_chat", kind: "orchestrator" });

  // The change of a thread that works: the owner gets the card after it.
  expect((await chat.call("change_merge", { change: "thr_busy_pr" })).text).toContain(
    "no question yet",
  );
  expect(chat.approvals).toEqual([]);

  // Else it would wait for its own end.
  const own = setup({ threadId: "thr_busy_pr", kind: "worker" });

  await own.call("change_merge", { change: "thr_busy_pr" });
  expect([own.approvals.length, own.acts]).toEqual([1, []]);
});

it("asks once about several changes, and queues them in the order of the call", async () => {
  const { approvals, call, landed } = setup({ threadId: "thr_chat", kind: "orchestrator" });
  const changes = ["thr_pr", "thr_later"];

  await call("change_merge", { changes });
  expect(approvals).toHaveLength(1);
  expect(landed).toEqual([]);

  await call("change_merge", { changes });
  expect(landed).toEqual(["thr_pr then thr_later"]);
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
  const { acts, approvals, call, landed } = setup(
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

  // The queue takes nothing from a resolved thread, so that one opens again first.
  expect(acts).toEqual([]);
  await call("change_merge", { change: "thr_closed" });
  expect(acts).toEqual(["reopen thr_closed"]);
  expect(landed.at(-1)).toBe(`thr_closed acme/app ${SHA}`);
});

it("waits for the reviews when the owner's words say so, also when an agent calls again", async () => {
  const words = "merge it when the Verifier passes";
  const first = setup({ threadId: "thr_a", kind: "worker" }, false, words);

  await first.call("change_merge", { change: "acme/app#9" });
  expect(first.landed).toEqual([`thr_pr acme/app ${SHA} after reviews`]);

  const again = setup({ threadId: "thr_a", kind: "worker", afterReviews: 1 }, false, words);

  await again.call("change_merge", { change: "acme/app#9" });
  await again.call("change_merge", { change: "acme/app#9" });
  expect(again.landed).toEqual([`thr_pr acme/app ${SHA} after reviews`]);
});

it("uses the owner's words for a thread that is not done while merges are allowed", async () => {
  const caller: Caller = { threadId: "thr_a", kind: "worker" };
  const said = setup(caller, false, "merge it please", NOT_DONE);

  await said.call("change_merge", { change: "thr_pr" });
  expect(said.landed).toEqual([`thr_pr acme/app ${SHA} after reviews`]);

  const silent = setup(caller, false, null, NOT_DONE);

  await silent.call("change_merge", { change: "thr_pr" });
  expect([silent.approvals.length, silent.landed.length]).toEqual([1, 0]);
});

it("asks which change is meant when a thread has several", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const vague = await call("change_read", { change: "thr_two" });

  expect(vague.isError).toBe(true);
  expect(vague.text).toContain("thr_two:notes, acme/app#10");
  expect((await call("change_list", {})).text).toContain("thr_two:notes #12");
});

it("shows names of variables and secrets, never a value", async () => {
  const { call } = setup({ threadId: "thr_a", kind: "worker" });
  const { text } = await call("settings_read");

  expect(text).toContain("MODE");
  expect(text).toContain("STRIPE_KEY for api.stripe.com");
  expect(text).not.toContain("quiet-value");
});

it("says that finished changes merge while the owner allows it for a time", async () => {
  const until = Date.now() + 3_600_000;
  const grant = { until, allPaths: false, by: null, at: 0 };
  const on = setup({ threadId: "thr_chat", kind: "orchestrator", grant });

  expect((await on.call("settings_read")).text).toContain(
    `Until ${new Date(until).toISOString()} finished changes still merge`,
  );

  const over = setup({
    threadId: "thr_chat",
    kind: "orchestrator",
    grant: { ...grant, until: 1 },
  });

  expect((await over.call("settings_read")).text).not.toContain("still merge");
});

it("tells an agent whether a change needs the owner's yes, before it asks for one", async () => {
  const { project } = DEFAULT_MERGE_RULES;
  const grant = { until: 3_600_000, allPaths: false, by: null, at: 0 };
  const given = mergesPrompt(DEFAULT_MERGE_RULES, grant);

  const defaults = mergesPrompt(DEFAULT_MERGE_RULES, null);
  expect(defaults.split("\n").slice(0, 2)).toEqual([
    "# Merges",
    "The owner says yes to each merge.",
  ]);
  expect(defaults).toContain("`change_merge`");
  expect(given).toContain("Until 1970-01-01T01:00:00.000Z");
  expect(given).toContain(`still needs their yes: ${project.askPaths.join(", ")}`);
  expect(given).toContain("Do not ask the owner for a yes");
  expect(mergesPrompt(DEFAULT_MERGE_RULES, { ...grant, allPaths: true })).not.toContain(
    "still needs their yes",
  );

  const caller: Caller = { threadId: "thr_a", kind: "worker" };

  const read = (problem?: string) =>
    setup(caller, false, null, problem).call("change_read", { change: "thr_two:notes" });

  // A thread that answers a question works, so its report does not count at that time.
  expect((await read(NOT_DONE)).text).toContain("needs no yes from the owner");
  expect((await read()).text).toContain("Merge: not by itself now.");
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

it("installs an extension only after a yes to its commit", async () => {
  const { acts, call } = setup({ threadId: "thr_a", kind: "orchestrator" });
  const source = "https://github.com/acme/limits.git";
  const input = '{"source":"acme/limits","commit":"c1"}';

  await call("extension_install", { source, reason: "It holds large changes." });
  await call("extension_install", { source: "https://acme.dev/limits", reason: "yes" });
  expect(acts).toEqual([`ask ${input}`]);

  await call("extension_install", { source, reason: "Now with a yes." });
  await call("extension_install", { source, ref: "c2", reason: "A newer one." });

  expect(acts.slice(1)).toEqual([
    `ask ${input}`,
    "install acme/limits c1",
    'ask {"source":"acme/limits","commit":"c2"}',
  ]);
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

  // The same for all else that needs a yes.
  await clear.call("settings_update", { setupScript: "ls", reason: "You asked." });
  await clear.call("network_request", { hosts: ["api.example.org"], reason: "You asked." });
  await clear.call("extension_install", { source: "acme/limits", reason: "You asked." });

  expect(clear.acts.filter((act) => act.startsWith("ask "))).toEqual([]);
  expect(clear.acts).toContain("allow api.example.org");
  expect(clear.acts).toContain("install acme/limits c1");

  const unclear = setup(caller);

  expect(await unclear.call("merge_grant", { until })).toMatchObject({ isError: true });
  expect(unclear.acts).toEqual([`ask ${JSON.stringify({ until, allPaths: false })}`]);
});

it("changes the default model and effort in words, and leaves the chat on its own model", async () => {
  const caller = { threadId: "thr_a", kind: "orchestrator" } as const;
  const { acts, call } = setup(caller, false, "set the default reasoning level to high");

  const change = (defaults: Record<string, string>) =>
    call("settings_update", { defaults, reason: "You asked." });

  await change({ threadEffort: "high" });
  await change({ threadModel: "opus" });

  expect(acts).toEqual([
    `defaults ${JSON.stringify({ model: SONNET, orchestratorModel: SONNET, threadEffort: "high" })}`,
    `defaults ${JSON.stringify({ model: OPUS, orchestratorModel: SONNET, threadEffort: "low" })}`,
  ]);
  expect(await change({ chatModel: "none" })).toMatchObject({ isError: true });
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

it("a reviewer can only read checks and give its result", () => {
  const names = toolsFor({ threadId: "thr_r", kind: "reviewer" }).map((tool) => tool.name);

  expect(names).toEqual(["review_submit", "ci_status", "ci_log"]);
});

const verifierAt = (head: string) =>
  setup({ threadId: "thr_v", kind: "reviewer", runs: { change: "thr_two:notes", head } });

it("only workers can schedule cleanup, only for their own change, with no resource arguments", async () => {
  const worker = setup({ threadId: "thr_two", kind: "worker" });
  await worker.call("preview_cleanup", { change: "#12" });
  await worker.call("preview_cleanup", { change: "thr_pr" });
  await worker.call("preview_cleanup", { change: "#12", path: "production" });
  expect(worker.previews).toEqual(["remove notes thr_two b"]);
  expect(worker.approvals).toEqual([]);
  const git = setup({ threadId: "thr_pr", kind: "worker" });
  await git.call("preview_cleanup");
  expect(git.previews).toEqual(["remove acme/app search search"]);
  const reviewer = setup({ threadId: "thr_pr", kind: "reviewer" });
  await reviewer.call("preview_cleanup");
  expect(reviewer.previews).toEqual([]);
});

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
