import { AsyncLocalStorage } from "node:async_hooks";
import { ContainerProxy, Sandbox, type DirectoryBackup } from "@cloudflare/sandbox";
import {
  Action,
  CHECKS_ACTION,
  CI_FILE,
  DEPLOY_ACTION,
  type PipelineTrigger,
  PREVIEW_ONLY,
} from "@farstep/contract/Checks";
import {
  RpcTarget,
  type WorkflowEvent,
  type WorkflowStep,
  type WorkflowStepConfig,
  type WorkflowStepContext,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { EGRESS_CA } from "../lib/Box.ts";
import * as ActionCalls from "../lib/ActionCalls.ts";
import * as Checks from "../lib/Checks.ts";
import { workerName, workerOf } from "./CiFile.ts";
import { githubFiles, isGithub, type Source, sourceOf, storeOf } from "./Source.ts";
import {
  CIWorkflow,
  cloudflareArtifacts,
  type CiContext,
  type CiParams,
  type CiRunnerResult,
  type SourceControlAdapter,
} from "./sdk.js";

/**
 * The Ci Worker: runs pipelines on Cloudflare's CI SDK. The SDK has the Workflow,
 * the retries, one fresh sandbox for each step, the workspace each step leaves for
 * the next, and the cache. This file adds what Farstep needs around it:
 *
 * - the steps come from the repository's own `.farstep/ci.ts` (see CiFile.ts);
 * - a sandbox has no direct internet: its requests go to the Api's egress proxy,
 *   so the project's network rules hold and no token is in a sandbox;
 * - workspaces are saved through the R2 binding, so no R2 keys are needed;
 * - each step's start, end and log go to the pipeline's record in the Api.
 *
 * Plain async code, because the SDK's classes are.
 */

export { ContainerProxy };

/** The one owner in the SDK's cache keys: the ARTIFACTS binding has a single namespace. */
const OWNER = "farstep";

/** How long the SDK may use a saved workspace. */
const WORKSPACE_SECONDS = 7 * 24 * 60 * 60;

interface Env {
  readonly API: Fetcher;
  readonly ARTIFACTS: Artifacts;
  readonly BACKUP_BUCKET: R2Bucket;
  readonly CI_WORKFLOW: Workflow<Params>;
  readonly LOADER: WorkerLoader;
  readonly SANDBOX: DurableObjectNamespace<CiSandbox>;
}

/** A step's sandbox: which pipeline it belongs to, and what the step may do. */
const Assignment = Schema.Struct({
  run: Schema.String,
  step: Checks.StepRole,
});

type Assignment = typeof Assignment.Type;

type Params = CiParams<Checks.RunRequest>;

const runHeader = Schema.encodeSync(Schema.fromJsonString(Checks.RunRef));

const reportBody = Schema.encodeSync(Schema.fromJsonString(Checks.Report));

const requestOf = Schema.decodeUnknownSync(Checks.RunRequest);

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/* ---------- the sandbox ---------- */

export class CiSandbox extends Sandbox<Env> {
  override enableInternet = false;
  override interceptHttps = true;
  override envVars = { NODE_EXTRA_CA_CERTS: EGRESS_CA };

  /** When each part of the step began or ended, for the line at the end of its log. */
  readonly #at: { -readonly [Part in keyof Checks.StepMarks]: Checks.StepMarks[Part] } = {};

  /** Called before the first command. Without it every request of the sandbox is refused. */
  async assign(assignment: Assignment) {
    this.#at.asked = Date.now();
    await this.setOutboundHandler("farstep", assignment);
  }

  marks(): Checks.StepMarks {
    return this.#at;
  }

  override async onStart() {
    this.#at.ready ??= Date.now();
    await super.onStart();
  }

  override startProcess(...args: Parameters<Sandbox["startProcess"]>) {
    this.#at.command = Date.now();

    return super.startProcess(...args);
  }

  override async destroy() {
    this.#at.ended ??= Date.now();
    await super.destroy();
  }

  /** Through the R2 binding. The SDK's other way needs R2 keys in the Worker. */
  override async createBackup(options: Parameters<Sandbox["createBackup"]>[0]) {
    this.#at.ended = Date.now();

    const backup = await super.createBackup({ ...options, localBucket: true });

    this.#at.saved = Date.now();

    return backup;
  }

  /** A workspace from the cache does not say how it was saved: always as above. */
  override restoreBackup(backup: DirectoryBackup) {
    return super.restoreBackup({ ...backup, localBucket: true });
  }
}

// Set here, not as a static field: the setter of the base class registers it.
CiSandbox.outboundHandlers = {
  farstep: (request: Request, env: Env, context: { readonly params?: unknown }) => {
    const assignment = Schema.decodeUnknownOption(Assignment)(context.params);

    if (Option.isNone(assignment)) return new Response("no pipeline\n", { status: 403 });

    const headers = new Headers(request.headers);

    // Always set, so a value the command sent itself never counts.
    headers.set(Checks.RUN_HEADER, assignment.value.run);
    headers.set(Checks.STEP_HEADER, assignment.value.step);

    return env.API.fetch(new Request(request, { headers, redirect: "manual" }));
  },
};

/** The sandbox that the step under way opened. The SDK gives a step no way to name it. */
const underWay = new AsyncLocalStorage<{ sandbox: DurableObjectStub<CiSandbox> | null }>();

/** The log of a step that ran, with the time of each part under it. */
const withTimes = async (log: string) => {
  const marks = await underWay
    .getStore()
    ?.sandbox?.marks()
    .catch(() => null);

  const line = marks == null ? "" : Checks.timesLine(marks);

  return line === "" ? log : `${log.trimEnd()}\n\n${line}`;
};

/**
 * The SANDBOX binding of one pipeline: each sandbox it opens is told its pipeline
 * before the SDK's first call. The SDK names a sandbox after its step, and a step's
 * name starts with its kind.
 */
const assigned = (namespace: Env["SANDBOX"], run: string) => {
  const kinds = new Map<string, Assignment["step"]>();

  // The SDK opens a sandbox with these two and uses nothing else of the binding.
  const wrapped: Env["SANDBOX"] = Object.create(namespace, {
    idFromName: {
      value: (name: string) => {
        const id = namespace.idFromName(name);

        kinds.set(
          id.toString(),
          name.startsWith("deploy-") ? "deploy" : name.startsWith("preview-") ? "preview" : "check",
        );

        return id;
      },
    },
    get: {
      value: (id: DurableObjectId) => {
        const stub = namespace.get(id);

        // Calls on one stub arrive in order. If this one fails, the sandbox has no network.
        stub.assign({ run, step: kinds.get(id.toString()) ?? "check" }).catch(() => undefined);

        const step = underWay.getStore();

        if (step !== undefined) step.sandbox = stub;

        return stub;
      },
    },
  });

  return wrapped;
};

/* ---------- reports ---------- */

/** Tell the pipeline's record what happened. A pipeline that ended meanwhile refuses it. */
const report = async (env: Env, request: Checks.RunRequest, message: Checks.Report) => {
  let status = 0;

  for (let turn = 0; turn < 4; turn++) {
    if (turn > 0) await scheduler.wait(500 * 2 ** turn);

    const response = await env.API.fetch("https://ci.farstep.internal/report", {
      method: "POST",
      headers: { "content-type": "application/json", [Checks.RUN_HEADER]: runHeader(request.run) },
      body: reportBody(message),
    });

    await response.body?.cancel();

    if (response.status < 500) return;

    status = response.status;
  }

  throw new Error(`the pipeline's record answered ${status}`);
};

const EXIT = /failed with exit code (\d+)/;

const exitCode = (error: string | undefined) => {
  const code = EXIT.exec(error ?? "")?.[1];

  return code === undefined ? null : Number(code);
};

/** The SDK's view of a pipeline's repository. */
const farstepSource: SourceControlAdapter<Env> = {
  id: "farstep",
  repository: { owner: OWNER },
  accepts: (source) => source.provider === "farstep" && source.owner === OWNER,
  assertSource: (source) => {
    if (source.provider !== "farstep" || source.owner !== OWNER)
      throw new Error(`Not a pipeline of Farstep: ${source.provider}`);
  },
  create: (env) => {
    const artifacts = cloudflareArtifacts().create(env);

    return {
      receiveEvent: () => Promise.resolve(null),
      // The egress proxy puts the token on, so the sandbox gets none.
      getSourceCheckout: (source) =>
        Promise.resolve({
          kind: "git",
          remote: sourceOf(env, requestOf(source.providerData)).remote,
          token: Checks.TOKEN_PLACEHOLDER,
          sha: source.sha,
        }),
      listTreeBlobs: (source, paths) => {
        const request = requestOf(source.providerData);

        // The SDK picks the files that match `paths` from the list itself.
        return isGithub(request)
          ? githubFiles(env, request, source.sha)
          : artifacts.listTreeBlobs({ ...source, providerData: { namespace: OWNER } }, paths);
      },
      getStepCredentialEnv: () => Promise.resolve({}),
      startStepNotification: async (input) => {
        const request = requestOf(input.source.providerData);
        const step = Checks.readLabel(input.label);

        if (step === null) return null;

        await report(
          env,
          request,
          Checks.Report.cases.StepStarted.make({
            ...step,
            command: Checks.shownCommand(input.command),
          }),
        );

        return {
          succeed: async (outcome) =>
            report(
              env,
              request,
              Checks.Report.cases.StepEnded.make({
                name: step.name,
                success: true,
                exitCode: 0,
                log: outcome.cacheHit
                  ? "Nothing this step reads has changed. The workspace of an earlier pipeline was used."
                  : await withTimes(outcome.logs.stdout),
              }),
            ),
          fail: async (outcome) => {
            const code = exitCode(outcome.error);

            await report(
              env,
              request,
              Checks.Report.cases.StepEnded.make({
                name: step.name,
                success: false,
                exitCode: code,
                // With an exit code the error only repeats the output.
                log: await withTimes(
                  code === null
                    ? [outcome.logs.stdout, outcome.error ?? ""].join("\n").trim()
                    : outcome.logs.stdout,
                ),
              }),
            );
          },
        };
      },
    };
  },
};

/* ---------- the pipeline ---------- */

type Runner = CiContext["runner"];

/** What the CI file holds: a workspace it can start a step from. */
class RemoteRunner extends RpcTarget {
  readonly #start: (options: Checks.StepOptions) => Promise<RemoteRunner>;

  constructor(start: (options: Checks.StepOptions) => Promise<RemoteRunner>) {
    super();
    this.#start = start;
  }

  runner(options: Checks.StepOptions) {
    return this.#start(options);
  }
}

/** The actions as the CI file wrote them: `on` can still name anything. */
type SentActions = ReadonlyArray<{
  readonly name: string;
  readonly on: ReadonlyArray<string>;
}> | null;

/** How the CI file starts its actions, one after the other. */
class RemotePipeline extends RpcTarget {
  readonly #calls: {
    /** The file's actions; null for a file that is one function. */
    readonly listed: (actions: SentActions) => Promise<void>;
    readonly begin: (action: string | null) => Promise<RemoteRunner>;
  };

  constructor(calls: {
    readonly listed: (actions: SentActions) => Promise<void>;
    readonly begin: (action: string | null) => Promise<RemoteRunner>;
  }) {
    super();
    this.#calls = calls;
  }

  listed(actions: SentActions) {
    return this.#calls.listed(actions);
  }

  begin(action: string | null) {
    return this.#calls.begin(action);
  }
}

