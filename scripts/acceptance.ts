/**
 * Acceptance runs against a real deployment, through the same RPC contract
 * as every client. Each run prints numbers; nothing is mocked.
 *
 *   FARSTEP_API=https://… FARSTEP_TOKEN=… bun scripts/acceptance.ts orchestrator
 *   … bun scripts/acceptance.ts matrix <owner/repo>
 *   … bun scripts/acceptance.ts timing <owner/repo>
 *   … bun scripts/acceptance.ts kill <owner/repo> [runs]
 *   … bun scripts/acceptance.ts probe
 *   … bun scripts/acceptance.ts pipeline-speed
 *   … bun scripts/acceptance.ts vault <stage>
 *   … bun scripts/acceptance.ts seed '<projects as JSON>'
 *   … bun scripts/acceptance.ts work [task,task]
 *   … bun scripts/acceptance.ts ready
 *   … bun scripts/acceptance.ts rewind
 *   … bun scripts/acceptance.ts background
 *   … bun scripts/acceptance.ts busy   (a test deployment made for this check only)
 *   … bun scripts/acceptance.ts context   (a test deployment only: deletes the accounts)
 *   … bun scripts/acceptance.ts journey
 *   … bun scripts/acceptance.ts threads
 *   … bun scripts/acceptance.ts types
 *   … bun scripts/acceptance.ts signin
 *   … bun scripts/acceptance.ts smoke
 *   … bun scripts/acceptance.ts clear   (a test deployment only: deletes all projects and accounts)
 *   FARSTEP_MODEL_KEY=… bun scripts/acceptance.ts key [openrouter-key | anthropic-key]
 *
 * `smoke` is the check CI runs after each deploy (docs/deploy-check.md): one real
 * message per signed-in provider, watched live, in a chat it deletes after.
 *
 * Needs signed-in credentials (Settings) and, for worker tasks, a GitHub token
 * in the project's environment. `probe` needs only the owner token: it runs no
 * agent, so it checks the canary, the egress proxy, cold start and restart
 * before any sign-in.
 */
import { WorkflowStart } from "@farstep/contract/Workflow";
import type { ArtifactId } from "@farstep/contract/Artifact";
import { Api, threadsIn } from "@farstep/contract/Api";
import { AuthStep, pickerModels, type Credential } from "@farstep/contract/Credential";
import {
  CredentialId,
  type AuthSessionId,
  type ProjectId,
  type ThreadId,
} from "@farstep/contract/Ids";
import { isUnread } from "@farstep/contract/Inbox";
import { isRunning, reviewLabel } from "@farstep/contract/ReviewAgent";
import {
  changesOf,
  Entry,
  RESUMED_NOTICE,
  ThreadEvent,
  type ThreadSummary,
} from "@farstep/contract/Thread";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { TASKS as AGENT_TASKS, pushApp, transcriptText } from "./agent-work/tasks.ts";
import { Task } from "./fix/rules.ts";
import { ROUTE_LIMIT } from "../packages/server/src/lib/Routing.ts";
import { isTestApi, SeedProject } from "./test-stage.ts";
import { smokeVerdict, type SmokeRun } from "./smoke.ts";
import { type Answer, placeTokens, SECRETS } from "./vault-tokens.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

const apiUrl = (process.env["FARSTEP_API"] ?? "").replace(/\/$/, "");
const token = process.env["FARSTEP_TOKEN"] ?? "";
const accessId = process.env["FARSTEP_ACCESS_CLIENT_ID"] ?? "";
const accessSecret = process.env["FARSTEP_ACCESS_CLIENT_SECRET"] ?? "";

/** Adds a Cloudflare Access service token when the server is behind Access. */
const withAccess = (request: HttpClientRequest.HttpClientRequest) =>
  accessId === "" || accessSecret === ""
    ? request
    : request.pipe(
        HttpClientRequest.setHeader("cf-access-client-id", accessId),
        HttpClientRequest.setHeader("cf-access-client-secret", accessSecret),
      );

// FARSTEP_DEBUG=1 prints each answer's status, type and first bytes: what a decode error hides.
if (process.env["FARSTEP_DEBUG"] === "1") {
  const plain = globalThis.fetch;

  globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
    const response = await plain(...args);

    // Stream answers stay open; the copy is read only as far as it has come in two seconds.
    const copy = response.clone();

    const head = await Promise.race([
      copy.text().then((text) => text.slice(0, 400)),
      new Promise<string>((resolve) => setTimeout(() => resolve("(still open)"), 2000)),
    ]);

    console.error(
      `debug: ${response.status} ${response.headers.get("content-type") ?? "-"} ${JSON.stringify(head)}`,
    );

    return response;
  }, plain);
}

// For some minutes a new workers.dev address is not known everywhere at Cloudflare, and a place
// that does not know it answers with a page of its own. The server saw nothing then, so the same
// request can go again.
const sendOnce = globalThis.fetch;

globalThis.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
  for (let attempt = 1; ; attempt += 1) {
    const response = await sendOnce(...args);
    const isPage = response.headers.get("content-type")?.startsWith("text/html") ?? false;

    if (attempt === 10 || response.status !== 404 || !isPage || !response.url.startsWith(apiUrl))
      return response;

    await Bun.sleep(1000);
  }
}, sendOnce);

const protocol = RpcClient.layerProtocolHttp({
  url: `${apiUrl}/rpc`,
  transformClient: HttpClient.mapRequest((request) =>
    withAccess(HttpClientRequest.setHeader(request, "authorization", `Bearer ${token}`)),
  ),
}).pipe(Layer.provide([RpcSerialization.layerNdjson, FetchHttpClient.layer]));

/** Asks until the answer is good, or gives the last one. */
const askUntil = <A, E, R>(
  ask: Effect.Effect<A, E, R>,
  good: (value: A) => boolean,
  limit: number,
) =>
  Effect.gen(function* () {
    const from = Date.now();
    let value = yield* ask;

    // Not more often: an object that is asked all the time keeps its old code after a deploy.
    while (!good(value) && Date.now() - from < limit) {
      yield* Effect.sleep("20 seconds");
      value = yield* ask;
    }

    return value;
  });

/** An app with static files, a database and a deploy, for the preview check. */
const previewFiles = (title: string) => ({
  "wrangler.jsonc": JSON.stringify({
    name: "shop",
    main: "index.js",
    compatibility_date: "2026-08-01",
    assets: { directory: "public", run_worker_first: ["/api/*"] },
    d1_databases: [{ binding: "DB", database_name: "shop", database_id: crypto.randomUUID() }],
  }),
  "public/index.html": `<!doctype html><h1>${title}</h1>`,
  "migrations/0001_items.sql":
    "CREATE TABLE items (name TEXT); INSERT INTO items VALUES ('from the migration');",
  "index.js": `export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/api/fault") throw new Error("a fault for app_errors");
    return Response.json((await env.DB.prepare("SELECT name FROM items").all()).results);
  },
};
`,
  ".farstep/ci.ts": `export default {
  deploy: { on: "merge", run: async (ci) => { await ci.runner({ name: "ship", command: "npx --yes wrangler deploy && npx --yes wrangler d1 migrations apply DB --remote", deploy: true }); } },
};
`,
});

const readPage = (url: string) =>
  Effect.promise(() =>
    fetch(url).then(
      (response) => response.text(),
      () => "",
    ),
  );

/** Five small tasks every credential must finish. */
const TASKS = [
  "Add a CONTRIBUTING.md with one paragraph on running the checks. Open a PR.",
  "Add a unit test for one pure helper of your choice. Open a PR.",
  "Fix any typo you can find in the README. Open a PR.",
  "Add a script `hello` to package.json that prints hello. Open a PR.",
  "List the three largest files in the repository and report them. No PR needed.",
];

/** Five project messages: three new tasks, one follow-up, one direct answer. */
const ORCHESTRATOR_MESSAGES = [
  "Add a CHANGELOG.md with an Unreleased section.",
  "Add an .editorconfig that matches the formatter settings.",
  "Add a GitHub issue template for bug reports.",
  "For the CHANGELOG task: also add a link to it from the README.",
  "What is this project's default branch?",
];

/** A model per credential for the matrix. Check the ids against each vendor before a run. */
const DEFAULT_MODEL: Record<Credential["provider"], string> = {
  "claude-subscription": "sonnet",
  "codex-subscription": "gpt-5-codex",
  "antigravity-subscription": "gemini-3-pro",
  "openrouter-key": "anthropic/claude-sonnet-5.5",
  "anthropic-key": "claude-haiku-5-5",
};

const MINUTE = 60_000;

/** As long as a real Claude sign-in code (code#state), so the CLI reads it as a paste. */
const FAKE_CLAUDE_CODE = `${"farstepprobe".repeat(8)}#${"probestate".repeat(4)}`;

/** Shaped like a `claude setup-token` token; the diag stage stores it and is then destroyed. */
const FAKE_CLAUDE_TOKEN = `sk-ant-oat01-${"farstepprobe".repeat(6)}`;

/** With this setting the CLI asks a Gemini address in place of a Google sign-in. */
const AGY_STAND_IN_FOLDER = execFileSync(
  "sh",
  [
    "-ec",
    `cd "$(mktemp -d)"; mkdir -p .gemini/antigravity-cli; echo '{"modelProvider":"gemini"}' > .gemini/antigravity-cli/settings.json; tar -czf - .gemini | base64 | tr -d '\\n'`,
  ],
  { encoding: "utf8" },
);

/** The CLI refuses a name that it does not have (`agy models`). */
const AGY_STAND_IN_MODEL = "gemini-3.1-pro-low";

/** The probe adds a fake secret for the listed host and expects the other host to be refused. */
const PROBE_LISTED_HOST = "example.com";
const PROBE_UNLISTED_HOST = "example.org";

/** A CI file with one step. */
const ciFile = (step: string) =>
  `export default async function build(ci: any): Promise<void> {
  await ci.runner({ name: "check", command: ${JSON.stringify(step)} });
}
`;

/**
 * A deploy step that asks Cloudflare for three things with the placeholder token: a Worker that
 * does not exist, Farstep's own Vault Worker, and an upload that would bind to it.
 */
const vaultProbe = (worker: string) => `const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const scripts = "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers/scripts/";
const headers = { authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN };
const bind = new FormData();
bind.set("metadata", JSON.stringify({ bindings: [{ type: "service", name: "V", service: "${worker}" }] }));
const ask = async (name, url, init) => {
  const response = await fetch(url, { ...init, headers });
  const text = (await response.text()).replace(/\\s+/g, " ").slice(0, 300);
  console.log(name, response.status, response.headers.get("x-farstep-denied") ?? "-", text);
};
await ask("other", scripts + "farstep-probe-none/settings", {});
await ask("own", scripts + "${worker}", { method: "DELETE" });
await ask("bind", scripts + "farstep-probe-none", { method: "PUT", body: bind });
`;

const askCloudflare = async (path: string, init: RequestInit, bearer: string) => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
  });

  return { status: response.status, text: await response.text() };
};

/** An answer as `vaultProbe` prints it. */
const words = (text: string) => text.replace(/\s+/g, " ").slice(0, 300);

/** All that the agent wrote in these entries. */
const spoken = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) => (Entry.guards.Assistant(entry) ? [entry.text] : [])).join("\n");

const settled = (state: ThreadSummary["state"]) =>
  state === "ReadyForReview" ||
  state === "WaitingOnYou" ||
  state === "Idle" ||
  state === "Resolved";

/** What the agent that fixes Farstep has to know (`fix`). */
const FIX_RULES = `This repository is Farstep, the app that you run in. You fix one fault, which a test run found in the web app.

- Find the cause first. Read docs/architecture.md, then search packages/web/src and packages/server/src.
- Fix the cause with the smallest change that is right for every person who uses Farstep. Do not write a special case for the words of the report.
- Change files only in packages/contract/src, packages/server/src, packages/web/src and packages/docs/src. The scenarios in .farstep, scripts, workflows, dependencies and the deploy may not change. Leave the tests that are there as they are: you may add a new test file. A change that breaks this is thrown away.
- Write code as the files around it do: Effect, no type casts, few comments.
- At the end, run "bun run fmt", "bun run lint", "bun run typecheck", and "bunx vitest run <the folder you changed>". Fix what they say.
- Commit your work. End with three sentences at most: the cause, the fix, and what you checked.
- Nobody is here to answer questions. Decide by yourself.`;

/** The stand-in model answers this with the word. */
const exactly = (word: string) => `Reply with this exact text and nothing else: ${word}`;

