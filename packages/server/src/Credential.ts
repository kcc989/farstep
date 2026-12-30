import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  AuthStep,
  authStepKind,
  Credential as CredentialInfo,
  Provider,
} from "@farstep/contract/Credential";
import { AuthSessionId, CredentialId } from "@farstep/contract/Ids";
import { type PlanUsage as PlanUsageInfo, UsageWindow } from "@farstep/contract/Usage";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as BackupParts from "./lib/BackupParts.ts";
import * as Box from "./lib/Box.ts";
import * as Codex from "./lib/Codex.ts";
import * as Crypto from "./lib/Crypto.ts";
import * as Build from "./lib/Build.ts";
import * as Keys from "./lib/Keys.ts";
import * as Kv from "./lib/Kv.ts";
import * as PlanUsage from "./lib/PlanUsage.ts";
import * as ProviderModels from "./lib/ProviderModels.ts";
import * as Team from "./lib/Team.ts";
import * as TerminalLines from "./lib/TerminalLines.ts";
import { InterceptProps, vendorHosts } from "./lib/Props.ts";
import { AccessGrant, StoredSecret } from "./lib/Secrets.ts";
import { Workspace } from "./Workspace.ts";

const DAY = 24 * 60 * 60 * 1000;
const CLAUDE_TOKEN_LIFETIME = 365 * DAY;
const WARN_BEFORE = 30 * DAY;
const REFRESH_MARGIN = 5 * 60 * 1000;

/** Widen a step to the union so branches type-check together. */
const step = (value: AuthStep): AuthStep => value;

/** A sign-in that has not finished by then ends with Failed. */
const SIGN_IN_TIMEOUT = "15 minutes";

/** An open terminal line goes out after it is the same on two of these ticks. */
const OPEN_LINE_TICK = "250 millis";

/**
 * The pause between a pasted code and Enter, in seconds. A terminal UI reads the two as one
 * paste when they arrive together, and an Enter inside a paste is text. Measured with
 * Claude Code 2.1.353: 0.1 s is enough, no pause is not.
 */
const ENTER_GAP = 0.3;

/** After the page says the owner came back, the next poll waits this long (also its rate limit). */
const NUDGE_SETTLE = "1 second";

/** The most base64 characters an `agy login` folder may have. A new one is a few kilobytes. */
const AGY_FOLDER_LIMIT = 4_000_000;

/** A sign-in started ahead (on page open) is handed to Connect while it is this fresh. */
const PRESTART_FRESH = 8 * 60 * 1000;

/** The CLI sign-in in the workspace: its input FIFO, and its output, pid and exit code beside it. */
const CLI_RUN = "/tmp/farstep-sign-in";

/** Which CLI sign-in the workspace runs, kept in storage so a restarted object can join it. */
const CliRun = Schema.Struct({
  provider: Provider,
  at: Schema.Number,
  /** The owner's code went in. A later sign-in joins this run only if it has a result. */
  answered: Schema.Boolean,
});

export const PROVIDER_CLI: Record<Provider, string> = {
  "claude-subscription": "Claude",
  "codex-subscription": "ChatGPT",
  "antigravity-subscription": "Antigravity",
  "openrouter-key": "OpenRouter",
  "anthropic-key": "Anthropic",
};

/* oxlint-disable no-control-regex -- Terminal escape sequences begin with ESC (0x1b); matching that control character is the purpose of terminalLine. */
const OSC_LINK = /\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/;

/**
 * One line of terminal output as text, with the link it carries. Cursor moves
 * that stand for spaces become spaces; colors, titles and other escapes go.
 */
