import { RepositoryHost } from "@farstep/contract/Project";
import {
  Action,
  CHECKS_ACTION,
  CI_FILE,
  DEPLOY_ACTION,
  isPreviewStep,
  stepName,
  LOG_LIMIT,
  type Check,
  type CheckSummary,
  type DeployPlan,
  type Preview,
  type Pipeline,
  type PipelineState,
  type PipelineStep,
  PipelineTrigger,
  StepKind,
} from "@farstep/contract/Checks";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { quote } from "./Box.ts";
import * as DeployRisks from "./DeployRisks.ts";
import { REFUSAL_MARK } from "./PreviewGate.ts";

/**
 * The plain logic of pipelines, shared by the Api Worker (the Pipeline Durable
 * Object, which keeps them) and the Ci Worker (which runs them on Cloudflare's
 * CI SDK): what a step is, what the two Workers tell each other, and how a
 * commit's checks read.
 */

/** A pipeline may take this long from its start; then it is stopped and fails. */
export const PIPELINE_MS = 60 * 60 * 1000;

/** The longest time one step may ask for, and what it gets when it asks for nothing. */
export const STEP_LIMIT_MS = 30 * 60 * 1000;
export const STEP_MS = 15 * 60 * 1000;

/** Steps one pipeline may start. */
export const STEPS_LIMIT = 40;

/** What a deploy command sends as its Cloudflare token; the egress proxy puts the real one in its place. */
export const TOKEN_PLACEHOLDER = "farstep-egress";

/** The host whose secrets only a deploy step gets. */
export const DEPLOY_HOST = "api.cloudflare.com";

/** Scripts of package.json that become checks when the repository has no CI file. */
const KNOWN_SCRIPTS = ["lint", "typecheck", "test", "build"];

/** The files that say how Wrangler deploys a repository. */
export const WRANGLER_FILES = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"] as const;

/** The file of `cf`, Cloudflare's newer tool. It calls Wrangler, and sends the same requests. */
export const CF_FILES = ["cloudflare.config.ts"] as const;

/** The tool that a repository is set up for. */
export type DeployTool = "wrangler" | "cf";

export const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
] as const;

const SHA = /^[0-9a-f]{40,64}$/;

export const isSha = (text: string) => SHA.test(text);

/** A branch name that is safe to put in a ref. */
export const isBranch = (text: string) =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/.test(text) && !text.includes("..");

/* ---------- what the two Workers tell each other ---------- */

/** Names a live pipeline to the Api. `key` is a random secret of this one pipeline. */
export const RunRef = Schema.Struct({
  /** The Pipeline Durable Object: the name the repository is stored under. */
  store: Schema.String,
  id: Schema.String,
  key: Schema.String,
});

export type RunRef = typeof RunRef.Type;

/** An action whose checks passed, and on which code: the hash of all files of the commit. */
export const Passed = Schema.Struct({
  tree: Schema.String,
  sha: Schema.String,
  action: Schema.String,
});

export type Passed = typeof Passed.Type;

/** What the Ci Worker needs to run a pipeline. */
export const RunRequest = Schema.Struct({
  run: RunRef,
  /** The id the Workflow gets. */
  instance: Schema.String,
  /** The name the project knows the repository by. */
  repository: Schema.String,
  branch: Schema.String,
  defaultBranch: Schema.String,
  /** Empty: the tip of the branch. */
  sha: Schema.String,
  /** The thread whose copy of the repository holds the commit; missing: the repository itself. */
  fork: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Where the code is; missing: stored in Farstep. */
  host: Schema.optionalKey(RepositoryHost),
  /** The connected Cloudflare account its deploy steps use; null or missing: none. */
  accountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The commit is a change's, and its deploy steps deploy a preview of it. */
  preview: Schema.optionalKey(Schema.Boolean),
  /** Missing: a push. */
  trigger: Schema.optionalKey(PipelineTrigger),
  /** The one action to run; null or missing: those that listen to the trigger. */
  action: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** After a merge: what passed before. An action does not run again on the same code. */
  passed: Schema.optionalKey(Schema.Array(Passed)),
});

export type RunRequest = typeof RunRequest.Type;

/** The answer to a start: the commit the pipeline runs on, or why it did not start. */
export const Started = Schema.TaggedUnion({
  Running: { sha: Schema.String },
  Refused: { message: Schema.String },
});