interface CiFileEntry extends Rpc.WorkerEntrypointBranded {
  /** The actions that listen to events of the project. */
  listeners(): Promise<ActionCalls.EventActions>;
  /** Run one of them. The answer is what it asks for. */
  react(name: string, happened: ActionCalls.Happened): Promise<ReadonlyArray<ActionCalls.Call>>;
  run(facts: Facts, asked: string | null, pipeline: RemotePipeline): Promise<void>;
}

/** What the CI file is told about the commit. */
interface Facts {
  readonly repository: string;
  readonly branch: string;
  readonly defaultBranch: string;
  readonly sha: string;
  /** The commit is in a thread's copy of the repository, which never deploys to production. */
  readonly fork: boolean;
  /** Deploy steps deploy a preview of this change. */
  readonly preview: boolean;
  /** What happened to the repository, or "manual" when somebody started it. */
  readonly event: PipelineTrigger;
}

/** The commit, and what was asked for. The CI file is not told the account. */
interface Job extends Facts {
  readonly accountId: string | null;
  /** The one action to run; null: those that listen to the event. */
  readonly action: string | null;
}

/** The steps one pipeline started. */
const makeSteps = (job: Job) => {
  const names = new Set<string>();
  const running: Array<Promise<CiRunnerResult>> = [];
  let deploys = false;

  const start = (
    from: Runner,
    options: Checks.StepOptions,
    { setup = false, action = null }: { setup?: boolean; action?: string | null } = {},
  ) => {
    const own = options.name.trim();

    if (own === "" || own.length > 60) throw new Error("a step needs a name of 1 to 60 letters");

    // Two actions may both have an "install".
    const name = action === null ? own : `${action} / ${own}`;

    if (names.has(name)) throw new Error(`two steps have the name "${name}"`);

    if (names.size >= Checks.STEPS_LIMIT)
      throw new Error(`a pipeline can have ${Checks.STEPS_LIMIT} steps`);

    names.add(name);

    if (options.deploy === true) deploys = true;

    const kind = setup
      ? "setup"
      : options.deploy === true
        ? job.preview
          ? "preview"
          : "deploy"
        : "check";

    const asked = options.config?.timeout ?? Checks.STEP_MS;

    const step = from({
      name: Checks.stepLabel(kind, name),
      command: Checks.stepCommand(options, job),
      ...(options.cwd === undefined ? undefined : { cwd: options.cwd }),
      ...(options.cache === undefined
        ? undefined
        : { cache: { inputs: [...options.cache.inputs] } }),
      config: {
        timeout: Math.min(Math.max(asked, 30_000), Checks.STEP_LIMIT_MS),
        // For a sandbox that did not start. A command that failed is not run again.
        retries: { limit: 2, delay: 10_000, backoff: "linear" },
        snapshotRetentionSeconds: WORKSPACE_SECONDS,
      },
    });

    running.push(step);
    // Also counted when the CI file does not wait for it.
    step.catch(() => undefined);

    return step;
  };

  return {
    start,
    /** Whether a deploy step started. */
    deployed: () => deploys,
    /** Wait for every step; true when one failed. */
    settle: async () =>
      (await Promise.allSettled(running)).some((result) => result.status === "rejected"),
  };
};

