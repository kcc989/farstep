import {
  CI_CONFIG_PATH,
  CiConfig,
  LOG_LIMIT,
  type Check,
  type CheckSummary,
  type Pipeline,
  type PipelineState,
  type PipelineStep,
  type StepKind,
} from "@farstep/contract/Checks";
import { codeRemote } from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { quote } from "./Box.ts";

/**
 * The plain logic of pipelines: what a commit's steps are, the scripts that run
 * them in a workspace container, and how their state reads. The Pipeline
 * Durable Object does the rest (queue, container, storage).
 */

/** Where the commit is cloned, and where the runner keeps its files. */
export const SOURCE_DIR = "/workspace/ci";
export const STATE_DIR = "/var/farstep/ci";

/** One step may run this long; then it is ended and counts as failed. */
export const STEP_SECONDS = 20 * 60;

/** A pipeline may run this long from its start. */
export const PIPELINE_MS = 45 * 60 * 1000;

/** What a deploy command sends as its Cloudflare token; the egress proxy puts the real one in its place. */
export const TOKEN_PLACEHOLDER = "farstep-egress";

const MARK = (name: string) => `--farstep-ci-${name}--`;

const LOCKFILES = ["bun.lock", "bun.lockb", "pnpm-lock.yaml", "yarn.lock", "package-lock.json"];

/** Scripts of package.json that become checks when the repository has no settings file. */
const KNOWN_SCRIPTS = ["lint", "typecheck", "test", "build"];

const SHA = /^[0-9a-f]{40,64}$/;

export const isSha = (text: string) => SHA.test(text);

/** A branch name that is safe to put in a ref. */
export const isBranch = (text: string) =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/.test(text) && !text.includes("..");

/**
 * Clone the repository, check out the commit (or the branch tip when `sha` is
 * empty) and print what the plan needs. Exit 3: no clone. Exit 4: no such commit.
 */
export const prepareScript = (repository: string, branch: string, sha: string) =>
  [
    `rm -rf ${SOURCE_DIR} ${STATE_DIR}`,
    `mkdir -p ${STATE_DIR}`,
    `git clone -q --no-single-branch ${quote(codeRemote(repository))} ${SOURCE_DIR} 2>&1 || exit 3`,
    `cd ${SOURCE_DIR}`,
    `git checkout -q --detach ${quote(sha === "" ? `origin/${branch}` : sha)} 2>&1 || exit 4`,
    `echo ${MARK("sha")}`,
    "git rev-parse HEAD",
    `echo ${MARK("config")}`,
    `head -c 65536 ${CI_CONFIG_PATH} 2>/dev/null`,
    `echo; echo ${MARK("package")}`,
    "head -c 262144 package.json 2>/dev/null",
    `echo; echo ${MARK("locks")}`,
    `ls ${LOCKFILES.join(" ")} 2>/dev/null`,
    "true",
  ].join("\n");

export interface Prepared {
  readonly sha: string;
  /** The text of the settings file; null when the repository has none. */
  readonly config: string | null;
  readonly packageJson: string | null;
  readonly lockfiles: ReadonlyArray<string>;
}

const between = (output: string, from: string, to: string | null) => {
  const start = output.indexOf(`${MARK(from)}\n`);

  if (start === -1) return "";

  const rest = output.slice(start + MARK(from).length + 1);
  const end = to === null ? -1 : rest.indexOf(`${MARK(to)}\n`);

  return (end === -1 ? rest : rest.slice(0, end)).trim();
};

export const readPrepared = (output: string): Prepared | null => {
  const sha = between(output, "sha", "config");

  if (!isSha(sha)) return null;

  const config = between(output, "config", "package");
  const packageJson = between(output, "package", "locks");

  return {
    sha,
    config: config === "" ? null : config,
    packageJson: packageJson === "" ? null : packageJson,
    lockfiles: between(output, "locks", null)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
  };
};

