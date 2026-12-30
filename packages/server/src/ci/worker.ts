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
import { EGRESS_CA, quote } from "../lib/Box.ts";
import * as ActionCalls from "../lib/ActionCalls.ts";
import * as Checks from "../lib/Checks.ts";
import * as DeployRisks from "../lib/DeployRisks.ts";
import * as Globs from "../lib/Globs.ts";
import { workerName, workerOf } from "./CiFile.ts";
import * as Files from "./Files.ts";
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

/** How long the files of a step may take to move. */
const MOVE_MS = 10 * 60 * 1000;

/** A saved workspace, or one that `from` still saves. */
interface Workspace extends DirectoryBackup {
  readonly from?: string;
}

export class CiSandbox extends Sandbox<Env> {
  override enableInternet = false;
  override interceptHttps = true;
  override envVars = { NODE_EXTRA_CA_CERTS: EGRESS_CA };

  /** When each part of the step began or ended, for the line at the end of its log. */
  readonly #at: { -readonly [Part in keyof Checks.StepMarks]: Checks.StepMarks[Part] } = {};

  /** The save of the workspace, while it runs and after it. */
  #saving: Promise<void> | null = null;

  /** A later pipeline can use the workspace, so the step ends only when it is saved. */
  #kept = false;

  /** Nothing uses the workspace any more. */
  #dropped = false;

  /** Called before the first command. Without it every request of the sandbox is refused. */
  async assign(assignment: Assignment, kept: boolean) {
    this.#at.asked = Date.now();
    this.#kept = kept;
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

  /** The SDK ends the sandbox right after its step. The save then still needs it. */
  override async destroy() {
    this.#at.ended ??= Date.now();

    const saving = this.#saving;

    if (saving === null || this.#dropped) return super.destroy();

    this.ctx.waitUntil(saving.catch(() => undefined).then(() => super.destroy()));
  }

  /** The pipeline ended: a save that still runs is for nothing. */
  async drop() {
    if (this.#kept || this.#dropped || this.#at.saved !== undefined) return;

    this.#dropped = true;
    await super.destroy();
  }

  /** Wait for the save of this step's workspace. */
  async saved() {
    await this.#saving;
  }

  /**
   * Starts the save and does not wait for it: most steps have no step after them, and the ones that
   * have one wait in `restoreBackup`. See Files.ts for the way the bytes take.
   */
  override async createBackup(options: Parameters<Sandbox["createBackup"]>[0]) {
    this.#at.ended = Date.now();

    const id = crypto.randomUUID();
    const saving = this.#saveTwice(id, options);

    this.#saving = saving;
    // A step that needs the files gets the reason from `saved`. Without one, nobody misses them.
    saving.catch(() => undefined);

    if (this.#kept) await saving;

    const backup: Workspace = { id, dir: options.dir, from: this.ctx.id.toString() };

    return backup;
  }

  /** Nobody can run the command again only for its files, so the save has a second try. */
  async #saveTwice(id: string, options: Parameters<Sandbox["createBackup"]>[0]) {
    try {
      await this.#save(id, options);
    } catch (cause) {
      if (this.#dropped) throw cause;

      await this.#save(id, options);
    }

    this.#at.saved = Date.now();
  }

  async #save(id: string, options: Parameters<Sandbox["createBackup"]>[0]) {
    const bucket = this.env.BACKUP_BUCKET;
    const sizeBytes = Number((await this.#script(Files.packScript(id, options.dir))).trim());
    const upload = await bucket.createMultipartUpload(Files.archiveKey(id));

    try {
      const sent = await this.#moving({ id, upload: upload.uploadId }, () =>
        this.#script(Files.saveScript(id)),
      );

      const { size } = await upload.complete(Files.sentParts(sent));

      if (size !== sizeBytes) throw new Error(`saved ${size} of ${sizeBytes} bytes`);
    } catch (cause) {
      await upload.abort().catch(() => undefined);

      throw cause;
    }

    // Last: who finds it knows that the archive is whole.
    await bucket.put(
      Files.metaKey(id),
      JSON.stringify({
        id,
        dir: options.dir,
        name: options.name ?? null,
        sizeBytes,
        ttl: options.ttl ?? WORKSPACE_SECONDS,
        createdAt: new Date().toISOString(),
      }),
    );
  }

  override async restoreBackup(backup: Workspace) {
    const bucket = this.env.BACKUP_BUCKET;
    const { id, dir, from } = backup;

    // One from the cache is saved already, and does not say where it came from.
    if (from !== undefined && (await bucket.head(Files.metaKey(id))) === null)
      await this.env.SANDBOX.get(this.env.SANDBOX.idFromString(from)).saved();

    const archive = await bucket.head(Files.archiveKey(id));

    if (archive === null || (await bucket.head(Files.metaKey(id))) === null)
      throw new Error("the files of the step before are not there any more");

    await this.#moving({ id, upload: null }, () =>
      this.#script(Files.loadScript(id, dir, archive.size)),
    );

    return { success: true, dir, id };
  }

  /** The container reaches this one archive, and only until `use` ends. */
  async #moving<A>(move: Files.Move, use: () => Promise<A>) {
    await this.setOutboundByHost(Files.FILES_HOST, "files", move);

    try {
      return await use();
    } finally {
      await this.removeOutboundByHost(Files.FILES_HOST).catch(() => undefined);
    }
  }

  async #script(text: string) {
    const { exitCode, stdout, stderr } = await this.exec(`bash -c ${quote(text)}`, {
      cwd: "/",
      timeout: MOVE_MS,
    });

    if (exitCode !== 0)
      throw new Error(`the files of the step did not move: ${(stderr || stdout).slice(-500)}`);

    return stdout;
  }
}

// Set here, not as a static field: the setter of the base class registers it.
CiSandbox.outboundHandlers = {
  files: (request: Request, env: Env, context: { readonly params?: unknown }) =>
    Files.answer(
      env.BACKUP_BUCKET,
      Schema.decodeUnknownOption(Files.Move)(context.params),
      request,
    ),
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
const underWay = new AsyncLocalStorage<{
  sandbox: DurableObjectStub<CiSandbox> | null;
  /** The step has a cache: all but the files that decides what it leaves. */
  readonly kept: string | null;
  /** Where the cache has it, when the files are known. */
  key: string | null;
  /** Why the last try of the step ended, when this is another one. */
  readonly before: string | null;
}>();

/** The log of a step that ran, with the time of each part under it. */
const withTimes = async (log: string) => {
  const marks = await underWay
    .getStore()
    ?.sandbox?.marks()
    .catch(() => null);

  const before = underWay.getStore()?.before ?? null;

  const lines = [
    ...(before === null ? [] : [`[Farstep] this is another try, because: ${before}`]),
    ...(marks == null ? [] : [Checks.timesLine(marks)]),
  ].filter((line) => line !== "");

  return lines.length === 0 ? log : `${log.trimEnd()}\n\n${lines.join("\n")}`;
};

/**
 * The SANDBOX binding of one pipeline: each sandbox it opens is told its pipeline
 * before the SDK's first call. The SDK names a sandbox after its step, and a step's
 * name starts with its kind.
 */
const assigned = (
  namespace: Env["SANDBOX"],
  run: string,
  opened: Array<DurableObjectStub<CiSandbox>>,
) => {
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
        const step = underWay.getStore();

        // Calls on one stub arrive in order. If this one fails, the sandbox has no network.
        stub
          .assign(
            { run, step: kinds.get(id.toString()) ?? "check" },
            step !== undefined && step.kept !== null,
          )
          .catch(() => undefined);

        opened.push(stub);

        if (step !== undefined) step.sandbox = stub;

        return stub;
      },
    },
  });

  return wrapped;
};