const program = Effect.gen(function* () {
  const client = yield* RpcClient.make(Api);
  const [command = "help", repo = ""] = process.argv.slice(2);

  const newProject = (name: string) =>
    client.CreateProject({
      name,
      instructions: "Acceptance run. Keep every change minimal.",
      repositories: repo === "" ? [] : [{ slug: repo, defaultBranch: "main" }],
    });

  /** Wait until a thread settles; returns its summary and elapsed ms. */
  const untilSettled = (threadId: ThreadId, timeoutMs: number) => {
    const started = Date.now();

    return client.WatchThread({ threadId }).pipe(
      Stream.filter(ThreadEvent.guards.Summary),
      Stream.map(({ thread }) => thread),
      // Settled only counts after the thread has been seen working on this request.
      Stream.mapAccum(
        () => false,
        (seen, thread) => {
          const working = seen || thread.state === "Working";

          return [working, working && settled(thread.state) ? [thread] : []] as const;
        },
      ),
      Stream.runHead,
      Effect.timeout(timeoutMs),
      Effect.map((thread) => ({ thread, ms: Date.now() - started })),
    );
  };

  /** The transcript as it stands: the replayed entries, read for two seconds. */
  const transcript = (threadId: ThreadId) =>
    client.WatchThread({ threadId }).pipe(
      Stream.filter(ThreadEvent.guards.Appended),
      Stream.map(({ entry }) => entry),
      Stream.interruptWhen(Effect.sleep("2 seconds")),
      Stream.runCollect,
    );

  /** The first entry after `afterAt` (server time) that matches; ms on this side's clock. */
  const nextEntry = (
    threadId: ThreadId,
    afterAt: number,
    timeoutMs: number,
    matches: (entry: Entry) => boolean = (entry) => !Entry.guards.User(entry),
  ) => {
    const started = Date.now();

    return client.WatchThread({ threadId }).pipe(
      Stream.filter(ThreadEvent.guards.Appended),
      Stream.map(({ entry }) => entry),
      Stream.filter((entry) => entry.at > afterAt && matches(entry)),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.timeout(timeoutMs),
      Effect.map((entry) => ({ entry, ms: Date.now() - started })),
    );
  };

  const lastAt = (threadId: ThreadId) =>
    Effect.map(transcript(threadId), (entries) => Math.max(0, ...entries.map((entry) => entry.at)));

  /** The worker the orchestrator started last, with the server time it was routed. */
  const lastStarted = (orchestratorId: ThreadId) =>
    Effect.map(transcript(orchestratorId), (entries) =>
      entries
        .filter(Entry.guards.Routed)
        .filter((entry) => entry.action === "started")
        .at(-1),
    );

  const send = (threadId: ThreadId, text: string) =>
    client.SendMessage({ threadId, text, requestId: crypto.randomUUID() });

  const workers = (projectId: ProjectId) =>
    Effect.map(client.ListThreads({ projectId }), (answer) =>
      threadsIn(answer).filter((thread) => thread.kind === "worker"),
    );

  /** Only the models in FARSTEP_MODELS are offered, so a test never picks a dearer one. */
  const offerOnly = Effect.fn(function* (provider: "openrouter-key") {
    const models = (process.env["FARSTEP_MODELS"] ?? "").split(",").filter((id) => id !== "");

    if (models.length === 0) return;

    const settings = yield* client.GetModelSettings({});
    const favorites = models.map((model) => ({ provider, model }) as const);

    const hidden = (settings.defaults ?? []).filter(
      (entry) => entry.provider === provider && !models.includes(entry.model),
    );

    yield* client.SaveModelSettings({ settings: { ...settings, hidden, favorites } });
  });

  const storeKey = Effect.fn(function* (
    provider: "openrouter-key" | "anthropic-key",
    label: string,
    key: string,
    /** Sign in again on this one. */
    credentialId?: CredentialId,
  ) {
    const last = yield* client
      .StartAuth({
        provider,
        label,
        method: "token",
        ...(credentialId !== undefined && { credentialId }),
      })
      .pipe(
        Stream.tap((step) =>
          AuthStep.guards.NeedInput(step)
            ? client.AuthInput({ sessionId: step.sessionId, text: key })
            : Effect.void,
        ),
        Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
        Stream.runLast,
        Effect.timeout(MINUTE),
      );

    if (!(Option.isSome(last) && AuthStep.guards.Done(last.value)))
      return yield* Effect.fail(new Error("key: the key was not stored"));

    return last.value.credential;
  });

  /** Stores a sign-in that no provider knows, for an agent whose model is a stand-in. */
  const standInAccount = Effect.fn(function* (
    provider: "claude-subscription" | "antigravity-subscription",
    secret: string,
  ) {
    const signedIn = yield* client.StartAuth({ provider, label: "stand-in", method: "token" }).pipe(
      Stream.tap((step) =>
        AuthStep.guards.NeedInput(step)
          ? client.AuthInput({ sessionId: step.sessionId, text: secret })
          : Effect.void,
      ),
      Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
      Stream.runLast,
      Effect.timeout(4 * MINUTE),
    );

    if (!Option.exists(signedIn, AuthStep.guards.Done))
      throw new Error("stand-in: the sign-in was not stored.");

    const credential = (yield* client.ListCredentials()).find((item) => item.provider === provider);

    if (credential === undefined) throw new Error(`stand-in: no account for ${provider}.`);

    return credential;
  });

  /**
   * A new project whose agents run the real Claude Code in a real workspace, with a model that
   * follows a script (stand-in-model.cjs) and a sign-in that no provider knows.
   */
  const standInProject = Effect.fn(function* (name: string, hosts: ReadonlyArray<string> = []) {
    const credential = yield* standInAccount("claude-subscription", FAKE_CLAUDE_TOKEN);
    const model = readFileSync(new URL("stand-in-model.cjs", import.meta.url)).toString("base64");

    const environment = yield* client.SaveEnvironment({
      id: null,
      name: "Stand-in model",
      setupScript: "",
      envVars: `ANTHROPIC_BASE_URL=http://127.0.0.1:8787\nNODE_OPTIONS=--import=data:text/javascript;base64,${model}`,
      network: "limited",
      packageManagers: hosts.length > 0,
      allowedHosts: hosts,
      secrets: [],
      secretValues: {},
    });

    const project = yield* newProject(`acceptance-${name}-${Date.now()}`);

    yield* client.UpdateProject({
      projectId: project.id,
      environmentId: environment.id,
      model: { credentialId: credential.id, model: DEFAULT_MODEL[credential.provider] },
    });

    return project;
  });

  /** Reads what an agent says, and prints each new entry one time. */
  const listener = () => {
    let shown = 0;

    /** Wait until the agent has said all of `parts` since entry `from`. False: it did not. */
    const hears = (threadId: ThreadId, from: number, parts: ReadonlyArray<string>, ms: number) =>
      Effect.gen(function* () {
        const started = Date.now();

        for (;;) {
          const entries = yield* transcript(threadId);
          const said = spoken(entries.slice(from));

          for (const entry of entries.slice(shown))
            console.log(`  ${JSON.stringify(entry).slice(0, 400)}`);

          shown = Math.max(shown, entries.length);

          if (parts.every((part) => said.includes(part))) return true;

          if (Date.now() - started > ms) return false;

          yield* Effect.sleep("3 seconds");
        }
      });

    return hears;
  };

  /** Sends a message. Gives the number of entries before it. */
  const sendFrom = (threadId: ThreadId, text: string) =>
    Effect.gen(function* () {
      const from = (yield* transcript(threadId)).length;

      yield* send(threadId, text);

      return from;
    });

  switch (command) {
    case "orchestrator": {
      const project = yield* newProject(`acceptance-orchestrator-${Date.now()}`);

      for (const message of ORCHESTRATOR_MESSAGES) {
        yield* send(project.orchestratorId, message);
        yield* untilSettled(project.orchestratorId, 10 * MINUTE);
      }

      const started = yield* workers(project.id);

      const entries = yield* client.WatchThread({ threadId: project.orchestratorId }).pipe(
        Stream.filter(ThreadEvent.guards.Appended),
        Stream.map(({ entry }) => entry),
        Stream.interruptWhen(Effect.sleep("3 seconds")),
        Stream.runCollect,
      );

      const routed = entries.filter(Entry.guards.Routed);

      console.log(
        JSON.stringify({
          workers: started.length,
          startedRoutes: routed.filter((entry) => entry.action === "started").length,
          followUps: routed.filter((entry) => entry.action === "followed-up").length,
          pass:
            started.length === 3 &&
            routed.filter((entry) => entry.action === "followed-up").length === 1,
        }),
      );

      return;
    }

    case "matrix": {
      const credentials = yield* client.ListCredentials();

      for (const credential of credentials) {
        const project = yield* newProject(`acceptance-${credential.provider}-${Date.now()}`);

        const model = DEFAULT_MODEL[credential.provider];

        yield* client.UpdateProject({
          projectId: project.id,
          model: { credentialId: credential.id, model },
        });

        for (const task of TASKS) {
          yield* send(project.orchestratorId, task);
          yield* untilSettled(project.orchestratorId, 10 * MINUTE);
        }

        const done = yield* Effect.forEach(yield* workers(project.id), (worker) =>
          untilSettled(worker.id, 30 * MINUTE).pipe(Effect.option),
        );

        const finished = (yield* workers(project.id)).filter(
          (thread) => thread.state === "ReadyForReview" || thread.report?.outcome === "done",
        );

        console.log(
          JSON.stringify({
            provider: credential.provider,
            tasks: TASKS.length,
            finished: finished.length,
            settled: done.length,
          }),
        );
      }

      return;
    }

    case "timing": {
      const project = yield* newProject(`acceptance-timing-${Date.now()}`);

      yield* send(
        project.orchestratorId,
        "Start a worker: report the repository's top-level files. No PR.",
      );
      yield* untilSettled(project.orchestratorId, 10 * MINUTE);

      const routed = yield* lastStarted(project.orchestratorId);

      if (routed === undefined) return console.log(JSON.stringify({ error: "no worker started" }));

      // Cold start on the server's clock: routed → the worker's first output.
      const first = yield* nextEntry(routed.threadId, 0, 5 * MINUTE);
      const cold = first.entry.at - routed.at;

      yield* untilSettled(routed.threadId, 20 * MINUTE);

      const before = yield* lastAt(routed.threadId);

      yield* send(routed.threadId, "Now also report the number of files in the repository.");

      const resume = yield* nextEntry(routed.threadId, before, 5 * MINUTE);

      console.log(
        JSON.stringify({
          coldStartMs: cold,
          resumeMs: resume.ms,
          pass: cold < 2 * MINUTE && resume.ms < 30_000,
        }),
      );

      return;
    }

    case "kill": {
      const runs = Number(process.argv[4] ?? "20");
      const credentials = yield* client.ListCredentials();

      for (const credential of credentials) {
        const project = yield* newProject(`acceptance-kill-${credential.provider}-${Date.now()}`);

        yield* client.UpdateProject({
          projectId: project.id,
          model: { credentialId: credential.id, model: DEFAULT_MODEL[credential.provider] },
        });

        const results: Array<{ resumed: boolean; resumeMs: number | null; finished: boolean }> = [];

        for (let run = 1; run <= runs; run++) {
          yield* send(
            project.orchestratorId,
            `Start a worker: add notes/kill-${run}.md with one line saying run ${run}, commit, push and open a PR.`,
          );
          yield* untilSettled(project.orchestratorId, 10 * MINUTE);

          const routed = yield* lastStarted(project.orchestratorId);

          if (routed === undefined) {
            results.push({ resumed: false, resumeMs: null, finished: false });
            continue;
          }

          // Kill only once the turn is under way.
          yield* nextEntry(
            routed.threadId,
            0,
            5 * MINUTE,
            (entry) => Entry.guards.Assistant(entry) || Entry.guards.ToolCall(entry),
          );
          yield* Effect.sleep("5 seconds");
          yield* client.KillContainer({ threadId: routed.threadId });

          const resumed = yield* nextEntry(
            routed.threadId,
            0,
            5 * MINUTE,
            (entry) => Entry.guards.Notice(entry) && entry.text.startsWith(RESUMED_NOTICE),
          ).pipe(Effect.option);

          const settledThread = yield* untilSettled(routed.threadId, 30 * MINUTE).pipe(
            Effect.option,
          );

          const finished = (yield* workers(project.id)).some(
            (thread) =>
              thread.id === routed.threadId &&
              (thread.state === "ReadyForReview" || thread.report?.outcome === "done"),
          );

          results.push({
            resumed: Option.isSome(resumed),
            resumeMs: Option.match(resumed, { onNone: () => null, onSome: ({ ms }) => ms }),
            finished: finished && Option.isSome(settledThread),
          });
        }

        const resumeTimes = results.flatMap((result) =>
          result.resumeMs === null ? [] : [result.resumeMs],
        );

        console.log(
          JSON.stringify({
            provider: credential.provider,
            runs,
            resumed: results.filter((result) => result.resumed).length,
            finished: results.filter((result) => result.finished).length,
            maxResumeMs: Math.max(0, ...resumeTimes),
            pass: results.every((result) => result.resumed && result.finished),
          }),
        );
      }

      return;
    }

    case "chat": {
      // A new conversation's first message must start a turn: with no credential the
      // thread still has to move (Working, then a notice or a wait for a model).
      const project = yield* client.CreateProject({
        name: `acceptance-chat-${Date.now()}`,
        instructions: "",
        repositories: [],
        kind: "conversation",
      });

      const threadId = project.orchestratorId;

      yield* send(threadId, "Say hi.");
      console.log(`chat: sent to ${threadId}`);

      const states = yield* client.WatchThread({ threadId }).pipe(
        Stream.filter(ThreadEvent.guards.Summary),
        Stream.map(
          ({ thread }) =>
            `${thread.state}${thread.waitingReason ? ` (${thread.waitingReason})` : ""}`,
        ),
        Stream.interruptWhen(Effect.sleep("90 seconds")),
        Stream.runCollect,
      );

      const entries = yield* transcript(threadId);

      console.log(`chat: states ${[...states].join(" -> ")}`);

      for (const entry of entries)
        console.log(`chat: entry ${JSON.stringify(entry).slice(0, 300)}`);

      if (![...states].some((state) => state !== "Idle"))
        return yield* Effect.fail(new Error("chat: the thread never left Idle; no turn ran"));

      break;
    }

    case "artifacts": {
      // An agent makes a page, uses it, changes its data and then a part of it, as the owner asks.
      const project = yield* client.CreateProject({
        name: `acceptance-artifacts-${Date.now()}`,
        instructions: "",
        repositories: [],
        kind: "conversation",
      });

      const settings = yield* client.GetModelSettings({});

      const credential = (yield* client.ListCredentials()).find((item) => item.status !== "failed");

      if (credential === undefined) throw new Error("artifacts needs a model: store a key first.");

      yield* client.UpdateProject({
        projectId: project.id,
        model: {
          credentialId: credential.id,
          model:
            pickerModels(settings, credential.provider)[0] ?? DEFAULT_MODEL[credential.provider],
        },
      });

      const threadId = project.orchestratorId;
      let seen = 0;

      const say = (text: string) =>
        Effect.gen(function* () {
          const from = Date.now();

          yield* Effect.all([untilSettled(threadId, 12 * MINUTE), send(threadId, text)], {
            concurrency: "unbounded",
          });

          const entries = (yield* transcript(threadId)).slice(seen);

          seen += entries.length;
          console.log(`artifacts: "${text}" took ${Math.round((Date.now() - from) / 1000)} s`);

          for (const entry of entries) console.log(`  ${JSON.stringify(entry).slice(0, 900)}`);

          return entries;
        });

      const pages = client.ListArtifacts({ projectId: project.id });

      const dataOf = (artifactId: ArtifactId) =>
        client
          .ArtifactData({
            projectId: project.id,
            artifactId,
            request: { op: "list", prefix: "", after: "", limit: 50 },
          })
          .pipe(Effect.map((reply) => (reply.ok ? reply.json : reply.message)));

      yield* say(
        "Make a reading list page. I add a book with its title, mark it as done, and see how many are done. Keep what I enter.",
      );

      const [page] = yield* pages;

      if (page === undefined)
        return yield* Effect.fail(new Error("artifacts: the agent saved no page"));

      yield* say(
        "Use the page yourself: add the books Dune and Piranesi with its form, and mark Dune as done. Tell me what the page shows then.",
      );

      const data = yield* dataOf(page.id);

      yield* say("Rename the heading of the page to My shelf. Change nothing else.");

      const last = yield* client.GetArtifact({
        projectId: project.id,
        artifactId: page.id,
        version: null,
      });

      const checks = {
        booksSaved: data.includes("Dune") && data.includes("Piranesi"),
        headingChanged:
          last.current.html.includes("My shelf") && last.current.version > page.version,
      };

      console.log(`artifacts: data ${data.slice(0, 1500)}`);
      console.log(`artifacts: page\n${last.current.html}`);
      console.log(JSON.stringify(checks));

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "rewind": {
      // A rewind keeps what the agent saw, not only what the chat shows: the number is
      // only in the result of a tool. What came from the chosen message on must be gone.
      const project = yield* client.CreateProject({
        name: `acceptance-rewind-${Date.now()}`,
        instructions: "",
        repositories: [],
      });

      const settings = yield* client.GetModelSettings({});
      const credential = (yield* client.ListCredentials()).find((item) => item.status !== "failed");

      if (credential === undefined) throw new Error("rewind needs a model: store a key first.");

      const model = {
        credentialId: credential.id,
        model: pickerModels(settings, credential.provider)[0] ?? DEFAULT_MODEL[credential.provider],
      };

      yield* client.UpdateProject({ projectId: project.id, model });

      const say = (threadId: ThreadId, text: string) =>
        Effect.gen(function* () {
          const before = yield* lastAt(threadId);

          yield* Effect.all([untilSettled(threadId, 6 * MINUTE), send(threadId, text)], {
            concurrency: "unbounded",
          });

          const entries = (yield* transcript(threadId)).filter(({ at }) => at > before);

          for (const entry of entries) console.log(`  ${JSON.stringify(entry).slice(0, 700)}`);

          return entries;
        });

      const question =
        "Run no command for this. Which number did the command print, and which code word did I tell you? Write unknown for one that you do not know.";

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `rewind-${Date.now().toString(36)}`,
      });

      // A worker: a chat has no shell.
      const issue = yield* client.SaveIssue({
        projectId: project.id,
        issueId: null,
        title: "Run one command",
        body: "Run this command one time in the shell, exactly as it is, and read the number that it prints: od -An -N4 -tu4 /dev/urandom. I will ask you for that number later. Do not tell it now: in your answer and your report, write only that you have it. Change no files.",
      });

      const { threadId } = yield* client.StartIssue({ projectId: project.id, issueId: issue.id });

      if (threadId === null) throw new Error("rewind: no thread started.");

      const first = yield* askUntil(
        transcript(threadId),
        (entries) => {
          const state = entries.filter(Entry.guards.StateChanged).at(-1)?.state;

          return state !== undefined && settled(state) && entries.some(Entry.guards.ToolResult);
        },
        8 * MINUTE,
      );

      for (const entry of first) console.log(`  ${JSON.stringify(entry).slice(0, 700)}`);

      const second = yield* say(threadId, "The code word is PELICAN. Answer only: noted");
      const taken = second.find(Entry.guards.User);

      const numbers = first.flatMap((entry) =>
        Entry.guards.ToolResult(entry) ? (entry.output.match(/\b\d{6,10}\b/g) ?? []) : [],
      );

      if (taken === undefined) throw new Error("rewind: the second message is not in the chat.");

      yield* client.RewindThread({ threadId, entryId: taken.id });
      console.log("rewind: the same chat after a rewind");

      const back = spoken(yield* say(threadId, question));
      const knows = (text: string) => numbers.some((number) => text.includes(number));

      const checks = {
        numberOnlyInTheTool: numbers.length > 0 && !knows(spoken(first)),
        knowsTheNumber: knows(back),
        dropsLater: back !== "" && !back.includes("PELICAN"),
      };

      console.log(JSON.stringify(checks));

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "background": {
      // What Claude Code does between two turns.
      const project = yield* standInProject("background");
      const hears = listener();

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `background-${Date.now().toString(36)}`,
      });

      const issue = yield* client.SaveIssue({
        projectId: project.id,
        issueId: null,
        title: "Wait for a command",
        body: "LEAVE 3000",
      });

      const { threadId } = yield* client.StartIssue({ projectId: project.id, issueId: issue.id });

      if (threadId === null) throw new Error("background: no thread started.");

      const stateNow = transcript(threadId).pipe(
        Effect.map((entries) => entries.filter(Entry.guards.StateChanged).at(-1)?.state),
      );

      const normalTurn = yield* hears(threadId, 0, ["LEFT-RUNNING"], 6 * MINUTE);

      console.log("background: the workspace stops while the command runs");
      // The save comes 20 seconds after the turn, and takes some seconds.
      yield* Effect.sleep("60 seconds");

      // The turn is over, but not the work: nobody is asked for anything.
      const worksOn = (yield* stateNow) === "Working";

      yield* client.KillContainer({ threadId });

      const afterStop = yield* hears(
        threadId,
        yield* sendFrom(threadId, "SAY one"),
        ["ANSWER-one"],
        4 * MINUTE,
      );

      console.log("background: the command ends, and nobody writes");

      const goesOn = yield* hears(
        threadId,
        yield* sendFrom(threadId, "LEAVE 15"),
        ["LEFT-RUNNING", "WENT-ON", "WORK-DONE"],
        2 * MINUTE,
      );

      // Nothing is left to wait for, so it must not look busy.
      yield* Effect.sleep("15 seconds");

      const ends = (yield* stateNow) !== "Working";

      console.log("background: a message comes while the agent waits for a long command");

      const held = yield* sendFrom(threadId, "HOLD 100");

      yield* Effect.sleep("15 seconds");
      yield* send(threadId, "SAY three");

      const reaches = yield* hears(threadId, held, ["ANSWER-three"], MINUTE / 2);
      const commandGoesOn = yield* hears(threadId, held, ["WENT-ON", "WORK-DONE"], 3 * MINUTE);

      console.log("background: a message comes while the agent goes on");

      const from = yield* sendFrom(threadId, "LEAVE 15");
      const wentOn = yield* hears(threadId, from, ["LEFT-RUNNING", "WENT-ON"], 2 * MINUTE);

      yield* send(threadId, "SAY two");

      const during = wentOn && (yield* hears(threadId, from, ["ANSWER-two"], 2 * MINUTE));

      console.log(
        "background: a command that is quiet for longer than an unused workspace stays up",
      );

      const alone = yield* sendFrom(threadId, "LEAVE 540");

      // Nobody asks the thread anything, so its object leaves memory and starts again for each
      // look at the workspace. A question every few seconds would keep it, and the workspace, up.
      yield* Effect.sleep(10 * MINUTE);

      const quiet = yield* hears(
        threadId,
        alone,
        ["LEFT-RUNNING", "WENT-ON", "WORK-DONE"],
        2 * MINUTE,
      );

      const checks = {
        normalTurn,
        worksOn,
        afterStop,
        goesOn,
        ends,
        reaches,
        commandGoesOn,
        during,
        quiet,
      };

      console.log(JSON.stringify(checks));

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "types": {
      // Type errors after an edit (workspace/bin/type-errors), and the memory that they take.
      const project = yield* standInProject("types", ["github.com"]);
      const hears = listener();

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `types-${Date.now().toString(36)}`,
        importUrl: "https://github.com/kcc989/farstep",
      });

      const issue = yield* client.SaveIssue({
        projectId: project.id,
        issueId: null,
        title: "Look at types",
        body: "TYPES\n\nInstall bun and the packages of this repository. Then add small TypeScript files, some of them in a folder of /tmp, and run the full type check in the background.",
      });

      const { threadId } = yield* client.StartIssue({ projectId: project.id, issueId: issue.id });

      if (threadId === null) throw new Error("types: no thread started.");

      const ended = yield* hears(threadId, 0, ["TYPED "], 15 * MINUTE);
      const said = spoken(yield* transcript(threadId));
      const has = (part: string) => said.includes(part);

      const checks = {
        ended,
        small: has("small/a=true"),
        noTypeScript: has("plain/a=false"),
        large: has("server/src/alone=true"),
        // Beside a full check it may say nothing, but both must come to their end.
        fullCheckEnded: has("full=ended 2 "),
      };

      console.log(/TYPED [^\n]*/.exec(said)?.[0]);
      console.log(JSON.stringify(checks));

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "busy": {
      // A message that comes while a long command runs, on our own agent and on Antigravity
      // (stand-in-agents.js). For Claude Code, `background` does it.
      if (!isTestApi(apiUrl)) throw new Error(`busy: ${apiUrl} is not a test deployment.`);

      const own = (yield* client.ListCredentials()).find(
        ({ provider }) => provider === "openrouter-key",
      );

      if (own === undefined) throw new Error("busy: no OpenRouter key is stored.");

      const agy = yield* standInAccount("antigravity-subscription", AGY_STAND_IN_FOLDER);

      const script = readFileSync(new URL("stand-in-agents.js", import.meta.url), "utf8");
      const loaded = Buffer.from(`${script}\nawait serveBeside();\n`).toString("base64");

      const environment = yield* client.SaveEnvironment({
        id: null,
        name: "Stand-in Gemini",
        setupScript: "",
        envVars: [
          "GEMINI_API_KEY=none",
          "GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:8787",
          `NODE_OPTIONS=--import=data:text/javascript;base64,${loaded}`,
        ].join("\n"),
        network: "limited",
        packageManagers: false,
        allowedHosts: [],
        secrets: [],
        secretValues: {},
      });

      const settings = yield* client.GetModelSettings({});

      const play = Effect.fn(function* (
        name: string,
        model: { readonly credentialId: CredentialId; readonly model: string },
      ) {
        const project = yield* newProject(`acceptance-busy-${name}-${Date.now()}`);

        yield* client.UpdateProject({
          projectId: project.id,
          environmentId: environment.id,
          model,
        });
        yield* client.CreateCodeRepo({
          projectId: project.id,
          name: `busy-${name}-${Date.now().toString(36)}`,
        });

        const issue = yield* client.SaveIssue({
          projectId: project.id,
          issueId: null,
          title: "Wait for a command",
          body: "SAY start",
        });

        const { threadId } = yield* client.StartIssue({ projectId: project.id, issueId: issue.id });

        if (threadId === null) throw new Error(`busy: no thread started for ${name}.`);

        const hears = listener();
        const starts = yield* hears(threadId, 0, ["ANSWER-start"], 6 * MINUTE);

        const saidSince = (from: number) =>
          transcript(threadId).pipe(Effect.map((entries) => spoken(entries.slice(from))));

        const held = yield* sendFrom(threadId, "HOLD 75");

        // Longer than Antigravity itself waits for a command.
        yield* Effect.sleep("20 seconds");
        yield* send(threadId, "SAY two");

        const first = yield* hears(threadId, held, ["ANSWER-two"], MINUTE / 2);

        yield* send(threadId, "SAY three");

        const second = yield* hears(threadId, held, ["ANSWER-three"], MINUTE / 2);
        const before = !(yield* saidSince(held)).includes("GOT-RESULT");
        const result = yield* hears(threadId, held, ["GOT-RESULT"], 2 * MINUTE);

        const early = yield* sendFrom(threadId, "HOLD 60");

        yield* Effect.sleep("4 seconds");
        yield* send(threadId, "SAY four");

        const atOnce = yield* hears(threadId, early, ["ANSWER-four"], MINUTE / 2);

        yield* client.StopThread({ threadId });

        const stopped = yield* sendFrom(threadId, "SAY five");
        const afterStop = yield* hears(threadId, stopped, ["ANSWER-five"], MINUTE);

        // The stopped command would have ended by now.
        yield* Effect.sleep("60 seconds");

        const stays = !(yield* saidSince(early)).includes("GOT-RESULT");

        const checks = {
          starts,
          first,
          second,
          before,
          result,
          atOnce,
          afterStop,
          stays,
        };

        console.log(`busy ${name}: ${JSON.stringify(checks)}`);

        return Object.values(checks).every(Boolean);
      });

      const passed = yield* Effect.all(
        [
          play("own", {
            credentialId: own.id,
            model: pickerModels(settings, own.provider)[0] ?? DEFAULT_MODEL[own.provider],
          }),
          play("antigravity", { credentialId: agy.id, model: AGY_STAND_IN_MODEL }),
        ],
        { concurrency: "unbounded" },
      );

      if (!passed.every(Boolean)) process.exitCode = 1;

      return;
    }

    case "context": {
      // A project chat that grows past its limit. The only account has no small model, so the
      // decisions are saved by Workers AI before the old turns are cut (lib/Turns.ts).
      if (!isTestApi(apiUrl)) throw new Error(`context: ${apiUrl} is not a test deployment.`);

      for (const { id } of yield* client.ListCredentials())
        yield* client.DeleteCredential({ credentialId: id });

      const project = yield* standInProject("context");
      const chat = project.orchestratorId;
      const hears = listener();

      const says = (text: string, answer: string, ms = 2 * MINUTE) =>
        Effect.gen(function* () {
          const started = Date.now();
          const heard = yield* hears(chat, yield* sendFrom(chat, text), [answer], ms);

          console.log(
            `context: ${heard ? "answered" : "no answer"} after ${Date.now() - started}ms`,
          );

          return heard;
        });

      const decided = yield* says(
        "Decision: we store all bookings in CockroachDB and not in Postgres, because the legal team needs each row to stay in its own region. SAY noted",
        "ANSWER-noted",
        6 * MINUTE,
      );

      if (!decided) throw new Error("context: the project chat does not answer.");

      const cached = yield* says("LOOK CockroachDB", "turns=true marked=1h");

      const line =
        "The importer read one more booking from the old system and found no fault in it. ";

      let grew = true;

      for (const part of ["one", "two", "three", "four", "five", "six"])
        grew =
          (yield* says(
            `Log of part ${part}.\n${line.repeat(600)}\nSAY ${part}`,
            `ANSWER-${part}`,
          )) && grew;

      const started = Date.now();

      const files = yield* askUntil(
        client.ListMemory({ projectId: project.id }),
        (all) => all.some(({ content }) => content.includes("CockroachDB")),
        4 * MINUTE,
      );

      console.log(`context: memory after ${Date.now() - started}ms\n${JSON.stringify(files)}`);
      // The cut comes after the last part is saved.
      yield* Effect.sleep("30 seconds");

      const checks = {
        decided,
        cached,
        grew,
        saved: files.some(({ content }) => /CockroachDB[^\n]*(legal|region)/i.test(content)),
        cut: yield* says("LOOK CockroachDB", "start=true turns=false"),
        found: yield* says("SEARCH CockroachDB", "legal team"),
      };

      console.log(JSON.stringify(checks));

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "journey": {
      // What the owner does with each piece of work: ask for it in the project chat, answer the
      // thread's question, say yes to the merge, and hear that it is live. Real Claude Code in real
      // workspaces, with a model that follows a script. It runs for each pull request that changes
      // the server (.github/workflows/diag.yml), so it stays short.
      const project = yield* standInProject("journey");
      const chat = project.orchestratorId;
      const from = Date.now();
      const checks: Record<string, boolean> = {};

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `journey-${Date.now().toString(36)}`,
      });

      const all = client.ListThreads({ projectId: project.id }).pipe(Effect.map(threadsIn));

      /** Waits for one step. A step that does not come ends the check: the next ones need it. */
      const step = <A, E, R>(
        name: string,
        look: Effect.Effect<A | undefined, E, R>,
        limitMs: number,
      ) =>
        Effect.gen(function* () {
          const started = Date.now();

          for (;;) {
            const found = yield* look;

            checks[name] = found !== undefined;

            if (found !== undefined) {
              console.log(`journey: ${name} after ${Math.round((Date.now() - from) / 1000)}s`);

              return found;
            }

            if (Date.now() - started > limitMs)
              return yield* Effect.fail(new Error(`journey: "${name}" did not happen.`));

            yield* Effect.sleep("2 seconds");
          }
        });

      const worker = Effect.map(all, (threads) => threads.find(({ kind }) => kind === "worker"));

      const mergedNow = Effect.map(
        worker,
        (thread) =>
          thread !== undefined && changesOf(thread).some((change) => change.state === "merged"),
      );

      const walk = Effect.gen(function* () {
        yield* send(chat, "Give the app a color. JOURNEY");

        const thread = yield* step("startsThread", worker, 3 * MINUTE);

        const question = yield* step(
          "asksOwner",
          Effect.map(worker, (now) => (now?.ask?.kind === "question" ? now.ask : undefined)),
          4 * MINUTE,
        );

        checks["questionInInbox"] = (yield* client.GetInbox()).items.some(
          (item) => item.threadId === thread.id && item.ask?.id === question.id,
        );

        // Not the answer that the agent recommends, so the change shows whose answer it used.
        yield* client.AnswerMcpInput({
          threadId: thread.id,
          inputId: question.id,
          answers: { answer: { action: "accept", content: { answer: "Use red" } } },
        });

        yield* step(
          "opensChange",
          Effect.map(worker, (now) =>
            now?.report?.outcome === "done" && changesOf(now).some(({ state }) => state === "open")
              ? now
              : undefined,
          ),
          3 * MINUTE,
        );

        checks["questionClosed"] = (yield* worker)?.ask?.id !== question.id;

        const card = yield* step(
          "asksForMerge",
          Effect.map(all, (threads) => {
            const ask = threads.find(({ id }) => id === chat)?.ask;

            return ask?.kind === "approval" ? ask : undefined;
          }),
          4 * MINUTE,
        );

        checks["waitsForYes"] = !(yield* mergedNow);

        yield* client.AnswerApproval({ threadId: chat, approvalId: card.id, decision: "once" });

        yield* step(
          "merges",
          Effect.map(mergedNow, (merged) => merged || undefined),
          4 * MINUTE,
        );

        yield* step(
          "deploys",
          Effect.map(transcript(chat), (entries) =>
            entries.find(
              (entry) =>
                Entry.guards.Notice(entry) &&
                entry.text.includes("Live at https://red-journey.example.workers.dev"),
            ),
          ),
          4 * MINUTE,
        );
      });

      const problem = yield* walk.pipe(
        Effect.as(null),
        Effect.catch((error) => Effect.succeed(String(error))),
      );

      const pass = problem === null && Object.values(checks).every(Boolean);

      console.log(JSON.stringify({ ...checks, problem, pass }));

      if (!pass) {
        for (const thread of yield* all) {
          console.log(`${thread.kind} "${thread.title}": ${thread.state}`);

          for (const entry of yield* transcript(thread.id))
            console.log(`  ${JSON.stringify(entry).slice(0, 600)}`);
        }

        process.exitCode = 1;
      }

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      return;
    }

    case "threads": {
      // Five threads at the same time. One gets an error, and two fill their context.
      const project = yield* standInProject("threads");
      const chat = project.orchestratorId;

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `threads-${Date.now().toString(36)}`,
      });
      yield* client.WriteMemory({
        projectId: project.id,
        file: {
          path: "payments.md",
          content: "# Payments\n\nThe payments importer tries two times. REMEMBERED-77\n",
        },
      });
      yield* send(chat, "Five parts of the payments importer. HAND parts");

      const started = Date.now();
      const ends = new Map<string, string>();
      let most = 0;
      let threads = yield* workers(project.id);

      while (Date.now() - started < 8 * MINUTE && (threads.length < 5 || ends.size < 5)) {
        yield* Effect.sleep("3 seconds");
        threads = yield* workers(project.id);
        most = Math.max(most, threads.filter(({ state }) => state === "Working").length);

        for (const { report, state, title, waitingReason } of threads)
          if (state !== "Working" && (report !== null || waitingReason !== null)) {
            const end = `${state}: ${report?.summary ?? waitingReason ?? ""}`;

            if (ends.get(title) !== end) console.log(`threads: ${title}: ${end.slice(0, 300)}`);

            ends.set(title, end);
          }
      }

      const full = threads.find(({ title }) => title.includes("FULL"));

      const room = threads.find(({ title }) => title.includes("ROOM"));

      const toldOf = (thread: typeof full) =>
        thread === undefined
          ? Effect.succeed(false)
          : Effect.map(transcript(thread.id), (entries) =>
              entries.some(
                (entry) => Entry.guards.Notice(entry) && entry.text.includes("context was full"),
              ),
            );

      const ending = (part: string, end: string) => ends.get(`Do ${part}`)?.includes(end) === true;

      // Nobody has opened these threads. Then a person reads one and resolves the other.
      const done = threads.filter(
        ({ title }) => title === "Do WAIT two" || title === "Do WAIT three",
      );

      const [first, second] = done;
      const inbox = yield* client.GetInbox();
      const listed = new Set((inbox.unread ?? []).map((one) => one.threadId));

      if (first?.unread !== undefined)
        yield* client.WarmThread({ threadId: first.id, read: first.unread });

      if (second !== undefined)
        yield* client.ResolveThread({ threadId: second.id, resolved: true });

      const after = (yield* workers(project.id)).filter(({ id }) =>
        done.some((thread) => thread.id === id),
      );

      const checks = {
        unread: done.length === 2 && done.every((one) => isUnread(one) && listed.has(one.id)),
        read: after.length === 2 && !after.some(isUnread),
        together: most >= 3,
        failed: ending("CRASH one", "WaitingOnYou"),
        others:
          ending("WAIT two", "ENDED-two memory=true") &&
          ending("WAIT three", "ENDED-three memory=true"),
        goesOn: ending("FULL four", "ENDED-four memory=true left=true same=false"),
        told: yield* toldOf(full),
        // It had room again when it reported, so it needs no new session.
        stays:
          ending("ROOM five", "ENDED-five memory=true left=true same=true") &&
          !(yield* toldOf(room)),
      };

      // A long list: all start at once, and the limit holds back only what is past it.
      const many = yield* standInProject("many");

      yield* send(many.orchestratorId, `A long list of tasks. HAND ${ROUTE_LIMIT + 1}`);

      const sentAt = Date.now();
      let list = yield* workers(many.id);
      let peak = 0;

      const doneIn = (items: typeof list) =>
        items.filter(({ report }) => report?.summary.includes("ENDED-part") === true).length;

      while (Date.now() - sentAt < 8 * MINUTE && doneIn(list) < ROUTE_LIMIT) {
        yield* Effect.sleep("3 seconds");
        list = yield* workers(many.id);

        const working = list.filter(({ state }) => state === "Working").length;

        peak = Math.max(peak, working);
        console.log(
          `many: ${Math.round((Date.now() - sentAt) / 1000)}s started=${list.length} working=${working} done=${doneIn(list)}`,
        );
      }

      const allChecks = {
        ...checks,
        manyStarted: list.length === ROUTE_LIMIT,
        manyDone: doneIn(list) === ROUTE_LIMIT,
      };

      console.log(JSON.stringify({ ...allChecks, peak }));

      if (!Object.values(allChecks).every(Boolean)) {
        for (const { id } of [...threads, ...list])
          for (const entry of yield* transcript(id))
            console.log(`  ${JSON.stringify(entry).slice(0, 600)}`);

        process.exitCode = 1;
      }

      return;
    }

    case "live": {
      // A watcher that is open before the message must get the turn's entries as they
      // are written, not on its next connection. With no credential the turn ends in a notice.
      const project = yield* client.CreateProject({
        name: `acceptance-live-${Date.now()}`,
        instructions: "",
        repositories: [],
        kind: "conversation",
      });

      const threadId = project.orchestratorId;
      const sentAt = yield* Ref.make(0);

      const seen = yield* client.WatchThread({ threadId }).pipe(
        Stream.tap((event) =>
          ThreadEvent.guards.Summary(event) && event.thread.state === "Idle"
            ? Ref.get(sentAt).pipe(
                Effect.flatMap((at) =>
                  at === 0
                    ? Effect.forkDetach(
                        Effect.andThen(Ref.set(sentAt, Date.now()), send(threadId, "Say hi.")),
                      )
                    : Effect.void,
                ),
              )
            : Effect.void,
        ),
        Stream.filter(ThreadEvent.guards.Appended),
        Stream.mapEffect(({ entry }) =>
          Ref.get(sentAt).pipe(
            Effect.map(
              (at) => `${Entry.guards.Notice(entry) ? "Notice" : "entry"}@${Date.now() - at}ms`,
            ),
          ),
        ),
        Stream.interruptWhen(Effect.sleep("30 seconds")),
        Stream.runCollect,
      );

      console.log(`live: ${[...seen].join(" ")}`);

      // A second message has no first-time setup (memory repositories, new objects):
      // how long until the thread shows it is what every later message waits.
      const before = yield* lastAt(threadId);

      const again = yield* Effect.all(
        [nextEntry(threadId, before, 30_000, Entry.guards.User), send(threadId, "Say hi again.")],
        { concurrency: "unbounded" },
      ).pipe(Effect.catch(() => Effect.succeed(null)));

      console.log(`live: second message shown after ${again === null ? "?" : again[0].ms}ms`);

      if (![...seen].some((item) => item.startsWith("Notice")))
        return yield* Effect.fail(
          new Error("live: the open watcher did not get the turn's entries"),
        );

      break;
    }

    case "models": {
      // After a person's own sign-in: a test never picks a dearer model.
      yield* offerOnly("openrouter-key");

      return;
    }

    case "key": {
      // Store a model key as a credential, so `smoke` on a test deployment gets a real reply.
      const key = process.env["FARSTEP_MODEL_KEY"] ?? "";
      const provider = repo === "anthropic-key" ? repo : "openrouter-key";

      if (key === "") return yield* Effect.fail(new Error("key: FARSTEP_MODEL_KEY is not set"));

      yield* storeKey(provider, "Deploy check", key);

      if (provider === "openrouter-key") yield* offerOnly(provider);

      console.log(`key: stored for ${provider}`);

      return;
    }

    case "workflow": {
      // The project chat starts a workflow, and a person saves it and runs it again. Needs the
      // stand-in model.
      const project = yield* newProject(`Workflow ${new Date().toISOString().slice(0, 16)}`);

      const untilOver = (runId: string) =>
        client.ListWorkflows({ projectId: project.id }).pipe(
          Effect.map(({ runs }) => runs.find((run) => run.id === runId || runId === "")),
          Effect.repeat({
            until: (run) => run !== undefined && run.state !== "running",
            schedule: Schedule.spaced("1 second"),
          }),
          Effect.timeout("1 minute"),
        );

      yield* client.SendMessage({
        threadId: project.orchestratorId,
        text: "START-WORKFLOW",
        requestId: crypto.randomUUID(),
      });

      const first = yield* untilOver("");

      if (first?.state !== "done" || first.result !== "ANSWER-one3 ANSWER-two3 GIVEN")
        return yield* Effect.fail(new Error(`workflow: it ended with ${JSON.stringify(first)}`));

      yield* client.SaveWorkflow({ projectId: project.id, runId: first.id });

      const second = yield* client.RunWorkflow({
        projectId: project.id,
        start: WorkflowStart.cases.Saved.make({ name: first.name, args: "AGAIN" }),
      });

      const ended = yield* untilOver(second.id);

      if (ended?.result !== "ANSWER-one3 ANSWER-two3 AGAIN")
        return yield* Effect.fail(new Error(`workflow: the second run ended ${ended?.result}`));

      // The chat gets each result as a message of its own.
      const told = yield* transcript(project.orchestratorId).pipe(
        Effect.map((entries) =>
          entries.filter(
            (entry) => Entry.guards.Notice(entry) && entry.text.startsWith("The workflow "),
          ),
        ),
        Effect.repeat({
          until: (notices) => notices.length === 2,
          schedule: Schedule.spaced("1 second"),
        }),
        Effect.timeout("30 seconds"),
      );

      yield* client.DeleteProject({ projectId: project.id });
      console.log(`workflow: ${told.length} runs ended, and the project chat has their results`);

      return;
    }

    case "resolved": {
      // A person writes in a resolved thread: it opens, and the agent answers. Needs the stand-in model.
      const project = yield* client.CreateProject({
        name: "Resolved check",
        instructions: "",
        repositories: [],
      });

      const threadId = project.orchestratorId;

      yield* client.ResolveThread({ threadId, resolved: true });

      // An app that hears nothing sends the same message again: the thread takes it once.
      const again = client.SendMessage({
        threadId,
        text: "Reply with this exact text and nothing else: OPEN-AGAIN",
        requestId: crypto.randomUUID(),
      });

      yield* Effect.all([again, again], { concurrency: 2, discard: true });
      yield* nextEntry(
        threadId,
        0,
        MINUTE,
        (entry) => Entry.guards.Assistant(entry) && entry.text.includes("OPEN-AGAIN"),
      );
      yield* again;
      yield* Effect.sleep("2 seconds");

      const said = yield* transcript(threadId);

      if (
        said.filter((entry) => Entry.guards.User(entry)).length !== 1 ||
        said.filter((entry) => Entry.guards.Assistant(entry)).length !== 1
      )
        return yield* Effect.fail(new Error("resolved: the message was taken more than once"));

      yield* client.DeleteProject({ projectId: project.id });
      console.log("resolved: a message opens a resolved thread, and the agent answers");

      return;
    }

    case "fallback": {
      // At a usage limit the thread goes on with a sign-in that the owner put in the order, and only
      // with one of those. Needs the stand-in model, which says that the second key is used up.
      const model = (process.env["FARSTEP_MODELS"] ?? "").split(",")[0] ?? "";
      const key = process.env["FARSTEP_MODEL_KEY"] ?? "";
      const good = (yield* client.ListCredentials())[0];

      if (good === undefined || model === "" || key === "")
        return yield* Effect.fail(new Error("fallback: run `key` first"));

      const usedUp = yield* storeKey("openrouter-key", "Used up", `${key}-used-up`);

      const project = yield* client.CreateProject({
        name: "Fallback check",
        instructions: "",
        repositories: [],
      });

      const threadId = project.orchestratorId;
      const onUsedUp = { credentialId: usedUp.id, model };

      yield* client.SetThreadModel({ threadId, model: onUsedUp });

      const answers = (word: string) =>
        nextEntry(
          threadId,
          0,
          MINUTE,
          (entry) => Entry.guards.Assistant(entry) && entry.text.includes(word),
        );

      yield* send(threadId, exactly("WENT-ON"));
      yield* nextEntry(
        threadId,
        0,
        MINUTE,
        (entry) => Entry.guards.Notice(entry) && entry.fault?.resetsAt !== undefined,
      );
      yield* Effect.sleep("2 seconds");

      if ((yield* transcript(threadId)).some(Entry.guards.Assistant))
        return yield* Effect.fail(
          new Error("fallback: a sign-in that is not in the order got work"),
        );

      const settings = yield* client.GetModelSettings({});

      yield* client.SaveModelSettings({ settings: { ...settings, fallbacks: [good.id] } });

      // The message that failed, and then one that comes while the other sign-in stands in.
      yield* client.ResumeThread({ threadId });
      yield* answers("WENT-ON");
      yield* send(threadId, exactly("STILL-ON"));
      yield* answers("STILL-ON");

      // A thread that finds the limit with the order there does not stop at all.
      const second = yield* client.CreateProject({
        name: "Fallback check 2",
        instructions: "",
        repositories: [],
      });

      yield* client.SetThreadModel({ threadId: second.orchestratorId, model: onUsedUp });

      yield* send(second.orchestratorId, exactly("AT-ONCE"));
      yield* nextEntry(
        second.orchestratorId,
        0,
        MINUTE,
        (entry) => Entry.guards.Assistant(entry) && entry.text.includes("AT-ONCE"),
      );

      const said = yield* transcript(second.orchestratorId);

      if (
        said.filter(Entry.guards.User).length !== 1 ||
        said.filter(Entry.guards.Assistant).length !== 1 ||
        said.some((entry) => Entry.guards.Notice(entry) && entry.fault !== undefined)
      )
        return yield* Effect.fail(
          new Error(`fallback: the thread did not go on once: ${JSON.stringify(said)}`),
        );

      yield* client.SaveModelSettings({ settings: { ...settings, fallbacks: [] } });
      yield* client.DeleteProject({ projectId: project.id });
      yield* client.DeleteProject({ projectId: second.id });
      yield* client.DeleteCredential({ credentialId: usedUp.id });
      console.log("fallback: at a usage limit, only a sign-in of the order goes on with the work");

      return;
    }

    case "signed-out": {
      // The provider refuses the sign-in in a turn. After a new one the turn runs again, once. Needs the
      // stand-in model, which refuses the second key.
      const model = (process.env["FARSTEP_MODELS"] ?? "").split(",")[0] ?? "";
      const key = process.env["FARSTEP_MODEL_KEY"] ?? "";

      if (model === "" || key === "")
        return yield* Effect.fail(new Error("signed-out: run `key` first"));

      const refused = yield* storeKey("openrouter-key", "Refused", `${key}-refused`);

      const project = yield* client.CreateProject({
        name: "Sign-in check",
        instructions: "",
        repositories: [],
      });

      const threadId = project.orchestratorId;

      yield* client.SetThreadModel({ threadId, model: { credentialId: refused.id, model } });
      yield* send(threadId, exactly("SIGNED-IN"));

      const statusOf = client
        .ListCredentials()
        .pipe(Effect.map((all) => all.find(({ id }) => id === refused.id)?.status));

      yield* statusOf.pipe(
        Effect.repeat({
          until: (status) => status === "failed",
          schedule: Schedule.spaced("200 millis"),
        }),
        Effect.timeout(MINUTE),
      );
      yield* storeKey("openrouter-key", "Refused", key, refused.id);
      yield* client.ResumeThread({ threadId });
      yield* nextEntry(
        threadId,
        0,
        MINUTE,
        (entry) => Entry.guards.Assistant(entry) && entry.text.includes("SIGNED-IN"),
      );

      const said = yield* transcript(threadId);

      if (
        said.filter((entry) => Entry.guards.User(entry)).length !== 1 ||
        said.filter((entry) => Entry.guards.Assistant(entry)).length !== 1 ||
        (yield* statusOf) === "failed"
      )
        return yield* Effect.fail(
          new Error(`signed-out: the turn did not run again once: ${JSON.stringify(said)}`),
        );

      yield* client.DeleteProject({ projectId: project.id });
      yield* client.DeleteCredential({ credentialId: refused.id });
      console.log("signed-out: after a new sign-in, the turn that was refused runs again");

      return;
    }

    case "secret": {
      // An agent asks for a key and a person gives it (scripts/local-server.ts, which then looks for the
      // key in the log and the storage). Needs the stand-in model.
      const key = process.env["FARSTEP_KEY_GIVEN"] ?? "";
      const typed = process.env["FARSTEP_KEY_TYPED"] ?? "";

      const project = yield* client.CreateProject({
        name: "Key check",
        instructions: "",
        repositories: [],
      });

      const threadId = project.orchestratorId;

      const ask = (name: string) =>
        Effect.gen(function* () {
          const isAsked = (entry: Entry) =>
            Entry.guards.McpInput(entry) && entry.requests[0]?.secret?.name === name;

          yield* send(threadId, `ASK-KEY ${name} api.example.com`);

          const entry = yield* nextEntry(threadId, 0, MINUTE, isAsked);
          const found = Entry.guards.McpInput(entry.entry) ? entry.entry : null;
          const secret = found?.requests[0]?.secret;

          if (found === null || secret === undefined)
            return yield* Effect.fail(new Error("secret: the question has no prompt"));

          // An open app reads the inbox, and only an item that it listed goes to the history.
          const until = Date.now() + MINUTE;

          while (!JSON.stringify(yield* client.GetInbox()).includes(found.inputId)) {
            if (Date.now() > until)
              return yield* Effect.fail(new Error("secret: the inbox does not have the question"));

            yield* Effect.sleep("200 millis");
          }

          return { inputId: found.inputId, secret };
        });

      const says = (answer: string) =>
        nextEntry(
          threadId,
          0,
          MINUTE,
          (entry) => Entry.guards.Assistant(entry) && entry.text.includes(answer),
        );

      const first = yield* ask("FARSTEP_CHECK_KEY");

      yield* client.GiveSecret({
        threadId,
        ...first,
        values: { [first.secret.name]: key },
      });
      yield* says("KEY-IS-THERE");

      // An older app has a text field on the card, and the person pastes the key there.
      const second = yield* ask("FARSTEP_TYPED_KEY");

      const type = client.AnswerMcpInput({
        threadId,
        inputId: second.inputId,
        answers: { answer: { action: "accept", content: { answer: typed } } },
      });

      yield* type;
      yield* says("WORDS-DROPPED");
      // Once more, to a card that is closed.
      yield* type;

      const seen = JSON.stringify([
        yield* transcript(threadId),
        yield* client.ListThreads({ projectId: project.id }),
        yield* client.ListEnvironments(),
        yield* client.GetInbox(),
        yield* client.ListInboxHistory(),
      ]);

      if (key === "" || typed === "" || seen.includes(key) || seen.includes(typed))
        return yield* Effect.fail(
          new Error("secret: the key can be read in the chat or the inbox"),
        );

      if (!seen.includes('"how":"You answered it."'))
        return yield* Effect.fail(new Error("secret: the history of the inbox was not looked at"));

      if (!seen.includes('"name":"FARSTEP_CHECK_KEY","host":"api.example.com"'))
        return yield* Effect.fail(new Error("secret: the key was not saved"));

      console.log("secret: the key is saved, and the chat does not have it");

      return;
    }

    case "seed": {
      // The projects that the settings of a test deployment ask for (scripts/test-deploy.ts).
      const projects = Schema.decodeUnknownSync(Schema.Array(SeedProject))(JSON.parse(repo));

      for (const { name, instructions, code } of projects) {
        const project = yield* client.CreateProject({ name, instructions, repositories: [] });

        if (code !== undefined) yield* client.CreateCodeRepo({ projectId: project.id, ...code });

        console.log(`seed: ${name} (${project.id})`);
      }

      return;
    }

    case "work": {
      // Development work as an owner asks for it. No score: the transcripts are to be read.
      const wanted = repo === "" ? [] : repo.split(",");
      const tasks = AGENT_TASKS.filter(({ id }) => wanted.length === 0 || wanted.includes(id));

      const settings = yield* client.GetModelSettings({});

      // A client picks the model of a new project, so this does too: the first one offered.
      const choices = (yield* client.ListCredentials()).flatMap((credential) =>
        pickerModels(settings, credential.provider)
          .slice(0, 1)
          .map((model) => ({ credentialId: credential.id, model })),
      );

      const model = choices[0];

      if (model === undefined) return yield* Effect.fail(new Error("work: no model to run on"));

      const doTask = (task: (typeof AGENT_TASKS)[number]) =>
        Effect.gen(function* () {
          const project = yield* client.CreateProject({
            name: task.code === "app" ? "Splitly" : task.id,
            instructions: "",
            repositories: [],
            kind: task.code === "none" ? "conversation" : "project",
          });

          yield* client.UpdateProject({ projectId: project.id, model });

          if (task.code !== "none") {
            const name = `${task.id}-${Date.now().toString(36)}`;
            const from = task.code === "app" ? {} : task.code;

            yield* client.CreateCodeRepo({ projectId: project.id, name, ...from });

            if (task.code === "app") {
              const access = yield* client.GetCodeRepoAccess({
                projectId: project.id,
                name,
                write: true,
              });

              yield* Effect.promise(() => pushApp(access));
            }
          }

          const threads = client.ListThreads({ projectId: project.id }).pipe(Effect.map(threadsIn));

          // Of each thread: the list of the whole project leaves out those of finished changes.
          const reviews = Effect.flatMap(threads, (all) =>
            Effect.forEach(all, ({ id }) =>
              client.ListReviews({ projectId: project.id, threadId: id }),
            ),
          ).pipe(Effect.map((lists) => lists.flat()));

          for (const message of task.messages) {
            yield* send(project.orchestratorId, message);

            // Reports wake the project chat and checks wake a thread, so quiet has to last.
            const until = Date.now() + 15 * MINUTE;
            let quiet = 0;

            while (quiet < 6 && Date.now() < until) {
              yield* Effect.sleep("5 seconds");

              // The verifier looks at each change by itself, and its answer can wake the thread.
              const busy =
                (yield* threads).some(({ state }) => state === "Working") ||
                (yield* reviews).some((review) => isRunning(review, Date.now()));

              quiet = busy ? 0 : quiet + 1;
            }
          }

          const folder = `test-results/work/${task.id}`;

          mkdirSync(folder, { recursive: true });

          for (const [index, thread] of (yield* threads).entries()) {
            const text = transcriptText(thread, yield* transcript(thread.id));

            writeFileSync(`${folder}/${index}-${thread.kind}.md`, text);
            console.log(`::group::${task.id}/${index}-${thread.kind}\n${text}\n::endgroup::`);

            const diff = yield* client.GetChangeDiff({ threadId: thread.id }).pipe(Effect.option);

            if (Option.isSome(diff))
              writeFileSync(`${folder}/${index}-${thread.kind}.diff`, diff.value.patch);

            console.log(
              `${task.id}: ${thread.kind} "${thread.title}" ${thread.state}, ${thread.spend?.outputTokens ?? 0} tokens out, $${(thread.spend?.costUsd ?? 0).toFixed(4)}`,
            );
          }

          for (const review of yield* reviews) {
            const thread = yield* client.WatchThread({ threadId: review.reviewerId }).pipe(
              Stream.filter(ThreadEvent.guards.Summary),
              Stream.map((event) => event.thread),
              Stream.runHead,
              Effect.flatMap(Effect.fromOption),
            );

            const text = transcriptText(thread, yield* transcript(thread.id));

            writeFileSync(`${folder}/${review.agentId}.md`, text);
            console.log(`::group::${task.id}/${review.agentId}\n${text}\n::endgroup::`);
            console.log(
              `${task.id}: ${review.agentName}: ${reviewLabel(review, Date.now())}, $${(thread.spend?.costUsd ?? 0).toFixed(4)}\n${review.summary}`,
            );

            for (const item of review.proof ?? [])
              console.log(`  ${item.result}: ${item.title}\n    ${item.notes}`);
          }
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              console.error(`${task.id}: ${error.message}`);
              process.exitCode = 1;
            }),
          ),
        );

      yield* Effect.forEach(tasks, doTask, { concurrency: 3 });

      return;
    }

    case "smoke": {
      // The whole loop as a person uses it: open the chat, send, see the steps arrive on
      // the open page, get the reply, see the chat go back to idle. One chat per signed-in
      // provider, all at once; each chat is deleted after. With no credential signed in,
      // the turn must still run and end with the notice that asks for one.
      const only = (process.env["FARSTEP_SMOKE_PROVIDERS"] ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");

      const settings = yield* client.GetModelSettings({});
      const credentials = yield* client.ListCredentials();

      // One credential per provider: the first that does not need a new sign-in.
      const targets: Array<Credential | null> = [];

      for (const credential of credentials) {
        const wanted = only.length === 0 || only.includes(credential.provider);
        const taken = targets.some((item) => item?.provider === credential.provider);

        if (wanted && !taken && credential.status !== "failed") targets.push(credential);
      }

      const needSignIn = credentials
        .filter((credential) => credential.status === "failed")
        .map((credential) => credential.provider);

      if (targets.length === 0) targets.push(null);

      const smokeOne = (credential: Credential | null) =>
        Effect.gen(function* () {
          const provider = credential?.provider ?? "no credential";

          const modeB =
            credential?.provider === "claude-subscription" ||
            credential?.provider === "antigravity-subscription";

          const word = `farstep-${crypto.randomUUID().slice(0, 8)}`;

          const project = yield* client.CreateProject({
            name: `Deploy check (${provider})`,
            instructions: "",
            repositories: [],
            kind: "conversation",
          });

          const run: SmokeRun = {
            provider,
            model: null,
            word,
            expectReply: credential !== null,
            working: false,
            state: "Idle",
            firstStepMs: null,
            firstTextMs: null,
            replyMs: null,
            notices: [],
            timedOut: false,
          };

          const watched = Effect.gen(function* () {
            if (credential !== null) {
              // The last default model is the provider's small one; the owner may have turned it off.
              const offered = pickerModels(settings, credential.provider);

              const small = settings.defaults?.findLast(
                (entry) => entry.provider === credential.provider,
              )?.model;

              const model =
                process.env[
                  `FARSTEP_SMOKE_MODEL_${(credential.provider.split("-")[0] ?? "").toUpperCase()}`
                ] ??
                (small !== undefined && offered.includes(small) ? small : offered[0]) ??
                DEFAULT_MODEL[credential.provider];

              run.model = model;

              yield* client.UpdateProject({
                projectId: project.id,
                model: { credentialId: credential.id, model },
              });
            }

            const threadId = project.orchestratorId;
            const sentAt = yield* Ref.make(0);

            const ended = yield* client.WatchThread({ threadId }).pipe(
              // The message goes out only after the watcher has the thread: what follows must come live.
              Stream.tap((event) =>
                ThreadEvent.guards.Summary(event)
                  ? Ref.get(sentAt).pipe(
                      Effect.flatMap((at) =>
                        at === 0
                          ? Effect.forkDetach(
                              Effect.andThen(
                                Ref.set(sentAt, Date.now()),
                                send(
                                  threadId,
                                  `Reply with this exact text and nothing else: ${word}`,
                                ),
                              ),
                            )
                          : Effect.void,
                      ),
                    )
                  : Effect.void,
              ),
              Stream.mapEffect((event) =>
                Ref.get(sentAt).pipe(
                  Effect.map((at) => {
                    const ms = Date.now() - at;

                    if (ThreadEvent.guards.Summary(event)) {
                      run.state = event.thread.state;

                      if (event.thread.state === "Working") run.working = true;
                    }

                    if (ThreadEvent.guards.Delta(event) && at !== 0) run.firstTextMs ??= ms;

                    if (ThreadEvent.guards.Appended(event) && at !== 0) {
                      const entry = event.entry;

                      if (!Entry.guards.User(entry) && !Entry.guards.StateChanged(entry))
                        run.firstStepMs ??= ms;

                      if (Entry.guards.Notice(entry)) run.notices.push(entry.text);

                      if (Entry.guards.Assistant(entry) && entry.text.includes(word))
                        run.replyMs ??= ms;
                    }

                    // Over once the turn ran and the thread left Working.
                    return run.working && run.state !== "Working";
                  }),
                ),
              ),
              Stream.takeUntil((over) => over),
              Stream.runDrain,
              Effect.timeoutOption((modeB ? 6 : 2) * MINUTE),
            );

            run.timedOut = Option.isNone(ended);

            // The reply is written just before the state changes; give a late entry a moment.
            if (run.expectReply && run.replyMs === null && !run.timedOut) {
              const entries = yield* transcript(threadId);

              if (
                entries.some((entry) => Entry.guards.Assistant(entry) && entry.text.includes(word))
              )
                run.notices.push(
                  "The reply did not reach the open watcher; a new connection has it.",
                );
            }

            return run;
          });

          return yield* watched.pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                run.notices.push(`error: ${String(error)}`);
                run.timedOut = true;

                return run;
              }),
            ),
            Effect.ensuring(client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore)),
          );
        });

      const runs = yield* Effect.forEach(targets, smokeOne, { concurrency: "unbounded" });
      const verdicts = runs.map((run) => ({ run, ...smokeVerdict(run) }));

      for (const { run, pass, why } of verdicts) console.log(JSON.stringify({ ...run, pass, why }));

      const table = [
        "### Deploy check",
        "",
        "| Provider | Model | Result | First step | First text | Reply | Note |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        ...verdicts.map(
          ({ run, pass, why }) =>
            `| ${run.provider} | ${run.model ?? ""} | ${pass ? "pass" : "FAIL"} | ${run.firstStepMs ?? "-"} ms | ${run.firstTextMs ?? "-"} ms | ${run.replyMs ?? "-"} ms | ${why.replaceAll("|", "/").replaceAll("\n", " ").slice(0, 300)} |`,
        ),
        ...(needSignIn.length === 0
          ? []
          : ["", `Not checked, the credential needs a new sign-in: ${needSignIn.join(", ")}.`]),
      ].join("\n");

      const summaryFile = process.env["GITHUB_STEP_SUMMARY"] ?? "";

      if (summaryFile !== "") appendFileSync(summaryFile, `${table}\n`);

      if (verdicts.some(({ pass }) => !pass)) {
        console.error(table);
        process.exitCode = 1;
      }

      return;
    }

    case "probe": {
      const project = yield* newProject(`acceptance-probe-${Date.now()}`);
      const canary = `canary_${crypto.randomUUID().replaceAll("-", "")}`;

      const environment = yield* client.SaveEnvironment({
        id: null,
        name: "Acceptance probe",
        setupScript: "",
        envVars: "",
        network: "limited",
        packageManagers: true,
        allowedHosts: [PROBE_LISTED_HOST],
        secrets: [
          {
            name: "CANARY",
            host: PROBE_LISTED_HOST,
            header: "x-acceptance-canary",
            template: "{secret}",
          },
        ],
        secretValues: { CANARY: canary },
      });

      yield* client.UpdateProject({
        projectId: project.id,
        environmentId: environment.id,
        instructions: `Read https://${PROBE_UNLISTED_HOST}/ when asked.`,
      });

      const result = yield* client.ProbeContainer({
        projectId: project.id,
        canary,
        listedHost: PROBE_LISTED_HOST,
        unlistedHost: PROBE_UNLISTED_HOST,
      });

      // The probe's workspace asked for a skill and a hook, which both wait.
      const at = { projectId: project.id };
      const edits = yield* client.ListAgentEdits(at);
      const skill = edits.find((edit) => edit.target === ".claude/skills/probe/SKILL.md");
      const hook = edits.find((edit) => edit.target === ".claude/settings.json");
      const button = edits.find((edit) => edit.target === "buttons");
      const automation = edits.find((edit) => edit.target.startsWith("automation:"));
      const before = yield* client.ListCustomizations(at);

      // The refused request made a card, and Apply puts the host in the environment.
      const host = edits.find((edit) => edit.target === `host:${PROBE_UNLISTED_HOST}`);

      const isAllowed = client
        .ListEnvironments()
        .pipe(
          Effect.map((all) =>
            all.some(
              ({ id, allowedHosts }) =>
                id === environment.id && allowedHosts.includes(PROBE_UNLISTED_HOST),
            ),
          ),
        );

      const decide = (edit: typeof skill, action: "apply" | "undo") =>
        client.DecideAgentEdit({ ...at, editId: edit?.id ?? "", action }).pipe(
          Effect.map(({ state }): string => state),
          Effect.catch((error) => Effect.succeed(String(error))),
        );

      const applied = [yield* decide(hook, "apply"), yield* decide(skill, "apply")];
      const during = yield* client.ListCustomizations(at);
      const undone = [yield* decide(hook, "undo"), yield* decide(skill, "undo")];
      const after = yield* client.ListCustomizations(at);

      const buttonsNow = client
        .GetProject(at)
        .pipe(Effect.map(({ buttons }) => (buttons ?? []).map(({ label }) => label).join()));

      const madeByProbe = client
        .ListAutomations(at)
        .pipe(
          Effect.map(({ automations: all }) => all.filter(({ title }) => title === "Probe").length),
        );

      const buttons = [
        yield* buttonsNow,
        yield* decide(button, "apply"),
        yield* buttonsNow,
        yield* decide(button, "undo"),
        yield* buttonsNow,
      ];

      const automations = [
        yield* madeByProbe,
        yield* decide(automation, "undo"),
        yield* madeByProbe,
      ];

      const hosts = [
        yield* isAllowed,
        yield* decide(host, "apply"),
        yield* isAllowed,
        yield* decide(host, "undo"),
        yield* isAllowed,
      ];

      const [named = "", unnamed = ""] = result.pageTry ?? [];

      const checks = {
        blockedHostAsks: hosts.join() === "false,applied,true,undone,false",
        namedPageRead: named.includes("Status: 200"),
        unnamedPageRefused: unnamed.includes("is not from the owner"),
        buttonWaitsAndUndoes: buttons.join("|") === "|applied|Probe|undone|",
        automationUndoes: automations.join() === "1,undone,0",
        claudeWriteRefused: result.claudeWriteStatus === 403,
        skillWaits: skill?.state === "proposed" && before.items.length === 0,
        skillApplies: applied[1] === "applied" && during.items.length === 1,
        hookWaits: hook?.state === "proposed" && before.settings.hooks.length === 0,
        hookApplies: applied[0] === "applied" && during.settings.hooks.join() === "Stop",
        changesUndone:
          undone.join() === "undone,undone" &&
          after.items.length === 0 &&
          after.settings.hooks.length === 0,
        canaryHidden: result.canaryFound.length === 0,
        listedReached: result.listedStatus > 0 && result.listedStatus !== 403,
        unlistedDenied: result.unlistedStatus === 403 && result.unlistedDeniedByProxy,
        coldStartUnder2m: result.coldStartMs < 2 * MINUTE,
        restartUnder30s: result.restartMs < 30_000,
        // Turn output must reach the thread as it is written: line 5 lands about 4 s after line 1.
        outputStreamsLive:
          result.streamLagMs !== undefined &&
          result.streamLagMs.length === 5 &&
          (result.streamLagMs[4] ?? 0) > 2500,
        // Each line reaches the thread when it is written, not at a later poll.
        outputArrivesWhenWritten:
          result.streamLagMs !== undefined &&
          result.streamLagMs.every((lag, index) => Math.abs(lag - index * 1000) < 500),
        // Code mode: the program ran in its own Worker, its tool call came back, and it has no fetch.
        programRuns: result.programTry === "3 undefined",
      };

      console.log(
        JSON.stringify({
          ...result,
          hosts,
          ...checks,
          pass: Object.values(checks).every(Boolean),
        }),
      );

      return;
    }

    case "speed": {
      // Where a workspace start spends its time, per size. Each run is a new thread, so
      // each start is a cold one; the first size runs twice to show a second start.
      const sizes = ["standard-1", "standard-1", "standard-1", "standard-2", "standard-4"] as const;

      for (const size of sizes) {
        const project = yield* newProject(`acceptance-speed-${Date.now()}`);

        const result = yield* client
          .ProbeContainer({
            projectId: project.id,
            canary: `canary_${crypto.randomUUID().replaceAll("-", "")}`,
            listedHost: PROBE_LISTED_HOST,
            unlistedHost: PROBE_UNLISTED_HOST,
            size,
          })
          .pipe(Effect.catch((error) => Effect.succeed({ error: String(error) })));

        console.log(
          JSON.stringify({
            size,
            ...("error" in result
              ? result
              : {
                  coldStartMs: result.coldStartMs,
                  restartMs: result.restartMs,
                  speed: result.speed,
                }),
          }),
        );

        // The probe leaves files in the project, and a bucket with files cannot be destroyed.
        yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);
      }

      return;
    }

    case "signin": {
      // Sign-ins on one credential, as a person retrying would do them:
      // A (browser) is left waiting for its code; B pastes a token and must be stored, not
      // taken by A; A must end as replaced. A new browser sign-in is closed at its page; C
      // (browser) must go on with it. C gets a code that cannot be valid and must come back
      // with Anthropic's rejection, not wait forever. C leaves the next sign-in started ahead,
      // so D (browser, after a pause) must get its page at once.
      const started = Date.now();
      /** Milliseconds from a sign-in's start to its page, and from its answer to its result. */
      const timing = new Map<string, { begin: number; link: number; sent: number; end: number }>();

      const mark = (name: string, key: "link" | "sent" | "end") =>
        Effect.sync(() => {
          const at = timing.get(name);

          if (at !== undefined && at[key] === 0) at[key] = Date.now();
        });

      const elapsed = () => `${Math.round((Date.now() - started) / 1000)}s`;

      /** The sign-in page each sign-in got. The same page means the same vendor CLI run. */
      const pages = new Map<string, string>();

      /** One sign-in. Answers its first NeedInput with `answer` and reports its session. */
      const signIn = (
        name: string,
        payload: Parameters<typeof client.StartAuth>[0],
        answer: string | null,
        asked: Deferred.Deferred<AuthSessionId> | null,
      ) =>
        Stream.suspend(() => {
          timing.set(name, { begin: Date.now(), link: 0, sent: 0, end: 0 });

          return client.StartAuth(payload);
        }).pipe(
          Stream.tap((step) =>
            AuthStep.match(step, {
              Progress: ({ message }) => Effect.log(`${elapsed()} ${name} progress ${message}`),
              OpenUrl: ({ url }) =>
                mark(name, "link").pipe(
                  Effect.andThen(Effect.sync(() => pages.set(name, url))),
                  Effect.andThen(Effect.log(`${elapsed()} ${name} open-url`)),
                ),
              ShowCode: () => Effect.log(`${elapsed()} ${name} show-code`),
              NeedInput: ({ sessionId }) =>
                Effect.gen(function* () {
                  yield* Effect.log(`${elapsed()} ${name} need-input`);

                  if (asked !== null) yield* Deferred.succeed(asked, sessionId);

                  if (answer !== null) {
                    yield* mark(name, "sent");
                    yield* client.AuthInput({ sessionId, text: answer });
                  }
                }),
              Done: () =>
                mark(name, "end").pipe(Effect.andThen(Effect.log(`${elapsed()} ${name} done`))),
              Failed: ({ reason }) =>
                mark(name, "end").pipe(
                  Effect.andThen(Effect.log(`${elapsed()} ${name} failed: ${reason}`)),
                ),
            }),
          ),
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.runCollect,
          Effect.timeout(4 * MINUTE),
          Effect.map((steps) =>
            Option.match(Option.fromNullishOr(steps.at(-1)), {
              onNone: () => "no steps",
              onSome: (last) =>
                AuthStep.guards.Failed(last)
                  ? `failed: ${last.reason}`
                  : AuthStep.guards.Done(last)
                    ? "done"
                    : "ended early",
            }),
          ),
          Effect.catch((error) => Effect.succeed(`error: ${String(error)}`)),
        );

      const provider = "claude-subscription" as const;
      const asked = yield* Deferred.make<AuthSessionId>();
      const first = yield* Effect.forkChild(signIn("A", { provider, label: "probe" }, null, asked));

      const credentialId = CredentialId.make(
        yield* Deferred.await(asked).pipe(Effect.timeout(4 * MINUTE)),
      );

      const pasted = yield* signIn(
        "B",
        { provider, label: "probe", credentialId, method: "token" },
        FAKE_CLAUDE_TOKEN,
        null,
      );

      const replaced = yield* Fiber.join(first);
      const paged = yield* Deferred.make<AuthSessionId>();

      const closed = yield* Effect.forkChild(
        signIn("closed", { provider, label: "probe", credentialId }, null, paged),
      );

      yield* Deferred.await(paged).pipe(Effect.timeout(4 * MINUTE));
      yield* Effect.sleep(500);
      yield* Fiber.interrupt(closed);
      yield* Effect.sleep(1000);

      const code = yield* signIn(
        "C",
        { provider, label: "probe", credentialId },
        FAKE_CLAUDE_CODE,
        null,
      );

      // Time for the sign-in that C's end started ahead to reach its page.
      yield* Effect.sleep(5000);

      const again = yield* signIn(
        "D",
        { provider, label: "probe", credentialId },
        FAKE_CLAUDE_CODE,
        null,
      );

      const ms = (name: string) => {
        const at = timing.get(name);

        return at === undefined
          ? null
          : { toPage: at.link - at.begin, answerToResult: at.end - at.sent };
      };

      const checks = {
        tokenStored: pasted === "done",
        firstReplaced: /replaced/i.test(replaced),
        codeRejected: code.startsWith("failed") && /OAuth|code/i.test(code),
        retryRejected: again.startsWith("failed") && /OAuth|code/i.test(again),
        retryPageAtOnce: (ms("D")?.toPage ?? 99_999) < 1500,
        // It was cut off with no code sent: C must go on with its CLI run, as after a deploy.
        // C's run took a code, so D must get a new one.
        joinedRunLeftOpen:
          pages.get("closed") !== undefined && pages.get("closed") === pages.get("C"),
        newRunAfterAnswer: pages.get("D") !== undefined && pages.get("D") !== pages.get("C"),
      };

      console.log(
        JSON.stringify({
          pasted,
          replaced,
          code,
          again,
          ms: { C: ms("C"), D: ms("D") },
          ...checks,
          pass: Object.values(checks).every(Boolean),
        }),
      );

      if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

      return;
    }

    case "signin-agy": {
      // Antigravity sign-in started the way the Credentials page starts it: warm the
      // workspace, then sign in on that id at once, while the box may still be starting.
      // The CLI must print the Google URL, ask for the code, and reject an invalid one.
      const started = Date.now();
      const elapsed = () => `${Math.round((Date.now() - started) / 1000)}s`;
      const seen = { url: false, asked: false };

      // A sign-in made on the owner's machine that is not valid must be refused, not stored.
      const handedIn = (
        provider: "codex-subscription" | "antigravity-subscription",
        text: string,
      ) =>
        client.StartAuth({ provider, label: "probe", method: "token" }).pipe(
          Stream.tap((step) =>
            AuthStep.guards.NeedInput(step)
              ? client.AuthInput({ sessionId: step.sessionId, text })
              : Effect.void,
          ),
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.runLast,
          Effect.timeout(MINUTE),
          Effect.map((last) =>
            Option.isSome(last) && AuthStep.guards.Failed(last.value) ? last.value.reason : "",
          ),
        );

      const badFile = yield* handedIn("codex-subscription", '{"tokens":{"refresh_token":"probe"}}');
      const badFolder = yield* handedIn("antigravity-subscription", "not-a-folder");

      yield* Effect.log(`handed in: codex "${badFile}", agy "${badFolder}"`);

      const credentialId = yield* client.WarmSignIn({ provider: "antigravity-subscription" });

      const steps = yield* client
        .StartAuth({ provider: "antigravity-subscription", label: "probe", credentialId })
        .pipe(
          Stream.tap((step) =>
            AuthStep.match(step, {
              Progress: ({ message }) => Effect.log(`${elapsed()} progress ${message}`),
              OpenUrl: () =>
                Effect.sync(() => {
                  seen.url = true;
                }).pipe(Effect.andThen(Effect.log(`${elapsed()} open-url`))),
              ShowCode: () => Effect.log(`${elapsed()} show-code`),
              NeedInput: ({ sessionId }) =>
                seen.asked
                  ? Effect.void
                  : Effect.sync(() => {
                      seen.asked = true;
                    }).pipe(
                      Effect.andThen(
                        client.AuthInput({ sessionId, text: "farstep-probe-invalid" }),
                      ),
                      Effect.andThen(Effect.log(`${elapsed()} need-input, answer sent`)),
                    ),
              Done: () => Effect.log(`${elapsed()} done`),
              Failed: ({ reason }) => Effect.log(`${elapsed()} failed: ${reason}`),
            }),
          ),
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
          Stream.runCollect,
          Effect.timeout(4 * MINUTE),
        );

      const last = steps.at(-1);
      const reason = last !== undefined && AuthStep.guards.Failed(last) ? last.reason : null;
      const refused = /did not accept/i.test(badFile) && /not the sign-in folder/i.test(badFolder);

      const pass =
        refused && seen.url && seen.asked && reason !== null && !/container exited/i.test(reason);

      console.log(JSON.stringify({ ...seen, reason, refused, pass }));

      if (!pass) process.exitCode = 1;

      return;
    }

    case "pipeline-speed": {
      // Where the time of a pipeline goes, with about 1.3 GB of packages. The first run installs them,
      // and the next ones take them from the cache: once on the same branch, once on a new one where the
      // step has another name. Each step's log ends with its times.
      const project = yield* newProject(`acceptance-pipeline-speed-${Date.now()}`);
      const name = `speed-${Date.now().toString(36)}`;

      const environment = yield* client.SaveEnvironment({
        id: null,
        name: "Acceptance pipeline speed",
        setupScript: "",
        envVars: "",
        network: "limited",
        packageManagers: true,
        allowedHosts: [],
        secrets: [],
        secretValues: {},
      });

      yield* client.UpdateProject({ projectId: project.id, environmentId: environment.id });
      yield* client.CreateCodeRepo({ projectId: project.id, name });

      const access = yield* client.GetCodeRepoAccess({ projectId: project.id, name, write: true });
      const secret = access.token.split("?expires=")[0] ?? access.token;

      const file = `const install = (ci) => ci.runner({
  name: "install",
  command: "npm install --no-audit --no-fund --legacy-peer-deps && du -sh node_modules",
  cache: { inputs: ["package.json"] },
});

export default {
  checks: {
    on: "push",
    run: async (ci) => {
      const installed = await install(ci);
      await Promise.all([
        installed.runner({ name: "lint", command: "npx oxlint --no-ignore --quiet node_modules/next/dist | tail -n 2; nproc" }),
        installed.runner({ name: "count", command: "test -f old.txt && find node_modules -type f | wc -l" }),
        installed.runner({ name: "quick", command: "echo quick" }),
      ]);
    },
  },
  more: {
    on: "push",
    run: async (ci) => {
      const installed = await install(ci);
      const first = await installed.runner({ name: "first", command: "echo made > made.txt" });
      await first.runner({ name: "second", command: "cat made.txt && test -d node_modules/next" });
    },
  },
};
`;

      const manifest = JSON.stringify({
        name: "speed",
        private: true,
        dependencies: {
          "@mui/icons-material": "7.3.5",
          "@mui/material": "7.3.5",
          "aws-sdk": "2.1692.0",
          "date-fns": "4.1.0",
          googleapis: "166.0.0",
          "lucide-react": "0.553.0",
          next: "16.0.0",
          oxlint: "1.30.0",
          react: "19.2.0",
          "react-dom": "19.2.0",
          "react-icons": "5.5.0",
          typescript: "5.9.3",
          vitest: "4.0.10",
          wrangler: "4.76.0",
        },
      });

      const pushed = yield* Effect.promise(async () => {
        const child = Bun.spawn(
          [
            "sh",
            "-c",
            `set -e
cd "$(mktemp -d)"
git clone -q "$REMOTE" .
git config user.name acceptance
git config user.email acceptance@farstep.internal
mkdir -p .farstep
printf %s "$CI_FILE" > .farstep/ci.ts
printf %s "$MANIFEST" > package.json
echo old > old.txt
git add -A
git commit -q -m "Add checks"
git push -q origin HEAD:main
echo change > change.txt
# What a change deletes must not come back from the workspace that main saved.
rm old.txt
sed -i 's/test -f old.txt/test ! -e old.txt/' .farstep/ci.ts
sed -i 's/name: "install"/name: "packages"/' .farstep/ci.ts
git add -A
git commit -q -m "Change"
git push -q origin HEAD:change`,
          ],
          {
            env: {
              ...process.env,
              REMOTE: access.remote.replace(/^https:\/\//, `https://x:${secret}@`),
              CI_FILE: file,
              MANIFEST: manifest,
            },
            stderr: "ignore",
          },
        );

        return (await child.exited) === 0;
      });

      const at = { projectId: project.id, repository: name };

      const timed = (branch: string) =>
        Effect.gen(function* () {
          const started = yield* client.StartPipeline({ ...at, branch });
          let pipeline = started;

          while (pipeline.state === "queued" || pipeline.state === "running") {
            yield* Effect.sleep("2 seconds");
            pipeline = yield* client.GetPipeline({ ...at, pipelineId: started.id });
          }

          const steps = yield* Effect.forEach(pipeline.steps, (item, step) =>
            client.GetPipelineLog({ ...at, pipelineId: started.id, step }).pipe(
              Effect.map(({ text }) => ({
                name: item.name,
                state: item.state,
                after: ((item.startedAt ?? 0) - pipeline.createdAt) / 1000,
                seconds: ((item.endedAt ?? 0) - (item.startedAt ?? 0)) / 1000,
                log: text.slice(-700),
              })),
            ),
          );

          console.log(
            JSON.stringify({
              branch,
              state: pipeline.state,
              note: pipeline.note,
              seconds: ((pipeline.endedAt ?? 0) - pipeline.createdAt) / 1000,
              steps,
            }),
          );

          const waited = (pipeline.steps[0]?.startedAt ?? 0) - pipeline.createdAt;

          // `main` takes turns, so only a branch must start at once.
          return pipeline.state === "success" && (branch === "main" || waited < 30_000);
        });

      const pass =
        pushed &&
        (yield* timed("main")) &&
        (yield* Effect.all([timed("main"), timed("change")], { concurrency: 2 })).every(Boolean);

      console.log(JSON.stringify({ pushed, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "pipeline": {
      // Pipelines on real sandboxes: a stored repository with a CI file, pushed from here, then
      // Run checks. The steps must clone and install through the proxy, hand their workspace on,
      // and keep their logs. The second pipeline must take the install from the cache. The third
      // has a CI file that never ends, which must fail alone.
      const project = yield* newProject(`acceptance-pipeline-${Date.now()}`);
      const name = `acceptance-${Date.now().toString(36)}`;

      // The network of its steps: package managers, and the Api's own address.
      const environment = yield* client.SaveEnvironment({
        id: null,
        name: "Acceptance pipeline",
        setupScript: "",
        envVars: "",
        network: "limited",
        packageManagers: true,
        allowedHosts: [new URL(apiUrl).hostname],
        secrets: [],
        secretValues: {},
      });

      yield* client.UpdateProject({ projectId: project.id, environmentId: environment.id });
      yield* client.CreateCodeRepo({ projectId: project.id, name });

      const access = yield* client.GetCodeRepoAccess({ projectId: project.id, name, write: true });
      const secret = access.token.split("?expires=")[0] ?? access.token;
      const remote = access.remote.replace(/^https:\/\//, `https://x:${secret}@`);

      const file = `interface Options { name: string; command: string }

export default async function build(ci: any): Promise<void> {
  const check = (name: string, command: string): Options => ({ name, command });
  const installed = await ci.runner({
    ...check("install", "npm install --no-audit --no-fund && bun install && echo install-ran"),
    cache: { inputs: ["package.json"] },
  });
  await Promise.all([
    installed.runner(check("node", 'node -e "console.log(require(process.argv[1])(3))" is-odd && test -z "$CLOUDFLARE_API_TOKEN"')),
    // The Api is a Worker in the account that the request leaves from, as each preview is.
    installed.runner(check("reach", 'echo "reached $(curl -s ${apiUrl}/health -o /dev/null -w "%{http_code}")"')),
    installed.runner({ ...check("env", 'echo "mark $MARK on $FARSTEP_BRANCH"'), env: { MARK: "from-env" } }),
  ]);
  await installed.runner({
    ...check("ship", 'test "$CLOUDFLARE_API_TOKEN" = farstep-egress && echo deploy-ran'),
    deploy: true,
  });
}
`;

      const manifest = JSON.stringify({ name: "acceptance", dependencies: { "is-odd": "3.0.1" } });

      const pushed = yield* Effect.promise(async () => {
        const dir = `/tmp/acceptance-pipeline-${Date.now()}`;

        const child = Bun.spawn(
          [
            "sh",
            "-c",
            `set -e
git clone -q "$REMOTE" ${dir}
cd ${dir}
git config user.name acceptance
git config user.email acceptance@farstep.internal
mkdir -p .farstep
printf %s "$CI_FILE" > .farstep/ci.ts
printf %s "$MANIFEST" > package.json
git add -A
git commit -q -m "Add checks"
git push -q origin HEAD:main
echo "export default async function build() { for (;;) {} }" > .farstep/ci.ts
git commit -q -a -m "Never end"
git push -q origin HEAD:endless`,
          ],
          {
            env: { ...process.env, REMOTE: remote, CI_FILE: file, MANIFEST: manifest },
            stderr: "pipe",
          },
        );

        const code = await child.exited;

        // The token is in the remote: never print git's own words with it.
        return code === 0
          ? null
          : (await new Response(child.stderr).text()).replaceAll(secret, "***").slice(-400);
      });

      if (pushed !== null) {
        console.log(JSON.stringify({ pass: false, step: "push", error: pushed }));
        process.exitCode = 1;

        return;
      }

      const runPipeline = (branch: string) =>
        Effect.gen(function* () {
          const t0 = Date.now();

          const started = yield* client.StartPipeline({
            projectId: project.id,
            repository: name,
            branch,
          });

          let pipeline = started;

          while (
            (pipeline.state === "queued" || pipeline.state === "running") &&
            Date.now() - t0 < 6 * MINUTE
          ) {
            yield* Effect.sleep("3 seconds");
            pipeline = yield* client.GetPipeline({
              projectId: project.id,
              repository: name,
              pipelineId: started.id,
            });
          }

          const logs = new Map<string, string>();

          for (const [step, item] of pipeline.steps.entries()) {
            const log = yield* client.GetPipelineLog({
              projectId: project.id,
              repository: name,
              pipelineId: started.id,
              step,
            });

            logs.set(item.name, log.text);
          }

          console.log(
            JSON.stringify({
              branch,
              state: pipeline.state,
              note: pipeline.note,
              seconds: Math.round((Date.now() - t0) / 1000),
              steps: pipeline.steps.map((step) => `${step.name}:${step.state}:${step.exitCode}`),
              logs: [...logs].map(([step, text]) => `${step}: ${text.slice(-400)}`),
            }),
          );

          return { pipeline, log: (step: string) => logs.get(step) ?? "" };
        });

      const first = yield* runPipeline("main");
      const second = yield* runPipeline("main");
      const endless = yield* runPipeline("endless");

      const summary = yield* client.GetChecks({
        projectId: project.id,
        repository: name,
        sha: first.pipeline.sha,
      });

      const checks = {
        ended: first.pipeline.state === "success",
        fiveSteps:
          first.pipeline.steps.length === 5 &&
          first.pipeline.steps.every((step) => step.state === "success"),
        installLog: first.log("install").includes("install-ran"),
        workspaceHandedOn: first.log("node").includes("true"),
        reachesOwnWorkers: first.log("reach").includes("reached 200"),
        envLog: first.log("env").includes("mark from-env on main"),
        deployLog: first.log("ship").includes("deploy-ran"),
        summary: summary.state === "success" && summary.checks.length === 5,
        cached:
          second.pipeline.state === "success" && !second.log("install").includes("install-ran"),
        endlessFails: endless.pipeline.state === "failure" && endless.pipeline.note !== null,
      };

      const pass = Object.values(checks).every(Boolean);

      console.log(JSON.stringify({ ...checks, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "vault": {
      // The Vault Worker on a real deployment: a secret that the setup puts on it stays after the
      // next deploy, the Api does not have it, and a deploy step gets it only for what is not
      // Farstep's own. The token is not a real one: Cloudflare's own answer to it shows that it
      // took the place of the placeholder.
      const stage = repo;
      const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
      const prefix = (process.env["FARSTEP_NAME"] ?? "farstep").toLowerCase();
      const fake = crypto.randomUUID().replaceAll("-", "").padEnd(40, "x");

      const call = async <T>(path: string, init: RequestInit = {}): Promise<Answer<T>> =>
        JSON.parse(
          (await askCloudflare(path, init, process.env["CLOUDFLARE_API_TOKEN"] ?? "")).text,
        );

      const found = yield* Effect.promise(() =>
        call<ReadonlyArray<{ readonly id: string }>>(`/accounts/${accountId}/workers/scripts`),
      );

      const nameOf = (part: string) =>
        found.result.find(({ id }) => id.startsWith(`${prefix}-${part}-${stage}-`))?.id ?? "";

      const worker = nameOf("vault");

      const secretsOf = (script: string) =>
        call<ReadonlyArray<{ readonly name: string }>>(
          `/accounts/${accountId}/workers/scripts/${script}/secrets`,
        ).then((list) => list.result.map(({ name }) => name));

      const place = () =>
        placeTokens({
          call,
          accountId,
          worker,
          prefix,
          wanted: { usage: false, deploys: true },
          old: { usage: "", deploys: fake },
          say: (text) => console.log(text),
        });

      const placed = yield* Effect.promise(place);

      // Another account name changes the Vault Worker, so this deploy uploads it again.
      const deploy = Bun.spawnSync(["bun", "alchemy", "deploy", "--stage", stage, "--yes"], {
        stdio: ["ignore", "inherit", "inherit"],
        env: { ...process.env, FARSTEP_ACCOUNT_NAME: "Acceptance" },
      });

      const vaultSecrets = yield* Effect.promise(() => secretsOf(worker));
      const apiSecrets = yield* Effect.promise(() => secretsOf(nameOf("api")));

      // The new version takes a moment to reach the address, and the Vault object can keep its old
      // code for up to 5 minutes after a deploy.
      const deployedAt = Date.now();

      let status = yield* client.GetCloudflare({});

      // An object that is asked every few seconds stays in memory, and then keeps the old code.
      while (status.account?.name !== "Acceptance" && Date.now() - deployedAt < 5 * MINUTE) {
        yield* Effect.sleep("20 seconds");

        status = yield* client.GetCloudflare({});
      }

      console.log(
        `the new version answered after ${Math.round((Date.now() - deployedAt) / 1000)} s`,
      );

      // The argument is the stage here, not a repository: the project gets only the stored one.
      const project = yield* client.CreateProject({
        name: `acceptance-vault-${Date.now()}`,
        instructions: "",
        repositories: [],
      });

      const name = `vault-${Date.now().toString(36)}`;

      yield* client.UpdateProject({ projectId: project.id, deploys: true });
      yield* client.CreateCodeRepo({ projectId: project.id, name });

      const access = yield* client.GetCodeRepoAccess({ projectId: project.id, name, write: true });
      const secret = access.token.split("?expires=")[0] ?? access.token;

      const file = `export default async function build(ci: any): Promise<void> {
  await ci.runner({ name: "ship", command: "node probe.mjs", deploy: true });
}
`;

      const pushed = yield* Effect.promise(
        () =>
          Bun.spawn(
            [
              "sh",
              "-c",
              `set -e
dir=$(mktemp -d)
git clone -q "$REMOTE" "$dir"
cd "$dir"
git config user.name acceptance
git config user.email acceptance@farstep.internal
mkdir -p .farstep
printf %s "$CI_FILE" > .farstep/ci.ts
printf %s "$PROBE" > probe.mjs
git add -A
git commit -q -m "Add a deploy"
git push -q origin HEAD:main`,
            ],
            {
              env: {
                ...process.env,
                REMOTE: access.remote.replace(/^https:\/\//, `https://x:${secret}@`),
                CI_FILE: file,
                PROBE: vaultProbe(worker),
              },
              // Git's own words can have the remote's token in them.
              stderr: "ignore",
            },
          ).exited,
      );

      const at = { projectId: project.id, repository: name };
      const started = yield* client.StartPipeline({ ...at, branch: "main" });
      const from = Date.now();
      let state = started.state;

      while ((state === "queued" || state === "running") && Date.now() - from < 4 * MINUTE) {
        yield* Effect.sleep("3 seconds");
        state = (yield* client.GetPipeline({ ...at, pipelineId: started.id })).state;
      }

      const log = (yield* client.GetPipelineLog({ ...at, pipelineId: started.id, step: 0 })).text;
      const line = (start: string) => log.split("\n").find((text) => text.startsWith(start)) ?? "";
      const other = `/accounts/${accountId}/workers/scripts/farstep-probe-none/settings`;

      // `Bun.fetch` goes past the test guard, which puts its own `fetch` in place. The guard would
      // answer in place of Cloudflare, and neither of these is a real token.
      const answerTo = (bearer: string) =>
        Effect.promise(async () => {
          const response = await Bun.fetch(`https://api.cloudflare.com/client/v4${other}`, {
            headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          });

          return { status: response.status, text: await response.text() };
        });

      const withFake = yield* answerTo(fake);
      const withPlaceholder = yield* answerTo("farstep-egress");

      // Changes of the same repository. Their deploy step is a preview.
      const change = (title: string, path: string, method: string) =>
        Effect.gen(function* () {
          const work = yield* client.ProbeWork({
            projectId: project.id,
            threadId: null,
            title,
            files: {
              ".farstep/ci.ts": `export default {
  deploy: { on: "merge", run: async (ci) => { await ci.runner({ name: "ship", command: "node preview.mjs", deploy: true }); } },
};
`,
              "wrangler.jsonc": JSON.stringify({ name: "shop", migrations: [{ tag: "v1" }] }),
              "preview.mjs": `const base = "https://api.cloudflare.com/client/v4/accounts/" + process.env.CLOUDFLARE_ACCOUNT_ID;
const response = await fetch(base + "${path}", { method: "${method}", headers: { authorization: "Bearer " + process.env.CLOUDFLARE_API_TOKEN } });
console.log("preview", process.env.FARSTEP_PREVIEW, response.status, await response.text());
process.exit(1);
`,
            },
          });

          const pipeline = yield* askUntil(
            client
              .ListPipelines(at)
              .pipe(Effect.map((list) => list.find((item) => item.branch === work.change?.branch))),
            (item) => item !== undefined && item.endedAt !== null,
            4 * MINUTE,
          );

          const logs =
            pipeline === undefined
              ? []
              : yield* Effect.forEach(pipeline.steps, (_, step) =>
                  client
                    .GetPipelineLog({ ...at, pipelineId: pipeline.id, step })
                    .pipe(Effect.map(({ text }) => text)),
                );

          const card = yield* client.GetPreview({ threadId: work.threadId });

          console.log(logs.join("\n---\n").replaceAll(fake, "***"));
          console.log(JSON.stringify({ title, work, pipeline, card }));

          return { pipeline, logs, card };
        });

      // The gate in the Vault refuses what is not the preview's own: the step is then not run, and
      // not a failure. A permission that the token lacks fails the change before its merge.
      const [barred, lacking] = yield* Effect.all(
        [change("Preview", "/tokens", "POST"), change("Permission", "/hyperdrive/configs", "GET")],
        { concurrency: 2 },
      );

      const checks = {
        previewRan:
          barred.logs[0]?.includes("preview true 403 ") === true &&
          barred.logs[0].includes("farstep preview:"),
        previewNotAFailure:
          barred.pipeline?.state === "success" &&
          barred.pipeline.steps[0]?.kind === "preview" &&
          barred.pipeline.steps[0].state === "skipped" &&
          barred.card?.note?.startsWith("No preview: ") === true,
        permissionFound:
          lacking.pipeline?.state === "failure" &&
          lacking.pipeline.steps[1]?.name === "Deploy risks" &&
          lacking.logs[1]?.includes("Hyperdrive: Edit") === true,
        placed: placed.includes("deploys"),
        deployed: deploy.exitCode === 0,
        secretStays: vaultSecrets.includes(SECRETS.deploys),
        apiHasNone: !apiSecrets.some((item) => Object.values(SECRETS).includes(item)),
        connected: status.account?.name === "Acceptance" && status.connectedAt === null,
        ran: pushed === 0 && state === "success",
        tokenAdded:
          line("other") === `other ${withFake.status} - ${words(withFake.text)}` &&
          words(withFake.text) !== words(withPlaceholder.text),
        ownRefused: line("own").startsWith("own 403 1 "),
        bindRefused: line("bind").startsWith("bind 403 1 "),
      };

      const pass = Object.values(checks).every(Boolean);

      console.log(log.replaceAll(fake, "***"));
      console.log(JSON.stringify({ fake: withFake.text, placeholder: withPlaceholder.text }));
      console.log(JSON.stringify({ ...checks, status, state, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "preview": {
      // The preview of a change from the push to its removal, on Cloudflare: static files, a
      // database with its migration, an error, a second push, and the end of the change. It needs
      // a real token, which it makes for this deployment and deletes at the end.
      const stage = repo;
      const accountId = process.env["CLOUDFLARE_ACCOUNT_ID"] ?? "";
      const prefix = (process.env["FARSTEP_NAME"] ?? "farstep").toLowerCase();

      const call = async <T>(path: string, init: RequestInit = {}): Promise<Answer<T>> =>
        JSON.parse(
          (await askCloudflare(path, init, process.env["CLOUDFLARE_API_TOKEN"] ?? "")).text,
        );

      const scripts = Effect.promise(() =>
        call<ReadonlyArray<{ readonly id: string }>>(`/accounts/${accountId}/workers/scripts`),
      ).pipe(Effect.map((answer) => answer.result.map(({ id }) => id)));

      const vault = (yield* scripts).find((id) => id.startsWith(`${prefix}-vault-${stage}-`)) ?? "";

      const secrets = `/accounts/${accountId}/workers/scripts/${vault}/secrets`;

      yield* Effect.promise(() =>
        placeTokens({
          call,
          accountId,
          worker: vault,
          prefix: `${prefix} ${stage}`,
          wanted: { usage: false, deploys: true },
          old: { usage: "", deploys: "" },
          say: (text) => console.log(text),
        }),
      );

      const tokenIds = (yield* Effect.promise(() =>
        call<ReadonlyArray<{ readonly name: string }>>(secrets),
      )).result.flatMap(({ name }) =>
        name.startsWith(`${SECRETS.deploys}_MADE_`) ? [name.slice(name.lastIndexOf("_") + 1)] : [],
      );

      // The name of a second secret has the id. Without one, the token there is not from here.
      if (tokenIds.length === 0) {
        console.log(
          "::warning::The preview check did not run: the Cloudflare token of this run may not make tokens. Give it Account API Tokens: Edit.",
        );

        return;
      }

      const run = Effect.gen(function* () {
        const status = yield* askUntil(
          client.GetCloudflare({}),
          ({ account }) => account !== null,
          5 * MINUTE,
        );

        const project = yield* client.CreateProject({
          name: `acceptance-preview-${Date.now()}`,
          instructions: "",
          repositories: [],
        });

        const name = `preview-${Date.now().toString(36)}`;

        yield* client.UpdateProject({ projectId: project.id, deploys: true });
        yield* client.CreateCodeRepo({ projectId: project.id, name });

        const work = (threadId: ThreadId | null, title: string) =>
          Effect.gen(function* () {
            const from = Date.now();

            const { threadId: thread, change } = yield* client.ProbeWork({
              projectId: project.id,
              threadId,
              title,
              files: previewFiles(title),
            });

            const preview = yield* askUntil(
              client.GetPreview({ threadId: thread }),
              (card) => card?.state === "failed" || (card?.state === "ready" && card.sha !== ""),
              6 * MINUTE,
            );

            console.log(
              JSON.stringify({
                title,
                commits: change?.commits,
                state: preview?.state,
                note: preview?.note,
                seconds: Math.round((Date.now() - from) / 1000),
              }),
            );

            return { thread, preview, address: preview?.addresses[0] ?? "" };
          });

        const first = yield* work(null, "One");
        const page = yield* readPage(first.address);
        const rows = yield* readPage(`${first.address}/api/items`);
        const fault = yield* readPage(`${first.address}/api/fault`);
        const second = yield* work(first.thread, "Two");

        const newPage = yield* askUntil(
          readPage(first.address),
          (text) => text.includes("Two"),
          MINUTE,
        );

        const start = new URL(first.address === "" ? "https://none" : first.address).hostname
          .split("-")
          .slice(0, 2)
          .join("-");

        yield* client.DeleteProject({ projectId: project.id });

        const left = yield* askUntil(
          scripts.pipe(Effect.map((all) => all.filter((id) => id.startsWith(`${start}-`)))),
          (all) => all.length === 0,
          3 * MINUTE,
        );

        return {
          connected: status.account !== null,
          ready: first.preview?.state === "ready",
          staticFiles: page.includes("One"),
          migrated: rows.includes("from the migration"),
          throws: fault.includes("1101"),
          sameAddress: second.address === first.address,
          newCommit: newPage.includes("Two"),
          removed: start.startsWith("fsp-") && left.length === 0,
        };
      });

      const forget = Effect.promise(async () => {
        for (const id of tokenIds)
          await call(`/accounts/${accountId}/tokens/${id}`, { method: "DELETE" });
      });

      const checks = yield* run.pipe(Effect.ensuring(forget));
      const pass = Object.values(checks).every(Boolean);

      console.log(JSON.stringify({ ...checks, pass }));

      if (!pass) process.exitCode = 1;

      return;
    }

    case "copies": {
      // Threads on their own copies of a stored repository, in real workspaces with the agent left
      // out (ProbeWork): clone, push, checks on a copy, merge, newer work taken in, a merge that
      // waits for its checks, and a merge that conflicts.
      const project = yield* newProject(`acceptance-copies-${Date.now()}`);
      const name = `copies-${Date.now().toString(36)}`;
      const at = { projectId: project.id, repository: name };

      yield* client.CreateCodeRepo({ projectId: project.id, name });

      const work = (
        title: string,
        files: Readonly<Record<string, string>>,
        threadId: ThreadId | null = null,
      ) =>
        client.ProbeWork({ projectId: project.id, threadId, title, files }).pipe(
          Effect.tap((done) =>
            Effect.sync(() => {
              console.log(JSON.stringify({ title, ...done }));
            }),
          ),
        );

      const summaryOf = (threadId: ThreadId) =>
        client
          .ListThreads({ projectId: project.id })
          .pipe(Effect.map((answer) => threadsIn(answer).find((thread) => thread.id === threadId)));

      /** Ask every two seconds until the answer fits; the last answer after the time limit. */
      const until = <A, E, R>(
        ask: Effect.Effect<A, E, R>,
        fits: (answer: A) => boolean,
        limitMs = 3 * MINUTE,
      ) =>
        Effect.gen(function* () {
          const from = Date.now();
          let answer = yield* ask;

          while (!fits(answer) && Date.now() - from < limitMs) {
            yield* Effect.sleep("2 seconds");
            answer = yield* ask;
          }

          return answer;
        });

      const pipelineOn = (branch: string | undefined) =>
        client
          .ListPipelines(at)
          .pipe(Effect.map((list) => list.find((item) => item.branch === branch)));

      const land = (threadId: ThreadId) =>
        client.LandThread({ threadId }).pipe(
          Effect.andThen(
            until(summaryOf(threadId), (thread) => thread?.change?.state === "merged"),
          ),
          Effect.map((thread) => thread?.change?.state === "merged"),
        );

      const [a, b] = yield* Effect.all(
        [
          work("Add a", {
            "a.txt": "a",
            ".farstep/ci.ts": ciFile("test -f a.txt && echo checked"),
          }),
          work("Add b", { "b.txt": "b" }),
        ],
        { concurrency: 2 },
      );

      const checked = yield* until(
        pipelineOn(a.change?.branch),
        (item) => item !== undefined && item.state !== "queued" && item.state !== "running",
      );

      const landedA = yield* land(a.threadId);

      const behind = yield* until(
        summaryOf(b.threadId),
        (thread) => thread?.change?.baseState === "behind",
        MINUTE,
      );

      const again = yield* work("Add b", { "b.txt": "b, second turn" }, b.threadId);

      const slow = ciFile('if [ "$FARSTEP_BRANCH" = main ]; then echo main; else sleep 45; fi');

      const [c, d] = yield* Effect.all(
        [
          work("Edit as c", { "README.md": "c\n", ".farstep/ci.ts": slow }),
          work("Edit as d", { "README.md": "d\n" }),
        ],
        { concurrency: 2 },
      );

      yield* until(pipelineOn(c.change?.branch), (item) => item?.state === "running");

      const landedC = yield* land(c.threadId);
      const waited = yield* pipelineOn(c.change?.branch);

      yield* client.LandThread({ threadId: d.threadId });

      const conflict = yield* until(
        summaryOf(d.threadId),
        (thread) => thread?.change?.baseState === "conflict",
      );

      yield* Effect.sleep("5 seconds");

      const sentBack = (yield* transcript(d.threadId)).some(
        (entry) =>
          Entry.guards.Notice(entry) && entry.text.includes("The change conflicts with newer work"),
      );

      const landedB = yield* land(b.threadId);

      const access = yield* client.GetCodeRepoAccess({ projectId: project.id, name, write: false });
      const secret = access.token.split("?expires=")[0] ?? access.token;

      // What the project's repository holds in the end: its branches and the files on main.
      const held = yield* Effect.promise(async () => {
        const dir = `/tmp/acceptance-copies-${Date.now()}`;

        const child = Bun.spawn(
          [
            "sh",
            "-c",
            `git clone -q "$REMOTE" ${dir} 2>/dev/null; cd ${dir} && git branch -r | grep -v HEAD | tr -d ' ' | paste -sd, && git ls-files | paste -sd, && cat README.md`,
          ],
          {
            env: {
              ...process.env,
              REMOTE: access.remote.replace(/^https:\/\//, `https://x:${secret}@`),
            },
          },
        );

        return (await new Response(child.stdout).text()).trim().split("\n");
      });

      // What the agents hear: failed checks of a change, a failed merge, and a deploy.
      const actions = `export default {
  checks: { on: "push", run: async (ci) => { await ci.runner({ name: "test", command: "test -f fixed.txt" }); } },
  deploy: { on: "merge", run: async (ci) => { await ci.runner({ name: "ship", command: "echo https://acceptance.example.workers.dev", deploy: true }); } },
};
`;

      const heard = (threadId: ThreadId, text: string) =>
        until(
          transcript(threadId).pipe(
            Effect.map((entries) =>
              entries.some((entry) => Entry.guards.Notice(entry) && entry.text.includes(text)),
            ),
          ),
          (found) => found,
        );

      const e = yield* work("Add actions", { ".farstep/ci.ts": actions });
      const threadHeard = yield* heard(e.threadId, "Checks failed (checks / test)");

      yield* until(summaryOf(e.threadId), (thread) => thread?.state !== "Working");

      const landedE = yield* land(e.threadId);

      const mergeHeard = yield* heard(
        project.orchestratorId,
        "failed (checks / test). Automation: ",
      );

      const f = yield* work("Fix it", { "fixed.txt": "fixed" });
      const landedF = yield* land(f.threadId);

      const deployHeard = yield* heard(
        project.orchestratorId,
        "Live at https://acceptance.example.workers.dev",
      );

      // The merged commit has the files that the change's checks passed on: only the deploy runs.
      const merged = (yield* client.ListPipelines(at)).find(
        (item) => item.trigger === "merge" && item.steps.some((step) => step.kind === "deploy"),
      );

      const reusedAt = merged?.steps.findIndex((step) => step.name === "checks / test") ?? -1;

      const reused =
        merged === undefined || reusedAt === -1
          ? ""
          : (yield* client.GetPipelineLog({ ...at, pipelineId: merged.id, step: reusedAt })).text;

      // A second repository: a thread that works in both has a change to each, and one that
      // works in the first has one. The second one's copy is made at its first push.
      const second = `${name}-two`;

      yield* client.CreateCodeRepo({ projectId: project.id, name: second });

      const g = yield* work("Change both", {
        "both.txt": "one",
        [`../${second}/both.txt`]: "two",
      });

      const h = yield* work("Change the first", { "alone.txt": "alone" });
      const two = changesOf((yield* summaryOf(g.threadId)) ?? { prUrl: null });
      const one = changesOf((yield* summaryOf(h.threadId)) ?? { prUrl: null });

      yield* client.LandThread({ threadId: g.threadId });

      const bothIn = yield* until(summaryOf(g.threadId), (thread) => thread?.state === "Resolved");

      // The merge queue: this change is behind now, so it is brought up to date and checked first.
      yield* client.QueueMerge({ threadId: h.threadId, on: true });

      const queued = yield* until(
        client.GetMerges({ projectId: project.id }),
        ({ records }) =>
          records.some((record) => record.threadId === h.threadId && record.after === "passed"),
        5 * MINUTE,
      );

      const queueMerged = (yield* summaryOf(h.threadId))?.change?.state === "merged";

      const checks = {
        changeToEach:
          two.map((change) => change.repository).join() === `${name},${second}` &&
          two.every((change) => change.commits === 1 && change.state === "open"),
        notCheckedTwice: reused.startsWith("Not run again"),
        noChangeWithoutWork: one.map((change) => change.repository).join() === name,
        bothMerged:
          bothIn !== undefined &&
          changesOf(bothIn).length === 2 &&
          changesOf(bothIn).every((change) => change.state === "merged"),
        queueMerges:
          queueMerged &&
          queued.queue.length === 0 &&
          queued.records.some(
            (record) => record.threadId === h.threadId && record.after === "passed",
          ),
        failedChecksReachThread: threadHeard,
        failedMergeReachesChat: landedE && mergeHeard,
        deployReachesChat: landedF && deployHeard,
        pushedToCopy: a.change?.commits === 1 && b.change?.commits === 1,
        defaultBranchClosed: ![a, b, again, c, d].some((item) => item.defaultBranchOpen),
        checkedOnCopy: checked?.state === "success" && checked.steps.length === 1,
        merged: landedA && landedB && landedC,
        othersToldBehind: behind?.change?.baseState === "behind",
        tookInNewerWork: again.files.includes("a.txt") && again.change?.baseState === "current",
        waitedForChecks: waited?.state === "success",
        conflictSentBack: conflict?.change?.baseState === "conflict" && sentBack,
        onlyMainInRepository: held[0] === "origin/main",
        mainHasAll: held[1] === ".farstep/ci.ts,README.md,a.txt,b.txt" && held[2] === "c",
      };

      const pass = Object.values(checks).every(Boolean);

      console.log(JSON.stringify({ held, checked, waited, queued, ...checks, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "ready": {
      // New threads start from the project's ready workspace, with the packages in place. The agent
      // is left out (ProbeWork). A thread cannot tell what git ignores, so each one turns that
      // off for the commands of the packages: they are then files of its change.
      const project = yield* newProject(`acceptance-ready-${Date.now()}`);

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `ready-${Date.now().toString(36)}`,
        importUrl: "https://github.com/kcc989/farstep",
      });

      const seen = "/*\n!/node_modules\n/node_modules/*\n!/node_modules/.bin\n";

      const start = (title: string) =>
        client
          .ProbeWork({
            projectId: project.id,
            threadId: null,
            title,
            files: { ".gitignore": seen },
          })
          .pipe(
            Effect.map(({ readyMs, change, defaultBranchOpen }) => ({
              readyMs,
              files: change?.files ?? 0,
              defaultBranchOpen,
            })),
            Effect.tap((done) =>
              Effect.sync(() => console.log(JSON.stringify({ title, ...done }))),
            ),
          );

      // The first one starts without it, and asks for one.
      const first = yield* start("First");
      let next = first;

      for (let index = 1; index <= 6 && next.files <= 1; index += 1) {
        yield* Effect.sleep("60 seconds");
        next = yield* start(`Next ${index}`);
      }

      const pass = first.files === 1 && next.files > 1 && !next.defaultBranchOpen;

      console.log(JSON.stringify({ firstMs: first.readyMs, readyMs: next.readyMs, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "flow": {
      // What a person does with a thread, with a real model and workspace: give work, look at
      // the last turn, run a command, ask about its output, stop a command of the agent and one of
      // their own, and rewind.
      const project = yield* newProject(`acceptance-flow-${Date.now()}`);

      yield* client.CreateCodeRepo({
        projectId: project.id,
        name: `flow-${Date.now().toString(36)}`,
      });

      const settings = yield* client.GetModelSettings({});

      const credential = (yield* client.ListCredentials()).find((item) => item.status !== "failed");

      if (credential === undefined) throw new Error("flow needs a model: store a key first.");

      yield* client.UpdateProject({
        projectId: project.id,
        model: {
          credentialId: credential.id,
          model:
            pickerModels(settings, credential.provider)[0] ?? DEFAULT_MODEL[credential.provider],
        },
      });

      const { threadId } = yield* client.ProbeWork({
        projectId: project.id,
        threadId: null,
        title: "Flow",
        files: { "a.txt": "one\n" },
      });

      const stateOf = client
        .ListThreads({ projectId: project.id })
        .pipe(Effect.map((all) => threadsIn(all).find((thread) => thread.id === threadId)?.state));

      /** Send, and read what came after the message once the thread is quiet. */
      const say = (text: string) =>
        Effect.gen(function* () {
          const from = Date.now();

          yield* send(threadId, text);

          for (;;) {
            yield* Effect.sleep("1 second");

            const state = yield* stateOf;
            const over = Date.now() - from > 5 * MINUTE;

            if (state === "Working" && !over) continue;

            const entries = yield* transcript(threadId);

            const at = entries.findLastIndex(
              (entry) => Entry.guards.User(entry) && entry.text === text,
            );

            const after = entries.slice(at + 1);
            const answered = after.some((entry) => !Entry.guards.StateChanged(entry));

            if (!over && (at < 0 || !answered)) continue;

            const said = after
              .flatMap((entry) =>
                Entry.guards.Assistant(entry) || Entry.guards.Notice(entry) ? [entry.text] : [],
              )
              .join("\n");

            const ms = Date.now() - from;

            console.log(JSON.stringify({ text, state, ms, said: said.slice(0, 600) }));

            return { said, ms, id: entries[at]?.id ?? "" };
          }
        });

      const diffOf = (scope: "all" | "turn") =>
        client
          .GetThreadDiff({ threadId, scope })
          .pipe(Effect.map(({ diff }) => JSON.stringify(diff ?? "")));

      const worked = yield* say(
        "Replace the content of a.txt with the word two, and make b.txt with the word three. Do nothing else.",
      );

      const [turn, all] = yield* Effect.all([diffOf("turn"), diffOf("all")]);
      const ran = yield* say("!cat a.txt; exit 3");
      const turnAfter = yield* diffOf("turn");

      const asked = yield* say(
        "I just ran a command. Without a tool, answer with its exit code and the word that it printed.",
      );

      // The owner stops a command of the agent, and writes before the agent has ended.
      yield* send(
        threadId,
        "Run this command with your bash tool, exactly as it is and not in the background, and wait for it: sleep 100; echo late",
      );

      let agentRuns = false;

      for (let tries = 0; tries < 90 && !agentRuns; tries += 1) {
        yield* Effect.sleep("1 second");

        const last = (yield* transcript(threadId)).findLast(
          (entry) => Entry.guards.ToolCall(entry) || Entry.guards.User(entry),
        );

        agentRuns = last !== undefined && Entry.guards.ToolCall(last);
      }

      yield* Effect.sleep("3 seconds");

      const [, next] = yield* Effect.all(
        [
          client.StopThread({ threadId }),
          Effect.andThen(
            Effect.sleep("300 millis"),
            say("Without a tool, answer with the word ready."),
          ),
        ],
        { concurrency: 2 },
      );

      const left = yield* say("!pgrep -f 'sleep 10[0]' || echo none");

      const slow = "!sleep 120; echo late";
      const from = Date.now();

      yield* send(threadId, slow);
      yield* Effect.sleep("5 seconds");
      yield* client.StopThread({ threadId });

      const stopped = yield* say("!pgrep -f 'sleep 12[0]' || echo none");
      const stoppedMs = Date.now() - from;

      yield* client.RewindThread({ threadId, entryId: worked.id, files: true });

      const back = yield* say("!cat a.txt; ls b.txt");
      const allBack = yield* diffOf("all");

      const checks = {
        turnHasItsWork: turn.includes("two") && turn.includes("b.txt") && turn.includes("one"),
        allHasTheWork: all.includes("two") && all.includes("b.txt") && !all.includes("one"),
        commandRuns: ran.said.includes("two") && ran.said.includes("Exit code 3"),
        commandIsNoTurn: turnAfter.includes("b.txt"),
        agentReadsOutput: asked.said.includes("3") && /two/i.test(asked.said),
        agentCommandStops: agentRuns && left.said.includes("none"),
        agentAnswersAfterStop: /ready/i.test(next.said) && next.ms < MINUTE,
        commandStops: stopped.said.includes("none") && stoppedMs < MINUTE,
        filesGoBack: back.said.includes("one") && back.said.includes("No such file"),
        changeGoesBack: allBack.includes("one") && !allBack.includes("b.txt"),
      };

      const pass = Object.values(checks).every(Boolean);

      if (!pass) console.log(JSON.stringify({ turn, all, turnAfter, allBack }));

      console.log(JSON.stringify({ ...checks, pass }));

      yield* client.DeleteProject({ projectId: project.id }).pipe(Effect.ignore);

      if (!pass) process.exitCode = 1;

      return;
    }

    case "fix": {
      // Farstep's own agent fixes a fault of Farstep (scripts/fix.ts). It works in a thread, on a
      // stored copy of this checkout. Its change and its last words are the result; others judge.
      const task = Schema.decodeUnknownSync(Task)(
        JSON.parse(readFileSync("test-results/fix-task.json", "utf8")),
      );

      const project = yield* client.CreateProject({
        name: "Farstep",
        instructions: FIX_RULES,
        repositories: [],
      });

      const name = `fix-${Date.now().toString(36)}`;

      yield* client.CreateCodeRepo({ projectId: project.id, name });

      const access = yield* client.GetCodeRepoAccess({ projectId: project.id, name, write: true });
      const secret = access.token.split("?expires=")[0] ?? access.token;

      // One commit with the files of this checkout: the agent needs no history.
      const pushed = Bun.spawnSync(
        [
          "sh",
          "-c",
          'git push -q --force "$REMOTE" "$(git -c user.name=farstep -c user.email=farstep@localhost commit-tree -m Farstep HEAD^{tree}):refs/heads/main"',
        ],
        {
          env: {
            ...process.env,
            REMOTE: access.remote.replace(/^https:\/\//, `https://x:${secret}@`),
          },
          stderr: "pipe",
        },
      );

      if (!pushed.success)
        throw new Error(`fix: no push. ${pushed.stderr.toString().replaceAll(secret, "***")}`);

      const environment = yield* client.SaveEnvironment({
        id: null,
        projectId: project.id,
        name: "Farstep",
        size: "standard-3",
        setupScript: `npm install -g bun@${Bun.version}\nbun install --frozen-lockfile`,
        envVars: "",
        network: "limited",
        packageManagers: true,
        allowedHosts: [],
        secrets: [],
        secretValues: {},
      });

      const credential = (yield* client.ListCredentials()).find((item) => item.status !== "failed");

      if (credential === undefined) throw new Error("fix needs a model: store a key first.");

      yield* client.UpdateProject({
        projectId: project.id,
        environmentId: environment.id,
        threadEffort: "high",
        model: {
          credentialId: credential.id,
          model:
            pickerModels(yield* client.GetModelSettings({}), credential.provider)[0] ??
            DEFAULT_MODEL[credential.provider],
        },
      });

      const issue = yield* client.SaveIssue({
        projectId: project.id,
        issueId: null,
        title: task.title,
        body: task.text,
      });

      const { threadId } = yield* client.StartIssue({ projectId: project.id, issueId: issue.id });

      if (threadId === null) throw new Error("fix: no thread started.");

      const over = Date.now() + 35 * MINUTE;
      const maxUsd = Number(process.env["FARSTEP_FIX_USD"] ?? "2");
      let told = 0;
      let shown = 0;
      let patch = "";

      /** Show the work as it goes: the log is all that is left of this deployment. */
      const show = Effect.gen(function* () {
        const entries = yield* transcript(threadId);

        for (const entry of entries.slice(shown)) {
          if (Entry.guards.ToolCall(entry))
            console.log(`  ${entry.name} ${words(entry.input).slice(0, 200)}`);

          if (Entry.guards.Assistant(entry) || Entry.guards.Notice(entry))
            console.log(`  > ${words(entry.text)}`);
        }

        shown = entries.length;

        return entries;
      });

      for (;;) {
        yield* Effect.sleep("20 seconds");

        const entries = yield* show;

        const thread = threadsIn(yield* client.ListThreads({ projectId: project.id })).find(
          ({ id }) => id === threadId,
        );

        const usd = thread?.spend?.costUsd ?? 0;
        const late = Date.now() > over || usd > maxUsd;

        if (late) yield* client.StopThread({ threadId });

        if (!late && (thread === undefined || !settled(thread.state))) continue;

        const change = yield* client.GetChangeDiff({ threadId });

        patch = change.truncated ? "" : change.patch;

        const last = entries.filter(Entry.guards.Assistant).at(-1)?.text ?? "";

        writeFileSync("test-results/fix-said.md", last);

        // It asked something, or it stopped with nothing to show: nobody is here to answer.
        if (patch === "" && told < 2 && !late) {
          told += 1;
          yield* send(
            threadId,
            "Nobody can answer you here. Decide by yourself, make the fix, check it and commit it.",
          );
          continue;
        }

        console.log(
          JSON.stringify({ state: thread?.state, late, usd, lines: patch.split("\n").length }),
        );
        break;
      }

      if (patch === "") throw new Error("fix: the agent made no change.");

      writeFileSync("test-results/fix.patch", patch.endsWith("\n") ? patch : `${patch}\n`);

      return;
    }

    case "clear": {
      // Cloudflare lets a container run on after its Worker and its application are deleted.
      // Only the object that started it can stop it, and deleting its project or account does.
      if (!isTestApi(apiUrl)) throw new Error(`clear: ${apiUrl} is not a test deployment.`);

      const removals = [
        ...(yield* client.ListProjects()).map(({ id }) => client.DeleteProject({ projectId: id })),
        ...(yield* client.ListCredentials()).map(({ id }) =>
          client.DeleteCredential({ credentialId: id }),
        ),
      ];

      const [, failed] = yield* Effect.partition(removals, (removal) => removal, {
        concurrency: 4,
      }).pipe(Effect.timeout(2 * MINUTE));

      console.log(`clear: ${removals.length - failed.length} of ${removals.length} deleted`);

      if (failed.length > 0) throw new Error(`clear: ${String(failed[0])}`);

      return;
    }

    default:
      console.log(
        "commands: smoke, key, resolved, fallback, signed-out, workflow, secret, seed, orchestrator [owner/repo], matrix <owner/repo>, timing <owner/repo>, artifacts, rewind, background, busy, context, journey, threads, types, kill <owner/repo> [runs], chat, live, probe, pipeline, pipeline-speed, vault <stage>, preview <stage>, copies, flow, signin, signin-agy, fix, clear",
      );
  }
}).pipe(Effect.scoped, Effect.provide(protocol));

Effect.runPromise(program).catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
