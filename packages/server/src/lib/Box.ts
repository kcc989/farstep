import type * as Cloudflare from "@alchemy.run/cloudflare";
import { DEFAULT_SIZE, type WorkspaceSize } from "@farstep/contract/Environment";
import { CONTEXT_HOST } from "@farstep/contract/Project";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import { writeTools } from "./Tools.ts";

type ContainerClient = Cloudflare.ContainerClient;

/** Egress and MCP intercepts registered before the container starts. */
export interface Intercepts {
  readonly egress: Cloudflare.Fetcher;
  readonly mcp: Cloudflare.Fetcher;
  /** Project files at CONTEXT_HOST; threads outside a project have none. */
  readonly context?: Cloudflare.Fetcher;
}

export const MCP_HOST = "mcp.farstep.internal";

/** The per-container CA that signs intercepted HTTPS. It exists only at runtime. */
export const EGRESS_CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";

/**
 * Exec does not inherit the image's ENV, so every exec gets it here. Node and Bun
 * CLIs (Claude Code among them) trust the egress CA only through NODE_EXTRA_CA_CERTS.
 */
export const EXEC_ENV = {
  PATH: "/opt/farstep/bin:/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  HOME: "/root",
  NODE_EXTRA_CA_CERTS: EGRESS_CA,
  // Every HTTPS request goes through the intercept, so its CA alone is the right trust for
  // curl, git and OpenSSL-based tools, whether or not the system bundle took it.
  SSL_CERT_FILE: EGRESS_CA,
  CURL_CA_BUNDLE: EGRESS_CA,
  GIT_SSL_CAINFO: EGRESS_CA,
  GIT_TERMINAL_PROMPT: "0",
  // Cargo's own git code drops the answers of the egress proxy. The git command takes them.
  CARGO_NET_GIT_FETCH_WITH_CLI: "true",
} satisfies Readonly<Record<string, string>>;

/** A request that an object makes itself has no `host` header, and would arrive as `localhost`. */
export const named = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClientRequest.setHeader(request, "host", new URL(request.url).host);

/** A Fetcher whose requests name their host. */
export const withHost = (fetcher: Cloudflare.Fetcher): Cloudflare.Fetcher => ({
  raw: fetcher.raw,
  connect: fetcher.connect,
  // SAFETY: each kind of request goes to the overload of `fetch` for it, and its answer comes back as it is.
  fetch: ((request: HttpClientRequest.HttpClientRequest | HttpServerRequest) =>
    HttpClientRequest.isHttpClientRequest(request)
      ? fetcher.fetch(named(request))
      : fetcher.fetch(request)) as Cloudflare.Fetcher["fetch"],
});

/** Point all outbound HTTP(S) at an egress handler, replacing the one before. */
export const armEgress = (box: ContainerClient, egress: Cloudflare.Fetcher) =>
  Effect.gen(function* () {
    yield* box.interceptAllOutboundHttp(egress);
    yield* box.interceptOutboundHttps("*", egress);
  });

/** Each size with its disk in GB, the smallest first. */
const DISKS: ReadonlyArray<readonly [WorkspaceSize, number]> = [
  ["basic", 4],
  ["standard-1", 8],
  ["standard-2", 12],
  ["standard-3", 16],
  ["standard-4", 20],
];

/**
 * What a container starts as: a size that a project can choose, or one of Farstep's own.
 * - `chat`: a project chat. It reads code and starts threads, and never builds or tests.
 * - `sign-in`: one vendor CLI, to sign in or to read a plan's usage.
 * Memory is nearly the whole cost of a container that waits, so these two get less of it.
 */
export type Machine = WorkspaceSize | "chat" | "sign-in";

/**
 * What the platform starts for a size. Cloudflare's own "standard-1", "-2" and "-3" have 1/2, 1
 * and 2 vCPU. It bills CPU by use and memory by the hour, so more CPU makes the same work faster
 * at about the same cost. A larger size must never be slower: `sizeFor` picks one for a large save.
 */