const PackageJson = Schema.Struct({
  scripts: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

/** The install command and the script runner of the repository's package manager. */
const packageManager = (lockfiles: ReadonlyArray<string>) => {
  if (lockfiles.includes("bun.lock") || lockfiles.includes("bun.lockb"))
    return {
      // The workspace image has Node and npm only.
      setup:
        "command -v bun >/dev/null 2>&1 || npm install -g bun >/dev/null 2>&1; bun install --frozen-lockfile",
      run: "bun run",
    };

  if (lockfiles.includes("pnpm-lock.yaml"))
    return { setup: "corepack enable pnpm && pnpm install --frozen-lockfile", run: "pnpm run" };

  if (lockfiles.includes("yarn.lock"))
    return { setup: "corepack enable yarn && yarn install --frozen-lockfile", run: "yarn run" };

  return {
    setup: lockfiles.includes("package-lock.json") ? "npm ci" : "npm install",
    run: "npm run",
  };
};

/** The settings a repository gets when it has no settings file: its package.json scripts. */
export const detect = (packageJson: string | null, lockfiles: ReadonlyArray<string>): CiConfig => {
  const manifest =
    packageJson === null
      ? Option.none()
      : Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson))(packageJson);

  if (Option.isNone(manifest)) return {};

  const scripts = manifest.value.scripts ?? {};
  const manager = packageManager(lockfiles);

  const checks = KNOWN_SCRIPTS.flatMap((name) =>
    scripts[name] === undefined ? [] : [{ name, run: `${manager.run} ${name}` }],
  );

  return checks.length === 0 ? {} : { setup: manager.setup, checks };
};

export interface Plan {
  readonly steps: ReadonlyArray<PipelineStep>;
  readonly env: Readonly<Record<string, string>>;
  /** Why there are no steps, or why the settings could not be used. */
  readonly note: string | null;
  /** The settings file is there and cannot be read: the pipeline fails. */
  readonly invalid: boolean;
}

const step = (kind: StepKind, name: string, command: string): PipelineStep => ({
  name,
  kind,
  command,
  state: "queued",
  startedAt: null,
  endedAt: null,
  exitCode: null,
});

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The steps of one commit. A deploy is planned only for a push to its branch. */
export const plan = (prepared: Prepared, branch: string, defaultBranch: string): Plan => {
  let config: CiConfig;

  if (prepared.config === null) {
    config = detect(prepared.packageJson, prepared.lockfiles);
  } else {
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(CiConfig))(prepared.config);

    if (Option.isNone(decoded))
      return {
        steps: [],
        env: {},
        note: `${CI_CONFIG_PATH} could not be read. It needs "checks": a list of { "name", "run" }, and can have "setup", "deploy": { "run", "branch" } and "env".`,
        invalid: true,
      };

    config = decoded.value;
  }

  const steps: Array<PipelineStep> = [];
  const seen = new Set<string>();

  const add = (kind: StepKind, name: string, command: string) => {
    const base = name.trim().slice(0, 60) || kind;
    let unique = base;

    for (let n = 2; seen.has(unique); n++) unique = `${base} ${n}`;

    seen.add(unique);

    if (command.trim() !== "") steps.push(step(kind, unique, command.trim()));
  };

  if (config.setup !== undefined) add("setup", "setup", config.setup);

  for (const check of config.checks ?? []) add("check", check.name, check.run);

  const deploy = config.deploy;

  if (deploy !== undefined && branch === (deploy.branch ?? defaultBranch))
    add("deploy", "deploy", deploy.run);

  const env: Record<string, string> = {};

  for (const [name, value] of Object.entries(config.env ?? {})) {
    if (ENV_NAME.test(name)) env[name] = value;
  }

  return {
    steps,
    env,
    note:
      steps.length === 0
        ? `No checks are set up. Add ${CI_CONFIG_PATH}, or lint, typecheck, test or build scripts in package.json.`
        : null,
    invalid: false,
  };
};

/**
 * The runner: every step in order, each with its own log, start, end and exit
 * file, so the Durable Object can read progress at any time and after a
 * restart. A failed setup skips the rest; a failed check skips only the deploy.
 */
export const runnerScript = (
  steps: ReadonlyArray<PipelineStep>,
  env: Readonly<Record<string, string>>,
  facts: { readonly sha: string; readonly branch: string; readonly repository: string },
) =>
  [
    "#!/bin/sh",
    `D=${STATE_DIR}`,
    `cd ${SOURCE_DIR} || exit 1`,
    "export CI=true",
    `export FARSTEP_SHA=${quote(facts.sha)}`,
    `export FARSTEP_BRANCH=${quote(facts.branch)}`,
    `export FARSTEP_REPOSITORY=${quote(facts.repository)}`,
    ...Object.entries(env).map(([name, value]) => `export ${name}=${quote(value)}`),
    "failed=0",
    "blocked=0",
    "step() {",
    '  if [ "$blocked" = 1 ] || { [ "$2" = deploy ] && [ "$failed" = 1 ]; }; then',
    '    echo skip > "$D/$1.exit"',
    "    return",
    "  fi",
    // The real token never enters the container: see TOKEN_PLACEHOLDER.
    `  [ "$2" = deploy ] && export CLOUDFLARE_API_TOKEN="\${CLOUDFLARE_API_TOKEN:-${TOKEN_PLACEHOLDER}}"`,
    '  date +%s%3N > "$D/$1.start"',
    `  timeout -k 10 ${STEP_SECONDS} sh -lc "$3" > "$D/$1.log" 2>&1 < /dev/null`,
    "  code=$?",
    '  date +%s%3N > "$D/$1.end"',
    '  echo "$code" > "$D/$1.exit"',
    '  if [ "$code" -ne 0 ]; then',
    "    failed=1",
    '    [ "$2" = setup ] && blocked=1',
    "  fi",
    "}",
    ...steps.map((item, index) => `step ${index} ${item.kind} ${quote(item.command)}`),
    'touch "$D/done"',
    "",
  ].join("\n");