type Steps = ReturnType<typeof makeSteps>;

const decodeActions = Schema.decodeUnknownSync(Schema.NullOr(Schema.Array(Action)));

const decodeOptions = Schema.decodeUnknownSync(Checks.StepOptions);

const remoteRunner = (steps: Steps, from: Runner, job: Job, action: string | null): RemoteRunner =>
  new RemoteRunner(async (raw) => {
    const options = decodeOptions(raw);

    // Only the default branch deploys, whatever the file of another branch says. A change gets a preview.
    // A file that is one function has its deploy among its checks: asked for the checks, leave it out.
    const onlyChecks = action === null && job.action === CHECKS_ACTION.name;

    const elsewhere = (job.fork || job.branch !== job.defaultBranch) && !job.preview;

    if (options.deploy === true && (elsewhere || onlyChecks))
      return remoteRunner(steps, from, job, action);

    const result = await steps.start(from, options, { action });

    return remoteRunner(steps, (next) => result.runner(next), job, action);
  });

export class PipelineWorkflow extends CIWorkflow<Env, Checks.RunRequest> {
  /** The SDK asks the class for this. */
  static getProvider() {
    return farstepSource;
  }

  override run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const env = this.env;
    const request = requestOf(event.payload.providerData);

    Object.defineProperty(this, "env", {
      value: { ...env, SANDBOX: assigned(env.SANDBOX, runHeader(request.run)) },
    });