/** Where the SDK keeps which workspace a cached step left. */
const CACHE = "cache/";

const scoped = (scope: string, key: string) =>
  `${CACHE}${scope}/${underWay.getStore()?.key ?? key.slice(CACHE.length)}`;

/**
 * The name of a cached step's workspace: what the step does and the files it reads. The SDK's own key
 * also has the step's name, so `deploy / install` would not find what `checks / install` left.
 */
const noteKey = async (
  files: ReadonlyArray<{ readonly path: string; readonly sha: string }>,
  inputs: ReadonlyArray<string>,
) => {
  const step = underWay.getStore();

  if (step === undefined || step.kept === null) return;

  const fits = inputs.map(Globs.matches);

  const read = files
    .flatMap(({ path, sha }) => (fits.some((fit) => fit(path)) ? [`${path}:${sha}`] : []))
    .toSorted();

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([step.kept, read])),
  );

  step.key = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

/**
 * The bucket as one pipeline sees it. The cache's names say no repository and no branch (see
 * `noteKey`), and this puts them in (`cacheScopes`). A pipeline writes only the cache of its own
 * branch and also reads the one of the default branch, so a new change starts with the packages that
 * are installed there. The default branch reads only its own: the code of a change could hide
 * something in a workspace, and production deploys from the default branch.
 */