/** Write the runner and start it in its own session; the command returns at once. */
export const launchScript = (runner: string) =>
  [
    `mkdir -p ${STATE_DIR}`,
    `printf %s ${quote(runner)} > ${STATE_DIR}/run.sh`,
    `setsid sh ${STATE_DIR}/run.sh > /dev/null 2>&1 < /dev/null &`,
    "echo started",
  ].join("\n");

/** Print each step's files on one line, then whether the runner ended. */
export const statusScript = (count: number) =>
  [
    `cd ${STATE_DIR} 2>/dev/null || exit 0`,
    `for n in $(seq 0 ${Math.max(0, count - 1)}); do`,
    '  echo "step $n $(cat $n.start 2>/dev/null || echo -) $(cat $n.end 2>/dev/null || echo -) $(cat $n.exit 2>/dev/null || echo -)"',
    "done",
    "[ -f done ] && echo done",
    "true",
  ].join("\n");

/** The size of a step's log, a mark, and its end. */
export const logScript = (index: number) =>
  `cd ${STATE_DIR} 2>/dev/null || exit 0; wc -c < ${index}.log 2>/dev/null || echo 0; echo ${MARK("log")}; tail -c ${LOG_LIMIT} ${index}.log 2>/dev/null; true`;

// oxlint-disable-next-line no-control-regex -- terminal color and cursor codes start with ESC.
const ANSI = /\u001B\[[0-9;?]*[A-Za-z]/g;

export const readLog = (output: string) => {
  const at = output.indexOf(`${MARK("log")}\n`);

  if (at === -1) return { text: "", truncated: false };

  const size = Number(output.slice(0, at).trim());

  return {
    text: output.slice(at + MARK("log").length + 1).replace(ANSI, ""),
    truncated: Number.isSafeInteger(size) && size > LOG_LIMIT,
  };
};

export interface Status {
  readonly steps: ReadonlyArray<PipelineStep>;
  /** The runner wrote its last file. */
  readonly done: boolean;
}

const numberOr = (text: string | undefined) => {
  const value = Number(text);

  return text === undefined || text === "-" || !Number.isSafeInteger(value) ? null : value;
};

/** The steps as the runner's files show them. A step with no line keeps its state. */
export const readStatus = (steps: ReadonlyArray<PipelineStep>, output: string): Status => {
  const lines = output.split("\n").map((line) => line.trim());
  const next = [...steps];

  for (const line of lines) {
    const [word, n, start, end, exit] = line.split(" ");
    const index = numberOr(n);
    const current = index === null ? undefined : next[index];

    if (word !== "step" || index === null || current === undefined) continue;

    const startedAt = numberOr(start);
    const endedAt = numberOr(end);
    const exitCode = numberOr(exit);

    next[index] =
      exit === "skip"
        ? { ...current, state: "skipped" }
        : exitCode !== null
          ? {
              ...current,
              state: exitCode === 0 ? "success" : "failure",
              startedAt,
              endedAt,
              exitCode,
            }
          : startedAt !== null
            ? { ...current, state: "running", startedAt }
            : current;
  }

  return { steps: next, done: lines.includes("done") };
};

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

/** The end state of a pipeline whose runner ended. */
export const endState = (steps: ReadonlyArray<PipelineStep>): PipelineState =>
  steps.some((item) => item.state === "failure") ? "failure" : "success";

const checkOf = (item: PipelineStep, live: boolean): Check => ({
  name: item.name,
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
    checks: pipeline.steps.map((item) => checkOf(item, live)),
    pipelineId: pipeline.id,
    updatedAt: pipeline.endedAt ?? pipeline.startedAt ?? pipeline.createdAt,
  };
};

/** Ids sort by time, so a list of a repository's keys is in the order of its pushes. */
export const pipelineId = (at: number, sha: string, salt: string) =>
  `${at.toString(36).padStart(9, "0")}-${(sha === "" ? salt : sha).slice(0, 7)}`;

export const isPipelineId = (text: string) => /^[0-9a-z]{9}-[0-9a-zA-Z]{1,7}$/.test(text);