export type Started = typeof Started.Type;

/** Whether a pipeline's Workflow still works on it. */
export const Alive = Schema.Struct({ alive: Schema.Boolean });

/** What the Ci Worker reports while it runs a pipeline. */
export const Report = Schema.TaggedUnion({
  /** The actions of the CI file; null: the repository has none. Only from the default branch. */
  Listed: { actions: Schema.NullOr(Schema.Array(Action)) },
  StepStarted: { name: Schema.String, kind: StepKind, command: Schema.String },
  StepEnded: {
    name: Schema.String,
    success: Schema.Boolean,
    exitCode: Schema.NullOr(Schema.Number),
    log: Schema.String,
  },
  /** All steps of an action passed, and nothing in it depends on the branch or the commit. */
  ActionPassed: { action: Schema.String, tree: Schema.String },
  /** An action did not run, because it passed on the same code. */
  ActionReused: { action: Schema.String, tree: Schema.String },
  /** What the Wrangler files of a change want from production. */
  Planned: { plans: Schema.Array(DeployRisks.Plan) },
  /** `error`: why the pipeline's own code failed; null when only a step did, or nothing. */
  Ended: { error: Schema.NullOr(Schema.String) },
});

export type Report = typeof Report.Type;

/** The header that names the pipeline on a call from the Ci Worker, as JSON of a RunRef. */
export const RUN_HEADER = "x-farstep-ci-run";

/** Set on a request that a step's container made. Absent on a report. */
export const STEP_HEADER = "x-farstep-ci-step";

/** What a step's container may do on the network. */
export const StepRole = Schema.Literals(["check", "deploy", "preview"]);

export type StepRole = typeof StepRole.Type;

/**
 * Whose saved workspaces a pipeline uses: it writes `own`, and reads `own` and then `main`. All
 * repositories share one bucket, so each name starts with the repository's stored name, which has its
 * project in it. The default branch never reads what a change wrote.
 */
export const cacheScopes = (
  request: Pick<RunRequest, "run" | "branch" | "defaultBranch" | "fork">,
) => {
  const of = (...parts: ReadonlyArray<string>) =>
    [request.run.store, ...parts].map(encodeURIComponent).join("/");

  const fork = request.fork ?? null;

  return {
    own: fork === null ? of("branch", request.branch) : of("fork", fork, request.branch),
    main: of("branch", request.defaultBranch),
  };
};

/* ---------- steps ---------- */

/** The options `ci.runner` takes in the CI file: those of Cloudflare's CI SDK, and `deploy`. */
export const StepOptions = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  cwd: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  cache: Schema.optionalKey(Schema.Struct({ inputs: Schema.Array(Schema.String) })),
  config: Schema.optionalKey(Schema.Struct({ timeout: Schema.optionalKey(Schema.Number) })),
  /**
   * The only step that can use the Cloudflare token. On the default branch it deploys; for a
   * change it deploys the change's preview; on other branches it does not run.
   */
  deploy: Schema.optionalKey(Schema.Boolean),
});

export type StepOptions = typeof StepOptions.Type;

/**
 * The name a step has in the SDK. The kind leads, so the name of the step's
 * sandbox says whether it may deploy.
 */
export const stepLabel = (kind: StepKind, name: string) => `${kind}: ${name}`;

export const readLabel = (
  label: string,
): { readonly kind: StepKind; readonly name: string } | null => {
  const at = label.indexOf(": ");
  const kind = Schema.decodeUnknownOption(StepKind)(label.slice(0, at));

  return at === -1 || Option.isNone(kind) ? null : { kind: kind.value, name: label.slice(at + 2) };
};

/** Where the plain values end and the step's own command starts. */
const COMMAND_MARK = "\n# step\n";

/** The command as the CI file has it, without the values in front of it. */
export const shownCommand = (command: string) => {
  const at = command.indexOf(COMMAND_MARK);

  return at === -1 ? command : command.slice(at + COMMAND_MARK.length).trim();
};

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The command the sandbox runs. Plain values go in front of it, not in the SDK's
 * `env`: the SDK treats those as secrets and blanks each one out in the log. A
 * cached step gets no facts of the commit, because its command is part of its key.
 */