    // The SDK runs a failed step again. For a command that failed, that only costs time.
    const once: WorkflowStep = Object.create(step, {
      do: {
        value: (
          name: string,
          config: WorkflowStepConfig,
          callback: (context: WorkflowStepContext) => Promise<Rpc.Serializable<unknown>>,
        ) =>
          step.do(name, config, async (context) => {
            try {
              return await underWay.run({ sandbox: null }, () => callback(context));
            } catch (cause) {
              if (EXIT.test(messageOf(cause))) throw new NonRetryableError(messageOf(cause));

              throw cause;
            }
          }),
      },
    });

    return super.run(event, once);
  }

  protected override async pipeline(
    event: WorkflowEvent<Params>,
    step: WorkflowStep,
    ci: CiContext,
  ) {
    const env = this.env;
    const request = requestOf(event.payload.providerData);

    const facts: Facts = {
      repository: request.repository,
      branch: request.branch,
      defaultBranch: request.defaultBranch,
      sha: event.payload.sha,
      fork: (request.fork ?? null) !== null,
      preview: request.preview === true,
      event: request.trigger ?? "push",
    };

    const job: Job = {
      ...facts,
      accountId: request.accountId ?? null,
      action: request.action ?? null,
    };

    const source = sourceOf(env, request);
    const steps = makeSteps(job);
    let error: string | null = null;

    /** What the repository can do is what its default branch says. */
    const listed = (actions: ReadonlyArray<Action> | null) =>
      job.fork || job.branch !== job.defaultBranch
        ? Promise.resolve()
        : report(env, request, Checks.Report.cases.Listed.make({ actions }));

    try {
      const file = await step.do("read the CI file", {}, () => source.text(facts.sha, CI_FILE));

      if (file !== null) await this.#byFile(file, steps, ci.runner, facts, job, listed);
      else {
        await listed(null);
        await this.#byDefault(job, source, step, steps, ci.runner);
      }
    } catch (cause) {
      error = messageOf(cause);
    }

    const failed = await steps.settle();

    // A failed step tells its own story in its log.
    const note = failed
      ? null
      : error !== null
        ? `${CI_FILE}: ${error}`
        : job.action === DEPLOY_ACTION.name && !steps.deployed()
          ? Checks.NO_DEPLOY_NOTE
          : null;

    await step.do("report the end", {}, async () => {
      await report(env, request, Checks.Report.cases.Ended.make({ error: note }));

      return true;
    });
  }

  /** Run the repository's own CI file, in a Worker with nothing but `runner`. */
  async #byFile(
    file: string,
    steps: Steps,
    runner: Runner,
    facts: Facts,
    job: Job,
    listed: (actions: ReadonlyArray<Action> | null) => Promise<void>,
  ) {
    const code = workerOf(file);
    const worker = this.env.LOADER.get(await workerName(file), () => code);

    const pipeline = new RemotePipeline({
      listed: (actions) => listed(decodeActions(actions)),
      begin: async (action) => {
        // In the order of the file: a deploy after the checks needs no more than that.
        if (await steps.settle()) throw new Error("an earlier action failed");

        return remoteRunner(steps, runner, job, action);
      },
    });

    await worker.getEntrypoint<CiFileEntry>().run(facts, job.action, pipeline);
  }

  /** No CI file: install, then the known scripts of package.json side by side, then after a merge the deploy. */
  async #byDefault(job: Job, source: Source, step: WorkflowStep, steps: Steps, runner: Runner) {
    const deploys =
      job.accountId !== null &&
      (job.preview || job.event === "merge" || job.action === DEPLOY_ACTION.name);

    const found = await step.do("read package.json", {}, async () => {
      const first = async (paths: ReadonlyArray<string>) => {
        for (const path of paths) if ((await source.text(job.sha, path)) !== null) return path;

        return null;
      };

      return {
        packageJson: await source.text(job.sha, "package.json"),
        lockfile: await first(Checks.LOCKFILES),
        tool: !deploys
          ? null
          : (await first(Checks.WRANGLER_FILES)) !== null
            ? ("wrangler" as const)
            : (await first(Checks.CF_FILES)) !== null
              ? ("cf" as const)
              : null,
      };
    });

    const plan = Checks.defaultSteps(
      found.packageJson,
      found.lockfile,
      // Only these tools' files say for sure that the deploy can run as a preview.
      deploys && (found.tool !== null || !job.preview) ? { tool: found.tool } : null,
    );

    if (plan === null || (job.action === PREVIEW_ONLY && plan.deploy === null)) return;

    const installed =
      plan.install === null ? null : await steps.start(runner, plan.install, { setup: true });

    const ready: Runner = installed === null ? runner : (next) => installed.runner(next);

    // For a preview alone, only what the deploy sends.
    const checks =
      job.action === PREVIEW_ONLY
        ? plan.checks.filter((check) => check.name === "build")
        : plan.checks;

    const done = await Promise.allSettled(
      checks.map(async (check) => ({
        name: check.name,
        result: await steps.start(ready, check),
      })),
    );

    if (plan.deploy === null || done.some((item) => item.status === "rejected")) return;

    // The deploy sends what the build made.
    const built = done.find((item) => item.status === "fulfilled" && item.value.name === "build");

    await steps.start(
      built?.status === "fulfilled" ? (next) => built.value.result.runner(next) : ready,
      plan.deploy,
    );
  }
}

