import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  type CheckSummary,
  Pipeline as PipelineInfo,
  PipelineLog,
  type PipelineState,
  PIPELINES_KEPT,
  type PipelineTrigger,
} from "@farstep/contract/Checks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Box from "./lib/Box.ts";
import * as Checks from "./lib/Checks.ts";
import * as Kv from "./lib/Kv.ts";
import { InterceptProps } from "./lib/Props.ts";
import { Workspace } from "./Workspace.ts";

/** A pipeline and what the runner needs that clients do not see. */
const Stored = Schema.Struct({
  pipeline: PipelineInfo,
  /** The project the push came from: its environment gives the network rules and secrets. */
  projectId: Schema.String,
  defaultBranch: Schema.String,
  /** Plain values from the settings file, for the runner. */
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

type Stored = typeof Stored.Type;

/** The pipeline that has the container. `launched`: its runner was started. */
const Active = Schema.Struct({
  id: Schema.String,
  launched: Schema.Boolean,
  /** Ticks in a row that failed; the pipeline fails after a few. */
  errors: Schema.Number,
});

type Active = typeof Active.Type;

export interface StartInput {
  readonly projectId: string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly branch: string;
  /** Empty: the tip of the branch when the pipeline starts. */
  readonly sha: string;
  readonly trigger: PipelineTrigger;
}

const FAST_POLL_MS = 2000;
const SLOW_POLL_MS = 5000;

/** After this long a pipeline is polled at the slow rate. */
const FAST_FOR_MS = 60 * 1000;

const MAX_TICK_ERRORS = 5;

const live = (state: PipelineState) => state === "queued" || state === "running";

/**
 * The pipelines of one repository stored in Farstep: the queue, the history,
 * the logs, and the one workspace container that runs them, one pipeline at a
 * time. The container has no direct internet: git and every request go through
 * the egress proxy with the rules of the project the push came from, so no
 * token is in the container.
 */
export default class Pipeline extends Cloudflare.DurableObject<Pipeline>()(
  "Pipeline",
  Effect.gen(function* () {
    const box = yield* Workspace;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const state = kv.state;

      const loopback = Effect.fn(function* (props: InterceptProps) {
        const entry = state.exports["default"];

        if (entry === undefined) return yield* Effect.die(new Error("no default entrypoint"));

        return yield* entry({ props });
      });

      const wake = (inMs: number) => state.storage.setAlarm(Date.now() + inMs);

      const load = (id: string) => kv.get(Stored, `p:${id}`).pipe(Effect.map(Option.getOrNull));

      const save = (stored: Stored) => kv.put(Stored, `p:${stored.pipeline.id}`, stored);

      /** Newest first. */
      const all = kv
        .list(Stored, "p:", { reverse: true, limit: PIPELINES_KEPT * 2 })
        .pipe(Effect.map((rows) => rows.map(([, stored]) => stored)));

      const dropBox = box.destroy().pipe(Effect.ignore);

      /** Delete the pipelines past the limit, with their logs. */
      const prune = Effect.gen(function* () {
        const old = (yield* all).slice(PIPELINES_KEPT).filter((item) => !live(item.pipeline.state));

        for (const { pipeline } of old) {
          const keys = [
            `p:${pipeline.id}`,
            ...pipeline.steps.map((_, index) => `log:${pipeline.id}:${index}`),
          ];

          const pointer = yield* state.storage
            .get<string>(`sha:${pipeline.sha}`)
            .pipe(Effect.orDie);

          if (pointer === pipeline.id) keys.push(`sha:${pipeline.sha}`);

          yield* state.storage.delete(keys).pipe(Effect.orDie);
        }
      });

      /**
       * End a pipeline: close its steps, free the container and wake the queue.
       * A pipeline that ended already (a cancel during a tick) stays as it is.
       */
      const finish = (id: string, to: PipelineState, note: string | null) =>
        Effect.gen(function* () {
          const stored = yield* load(id);

          if (stored !== null && live(stored.pipeline.state)) {
            const now = Date.now();

            yield* save({
              ...stored,
              pipeline: {
                ...stored.pipeline,
                state: to,
                steps: Checks.closeSteps(stored.pipeline.steps, now),
                note: note ?? stored.pipeline.note,
                endedAt: now,
              },
            });
          }

          const active = yield* kv.get(Active, "active");

          if (Option.isSome(active) && active.value.id === id) {
            yield* kv.remove("active");
            yield* dropBox;
            yield* prune;
            yield* wake(0);
          }
        });

      const startBox = (projectId: string) =>
        Effect.gen(function* () {
          yield* Box.start(box, {
            egress: yield* loopback(
              InterceptProps.cases.Egress.make({ projectId, threadId: null, extraHosts: [] }),
            ),
            mcp: yield* loopback(InterceptProps.cases.Mcp.make({ projectId: "" })),
          });
        });

      /** Clone the commit, read the plan and start the runner. */
      const launch = (stored: Stored) =>
        Effect.gen(function* () {
          const { pipeline } = stored;

          // A container left from an earlier pipeline or try must not be reused.
          yield* dropBox;
          yield* startBox(stored.projectId);

          const out = yield* Box.sh(
            box,
            Checks.prepareScript(pipeline.repository, pipeline.branch, pipeline.sha),
          );

          const prepared = out.exitCode === 0 ? Checks.readPrepared(out.stdout) : null;

          if (prepared === null) {
            const detail = `${out.stdout}${out.stderr}`.trim().slice(-400);

            return yield* finish(
              pipeline.id,
              "failure",
              out.exitCode === 4
                ? `The commit is not in the repository${pipeline.sha === "" ? ` (branch ${pipeline.branch})` : ""}.`
                : `The repository could not be cloned: ${detail || `exit ${out.exitCode}`}`,
            );
          }

          const planned = Checks.plan(prepared, pipeline.branch, stored.defaultBranch);
          const now = Date.now();

          const next: Stored = {
            ...stored,
            env: planned.env,
            pipeline: {
              ...pipeline,
              sha: prepared.sha,
              state: "running",
              steps: planned.steps,
              note: planned.note,
              startedAt: now,
            },
          };

          // A cancel while the clone ran wins.
          const current = yield* load(pipeline.id);

          if (current === null || !live(current.pipeline.state)) return;

          yield* save(next);
          yield* state.storage.put(`sha:${prepared.sha}`, pipeline.id).pipe(Effect.orDie);

          if (planned.steps.length === 0)
            return yield* finish(pipeline.id, planned.invalid ? "failure" : "success", null);

          const started = yield* Box.sh(
            box,
            Checks.launchScript(
              Checks.runnerScript(planned.steps, planned.env, {
                sha: prepared.sha,
                branch: pipeline.branch,
                repository: pipeline.repository,
              }),
            ),
          );

          if (started.exitCode !== 0)
            return yield* finish(
              pipeline.id,
              "failure",
              `The checks did not start: ${started.stderr.trim().slice(-400)}`,
            );

          yield* kv.put(Active, "active", { id: pipeline.id, launched: true, errors: 0 });
          yield* wake(FAST_POLL_MS);
        });

      /** Read the runner's progress, keep the logs, and end the pipeline when the runner ended. */
      const poll = (stored: Stored) =>
        Effect.gen(function* () {
          const { pipeline } = stored;

          if (!(yield* box.running))
            return yield* finish(pipeline.id, "failure", "The container stopped.");

          const out = yield* Box.sh(box, Checks.statusScript(pipeline.steps.length));
          const status = Checks.readStatus(pipeline.steps, out.stdout);

          // The log of every step that ran since the last look.
          for (const [index, item] of status.steps.entries()) {
            const before = pipeline.steps[index];
            const ran = item.state === "running" || item.state !== before?.state;

            if (!ran || item.state === "queued" || item.state === "skipped") continue;

            const log = Checks.readLog((yield* Box.sh(box, Checks.logScript(index))).stdout);

            yield* kv.put(PipelineLog, `log:${pipeline.id}:${index}`, log);
          }

          const current = yield* load(pipeline.id);

          if (current === null || !live(current.pipeline.state)) return;

          yield* save({ ...stored, pipeline: { ...pipeline, steps: status.steps } });

          if (status.done) return yield* finish(pipeline.id, Checks.endState(status.steps), null);

          const age = Date.now() - (pipeline.startedAt ?? pipeline.createdAt);

          if (age > Checks.PIPELINE_MS)
            return yield* finish(
              pipeline.id,
              "failure",
              `The pipeline ran longer than ${Checks.PIPELINE_MS / 60_000} minutes and was ended.`,
            );

          yield* wake(age < FAST_FOR_MS ? FAST_POLL_MS : SLOW_POLL_MS);
        });

      const tick = Effect.gen(function* () {
        const active = Option.getOrNull(yield* kv.get(Active, "active"));

        if (active === null) {
          const next = (yield* all).findLast((item) => item.pipeline.state === "queued");

          if (next === undefined) return yield* dropBox;

          yield* kv.put(Active, "active", { id: next.pipeline.id, launched: false, errors: 0 });

          return yield* launch(next);
        }

        const stored = yield* load(active.id);

        if (stored === null || !live(stored.pipeline.state)) {
          yield* kv.remove("active");
          yield* dropBox;

          return yield* wake(0);
        }

        // Not launched: the Durable Object stopped during the clone. Start again.
        return yield* active.launched ? poll(stored) : launch(stored);
      });

      /** A tick that failed is tried again; after a few the pipeline fails. */
      const guarded = tick.pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* Effect.logWarning("pipeline tick failed", cause);

            const active = Option.getOrNull(yield* kv.get(Active, "active"));

            if (active === null) return;

            if (active.errors + 1 >= MAX_TICK_ERRORS)
              return yield* finish(
                active.id,
                "failure",
                "The pipeline could not reach its container.",
              );

            yield* kv.put(Active, "active", { ...active, errors: active.errors + 1 });
            yield* wake(SLOW_POLL_MS);
          }),
        ),
      );

      const bySha = (sha: string) =>
        Effect.gen(function* () {
          const id = yield* state.storage.get<string>(`sha:${sha}`).pipe(Effect.orDie);

          return id === undefined ? null : yield* load(id);
        });

      const summary = (repository: string, sha: string) =>
        bySha(sha).pipe(
          Effect.map((stored): CheckSummary =>
            stored === null
              ? Checks.noChecks(repository, sha)
              : { ...Checks.summaryOf(stored.pipeline), repository },
          ),
        );

      return {
        /**
         * Queue a pipeline. A live one for the same commit and branch is given
         * back as it is. Older queued ones for the branch are cancelled: only the
         * newest commit of a branch needs checks.
         */
        start: (input: StartInput) =>
          Effect.gen(function* () {
            const list = yield* all;

            const same = list.find(
              (item) =>
                live(item.pipeline.state) &&
                input.sha !== "" &&
                item.pipeline.sha === input.sha &&
                item.pipeline.branch === input.branch,
            );

            if (same !== undefined) return same.pipeline;

            const now = Date.now();

            for (const item of list) {
              if (item.pipeline.state !== "queued" || item.pipeline.branch !== input.branch)
                continue;

              yield* save({
                ...item,
                pipeline: {
                  ...item.pipeline,
                  state: "cancelled",
                  note: "A newer commit was pushed.",
                  endedAt: now,
                },
              });
            }

            const pipeline: PipelineInfo = {
              id: Checks.pipelineId(now, input.sha, crypto.randomUUID().replaceAll("-", "")),
              repository: input.repository,
              sha: input.sha,
              branch: input.branch,
              trigger: input.trigger,
              state: "queued",
              steps: [],
              note: null,
              createdAt: now,
              startedAt: null,
              endedAt: null,
            };

            yield* save({
              pipeline,
              projectId: input.projectId,
              defaultBranch: input.defaultBranch,
            });

            if (input.sha !== "")
              yield* state.storage.put(`sha:${input.sha}`, pipeline.id).pipe(Effect.orDie);

            if (Option.isNone(yield* kv.get(Active, "active"))) yield* wake(0);

            return pipeline;
          }),

        /** The checks of each commit, in the order asked. */
        checks: (repository: string, shas: ReadonlyArray<string>) =>
          Effect.forEach(shas, (sha) => summary(repository, sha)),

        list: () => all.pipe(Effect.map((rows) => rows.map((item) => item.pipeline))),

        get: (id: string) => load(id).pipe(Effect.map((stored) => stored?.pipeline ?? null)),

        log: (id: string, step: number) =>
          kv
            .get(PipelineLog, `log:${id}:${step}`)
            .pipe(Effect.map(Option.getOrElse(() => ({ text: "", truncated: false })))),

        /** False when the pipeline ended already or is not there. */
        cancel: (id: string) =>
          Effect.gen(function* () {
            const stored = yield* load(id);

            if (stored === null || !live(stored.pipeline.state)) return false;

            yield* finish(id, "cancelled", "Cancelled.");

            return true;
          }),

        alarm: () => guarded,
      };
    });
  }),
) {}