export const stepCommand = (
  options: StepOptions,
  facts: {
    readonly repository: string;
    readonly branch: string;
    readonly sha: string;
    readonly accountId?: string | null;
    readonly preview?: boolean;
  },
) => {
  const values: Record<string, string> = {};

  if (options.cache === undefined) {
    values["FARSTEP_REPOSITORY"] = facts.repository;
    values["FARSTEP_BRANCH"] = facts.branch;
    values["FARSTEP_SHA"] = facts.sha;
  }

  if (options.deploy === true) {
    values["CLOUDFLARE_API_TOKEN"] = TOKEN_PLACEHOLDER;

    if (facts.accountId != null) values["CLOUDFLARE_ACCOUNT_ID"] = facts.accountId;

    if (facts.preview === true) values["FARSTEP_PREVIEW"] = "true";
  }

  for (const [name, value] of Object.entries(options.env ?? {})) {
    if (ENV_NAME.test(name)) values[name] = value;
  }

  // One log, in the order the lines were written.
  const before = [
    "exec 2>&1",
    ...Object.entries(values).map(([name, value]) => `export ${name}=${quote(value)}`),
  ].join("\n");

  return `${before}${COMMAND_MARK}${options.command}\n`;
};

const PackageJson = Schema.Struct({
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

/** The install command and the script runner of the repository's package manager. */
const packageManager = (lockfile: string | null) => {
  if (lockfile === "bun.lock" || lockfile === "bun.lockb")
    return { install: "bun install --frozen-lockfile", run: "bun run" };

  if (lockfile === "pnpm-lock.yaml")
    return {
      install: "npm install -g pnpm && pnpm install --frozen-lockfile",
      run: "npx --yes pnpm run",
    };

  if (lockfile === "yarn.lock")
    return {
      install: "npm install -g corepack && corepack enable && yarn install --immutable",
      run: "npx --yes corepack yarn run",
    };

  return { install: lockfile === null ? "npm install" : "npm ci", run: "npm run" };
};

/**
 * What a repository without a CI file gets: install, then its known package.json
 * scripts. `deploys`: then its `deploy` script, or the tool whose file it has.
 */
export const defaultSteps = (
  packageJson: string | null,
  lockfile: string | null,
  deploys: { readonly tool: DeployTool | null } | null = null,
) => {
  const manifest =
    packageJson === null
      ? Option.none()
      : Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson))(packageJson);

  const scripts = Option.isSome(manifest) ? (manifest.value.scripts ?? {}) : {};
  const manager = packageManager(lockfile);

  const checks = KNOWN_SCRIPTS.flatMap((name): ReadonlyArray<StepOptions> =>
    scripts[name] === undefined ? [] : [{ name, command: `${manager.run} ${name}` }],
  );

  const deployCommand =
    deploys === null
      ? null
      : scripts["deploy"] !== undefined
        ? `${manager.run} deploy`
        : deploys.tool === null
          ? null
          : `npx --yes ${deploys.tool} deploy`;

  const deploy: StepOptions | null =
    deployCommand === null ? null : { name: "deploy", command: deployCommand, deploy: true };

  if (checks.length === 0 && deploy === null) return null;

  const install: StepOptions | null = Option.isNone(manifest)
    ? null
    : lockfile === null
      ? { name: "install", command: manager.install }
      : {
          name: "install",
          command: manager.install,
          cache: { inputs: [lockfile, "package.json", "**/package.json"] },
        };

  return { install, checks, deploy };
};

/** The files that can say how a repository deploys and whose text matters. */
export const PLAN_FILES = [CI_FILE, "package.json"] as const;

/**
 * How a repository deploys, by the same order as a pipeline: its CI file, the `deploy` script,
 * then the tool whose file it has. `texts` holds the files of PLAN_FILES that it has.
 */