export const instanceFor = (size: Machine) => {
  if (size === "standard-1") return { vcpu: 4, memoryMib: 4096, diskMb: 8000 };

  if (size === "chat") return { vcpu: 4, memoryMib: 2048, diskMb: 8000 };

  if (size === "sign-in") return { vcpu: 4, memoryMib: 1024, diskMb: 8000 };

  if (size === "standard-2") return { vcpu: 4, memoryMib: 6144, diskMb: 12_000 };

  if (size === "standard-3") return { vcpu: 4, memoryMib: 8192, diskMb: 16_000 };

  return size;
};

/** What Cloudflare bills for a machine while it is up. */
export const billedSize = (size: Machine) => {
  const instance = instanceFor(size);

  if (instance === "basic") return { memoryGib: 1, diskGb: 4 };

  if (instance === "standard-4") return { memoryGib: 12, diskGb: 20 };

  return { memoryGib: instance.memoryMib / 1024, diskGb: instance.diskMb / 1000 };
};

/** Room for the image and for new files next to what a save holds. */
const SPARE_GB = 3;

/**
 * The size to start a saved workspace on: the one the project wants, or the next one whose
 * disk holds the save. A save that does not fit would not restore, and its work would be lost.
 */
export const sizeFor = (wanted: WorkspaceSize, savedBytes: number): WorkspaceSize => {
  const from = DISKS.findIndex(([size]) => size === wanted);
  const fits = DISKS.slice(from).find(([, disk]) => savedBytes / 1e9 + SPARE_GB <= disk);

  return fits?.[0] ?? "standard-4";
};

/** `sizeFor`, with the smaller machine for a project chat on the default size. */
export const machineFor = (
  wanted: WorkspaceSize,
  savedBytes: number,
  projectChat: boolean,
): Machine => {
  const size = sizeFor(wanted, savedBytes);

  return projectChat && size === DEFAULT_SIZE ? "chat" : size;
};

/**
 * How long a workspace stays up with nothing to do. An open chat or a timer keeps the Durable
 * Object awake, so the Thread counts this time itself (Thread.ts, `stopUnused`). Opening the chat
 * starts the workspace again from its save.
 */
export const IDLE_MS = 5 * 60 * 1000;

/**
 * When the platform stops a container by itself, counted from when the Durable Object went quiet.
 * With no timeout it does so a few seconds after each answer. It saves nothing, so it is much
 * longer than the time between two looks of the Thread.
 */
const PLATFORM_IDLE_MS = 15 * 60 * 1000;

/**
 * Give a running container its idle time. A Durable Object that restarts (a deploy, or some quiet
 * minutes) has none, and Cloudflare's docs say that the container then stops soon after the object
 * goes quiet. So an object that starts must do this, also when it does nothing else with it.
 */