const withCacheOf = (bucket: R2Bucket, request: Checks.RunRequest) => {
  const { own, main } = Checks.cacheScopes(request);

  // The SDK's cache uses these three and nothing else of the binding.
  const wrapped: R2Bucket = Object.create(bucket, {
    get: {
      value: async (key: string) => {
        if (!key.startsWith(CACHE)) return bucket.get(key);

        return (
          (await bucket.get(scoped(own, key))) ??
          (own === main ? null : await bucket.get(scoped(main, key)))
        );
      },
    },
    put: {
      value: (key: string, value: string) =>
        bucket.put(key.startsWith(CACHE) ? scoped(own, key) : key, value),
    },
    head: { value: (key: string) => bucket.head(key) },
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
      listTreeBlobs: async (source, paths) => {
        const request = requestOf(source.providerData);

        // The SDK picks the files that match `paths` from the list itself.
        const files = isGithub(request)
          ? await githubFiles(env, request, source.sha)
          : await artifacts.listTreeBlobs(
              { ...source, repo: storeOf(request), providerData: { namespace: OWNER } },
              paths,
            );

        if (files !== null) await noteKey(files, paths);

        return files;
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

interface PipelineCalls {
  /** The file's actions; null for a file that is one function. */
  readonly listed: (actions: SentActions) => Promise<void>;
  readonly begin: (action: string | null) => Promise<RemoteRunner>;
  /** The action ended, and its code did not look at the branch or the commit. */
  readonly passed: (action: string) => Promise<void>;
  /** The action does not run, because it passed on this code. */
  readonly reused: (action: string) => Promise<void>;
}

/** How the CI file starts its actions, one after the other. */
class RemotePipeline extends RpcTarget {
  readonly #calls: PipelineCalls;

  constructor(calls: PipelineCalls) {
    super();
    this.#calls = calls;
  }

  listed(actions: SentActions) {
    return this.#calls.listed(actions);
  }

  begin(action: string | null) {
    return this.#calls.begin(action);
  }

  passed(action: string) {
    return this.#calls.passed(action);
  }

  reused(action: string) {
    return this.#calls.reused(action);
  }
}

interface CiFileEntry extends Rpc.WorkerEntrypointBranded {
  /** The actions that listen to events of the project. */
  listeners(): Promise<ActionCalls.EventActions>;
  /** Run one of them. The answer is what it asks for. */
  react(name: string, happened: ActionCalls.Happened): Promise<ReadonlyArray<ActionCalls.Call>>;
  run(
    facts: Facts,
    asked: string | null,
    pipeline: RemotePipeline,
    /** The actions that passed on this code before the merge. */
    passed: ReadonlyArray<string>,
  ): Promise<void>;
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
  /** The hash of all files of the commit, when it is known. */
  readonly tree: string | null;
  /** The actions that passed on this code before the merge. */
  readonly passed: ReadonlyArray<string>;
}

interface StartOptions {
  readonly setup?: boolean;
  readonly action?: string | null;
  /** From a clean checkout, not from the workspace of a step. */
  readonly clean?: boolean;
}

/** The steps one pipeline started. `again` shows a step that is the same as an earlier one. */
const makeSteps = (
  job: Job,
  /** Gets each step with a cache: its label, and all but the files that decides what it leaves. */
  kept: Map<string, string>,
  again: (label: string, command: string, like: string) => Promise<void>,
) => {
  const names = new Set<string>();
  const running: Array<Promise<CiRunnerResult>> = [];

  /** The cached steps from a clean checkout, by all that decides what they leave. */
  const cached = new Map<
    string,
    { readonly name: string; readonly result: Promise<CiRunnerResult> }
  >();

  /** Actions with a failed step, or one that can do something else on another branch. */
  const tied = new Set<string | null>();
  let deploys = false;

  const start = (
    from: Runner,
    options: Checks.StepOptions,
    { setup = false, action = null, clean = false }: StartOptions = {},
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

    if (!Checks.sameEverywhere(options)) tied.add(action);

    const kind = setup
      ? "setup"
      : options.deploy === true
        ? job.preview
          ? "preview"
          : "deploy"
        : "check";

    const asked = options.config?.timeout ?? Checks.STEP_MS;

    const label = Checks.stepLabel(kind, name);

    const command = Checks.stepCommand(options, job);

    const leaves =
      options.cache === undefined
        ? null
        : JSON.stringify([command, options.cwd ?? "", options.cache.inputs]);

    // Two actions often have the same install: the second one takes what the first one left, in this
    // pipeline and in a later one. From the workspace of another step, the same command can leave more.
    const same = clean && options.deploy !== true ? leaves : null;

    if (leaves !== null) kept.set(label, same ?? `${label}\n${leaves}`);

    const before = same === null ? undefined : cached.get(same);

    const run = () =>
      from({
        name: label,
        command,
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

    const step =
      before === undefined
        ? run()
        : before.result.then(async (result) => {
            await again(label, command, before.name);

            return result;
          });

    if (same !== null && before === undefined) cached.set(same, { name, result: step });

    running.push(step);
    // Also counted when the CI file does not wait for it.
    step.catch(() => tied.add(action));

    return step;
  };

  return {
    start,
    /** Whether a deploy step started. */
    deployed: () => deploys,
    /** Something in the action can do something else on another branch. */
    tie: (action: string | null) => tied.add(action),
    /** Whether an action that ended says the same for each commit with these files. */
    counts: (action: string | null) => !tied.has(action),
    /** Wait for every step; true when one failed. */
    settle: async () =>
      (await Promise.allSettled(running)).some((result) => result.status === "rejected"),
  };
};

type Steps = ReturnType<typeof makeSteps>;

const decodeActions = Schema.decodeUnknownSync(Schema.NullOr(Schema.Array(Action)));

const decodeOptions = Schema.decodeUnknownSync(Checks.StepOptions);

const remoteRunner = (
  steps: Steps,
  from: Runner,
  job: Job,
  action: string | null,
  clean = true,
): RemoteRunner =>
  new RemoteRunner(async (raw) => {
    const options = decodeOptions(raw);

    // Only the default branch deploys, whatever the file of another branch says. A change gets a preview.
    // A file that is one function has its deploy among its checks: asked for the checks, leave it out.
    const onlyChecks = action === null && job.action === CHECKS_ACTION.name;

    const elsewhere = (job.fork || job.branch !== job.defaultBranch) && !job.preview;

    if (options.deploy === true && (elsewhere || onlyChecks)) {
      steps.tie(action);

      return remoteRunner(steps, from, job, action, clean);
    }

    const result = await steps.start(from, options, { action, clean });

    return remoteRunner(steps, (next) => result.runner(next), job, action, false);
  });

export class PipelineWorkflow extends CIWorkflow<Env, Checks.RunRequest> {
  /** The steps with a cache, by label, with all but the files that decides what they leave. */
  readonly #kept = new Map<string, string>();

  /** Why the last try of a step ended, when its command is not the reason. */
  readonly #ended = new Map<string, string>();

  readonly #opened: Array<DurableObjectStub<CiSandbox>> = [];

  /** The SDK asks the class for this. */
  static getProvider() {
    return farstepSource;
  }

  override run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    const env = this.env;
    const request = requestOf(event.payload.providerData);

    Object.defineProperty(this, "env", {
      value: {
        ...env,
        SANDBOX: assigned(env.SANDBOX, runHeader(request.run), this.#opened),
        BACKUP_BUCKET: withCacheOf(env.BACKUP_BUCKET, request),
      },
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
              return await underWay.run(
                {
                  sandbox: null,
                  kept: this.#kept.get(name) ?? null,
                  key: null,
                  before: this.#ended.get(name) ?? null,
                },
                () => callback(context),
              );
            } catch (cause) {
              if (EXIT.test(messageOf(cause))) throw new NonRetryableError(messageOf(cause));

              this.#ended.set(name, messageOf(cause).slice(0, 500));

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

    const source = sourceOf(env, request);

    // Without it nothing is skipped, so a failure here must not end the pipeline.
    const tree = await step.do("read the tree", {}, () => source.tree(facts.sha).catch(() => null));

    const job: Job = {
      ...facts,
      accountId: request.accountId ?? null,
      action: request.action ?? null,
      tree,
      passed: (facts.event === "merge" ? (request.passed ?? []) : []).flatMap((item) =>
        item.tree === tree ? [item.action] : [],
      ),
    };

    const steps = makeSteps(job, this.#kept, async (label, command, like) => {
      const shown = Checks.readLabel(label);

      if (shown === null) return;

      await step.do(label, {}, async () => {
        await report(
          env,
          request,
          Checks.Report.cases.StepStarted.make({
            ...shown,
            command: Checks.shownCommand(command),
          }),
        );
        await report(
          env,
          request,
          Checks.Report.cases.StepEnded.make({
            name: shown.name,
            success: true,
            exitCode: 0,
            log: `Not run again: "${like}" did the same in this pipeline, and its files are used.`,
          }),
        );

        return true;
      });
    });

    /** Keep that an action passed on these files, for the merge. */
    const passed = async (action: string, key: string | null) => {
      if ((await steps.settle()) || !steps.counts(key) || tree === null) return;

      await report(env, request, Checks.Report.cases.ActionPassed.make({ action, tree }));
    };

    const reused = (action: string) =>
      report(env, request, Checks.Report.cases.ActionReused.make({ action, tree: tree ?? "" }));

    let error: string | null = null;

    /** What the repository can do is what its default branch says. */
    const listed = (actions: ReadonlyArray<Action> | null) =>
      job.fork || job.branch !== job.defaultBranch
        ? Promise.resolve()
        : report(env, request, Checks.Report.cases.Listed.make({ actions }));

    if (facts.preview)
      await step
        .do("read the Wrangler files", {}, async () => {
          const paths = DeployRisks.configsIn((await source.paths(facts.sha)) ?? []);
          const plans: Array<DeployRisks.Plan> = [];

          for (const path of paths) {
            const text = await source.text(facts.sha, path);

            if (text !== null) plans.push(...DeployRisks.plansOf(path, text));
          }

          if (plans.length > 0)
            await report(env, request, Checks.Report.cases.Planned.make({ plans }));

          return true;
        })
        // The checks are worth more than this comparison.
        .catch(() => false);

    try {
      const file = await step.do("read the CI file", {}, () => source.text(facts.sha, CI_FILE));

      if (file !== null)
        await this.#byFile(file, steps, ci.runner, facts, job, {
          listed: (actions) => listed(decodeActions(actions)),
          passed: (action) => passed(action, action),
          reused,
        });
      else {
        await listed(null);
        await this.#byDefault(job, source, step, steps, ci.runner, {
          passed: () => passed(CHECKS_ACTION.name, null),
          reused: () => reused(CHECKS_ACTION.name),
        });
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

    // After the report, so that nobody waits for machines to stop.
    await Promise.allSettled(this.#opened.map((sandbox) => sandbox.drop()));
  }

  /** Run the repository's own CI file, in a Worker with nothing but `runner`. */
  async #byFile(
    file: string,
    steps: Steps,
    runner: Runner,
    facts: Facts,
    job: Job,
    calls: Omit<PipelineCalls, "begin">,
  ) {
    const code = workerOf(file);
    const worker = this.env.LOADER.get(await workerName(file), () => code);

    const pipeline = new RemotePipeline({
      ...calls,
      begin: async (action) => {
        // In the order of the file: a deploy after the checks needs no more than that.
        if (await steps.settle()) throw new Error("an earlier action failed");

        return remoteRunner(steps, runner, job, action);
      },
    });

    await worker.getEntrypoint<CiFileEntry>().run(facts, job.action, pipeline, job.passed);
  }

  /** No CI file: install, then the known scripts of package.json side by side, then after a merge the deploy. */
  async #byDefault(
    job: Job,
    source: Source,
    step: WorkflowStep,
    steps: Steps,
    runner: Runner,
    checked: { readonly passed: () => Promise<void>; readonly reused: () => Promise<void> },
  ) {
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

    const again = job.action === null && job.passed.includes(CHECKS_ACTION.name);

    if (again) {
      await checked.reused();

      if (plan.deploy === null) return;
    }

    const installed =
      plan.install === null
        ? null
        : await steps.start(runner, plan.install, { setup: true, clean: true });

    const ready: Runner = installed === null ? runner : (next) => installed.runner(next);

    // For a deploy alone, only what it sends.
    const checks =
      again || job.action === PREVIEW_ONLY
        ? plan.checks.filter((check) => check.name === "build")
        : plan.checks;

    const done = await Promise.allSettled(
      checks.map(async (check) => ({
        name: check.name,
        result: await steps.start(ready, check),
      })),
    );

    if (done.some((item) => item.status === "rejected")) return;

    if (!again && job.action !== PREVIEW_ONLY) await checked.passed();

    if (plan.deploy === null) return;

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
    // These two only go into the SDK's cache keys, which `withCacheOf` replaces.
    repo: request.run.store,
    ref: "refs/heads/any",
    sha,
    trigger: "push",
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

const ENDED = new Set<InstanceStatus["status"]>(["complete", "errored", "terminated"]);

/** Fails when Cloudflare cannot say: a short fault is no proof that the Workflow is gone. */
const alive = async (env: Env, instance: string) => {
  try {
    const { status } = await (await env.CI_WORKFLOW.get(instance)).status();

    return !ENDED.has(status);
  } catch (cause) {
    if (messageOf(cause).includes("instance.not_found")) return false;

    throw cause;
  }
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