const terminalLine = (raw: string) => {
  const link = OSC_LINK.exec(raw)?.[1] ?? null;

  const text = raw
    .replaceAll(/\x1b\[(\d*)C/g, (_match, count: string) => " ".repeat(Number(count) || 1))
    .replaceAll(/\x1b\[\d*G/g, " ")
    .replaceAll(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replaceAll(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
    .replaceAll(/\x1b[()][A-Z0-9]/g, "")
    .replaceAll(/\x1b./g, "");

  const shown = /https:\/\/[^\s"'<>]+/.exec(text)?.[0] ?? null;

  return { text, url: link !== null && link.length >= (shown?.length ?? 0) ? link : shown };
};
/* oxlint-enable no-control-regex */

/** Cached readings older than this are read again; Antigravity starts a workspace, so longer. */
const usageFresh = (provider: Provider) =>
  provider === "antigravity-subscription" ? 15 * 60 * 1000 : 3 * 60 * 1000;

/** The last usage reading of a plan, kept in the Credential DO. */
const UsageReading = Schema.Struct({
  plan: Schema.NullOr(Schema.String),
  windows: Schema.Array(UsageWindow),
  balance: Schema.NullOr(
    Schema.Struct({ remainingUsd: Schema.Number, limitUsd: Schema.NullOr(Schema.Number) }),
  ),
  credits: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  checkedAt: Schema.Number,
});

type UsageReading = typeof UsageReading.Type;

export class CredentialError extends Schema.TaggedError<CredentialError>()("CredentialError", {
  reason: Schema.String,
  /** The provider could not be asked now. The sign-in can still be good. */
  temporary: Schema.optional(Schema.Boolean),
}) {}

const seal = (hexKey: Redacted.Redacted<string>, secret: StoredSecret) =>
  Schema.encodeEffect(Schema.fromJsonString(StoredSecret))(secret).pipe(
    Effect.flatMap((json) => Crypto.encrypt(hexKey, json)),
    Effect.orDie,
  );

const toGrant = (stored: StoredSecret): AccessGrant =>
  StoredSecret.match(stored, {
    ApiKey: (secret): AccessGrant => AccessGrant.cases.ApiKey.make({ key: secret.key }),
    ClaudeToken: (secret): AccessGrant =>
      AccessGrant.cases.ClaudeToken.make({ token: secret.token }),
    AgyCache: (secret): AccessGrant =>
      AccessGrant.cases.AgyCache.make({ tarBase64: secret.tarBase64 }),
    OAuth: (secret): AccessGrant =>
      AccessGrant.cases.Bearer.make({
        token: secret.access,
        expires: secret.expires,
        accountId: secret.accountId,
      }),
  });

/**
 * One credential. The only component that reads its refresh token or
 * refreshes it, so parallel containers never refresh the same credential.
 */
export default class Credential extends Cloudflare.DurableObject<Credential>()(
  "Credential",
  Effect.gen(function* () {
    const box = yield* Workspace;
    const dataKey = yield* Keys.dataKey;
    const build = yield* Build.version;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const state = kv.state;
      const refreshLock = yield* Semaphore.make(1);
      // WarmSignIn and the sign-in itself can both start the box. A second start while the
      // first is still starting kills the container, so starts run one at a time.
      const startLock = yield* Semaphore.make(1);
      const prestarted = yield* Ref.make<Option.Option<Prestarted>>(Option.none());

      // One sign-in at a time. Each has its own inputs, so a pasted code or token reaches only
      // the sign-in on screen; a new sign-in ends the one before it.
      // `ended` completes when that sign-in's stream ends. None runs at first.
      const idle = yield* Deferred.make<void>();

      yield* Deferred.succeed(idle, undefined);

      const active = yield* Ref.make({ inputs: yield* Queue.unbounded<string>(), ended: idle });

      const info = kv.get(CredentialInfo, "info");

      const sealedSecret = state.storage.get<string>("secret").pipe(Effect.orDie);

      const loadSecret = Effect.gen(function* () {
        const sealed = yield* sealedSecret;

        if (sealed === undefined) return yield* new CredentialError({ reason: "not signed in" });

        const plain = yield* Crypto.decrypt(dataKey(), sealed).pipe(
          Effect.mapError(() => new CredentialError({ reason: "cannot decrypt" })),
        );

        return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(StoredSecret))(
          Redacted.value(plain),
        ).pipe(Effect.mapError(() => new CredentialError({ reason: "corrupt secret" })));
      });

      const setStatus = (status: CredentialInfo["status"], expiresAt?: number | null) =>
        Effect.gen(function* () {
          const current = yield* info;

          if (Option.isNone(current)) return;

          yield* kv.put(CredentialInfo, "info", {
            ...current.value,
            status,
            expiresAt: expiresAt === undefined ? current.value.expiresAt : expiresAt,
          });
        });

      /** Arm the expiry warning: the alarm flips the status to `expiring`. */
      const armWarning = (expiresAt: number) =>
        state.storage.setAlarm(Math.max(Date.now() + 1000, expiresAt - WARN_BEFORE));

      const finish = (secret: StoredSecret, expiresAt: number | null) =>
        Effect.gen(function* () {
          const sealed = yield* seal(dataKey(), secret);

          yield* state.storage
            .put({ secret: sealed, "signed-in-at": Date.now() })
            .pipe(Effect.orDie);
          yield* setStatus("active", expiresAt);

          if (expiresAt !== null) yield* armWarning(expiresAt);

          const done = yield* info;

          return Option.getOrThrow(done);
        });

      const loopback = Effect.fn(function* (props: InterceptProps) {
        const entry = state.exports["default"];

        if (entry === undefined) return yield* Effect.die(new Error("no default entrypoint"));

        return yield* entry({ props });
      });

      const egressFor = (provider: Provider) =>
        loopback(
          InterceptProps.cases.Egress.make({
            projectId: null,
            threadId: null,
            extraHosts: [...vendorHosts[provider]],
          }),
        );

      const mcpNone = loopback(InterceptProps.cases.Mcp.make({ projectId: "" }));

      const sessionId = AuthSessionId.make(state.id.name ?? state.id.toString());

      /** Drive an interactive vendor CLI sign-in inside a container. */
      const startBox = (provider: Provider) =>
        startLock.withPermits(1)(
          Effect.gen(function* () {
            return yield* Box.start(
              box,
              { egress: yield* egressFor(provider), mcp: yield* mcpNone },
              "sign-in",
            );
          }),
        );

      /** Reads of a plan (its usage, its models) that run in the box now. */
      let reads = 0;

      /**
       * Stop the box when neither a sign-in nor a read uses it. Every turn on this credential
       * keeps this object awake, so the platform's own idle timer might never end.
       */
      const dropUnused = startLock
        .withPermits(1)(
          Effect.gen(function* () {
            if (reads > 0 || !(yield* box.running)) return;

            const ready = yield* Ref.get(prestarted);

            // A sign-in that waits for Connect.
            if (Option.isSome(ready) && (yield* usable(ready.value, ready.value.provider))) return;

            if (yield* Deferred.isDone((yield* Ref.get(active)).ended)) yield* box.destroy();
          }),
        )
        .pipe(Effect.ignore);

      /** Run a read that needs the box, and stop the box after it. */
      const readInBox = <A, E, R>(read: Effect.Effect<A, E, R>) =>
        Effect.suspend(() => {
          reads++;

          return read.pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                reads--;

                return dropUnused;
              }),
            ),
          );
        });

      const cliSignIn = (
        inputs: Queue.Queue<string>,
        provider: Provider,
        command: ReadonlyArray<string>,
        pty: boolean,
      ) =>
        Stream.unwrap(
          // A warmed workspace is already running: say nothing about starting one.
          box.running.pipe(
            Effect.map((running) =>
              running
                ? Stream.empty
                : Stream.make(
                    step(
                      AuthStep.cases.Progress.make({
                        message: `Starting a workspace for the ${PROVIDER_CLI[provider]} sign-in. The first start can take a minute or two.`,
                      }),
                    ),
                  ),
            ),
          ),
        ).pipe(
          Stream.concat(
            Stream.unwrap(
              Effect.gen(function* () {
                yield* startBox(provider);

                // The acceptance run (label "probe") gets what the workspace sees of its network.
                const label = Option.match(yield* info, {
                  onNone: () => "",
                  onSome: (i) => i.label,
                });

                const network =
                  label === "probe"
                    ? (yield* Box.sh(
                        box,
                        `ls -l ${Box.EGRESS_CA} 2>&1; curl -sS -o /dev/null -w 'curl %{http_code}' https://api.anthropic.com/api/hello 2>&1; echo; node -e "fetch('https://api.anthropic.com/api/hello').then(r=>console.log('node',r.status),e=>console.log('node',e.cause?.code??e.message))" 2>&1`,
                        Box.EXEC_ENV,
                      )).stdout
                    : "";

                // Container exec stdin does not reach the process as it is written, so the
                // CLI reads a FIFO instead. fd 3 holds it open, so the CLI never reads EOF.
                const inbox = CLI_RUN;

                // Interactive CLIs print nothing without a terminal: run them under `script`.
                const cli = pty
                  ? `script -qfec "stty cols 1000 rows 50 2>/dev/null; exec ${command.join(" ")}" /dev/null`
                  : command.join(" ");

                // The CLI runs apart from this object, with its output in a file. A deploy
                // restarts the object but not the workspace: the next sign-in reads the same
                // run from its start, so the page and a pasted code are not lost.
                const kept = yield* kv.get(CliRun, "cli-run");

                // A run that took a code is joined only for its result: a refused code must not
                // show again on the next try.
                const open =
                  Option.isSome(kept) && !kept.value.answered
                    ? "true"
                    : `{ grep -q sk-ant-oat ${inbox}.log || [ "$(cat ${inbox}.exit 2>/dev/null)" = 0 ]; }`;

                const left =
                  Option.isSome(kept) &&
                  kept.value.provider === provider &&
                  Date.now() - kept.value.at < PRESTART_FRESH &&
                  (yield* Box.sh(box, `[ -s ${inbox}.pid ] && [ -f ${inbox}.log ] && ${open}`))
                    .exitCode === 0;

                if (left) {
                  yield* Effect.logInfo(`sign-in ${sessionId}: joined the CLI already running`);
                } else {
                  // End any CLI sign-in left from an earlier try. The brackets keep the pattern
                  // from matching this shell's own command line; the launch below names the CLI
                  // in its command line, so it must be a different shell.
                  yield* Box.sh(box, "pkill -f '[s]etup-token|[a]gy login' || true", Box.EXEC_ENV);

                  const launched = yield* Box.sh(
                    box,
                    `rm -f ${inbox} ${inbox}.log ${inbox}.pid ${inbox}.exit; ` +
                      `mkfifo ${inbox} && : > ${inbox}.log && ` +
                      `(setsid sh -c ${Box.quote(
                        `echo $$ > ${inbox}.pid; exec 3<>${inbox}; ${cli} < ${inbox} > ${inbox}.log 2>&1; echo $? > ${inbox}.exit`,
                      )} > /dev/null 2>&1 &); ` +
                      `for i in $(seq 1 60); do [ -s ${inbox}.pid ] && exit 0; sleep 0.05; done; exit 1`,
                    Box.EXEC_ENV,
                  );

                  if (launched.exitCode !== 0) {
                    return Stream.make(
                      step(
                        AuthStep.cases.Failed.make({
                          reason: `The ${PROVIDER_CLI[provider]} sign-in did not start. Try again.`,
                        }),
                      ),
                    );
                  }

                  yield* kv.put(CliRun, "cli-run", { provider, at: Date.now(), answered: false });
                }

                // The run is over for good at Done or Failed: the next sign-in starts a new CLI.
                const forget = kv
                  .remove("cli-run")
                  .pipe(
                    Effect.andThen(
                      Box.sh(box, `rm -f ${inbox} ${inbox}.log ${inbox}.pid ${inbox}.exit`),
                    ),
                    Effect.ignore,
                  );

                // Read the output from its start, to the end of the CLI, and leave with its exit code.
                const process = yield* box.exec(
                  [
                    "sh",
                    "-c",
                    // The CLI's shell has no parent to collect it, so when it ends it stays in the
                    // process table: `kill -0` and `tail --pid` still see it. This shell waits for
                    // the exit code file instead, or for a newer run to take the place of this one.
                    `run="$(cat ${inbox}.pid)"; tail -c +1 -f ${inbox}.log & reader=$!; ` +
                      `while [ ! -e ${inbox}.exit ] && [ "$(cat ${inbox}.pid 2>/dev/null)" = "$run" ] && ` +
                      `! grep -qs '^State:[[:space:]]*Z' /proc/$run/status && [ -e /proc/$run ]; do sleep 0.2; done; ` +
                      `sleep 0.3; kill $reader; exit "$(cat ${inbox}.exit 2>/dev/null || echo 1)"`,
                  ],
                  { env: { ...Box.EXEC_ENV }, stdout: "pipe", stderr: "combined" },
                );

                // Each answer is one short exec that writes into the FIFO. With a terminal, Enter
                // goes a moment later on its own (see ENTER_GAP); a plain CLI reads a whole line.
                const feedInputs = Stream.fromQueue(inputs).pipe(
                  Stream.runForEach((text) =>
                    kv.get(CliRun, "cli-run").pipe(
                      Effect.flatMap(
                        Option.match({
                          onNone: () => Effect.void,
                          onSome: (run) => kv.put(CliRun, "cli-run", { ...run, answered: true }),
                        }),
                      ),
                      Effect.andThen(
                        Box.run(box, [
                          "sh",
                          "-c",
                          pty
                            ? `printf '%s' "$1" > ${inbox} && sleep ${ENTER_GAP} && printf '\\r' > ${inbox}`
                            : `printf '%s\\n' "$1" > ${inbox}`,
                          "sh",
                          text.trim(),
                        ]),
                      ),
                      Effect.flatMap((result) =>
                        Effect.logInfo(
                          `sign-in ${sessionId}: answer written (exit ${result.exitCode})`,
                        ),
                      ),
                    ),
                  ),
                );

                // A line the CLI leaves open (its prompt, or an error shown before it waits) still
                // goes out after two quiet ticks, so the page gets the prompt at once.
                const chunks = (process.stdout ?? Stream.empty).pipe(
                  Stream.decodeText,
                  Stream.map((chunk): TerminalLines.Event => ({ kind: "text", text: chunk })),
                  Stream.concat(Stream.make(TerminalLines.END)),
                );

                const ticks = Stream.tick(OPEN_LINE_TICK).pipe(Stream.as(TerminalLines.TICK));

                const output = Stream.merge(chunks, ticks, { haltStrategy: "left" }).pipe(
                  Stream.mapAccum(TerminalLines.initial, TerminalLines.step),
                  Stream.map((line) => ({ ...terminalLine(line.text), partial: line.partial })),
                );

                // After the code is asked for, every other CLI line goes out as Progress, so the
                // logs show what the CLI did with the answer. The page hides Progress by then.
                const asked = yield* Ref.make(false);

                const report = (text: string) =>
                  Effect.map(Ref.get(asked), (after) => {
                    const shown = text.replaceAll(/sk-ant-[0-9A-Za-z_-]+/g, "[token]").trim();

                    return after && shown !== ""
                      ? [step(AuthStep.cases.Progress.make({ message: shown.slice(0, 300) }))]
                      : [];
                  });

                return output.pipe(
                  Stream.mapEffect((line) =>
                    Effect.gen(function* () {
                      const url = line.partial ? null : line.url;

                      if (url !== null) return [step(AuthStep.cases.OpenUrl.make({ url }))];

                      if (
                        !(yield* Ref.get(asked)) &&
                        (/paste code/i.test(line.text) ||
                          (/code|paste|enter/i.test(line.text) && /:\s*$/.test(line.text)))
                      ) {
                        const ask = step(
                          AuthStep.cases.NeedInput.make({
                            sessionId,
                            prompt: "Paste the code from the sign-in page",
                            secret: false,
                          }),
                        );

                        yield* Ref.set(asked, true);

                        return [ask];
                      }

                      const oauthError = /OAuth error:\s*(.+)$/i.exec(line.text)?.[1];

                      if (oauthError !== undefined) {
                        return [step(AuthStep.cases.Failed.make({ reason: oauthError.trim() }))];
                      }

                      const token = line.partial
                        ? undefined
                        : /sk-ant-oat[0-9A-Za-z_-]+/.exec(line.text)?.[0];

                      if (token !== undefined) {
                        const expiresAt = Date.now() + CLAUDE_TOKEN_LIFETIME;

                        const credential = yield* finish(
                          StoredSecret.cases.ClaudeToken.make({ token, expiresAt }),
                          expiresAt,
                        );

                        return [step(AuthStep.cases.Done.make({ credential }))];
                      }

                      return yield* report(line.text);
                    }),
                  ),
                  Stream.flattenIterable,
                  Stream.prepend(
                    network === ""
                      ? []
                      : [
                          step(
                            AuthStep.cases.Progress.make({
                              message: `network: ${network.replaceAll("\n", " | ")}`,
                            }),
                          ),
                        ],
                  ),
                  Stream.concat(
                    Stream.fromEffect(
                      Effect.gen(function* () {
                        const exitCode = yield* process.exitCode;

                        if (exitCode !== 0) {
                          return step(
                            AuthStep.cases.Failed.make({ reason: `sign-in exited ${exitCode}` }),
                          );
                        }

                        if (provider !== "antigravity-subscription") {
                          const current = yield* info;

                          return Option.isSome(current) && current.value.status === "active"
                            ? step(AuthStep.cases.Done.make({ credential: current.value }))
                            : step(
                                AuthStep.cases.Failed.make({
                                  reason: "no token in sign-in output",
                                }),
                              );
                        }

                        const tar = yield* Box.sh(box, "tar -C /root -czf - .gemini | base64 -w0");

                        const credential = yield* finish(
                          StoredSecret.cases.AgyCache.make({ tarBase64: tar.stdout.trim() }),
                          null,
                        );

                        return step(AuthStep.cases.Done.make({ credential }));
                      }),
                    ),
                  ),
                  Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
                  Stream.tap((made) =>
                    AuthStep.isAnyOf(["Done", "Failed"])(made) ? forget : Effect.void,
                  ),
                  Stream.mergeEffect(feedInputs),
                );
              }),
            ),
          ),
          Stream.interruptWhen(Effect.sleep(SIGN_IN_TIMEOUT)),
          Stream.concat(
            Stream.make(
              step(AuthStep.cases.Failed.make({ reason: "The sign-in timed out. Try again." })),
            ),
          ),
          Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
        );

      const codexSignIn = (inputs: Queue.Queue<string>) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const device = yield* Codex.startDeviceAuth.pipe(
              Effect.mapError(() => new CredentialError({ reason: "device sign-in unavailable" })),
            );

            const shown = step(
              AuthStep.cases.ShowCode.make({
                url: device.verificationUrl,
                code: device.userCode,
                sessionId,
              }),
            );

            // The provider sets the time between polls. An input is the page saying the owner
            // came back from the sign-in tab: that polls at once, so Done does not wait a turn.
            const nudged = Queue.take(inputs).pipe(Effect.andThen(Effect.sleep(NUDGE_SETTLE)));

            const pollOnce = Codex.pollDeviceAuth(device.deviceAuthId, device.userCode).pipe(
              Effect.orElseSucceed(() => null),
            );

            const poll = pollOnce.pipe(
              Effect.flatMap((result) =>
                result === null
                  ? Effect.sleep(`${device.intervalSeconds} seconds`).pipe(
                      Effect.race(nudged),
                      Effect.as(result),
                    )
                  : Effect.succeed(result),
              ),
              Effect.repeat({ until: (result) => result !== null }),
              Effect.timeoutOrElse({
                duration: SIGN_IN_TIMEOUT,
                orElse: () => Effect.succeed(null),
              }),
              Effect.flatMap((tokens) =>
                tokens === null
                  ? Effect.succeed(
                      step(AuthStep.cases.Failed.make({ reason: "sign-in timed out" })),
                    )
                  : finish(StoredSecret.cases.OAuth.make(tokens), null).pipe(
                      Effect.map((credential) => step(AuthStep.cases.Done.make({ credential }))),
                    ),
              ),
            );

            return Stream.make(shown).pipe(Stream.concat(Stream.fromEffect(poll)));
          }),
        );

      const openRouterSignIn = (inputs: Queue.Queue<string>) =>
        Stream.make(
          step(
            AuthStep.cases.NeedInput.make({
              sessionId,
              prompt: "Paste your OpenRouter API key",
              secret: true,
            }),
          ),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.gen(function* () {
                const key = (yield* Queue.take(inputs)).trim();

                const check = yield* Effect.tryPromise(() =>
                  fetch("https://openrouter.ai/api/v1/key", {
                    headers: { authorization: `Bearer ${key}` },
                  }),
                ).pipe(Effect.orElseSucceed(() => new Response(null, { status: 599 })));

                if (!check.ok) {
                  return step(
                    AuthStep.cases.Failed.make({ reason: `key rejected (${check.status})` }),
                  );
                }

                const credential = yield* finish(StoredSecret.cases.ApiKey.make({ key }), null);

                return step(AuthStep.cases.Done.make({ credential }));
              }),
            ),
          ),
        );

      /** A key from the Claude Console. The model list is the cheapest call that proves it. */
      const anthropicKeySignIn = (inputs: Queue.Queue<string>) =>
        Stream.make(
          step(
            AuthStep.cases.NeedInput.make({
              sessionId,
              prompt: "Paste your Anthropic API key",
              secret: true,
            }),
          ),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.gen(function* () {
                const key = (yield* Queue.take(inputs)).trim();

                const check = yield* Effect.tryPromise(() =>
                  fetch("https://api.anthropic.com/v1/models?limit=1", {
                    headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
                  }),
                ).pipe(Effect.orElseSucceed(() => new Response(null, { status: 599 })));

                if (!check.ok) {
                  return step(
                    AuthStep.cases.Failed.make({ reason: `key rejected (${check.status})` }),
                  );
                }

                const credential = yield* finish(StoredSecret.cases.ApiKey.make({ key }), null);

                return step(AuthStep.cases.Done.make({ credential }));
              }),
            ),
          ),
        );

      /** A token the owner made with `claude setup-token` on their own machine. */
      const claudeTokenSignIn = (inputs: Queue.Queue<string>) =>
        Stream.make(
          step(
            AuthStep.cases.NeedInput.make({
              sessionId,
              prompt: "Paste the token from claude setup-token",
              secret: true,
            }),
          ),
        ).pipe(
          Stream.concat(
            Stream.fromEffect(
              Effect.gen(function* () {
                const token = /sk-ant-oat[0-9A-Za-z_-]+/.exec(yield* Queue.take(inputs))?.[0];

                if (token === undefined) {
                  return step(
                    AuthStep.cases.Failed.make({
                      reason: "That is not a Claude token. It starts with sk-ant-oat.",
                    }),
                  );
                }

                const expiresAt = Date.now() + CLAUDE_TOKEN_LIFETIME;

                const credential = yield* finish(
                  StoredSecret.cases.ClaudeToken.make({ token, expiresAt }),
                  expiresAt,
                );

                return step(AuthStep.cases.Done.make({ credential }));
              }),
            ),
          ),
        );

      /** One input from a client that ran the provider's own sign-in on the owner's machine. */
      const handedIn = <R>(
        inputs: Queue.Queue<string>,
        prompt: string,
        store: (text: string) => Effect.Effect<AuthStep, never, R>,
      ) =>
        Stream.make(step(AuthStep.cases.NeedInput.make({ sessionId, prompt, secret: true }))).pipe(
          Stream.concat(Stream.fromEffect(Queue.take(inputs).pipe(Effect.flatMap(store)))),
        );

      /** The `auth.json` that `codex login` wrote on the owner's machine. */
      const codexFileSignIn = (inputs: Queue.Queue<string>) =>
        handedIn(inputs, "Paste auth.json from codex login", (text) =>
          Codex.fromAuthFile(text).pipe(
            Effect.flatMap((tokens) => finish(StoredSecret.cases.OAuth.make(tokens), null)),
            Effect.map((credential) => step(AuthStep.cases.Done.make({ credential }))),
            Effect.orElseSucceed(() =>
              step(
                AuthStep.cases.Failed.make({
                  reason: "ChatGPT did not accept the sign-in from codex login. Try again.",
                }),
              ),
            ),
          ),
        );

      /** The `.gemini` folder that `agy login` wrote on the owner's machine: gzip tar, base64. */
      const agyFolderSignIn = (inputs: Queue.Queue<string>) =>
        handedIn(inputs, "Paste the .gemini folder from agy login (tar.gz, base64)", (text) => {
          const tarBase64 = text.trim();

          // "H4sI" is how a gzip file starts in base64.
          return tarBase64.startsWith("H4sI") &&
            tarBase64.length <= AGY_FOLDER_LIMIT &&
            /^[0-9A-Za-z+/]+=*$/.test(tarBase64)
            ? finish(StoredSecret.cases.AgyCache.make({ tarBase64 }), null).pipe(
                Effect.map((credential) => step(AuthStep.cases.Done.make({ credential }))),
              )
            : Effect.succeed(
                step(
                  AuthStep.cases.Failed.make({
                    reason: "That is not the sign-in folder from agy login.",
                  }),
                ),
              );
        });

      const cliFor = (inputs: Queue.Queue<string>, provider: Provider) =>
        provider === "claude-subscription"
          ? cliSignIn(inputs, provider, ["claude", "setup-token"], true)
          : cliSignIn(inputs, provider, ["agy", "login", "--no-browser"], false);

      /** Any failure ends the sign-in with a Failed step. */
      const settle = <E, R>(steps: Stream.Stream<AuthStep, E, R>) =>
        steps.pipe(
          Stream.catch((error) =>
            Stream.make(step(AuthStep.cases.Failed.make({ reason: String(error) }))),
          ),
          Stream.tap((made) => Effect.logInfo(`sign-in ${sessionId}: made ${authStepKind(made)}`)),
          Stream.onExit((exit) =>
            Effect.logInfo(
              `sign-in ${sessionId}: steps ended (${Exit.isSuccess(exit) ? "done" : Cause.pretty(exit.cause)})`,
            ),
          ),
        );

      interface Prestarted {
        readonly provider: Provider;
        readonly at: number;
        readonly steps: PubSub.PubSub<AuthStep>;
        readonly inputs: Queue.Queue<string>;
        /** Completed when a newer sign-in replaces this one: its CLI run stops. */
        readonly ended: Deferred.Deferred<void>;
        readonly finished: Ref.Ref<boolean>;
      }

      const usable = (ready: Prestarted, provider: Provider) =>
        Ref.get(ready.finished).pipe(
          Effect.map(
            (finished) =>
              !finished && ready.provider === provider && Date.now() - ready.at < PRESTART_FRESH,
          ),
        );

      /** Run the browser sign-in now; its steps wait, replayable, for Connect. */
      const prestart = (provider: Provider) =>
        Effect.gen(function* () {
          const steps = yield* PubSub.unbounded<AuthStep>({ replay: 256 });
          const inputs = yield* Queue.unbounded<string>();
          const ended = yield* Deferred.make<void>();
          const finished = yield* Ref.make(false);

          const before = yield* Ref.getAndSet(
            prestarted,
            Option.some({ provider, at: Date.now(), steps, inputs, ended, finished }),
          );

          if (Option.isSome(before)) yield* Deferred.succeed(before.value.ended, undefined);

          yield* settle(cliFor(inputs, provider)).pipe(
            Stream.interruptWhen(Deferred.await(ended)),
            Stream.runForEach((made) => PubSub.publish(steps, made)),
            Effect.ensuring(Ref.set(finished, true)),
            Effect.forkDetach,
          );
        });

      /** A short-lived grant for one session. Refreshes OAuth here, under a lock. */
      const grant = refreshLock.withPermits(1)(
        Effect.gen(function* () {
          const before = yield* sealedSecret;
          const stored = yield* loadSecret;

          if (!StoredSecret.guards.OAuth(stored) || stored.expires - Date.now() > REFRESH_MARGIN)
            return toGrant(stored);

          const next = yield* Codex.refresh(stored.refresh).pipe(
            Effect.map((tokens) => StoredSecret.cases.OAuth.make(tokens)),
            Effect.result,
          );

          const sealed = Result.isSuccess(next) ? yield* seal(dataKey(), next.success) : null;

          // The owner signed in again during the refresh: that sign-in stands, and the answer
          // for the old one, good or bad, says nothing about it.
          if ((yield* sealedSecret) !== before) return toGrant(yield* loadSecret);

          if (Result.isFailure(next) || sealed === null) {
            if (Result.isFailure(next) && !(next.failure instanceof Codex.RefreshRefused)) {
              // An answer that cannot be read may hold tokens, so its error is not logged.
              yield* Effect.logWarning(
                "sign-in not renewed now",
                Schema.isSchemaError(next.failure) ? "unreadable answer" : next.failure.message,
              );

              // The renewal starts some minutes early, so the token can still be good.
              if (stored.expires > Date.now()) return toGrant(stored);

              return yield* new CredentialError({
                reason: "ChatGPT did not answer when Farstep renewed your sign-in.",
                temporary: true,
              });
            }

            yield* setStatus("failed");

            return yield* new CredentialError({ reason: "refresh failed" });
          }

          yield* state.storage.put("secret", sealed).pipe(Effect.orDie);

          return toGrant(next.success);
        }),
      );

      const pausedUntil = state.storage.get<number>("paused-until").pipe(
        Effect.map((until) => until ?? 0),
        Effect.orDie,
      );

      const readUsage = (provider: Provider) =>
        Effect.gen(function* () {
          const access = yield* grant.pipe(
            Effect.mapError((error) => new PlanUsage.PlanUsageError({ message: error.reason })),
          );

          if (provider === "codex-subscription" && AccessGrant.guards.Bearer(access))
            return yield* PlanUsage.fetchCodex(access.token, access.accountId);

          if (provider === "openrouter-key" && AccessGrant.guards.ApiKey(access))
            return yield* PlanUsage.fetchOpenRouter(access.key);

          if (provider === "antigravity-subscription" && AccessGrant.guards.AgyCache(access)) {
            yield* startBox(provider).pipe(
              Effect.mapError(
                () => new PlanUsage.PlanUsageError({ message: "could not start a workspace" }),
              ),
            );

            const out = yield* Box.sh(
              box,
              `mkdir -p /root && printf %s ${Box.quote(access.tarBase64)} | base64 -d | tar -C /root -xzf - && AGY_CLI_DISABLE_AUTO_UPDATE=true timeout 90 agy usage --json </dev/null`,
            ).pipe(
              Effect.mapError(
                () => new PlanUsage.PlanUsageError({ message: "could not run agy usage" }),
              ),
            );

            const parsed = yield* PlanUsage.parseAgyOutput(out.stdout).pipe(
              Effect.mapError((error) =>
                out.exitCode === 0
                  ? error
                  : new PlanUsage.PlanUsageError({ message: `agy usage exited ${out.exitCode}` }),
              ),
            );

            if (parsed.windows.length === 0)
              return yield* new PlanUsage.PlanUsageError({ message: "agy usage gave no quota" });

            return parsed;
          }

          return yield* new PlanUsage.PlanUsageError({
            message: "this credential has no usage source",
          });
        });

      /** `agy models` in the workspace with this credential's cache. The Owner DO keeps the list. */
      const agyModels = Effect.gen(function* () {
        const access = yield* grant.pipe(
          Effect.mapError((error) => new ProviderModels.ModelListError({ message: error.reason })),
        );

        if (!AccessGrant.guards.AgyCache(access))
          return yield* new ProviderModels.ModelListError({
            message: "this is not an Antigravity credential",
          });

        yield* startBox("antigravity-subscription").pipe(
          Effect.mapError(
            () => new ProviderModels.ModelListError({ message: "could not start a workspace" }),
          ),
        );

        // --json first; an agy without it prints its error and the plain list follows.
        const out = yield* Box.sh(
          box,
          `mkdir -p /root && printf %s ${Box.quote(access.tarBase64)} | base64 -d | tar -C /root -xzf - && export AGY_CLI_DISABLE_AUTO_UPDATE=true && { timeout 90 agy models --json </dev/null 2>&1 || timeout 90 agy models </dev/null 2>&1; }`,
        ).pipe(
          Effect.mapError(
            () => new ProviderModels.ModelListError({ message: "could not run agy models" }),
          ),
        );

        const models = ProviderModels.parseAgyModels(out.stdout);

        if (models.length === 0) {
          yield* Effect.logWarning(
            "agy models gave no list",
            out.exitCode,
            out.stdout.slice(0, 2000),
          );

          return yield* new ProviderModels.ModelListError({
            message: `agy models gave no list (exit ${out.exitCode})`,
          });
        }

        return models;
      });

      const planUsage = (refresh: boolean, glance: boolean) =>
        Effect.gen(function* () {
          const current = yield* info;

          if (Option.isNone(current)) return null;

          const { id, provider, label } = current.value;
          const cached = Option.getOrNull(yield* kv.get(UsageReading, "usage"));

          const result = (reading: UsageReading | null, note: string | null): PlanUsageInfo => ({
            credentialId: id,
            provider,
            label,
            plan: reading?.plan ?? null,
            windows: reading?.windows ?? [],
            // Readings stored before `credits` existed hold ChatGPT credits as dollars.
            balance: provider === "codex-subscription" ? null : (reading?.balance ?? null),
            credits: reading?.credits ?? null,
            checkedAt: reading?.checkedAt ?? null,
            note,
          });

          // Claude's numbers come only from its own turns: see lib/PlanUsage.ts.
          if (provider === "claude-subscription")
            return result(
              cached,
              cached === null
                ? "Shown after the next Claude turn. Claude reports its limits on each reply."
                : "From the last Claude turn.",
            );

          if (!refresh && cached !== null && Date.now() - cached.checkedAt < usageFresh(provider))
            return result(cached, null);

          // A chat that only stays open must not start a workspace every few minutes.
          if (glance && provider === "antigravity-subscription") return result(cached, null);

          const fresh = readUsage(provider);

          return yield* (provider === "antigravity-subscription" ? readInBox(fresh) : fresh).pipe(
            Effect.flatMap((read) =>
              Effect.gen(function* () {
                const reading: UsageReading = {
                  plan: read.plan,
                  windows: [...read.windows],
                  balance: read.balance,
                  credits: read.credits,
                  checkedAt: Date.now(),
                };

                yield* kv.put(UsageReading, "usage", reading);

                return result(reading, null);
              }),
            ),
            Effect.catch((error) =>
              Effect.gen(function* () {
                yield* Effect.logWarning(`plan usage ${provider}: ${error.message}`);

                return result(
                  cached,
                  cached === null
                    ? `Could not read usage: ${error.message}.`
                    : `Could not read usage now (${error.message}); showing the last reading.`,
                );
              }),
            ),
          );
        });

      return {
        ...BackupParts.make(state),

        /** Whether it holds a sign-in now. */
        isSetUp: () => Effect.map(sealedSecret, (sealed) => sealed !== undefined),

        /** Its data came from a backup, which has no timers. */
        restored: () =>
          Effect.gen(function* () {
            const current = Option.getOrNull(yield* info);

            if (current !== null && current.expiresAt !== null)
              yield* armWarning(current.expiresAt);
          }),

        setup: Effect.fn(function* (id: CredentialId, provider: Provider, label: string) {
          const existing = yield* info;

          if (Option.isSome(existing)) return existing.value;

          const created: CredentialInfo = {
            id,
            provider,
            label,
            status: "failed",
            expiresAt: null,
            createdAt: Date.now(),
          };

          yield* kv.put(CredentialInfo, "info", created);

          return created;
        }),

        info: () => info.pipe(Effect.map(Option.getOrNull)),

        /**
         * Start the sign-in ahead of time, on page open: the workspace and the vendor CLI,
         * so Connect shows the sign-in page at once. A fresh one already running is kept.
         */
        warm: (provider: Provider) =>
          Effect.gen(function* () {
            if (provider !== "claude-subscription" && provider !== "antigravity-subscription")
              return;

            const current = yield* Ref.get(prestarted);

            if (Option.isSome(current) && (yield* usable(current.value, provider))) return;

            // A sign-in on screen is still running: a new CLI would stop its CLI.
            const shown = yield* Ref.get(active);

            if (!(yield* Deferred.isDone(shown.ended))) return;

            yield* prestart(provider);
          }),

        /** The in-app sign-in. Steps stream until Done or Failed. `token` pastes a Claude token. */
        signIn: (method: "browser" | "token") =>
          Stream.unwrap(
            Effect.gen(function* () {
              yield* Effect.logInfo(`sign-in ${sessionId}: ${method} on build ${build()}`);

              const current = yield* info;

              if (Option.isNone(current)) {
                return Stream.make(
                  step(AuthStep.cases.Failed.make({ reason: "unknown credential" })),
                );
              }

              const provider = current.value.provider;

              // The browser sign-in started on page open, if it is still fresh, becomes the
              // current one with its own inputs; its steps so far replay. Otherwise it ends.
              // A sign-in that runs no CLI (a pasted token) leaves it running for a later Connect.
              const usesCli =
                method === "browser" &&
                (provider === "claude-subscription" || provider === "antigravity-subscription");

              const ready = usesCli
                ? yield* Ref.getAndSet(prestarted, Option.none())
                : Option.none<Prestarted>();

              const taken =
                Option.isSome(ready) && (yield* usable(ready.value, provider))
                  ? ready
                  : Option.none<Prestarted>();

              if (Option.isSome(ready) && Option.isNone(taken)) {
                yield* Deferred.succeed(ready.value.ended, undefined);
              }

              const inputs = Option.isSome(taken)
                ? taken.value.inputs
                : yield* Queue.unbounded<string>();

              const ended = Option.isSome(taken) ? taken.value.ended : yield* Deferred.make<void>();
              const previous = yield* Ref.getAndSet(active, { inputs, ended });

              yield* Deferred.succeed(previous.ended, undefined);

              const steps = Option.isSome(taken)
                ? Stream.fromPubSub(taken.value.steps)
                : provider === "openrouter-key"
                  ? settle(openRouterSignIn(inputs))
                  : provider === "anthropic-key"
                    ? settle(anthropicKeySignIn(inputs))
                    : provider === "codex-subscription"
                      ? method === "token"
                        ? settle(codexFileSignIn(inputs))
                        : settle(codexSignIn(inputs))
                      : method === "token"
                        ? settle(
                            provider === "claude-subscription"
                              ? claudeTokenSignIn(inputs)
                              : agyFolderSignIn(inputs),
                          )
                        : settle(cliFor(inputs, provider));

              const finished = yield* Ref.make(false);

              // A CLI sign-in that ends without a credential (failed, or the page closed) starts
              // the next one ahead, so Try again and the next Connect show the page at once.
              // Not when a newer sign-in took over: its CLI is the one running.
              const warmNext = Effect.gen(function* () {
                const shown = yield* Ref.get(active);

                if (usesCli && shown.ended === ended && !(yield* Ref.get(finished)))
                  yield* prestart(provider);
              });

              return steps.pipe(
                Stream.interruptWhen(Deferred.await(ended)),
                Stream.concat(
                  Stream.make(
                    step(
                      AuthStep.cases.Failed.make({
                        reason: "A newer sign-in replaced this one.",
                      }),
                    ),
                  ),
                ),
                Stream.takeUntil(AuthStep.isAnyOf(["Done", "Failed"])),
                Stream.tap((made) =>
                  AuthStep.guards.Done(made) ? Ref.set(finished, true) : Effect.void,
                ),
                // Its end (Done, Failed, or the page closed) lets the next warm start a CLI.
                Stream.ensuring(
                  Deferred.succeed(ended, undefined).pipe(
                    Effect.andThen(warmNext),
                    // The list of Antigravity's models is read next, and stops the box then.
                    Effect.andThen(
                      provider === "antigravity-subscription" ? Effect.void : dropUnused,
                    ),
                  ),
                ),
              );
            }),
          ),

        /** The credential is deleted: end its sign-ins and stop their container. */
        stop: () =>
          Effect.gen(function* () {
            const ready = yield* Ref.getAndSet(prestarted, Option.none());

            // In place of the sign-in on screen, so that its end starts no other one ahead.
            const shown = yield* Ref.getAndSet(active, {
              inputs: yield* Queue.unbounded<string>(),
              ended: idle,
            });

            if (Option.isSome(ready)) yield* Deferred.succeed(ready.value.ended, undefined);

            yield* Deferred.succeed(shown.ended, undefined);
            yield* startLock.withPermits(1)(box.destroy()).pipe(Effect.ignore);
          }),

        /** A pasted code, token or key goes only to the current sign-in. */
        input: (text: string) =>
          Ref.get(active).pipe(
            Effect.flatMap(({ inputs }) => Queue.offer(inputs, text)),
            Effect.asVoid,
          ),

        /** A short-lived grant for one session. Refreshes OAuth here, under a lock. */
        access: () =>
          pausedUntil.pipe(
            Effect.flatMap((until) =>
              until > Date.now()
                ? Effect.fail(new CredentialError({ reason: Team.LIMIT_REACHED }))
                : grant,
            ),
          ),

        /** Give no access until this time: the organization's spend limit is reached. 0 ends it. */
        pause: (until: number) => state.storage.put("paused-until", until).pipe(Effect.orDie),

        /** Whether the organization's spend limit holds this back now. */
        paused: () => Effect.map(pausedUntil, (until) => until > Date.now()),

        /** Claude Code's rate-limit headers, seen by the egress proxy on a Claude turn. */
        noteLimits: (windows: ReadonlyArray<UsageWindow>) =>
          windows.length === 0
            ? Effect.void
            : kv.put(UsageReading, "usage", {
                plan: null,
                windows: [...windows],
                balance: null,
                checkedAt: Date.now(),
              }),

        /** The models `agy models` lists for this Antigravity credential. */
        agyModels: () => readInBox(agyModels),

        /** How much of this plan is left. Cached for a few minutes unless refresh. */
        planUsage: (refresh: boolean, glance = false) => planUsage(refresh, glance),

        /**
         * An adapter saw the provider reject the credential it asked for at `since`. After a
         * newer sign-in this is about the old one, and changes nothing.
         */
        reject: (reason: string, since: number) =>
          Effect.gen(function* () {
            const signedInAt =
              (yield* state.storage.get<number>("signed-in-at").pipe(Effect.orDie)) ?? 0;

            if (signedInAt > since) return;

            yield* setStatus("failed");
            yield* Effect.logWarning("credential failed", reason);
          }),

        alarm: () =>
          Effect.gen(function* () {
            const current = yield* info;

            if (Option.isSome(current) && current.value.expiresAt !== null) {
              yield* setStatus(current.value.expiresAt < Date.now() ? "failed" : "expiring");
            }
          }),
      };
    });
  }),
) {}