/* ---------- calls from the Api ---------- */

const start = async (env: Env, request: Checks.RunRequest): Promise<Checks.Started> => {
  const sha = await sourceOf(env, request).commit(request.sha || request.branch);

  if (sha === null)
    return Checks.Started.cases.Refused.make({
      message: `The commit is not in the repository${request.sha === "" ? ` (branch ${request.branch})` : ""}.`,
    });

  const params: Params = {
    provider: "farstep",
    providerData: request,
    event: { type: "push" },
    owner: OWNER,
    repo: storeOf(request),
    sha,
    trigger: "push",
    ref: `refs/heads/${request.branch}`,
    branch: request.branch,
  };

  await env.CI_WORKFLOW.create({ id: request.instance, params });

  return Checks.Started.cases.Running.make({ sha });
};

/** An action on an event waits for nothing outside, so a longer one hangs. */
const REACT_MS = 10_000;

const load = async (env: Env, source: string) => {
  const code = workerOf(source);

  return env.LOADER.get(await workerName(source), () => code).getEntrypoint<CiFileEntry>();
};

/** Wait for the code of a file. What is wrong with it is an answer, not a failure of this Worker. */
const answerOf = async <A>(call: () => Promise<A>) => {
  try {
    const late = scheduler.wait(REACT_MS).then(() => {
      throw new Error(`it ran for more than ${REACT_MS / 1000} seconds`);
    });

    return { answer: await Promise.race([call(), late]), problem: null };
  } catch (cause) {
    return { answer: null, problem: messageOf(cause).slice(0, 1000) };
  }
};