export const keepUp = (box: ContainerClient) =>
  Effect.gen(function* () {
    if (yield* box.running) yield* box.setInactivityTimeout(PLATFORM_IDLE_MS);
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.catchCause((cause) => Effect.logWarning("workspace idle timeout not set", cause)),
  );

/**
 * The same after the turn of a reviewer. Its result is delivered, and nobody waits for the next
 * round. It is long enough for the save after the turn.
 */
export const REVIEWED_MS = 2 * 60 * 1000;

const SYSTEM_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const TRUSTED_COPY = "/usr/local/share/ca-certificates/cloudflare-containers-ca.crt";

/**
 * Trust the egress CA, waiting for it to appear. EXEC_ENV points curl, git, Node and
 * OpenSSL at the CA file itself, so a start only waits for that file and for one append
 * to the system bundle. `update-ca-certificates` rebuilds the whole store, which takes
 * seconds, so it runs after the command has returned.
 */
const TRUST = [
  "sh",
  "-c",
  `for i in $(seq 1 200); do [ -s ${EGRESS_CA} ] && break; sleep 0.05; done; ` +
    `[ -s ${EGRESS_CA} ] || exit 1; ` +
    `cmp -s ${EGRESS_CA} ${TRUSTED_COPY} && exit 0; ` +
    `cat ${EGRESS_CA} >> ${SYSTEM_BUNDLE}; ` +
    `cp ${EGRESS_CA} ${TRUSTED_COPY} && ( update-ca-certificates >/dev/null 2>&1 & ) >/dev/null 2>&1; exit 0`,
];

/** A command that takes a moment in a workspace that is well. */
export const SHORT_LIMIT = Duration.minutes(1);

/** A save takes seconds. */
const SAVE_LIMIT = Duration.minutes(3);

/** For the first command after a start. One that got no answer in its time gets none later. */
const FIRST_TRIES = {
  schedule: Schedule.exponential("100 millis", 1.6),
  times: 8,
  while: (error: Error) => !(error instanceof CommandTimeout),
};

/** The workspace did not take Farstep's own scripts, for example because its disk is full. */
export class ToolsMissing extends Schema.TaggedError<ToolsMissing>()("ToolsMissing", {
  message: Schema.String,
}) {}

/** Cloudflare asked the workspace to stop: the time, in Unix seconds. */
const STOPPING_FILE = "/var/farstep/stopping";

/**
 * The first process of a workspace, in place of the image's own, which never saw a signal. Before
 * Cloudflare moves a container to another machine it sends SIGTERM, and it waits up to 15 minutes
 * for the end. The work goes on in that time, and the thread saves it (`stoppingSince`).
 */
export const entrypoint = (file = STOPPING_FILE) => [
  "sh",
  "-c",
  `mkdir -p /workspace "$(dirname ${file})"; rm -f ${file}; trap 'date +%s > ${file}' TERM; while :; do sleep infinity & wait $!; done`,
];

/** When Cloudflare asked the workspace to stop, in Unix milliseconds. Null: it did not. */
export const stoppingSince = (box: ContainerClient) =>
  Effect.map(run(box, ["cat", STOPPING_FILE], { limit: SHORT_LIMIT }), (out) => {
    const seconds = Number(out.stdout.trim());

    return out.exitCode === 0 && seconds > 0 ? seconds * 1000 : null;
  });

/** How long each part of a start took, for the speed probe. */
export interface StartTimes {
  /** Registering the outbound intercepts. */
  readonly armMs: number;
  /** The platform's part: from the start call to a running container. Zero when it ran already. */
  readonly bootMs: number;
  /** Until the first command ran, the egress CA is trusted and Farstep's scripts are there. */
  readonly trustMs: number;
}

/**
 * Start the container with no direct internet. Every HTTP(S) request goes to
 * the egress handler; the MCP host goes to the MCP gateway. Hostname
 * intercepts are registered before the `*` rules so they win.
 */
export const start = (box: ContainerClient, intercepts: Intercepts, size?: Machine) =>
  Effect.map(startTimed(box, intercepts, size), ({ started }) => started);

/** `start`, with the time each part took. */
export const startTimed = (
  box: ContainerClient,
  intercepts: Intercepts,
  size: Machine = DEFAULT_SIZE,
  /** A saved filesystem (see `snapshot`) to start from in place of the image. */
  snapshotId?: string,
) =>
  Effect.gen(function* () {
    const t0 = Date.now();

    // Register on every call: a restarted Durable Object must re-arm the
    // intercepts of a container that kept running.
    yield* box.interceptOutboundHttp(MCP_HOST, intercepts.mcp);

    if (intercepts.context !== undefined)
      yield* box.interceptOutboundHttp(CONTEXT_HOST, intercepts.context);
    yield* armEgress(box, intercepts.egress);

    const started = !(yield* box.running);
    const t1 = Date.now();

    const plain = {
      enableInternet: false,
      instance: instanceFor(size),
      entrypoint: entrypoint(),
    };

    let restored = false;

    if (started && snapshotId === undefined) yield* box.start(plain);

    if (started && snapshotId !== undefined) {
      // A snapshot can be gone (30 days unused) or belong to an older image. A start
      // that cannot use it is seen at the first command; then the image starts.
      restored = yield* box.start({ ...plain, containerSnapshot: { id: snapshotId } }).pipe(
        Effect.andThen(run(box, ["true"], { limit: SHORT_LIMIT }).pipe(Effect.retry(FIRST_TRIES))),
        Effect.as(true),
        Effect.catch((error) =>
          Effect.logWarning("workspace snapshot not restored; starting from the image", error).pipe(
            Effect.andThen(box.destroy().pipe(Effect.ignore)),
            Effect.andThen(box.start(plain)),
            Effect.as(false),
          ),
        ),
      );
    }

    yield* keepUp(box);

    const t2 = Date.now();

    // The entrypoint can run before the CA exists; trust it on every start call.
    // A container that just started can drop the first exec, so this retries at once
    // and then a little later each time.
    yield* run(box, TRUST, { limit: SHORT_LIMIT }).pipe(
      Effect.retry(FIRST_TRIES),
      Effect.flatMap((trusted) =>
        trusted.exitCode === 0
          ? Effect.void
          : Effect.logWarning("workspace did not trust the egress CA"),
      ),
      Effect.catch((error) => Effect.logWarning("trusting the egress CA failed", error)),
    );

    // On every call too: a container that kept running gets the scripts of a newer server.
    const tools = yield* run(box, writeTools(), { limit: SHORT_LIMIT });

    // No turn can run without them.
    if (tools.exitCode !== 0) return yield* new ToolsMissing({ message: tools.stderr.trim() });

    const times: StartTimes = {
      armMs: t1 - t0,
      bootMs: t2 - t1,
      trustMs: Date.now() - t2,
    };

    return { started, restored, times };
  });

/** A saved workspace filesystem, and the image it was made on: it restores on no other. */
export interface Snapshot {
  readonly id: string;
  readonly image: string;
  readonly bytes: number;
  readonly at: number;
}

/** Its time is when the last good save began: a file that is newer is not in that save. */
const SAVED_FILE = "/var/farstep/saved";

/** The same for a save that has not ended yet. A restored disk has it, from its own save. */
const SAVING_FILE = "/var/farstep/saving";

/** Shell: the save that made SAVING_FILE is stored. The file keeps its time. */
export const MARK_SAVED = `{ mv -f ${SAVING_FILE} ${SAVED_FILE} 2>/dev/null || true; }`;

/** Shell: a save can hold the lock of a git command that ran just then, and nothing would remove it. */
export const DROP_GIT_LOCKS =
  "{ find /workspace -maxdepth 4 -path '*/.git/*.lock' -delete 2>/dev/null || true; }";

/** Above this load, a command that the agent left running (a build, a test run) is at work. */
const BUSY_LOAD = 0.1;

/**
 * Shell: "waits" while Claude Code runs something in the background (`chat-turn` keeps the count),
 * "rests" when it runs nothing, "gone" when its open process ended, with all that it had started.
 */
export const agentUse = (dir = "/var/farstep/chat") =>
  // A process that ended but was not reaped still answers; its state says so.
  `if ! kill -0 "$(cat ${dir}/pid)" || grep -q '^State:.*Z' "/proc/$(cat ${dir}/pid)/status"; then echo gone; elif [ -s ${dir}/background ]; then echo waits; else echo rests; fi 2>/dev/null`;

/** What an unused workspace still has to do, as one line for `readUse`. */
const USE = [
  "cut -d' ' -f1 /proc/loadavg",
  `{ [ -f ${SAVED_FILE} ] && [ -z "$(find /workspace /var/farstep/turn-* -newer ${SAVED_FILE} -print -quit 2>/dev/null)" ]; } && echo saved || echo changed`,
  agentUse(),
].join("; ");

/** Read the output of `USE`. What cannot be read counts as changed files, and as no work. */
export const readUse = (output: string) => {
  const [load = "", files = "", agent = ""] = output.trim().split("\n");

  return {
    busy: Number(load) >= BUSY_LOAD,
    saved: files === "saved",
    /** The agent goes on when something that it left in the background ends. */
    waits: agent === "waits",
    /** Nothing that the agent left in the background can still run. */
    gone: agent === "gone",
  };
};

/**
 * Whether a workspace that no turn uses is still at work, whether its agent waits for something in
 * the background, and whether its last save has all its files. The load is of the last minute: that of five minutes would still count the turn.
 */
export const use = (box: ContainerClient) =>
  Effect.map(run(box, ["sh", "-c", USE]), (out) => readUse(out.stdout));

/**
 * Save the running container's whole filesystem: the repositories with their
 * uncommitted work, what setup installed, and the vendor CLI's conversation files.
 * Processes and memory are not saved. The platform keeps a snapshot for 30 days
 * after its last use.
 */
export const snapshot = (box: ContainerClient, name: string) =>
  Effect.gen(function* () {
    const image = yield* box.image;

    // Written data must be on the disk that is saved.
    yield* run(box, ["sh", "-c", `touch ${SAVING_FILE}; sync`], { limit: SHORT_LIMIT }).pipe(
      // A workspace that hangs would only replace the last good save with a worse one.
      Effect.catch((error) => (error instanceof CommandTimeout ? Effect.fail(error) : Effect.void)),
    );

    // Without a limit, the thread's next save and its stop when unused would wait for ever.
    const saved = yield* box
      .snapshotContainer({ name: name.slice(0, 60) })
      .pipe(Effect.timeout(SAVE_LIMIT));

    const made: Snapshot = { id: saved.id, image, bytes: saved.size, at: Date.now() };

    return made;
  });

const decoder = new TextDecoder();

/**
 * How long a command of Farstep's own may take. A workspace that hangs answers nothing and gives
 * no error, so without a limit the thread would wait for ever. A longer step says so itself.
 */
export const RUN_LIMIT = Duration.minutes(10);

/** A command got no answer in its time. The command is killed; what it started may go on. */
export class CommandTimeout extends Schema.TaggedError<CommandTimeout>()("CommandTimeout", {
  message: Schema.String,
}) {}

/** Run a command to completion and collect its output. */
export interface RunOptions {
  readonly stdin?: string;
  readonly limit?: Duration.Duration;
  readonly env?: Readonly<Record<string, string>>;
}

export const run = (box: ContainerClient, cmd: ReadonlyArray<string>, options: RunOptions = {}) =>
  Effect.gen(function* () {
    const stdin = options.stdin;
    const exec: Cloudflare.ContainerExecOptions = { env: { ...EXEC_ENV, ...options.env } };

    if (stdin !== undefined) exec.stdin = "pipe";

    const process = yield* box.exec([...cmd], exec);

    if (stdin !== undefined && process.stdin !== undefined) {
      yield* Stream.make(new TextEncoder().encode(stdin)).pipe(Stream.run(process.stdin));
    }

    const out = yield* process.output();

    return {
      exitCode: out.exitCode,
      stdout: decoder.decode(out.stdout),
      stderr: decoder.decode(out.stderr),
    };
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: options.limit ?? RUN_LIMIT,
      orElse: () =>
        Effect.fail(
          new CommandTimeout({
            message: `no answer after ${Duration.format(options.limit ?? RUN_LIMIT)}`,
          }),
        ),
    }),
  );

/** Run a shell script with `sh -lc`. */
export const sh = (
  box: ContainerClient,
  script: string,
  env: Readonly<Record<string, string>> = {},
  limit: Duration.Duration = RUN_LIMIT,
) => run(box, ["sh", "-lc", script], { env, limit });

/** Whether the workspace still runs commands. */
export const answers = (box: ContainerClient) =>
  run(box, ["true"], { limit: Duration.seconds(15) }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

/**
 * Whether the workspace hangs: it runs, and answers nothing for more than a minute. A build can
 * take all of the processor or the memory for a while, so one missing answer says little.
 */
export const hangs = (box: ContainerClient) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 4; tries++) {
      if (!(yield* box.running)) return false;

      if (yield* answers(box)) return false;

      yield* Effect.sleep("5 seconds");
    }

    return true;
  }).pipe(Effect.orElseSucceed(() => false));

/** Single-quote a value for `sh`. */
export const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