export const deployHow = (
  paths: ReadonlyArray<string>,
  texts: Readonly<Partial<Record<(typeof PLAN_FILES)[number], string>>>,
): DeployPlan["how"] => {
  if (paths.includes(CI_FILE)) {
    const file = texts[CI_FILE];

    if (file === undefined) return "unknown";

    return /\bdeploy["']?\s*:\s*true\b/.test(file) ? "actions" : "none";
  }

  const deploy = defaultSteps(texts["package.json"] ?? null, null, { tool: null })?.deploy;

  if (deploy != null) return "script";

  if (WRANGLER_FILES.some((file) => paths.includes(file))) return "wrangler";

  return CF_FILES.some((file) => paths.includes(file)) ? "cf" : "none";
};

export const NO_CHECKS_NOTE = `No checks are set up. Add ${CI_FILE}, or lint, typecheck, test or build scripts in package.json.`;

// oxlint-disable-next-line no-control-regex -- terminal color and cursor codes start with ESC.
const ANSI = /\u001B\[[0-9;?]*[A-Za-z]/g;

/** A step's output as it is kept: no terminal codes, and only its end. */
export const keepLog = (text: string) => {
  const plain = text.replace(ANSI, "");

  return { text: plain.slice(-LOG_LIMIT), truncated: plain.length > LOG_LIMIT };
};

/** Why a pipeline that had to deploy did not. */
export const NO_DEPLOY_NOTE = `Nothing says how to deploy this repository. Add a Wrangler file (wrangler.jsonc) or cloudflare.config.ts, a deploy script in package.json, or a step with deploy: true in ${CI_FILE}.`;

const HOSTNAME = "(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}";

/** An address on Cloudflare's own domains, wherever a deploy command prints it. */
const OWN_ADDRESS = new RegExp(
  `https://(${HOSTNAME.replace("[a-z]{2,}", "(?:workers|pages)\\.dev")})(?![\\w.-]*\\w)`,
  "g",
);

/**
 * Wrangler's line for a custom domain or a route: `  shop.example.com (custom domain)`. `cf` draws
 * a line at its left.
 */
const DOMAIN_LINE = new RegExp(
  `^[\\s|│]*(${HOSTNAME})(?:/\\*)? \\((?:custom domain|zone name: )`,
  "gm",
);

/** When the parts of a step began or ended. A part that did not happen is missing. */
export interface StepMarks {
  /** Farstep asked for the machine. */
  readonly asked?: number;
  /** The machine runs. */
  readonly ready?: number;
  /** The files are there and the command starts. */
  readonly command?: number;
  readonly ended?: number;
  /** The files are stored for the steps after it. */
  readonly saved?: number;
}

const part = (name: string, from: number | undefined, to: number | undefined) =>
  from === undefined || to === undefined ? [] : [`${name} ${((to - from) / 1000).toFixed(1)} s`];

/** Where the time of a step went, in one line under its log. */
export const timesLine = ({ asked, ready, command, ended, saved }: StepMarks) => {
  const parts = [
    ...part("start machine", asked, ready),
    ...part("load files", ready, command),
    ...part("command", command, ended),
    ...part("save files", ended, saved),
  ];

  return parts.length === 0 ? "" : `[Farstep] ${parts.join(", ")}`;
};

/** Where a deploy is live, read from what its command printed. A custom domain goes first. */
export const deployedTo = (log: string): ReadonlyArray<string> => {
  const plain = log.replace(ANSI, "");

  const hosts = [
    ...[...plain.matchAll(DOMAIN_LINE)].map((match) => match[1] ?? ""),
    ...[...plain.matchAll(OWN_ADDRESS)].map((match) => match[1] ?? ""),
  ];

  return [...new Set(hosts)].slice(0, 5).map((host) => `https://${host}`);
};

/* ---------- checks that passed before the merge ---------- */

/** What is kept of an action that passed: enough to show its checks on the merged commit. */
export const PassedAction = Schema.Struct({
  ...Passed.fields,
  projectId: Schema.String,
  at: Schema.Number,
  steps: Schema.Array(
    Schema.Struct({ name: Schema.String, kind: StepKind, command: Schema.String }),
  ),
});

export type PassedAction = typeof PassedAction.Type;

export const PASSED_KEPT = 100;

/** Older results do not count: what the checks read from the network can have changed. */
export const PASSED_MS = 7 * 24 * 60 * 60 * 1000;

/** The branch or the commit is in the command, so it can do something else after the merge. */
const NAMES_COMMIT = /FARSTEP_(?:BRANCH|SHA)\b/;

/** Whether a step does the same on each branch that has the same files. */
export const sameEverywhere = (options: StepOptions) =>
  options.deploy !== true && !NAMES_COMMIT.test(options.command);

export const reusedLog = (sha: string) =>
  `Not run again: this check passed on the same code before the merge (commit ${sha.slice(0, 7)}).`;

/** The steps of one action. A repository without a list of actions has only checks, with no action in their names. */
export const stepsOf = (steps: ReadonlyArray<PipelineStep>, action: string) => {
  const own = steps.filter((step) => step.name.startsWith(`${action} / `));

  return own.length > 0 || action !== CHECKS_ACTION.name
    ? own
    : steps.filter(
        (step) => !step.name.includes(" / ") && (step.kind === "setup" || step.kind === "check"),
      );
};

/* ---------- a pipeline as it runs ---------- */

/** A step started. The same name again is another try of the same step. */
export const startStep = (
  steps: ReadonlyArray<PipelineStep>,
  started: { readonly name: string; readonly kind: StepKind; readonly command: string },
  at: number,
): ReadonlyArray<PipelineStep> => {
  const step: PipelineStep = {
    ...started,
    state: "running",
    startedAt: at,
    endedAt: null,
    exitCode: null,
  };

  return steps.some((item) => item.name === started.name)
    ? steps.map((item) => (item.name === started.name ? step : item))
    : [...steps, step];
};

export const endStep = (
  steps: ReadonlyArray<PipelineStep>,
  ended: { readonly name: string; readonly success: boolean; readonly exitCode: number | null },
  at: number,
): ReadonlyArray<PipelineStep> =>
  steps.map((item) =>
    item.name === ended.name
      ? {
          ...item,
          state: ended.success ? "success" : "failure",
          endedAt: at,
          exitCode: ended.exitCode,
        }
      : item,
  );

/** Steps that did not end are closed: a running one failed, a queued one was not run. */
export const closeSteps = (
  steps: ReadonlyArray<PipelineStep>,
  at: number,
): ReadonlyArray<PipelineStep> =>
  steps.map((item) => {
    if (item.state === "running") return { ...item, state: "failure" as const, endedAt: at };

    if (item.state === "queued") return { ...item, state: "skipped" as const };

    return item;
  });

/**
 * The step that says why a pipeline failed; -1: none. The deploy of the preview goes last: when it
 * failed for a permission of the token, the check of the deploy's risks says more than its log.
 */
export const failedAt = (steps: ReadonlyArray<PipelineStep>) => {
  const check = steps.findIndex((step) => step.state === "failure" && step.kind !== "preview");

  return check === -1 ? steps.findIndex((step) => step.state === "failure") : check;
};

/** How far from its end a log can name what ended the step. */
const LAST_WORDS = 4000;

/**
 * Whether a preview's deploy step ended because of what a preview cannot do, which is no fault of
 * the change. The command can also live with a refusal and fail later, for a reason of its own.
 */
export const endedByRefusal = (log: string) =>
  keepLog(log).text.slice(-LAST_WORDS).includes(REFUSAL_MARK);

/**
 * Whether a pipeline deployed to production: null when it did not have to, or still runs. It can
 * have several deploy steps, and one that failed is a failed deploy.
 */
export const deployed = (pipeline: Pipeline): boolean | null => {
  if (pipeline.state === "queued" || pipeline.state === "running") return null;

  const steps = pipeline.steps.filter((item) => item.kind === "deploy");

  // To cancel a pipeline also closes the step that ran as failed.
  if (steps.some((item) => item.state === "failure"))
    return pipeline.state === "failure" ? false : null;

  if (steps.some((item) => item.state === "success")) return true;

  if (pipeline.state !== "failure") return null;

  return steps.length > 0 || pipeline.action === DEPLOY_ACTION.name ? false : null;
};

/** The action that a step is from. With no list of actions, the names of the steps do not say it. */
const actionOf = ({ name, kind }: PipelineStep) => {
  const at = name.indexOf(" / ");

  return at !== -1
    ? name.slice(0, at)
    : kind === "deploy"
      ? DEPLOY_ACTION.name
      : CHECKS_ACTION.name;
};

/** The actions in which a pipeline failed. Empty: it failed outside of its steps. */
export const failedActions = (pipeline: Pipeline): ReadonlyArray<string> => {
  const failed = pipeline.steps.filter((step) => step.state === "failure").map(actionOf);

  return failed.length === 0 && pipeline.action !== undefined
    ? [pipeline.action]
    : [...new Set(failed)];
};

/**
 * Whether a run by hand ran only the action that was asked for. A repository with no list of actions
 * runs all for a deploy by hand, its checks too, and then no step has the name of an action.
 */
export const ranOneAction = ({ action, steps }: Pipeline) =>
  action !== undefined && steps.every((step) => step.name.startsWith(`${action} / `));

/** A failed step fails the pipeline, also when the CI file caught the error. */
export const endState = (
  steps: ReadonlyArray<PipelineStep>,
  error: string | null,
): "success" | "failure" =>
  error !== null || steps.some((item) => item.state === "failure") ? "failure" : "success";

const checkOf = (pipeline: Pipeline, item: PipelineStep, live: boolean): Check => ({
  name: stepName(pipeline, item),
  state:
    item.state === "success"
      ? "success"
      : item.state === "failure"
        ? "failure"
        : item.state === "skipped" || !live
          ? "neutral"
          : "pending",
  seconds:
    item.startedAt !== null && item.endedAt !== null
      ? Math.max(0, Math.round((item.endedAt - item.startedAt) / 1000))
      : null,
  ...(live && item.state === "running" && item.startedAt !== null
    ? { startedAt: item.startedAt }
    : undefined),
  ...(isPreviewStep(pipeline, item) ? { preview: true } : undefined),
});

/** No pipeline ran on the commit. */
export const noChecks = (repository: string, sha: string): CheckSummary => ({
  repository,
  sha,
  state: "none",
  checks: [],
  pipelineId: null,
  updatedAt: 0,
});

const SUMMARY_STATE: Record<PipelineState, CheckSummary["state"]> = {
  queued: "pending",
  running: "pending",
  success: "success",
  failure: "failure",
  cancelled: "none",
};

/** Its end says whether a merge is live: checks that somebody started by hand do not. */
export const decides = (run: Pipeline) =>
  run.trigger === "merge" ||
  run.action === DEPLOY_ACTION.name ||
  run.steps.some((step) => step.kind === "deploy");

/** What a change request shows for the commit a pipeline ran on. */
export const summaryOf = (pipeline: Pipeline): CheckSummary => {
  const live = pipeline.state === "queued" || pipeline.state === "running";

  return {
    repository: pipeline.repository,
    sha: pipeline.sha,
    state:
      pipeline.state === "success" && pipeline.steps.length === 0
        ? "none"
        : SUMMARY_STATE[pipeline.state],
    checks: pipeline.steps.map((item) => checkOf(pipeline, item, live)),
    pipelineId: pipeline.id,
    updatedAt: pipeline.endedAt ?? pipeline.startedAt ?? pipeline.createdAt,
  };
};

/** The newest commit of a change, as its thread knows it. */
export interface KnownHead {
  readonly sha: string | null;
  /** False: a newer one can be there that the thread did not hear of. */
  readonly sure: boolean;
}

/**
 * The newest commit of a change. `ran`: the commits of its pipelines, the newest pipeline first. A
 * pipeline of a later commit shows that the known one is old. An old commit can run again, so only
 * its first pipeline says when it came.
 */
export const newestCommit = ({ sha, sure }: KnownHead, ran: ReadonlyArray<string>) => {
  if (sure && sha !== null) return sha;

  const [last, ...older] = [...new Set(ran.toReversed())].toReversed();

  return sha === null || older.includes(sha) ? (last ?? sha) : sha;
};

/** How a change's preview stands, from its newest pipeline and what runs at its addresses. */
export const previewOf = (
  newest: Pipeline | undefined,
  served: Pick<Preview, "sha" | "addresses" | "left">,
): Preview => {
  const { sha, addresses, left } = served;
  const step = newest?.steps.find((item) => item.kind === "preview");
  const live = newest?.state === "queued" || newest?.state === "running";

  const state =
    live && step?.state !== "success"
      ? "building"
      : step?.state === "success" && newest?.sha === sha
        ? "ready"
        : step?.state === "failure"
          ? "failed"
          : "none";

  return {
    state,
    sha,
    addresses,
    left,
    note: step?.state === "skipped" ? (newest?.note ?? null) : null,
  };
};

/** Ids sort by time, so a list of a repository's keys is in the order of its pushes. */
export const pipelineId = (at: number, sha: string, salt: string) =>
  `${at.toString(36).padStart(9, "0")}-${(sha === "" ? salt : sha).slice(0, 7)}`;