// The code can answer anything.
const decodeListeners = Schema.decodeUnknownSync(ActionCalls.EventActions);

const decodeCalls = Schema.decodeUnknownSync(ActionCalls.Calls);

const decodeList = Schema.decodeUnknownSync(Schema.fromJsonString(ActionCalls.ListRequest));

const decodeRun = Schema.decodeUnknownSync(Schema.fromJsonString(ActionCalls.RunRequest));

const listeners = async (env: Env, source: string): Promise<ActionCalls.ListAnswer> => {
  const { answer, problem } = await answerOf(async () =>
    decodeListeners(await (await load(env, source)).listeners()),
  );

  return { actions: answer ?? [], problem };
};

const react = async (
  env: Env,
  { source, action, happened }: ActionCalls.RunRequest,
): Promise<ActionCalls.RunAnswer> => {
  const { answer, problem } = await answerOf(async () =>
    decodeCalls(await (await load(env, source)).react(action, happened)),
  );

  return { calls: answer ?? [], problem };
};

const ENDED = new Set<InstanceStatus["status"]>(["complete", "errored", "terminated", "unknown"]);

const alive = async (env: Env, instance: string) => {
  const status = await env.CI_WORKFLOW.get(instance)
    .then((found) => found.status())
    .catch(() => null);

  return status !== null && !ENDED.has(status.status);
};

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Checks.RunRequest));

export default {
  /** Reached only through the Api's binding: this Worker has no address. */
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const instance = url.searchParams.get("instance") ?? "";

    if (request.method !== "POST") return new Response("Not found\n", { status: 404 });

    if (url.pathname === "/start")
      return Response.json(await start(env, decodeRequest(await request.text())));

    if (url.pathname === "/listeners")
      return Response.json(await listeners(env, decodeList(await request.text()).source));

    if (url.pathname === "/react")
      return Response.json(await react(env, decodeRun(await request.text())));

    if (url.pathname === "/alive") return Response.json({ alive: await alive(env, instance) });

    if (url.pathname === "/stop") {
      if (await alive(env, instance)) await (await env.CI_WORKFLOW.get(instance)).terminate();

      return new Response(null, { status: 204 });
    }

    return new Response("Not found\n", { status: 404 });
  },
};
