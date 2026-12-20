import type * as Cloudflare from "@alchemy.run/cloudflare";
import { CONTEXT_HOST } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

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
} satisfies Readonly<Record<string, string>>;

/** Point all outbound HTTP(S) at an egress handler, replacing the one before. */
export const armEgress = (box: ContainerClient, egress: Cloudflare.Fetcher) =>
  Effect.gen(function* () {
    yield* box.interceptAllOutboundHttp(egress);
    yield* box.interceptOutboundHttps("*", egress);
  });

/** Put the egress CA in the system bundle (curl, git), waiting for it to appear. */
const TRUST = [
  "sh",
  "-c",
  `for i in $(seq 1 40); do [ -s ${EGRESS_CA} ] && break; sleep 0.25; done; ` +
    `[ -s ${EGRESS_CA} ] && cp ${EGRESS_CA} /usr/local/share/ca-certificates/cloudflare-containers-ca.crt && update-ca-certificates >/dev/null 2>&1`,
];

/**
 * Start the container with no direct internet. Every HTTP(S) request goes to
 * the egress handler; the MCP host goes to the MCP gateway. Hostname
 * intercepts are registered before the `*` rules so they win.
 */
export const start = (box: ContainerClient, intercepts: Intercepts) =>
  Effect.gen(function* () {
    // Register on every call: a restarted Durable Object must re-arm the
    // intercepts of a container that kept running.
    yield* box.interceptOutboundHttp(MCP_HOST, intercepts.mcp);

    if (intercepts.context !== undefined)
      yield* box.interceptOutboundHttp(CONTEXT_HOST, intercepts.context);
    yield* armEgress(box, intercepts.egress);

    const started = !(yield* box.running);

    if (started) yield* box.start({ enableInternet: false });

    // The entrypoint can run before the CA exists; trust it on every start call.
    // A container that just started can drop the first exec, so this retries.
    yield* run(box, TRUST).pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 4 }),
      Effect.flatMap((trusted) =>
        trusted.exitCode === 0
          ? Effect.void
          : Effect.logWarning("workspace did not trust the egress CA"),
      ),
      Effect.catch((error) => Effect.logWarning("trusting the egress CA failed", error)),
    );

    return started;
  });

const decoder = new TextDecoder();

/** Run a command to completion and collect its output. */
export interface RunOptions {
  readonly stdin?: string;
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
  }).pipe(Effect.scoped);

/** Run a shell script with `sh -lc`. */
export const sh = (box: ContainerClient, script: string, env?: Readonly<Record<string, string>>) =>
  run(box, ["sh", "-lc", script], env === undefined ? {} : { env });

/** Stream a command's stdout as lines. */
export const lines = (box: ContainerClient, cmd: ReadonlyArray<string>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const process = yield* box.exec([...cmd], {
        env: { ...EXEC_ENV },
        stdout: "pipe",
        stderr: "ignore",
      });

      return process.stdout === undefined
        ? Stream.empty
        : process.stdout.pipe(Stream.decodeText, Stream.splitLines);
    }),
  );

/** Single-quote a value for `sh`. */
export const quote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;
