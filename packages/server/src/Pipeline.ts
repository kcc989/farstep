import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  type CheckSummary,
  Pipeline as PipelineInfo,
  PipelineLog,
  type PipelineState,
  PIPELINES_KEPT,
  type PipelineTrigger,
  Action,
} from "@farstep/contract/Checks";
import { RepositoryHost } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Checks from "./lib/Checks.ts";
import * as CiClient from "./lib/CiClient.ts";
import * as Kv from "./lib/Kv.ts";
import { OUTPUT_LIMIT } from "./lib/Lifecycle.ts";
import Project from "./Project.ts";

/** A pipeline and what clients do not see. */
const Stored = Schema.Struct({
  pipeline: PipelineInfo,
  /** The project the push came from: its environment gives the network rules and secrets. */
  projectId: Schema.String,
  defaultBranch: Schema.String,
  /** The name this Durable Object has: the repository's stored name. */
  store: Schema.String,
  /** The thread whose copy of the repository holds the commit; missing: the repository itself. */
  fork: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Where the code is; missing: stored in Farstep. */
  host: Schema.optionalKey(RepositoryHost),
  /** The connected Cloudflare account its deploy steps use. */
  accountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** It ended, and the project does not know yet. */
  untold: Schema.optionalKey(Schema.Boolean),
  /** The Workflow that runs it. */
  instance: Schema.String,
  /** The secret the Ci Worker shows on each call for this pipeline. */
  key: Schema.String,
});

type Stored = typeof Stored.Type;

const Actions = Schema.Array(Action);

export interface StartInput {
  readonly projectId: string;
  /** The name of this Durable Object. */
  readonly store: string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly branch: string;
  /** Empty: the tip of the branch when the pipeline starts. */
  readonly sha: string;
  readonly trigger: PipelineTrigger;
  /** The thread whose copy of the repository holds the commit. */
  readonly fork?: string | null;
  readonly host?: RepositoryHost;
  readonly accountId?: string | null;
  /** The one action a person asked for. */
  readonly action?: string | null;
}

/** How often a live pipeline's Workflow is looked at, in case it ended without a word. */
const WATCH_MS = 2 * 60 * 1000;

const live = (state: PipelineState) => state === "queued" || state === "running";

/** Two threads can have a branch of the same name, each in its own copy. */
const sameLine = (item: Stored, input: StartInput) =>
  item.pipeline.branch === input.branch && (item.fork ?? null) === (input.fork ?? null);

/** Whether a new pipeline does all that an older one had to do. What a person asked for is always done. */
const replaces = (input: StartInput, older: PipelineInfo) =>
  input.action == null &&
  older.action === undefined &&
  (older.trigger !== "merge" || input.trigger === "merge");

const randomKey = () =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * The pipelines of one repository stored in Farstep: the queue, the history and
 * the logs. The Ci Worker runs them (see ci/worker.ts) and reports each step
 * here. While a pipeline is live, its key also opens the egress proxy for its
 * sandboxes, with the network rules of the project the push came from.
 */
export default class Pipeline extends Cloudflare.DurableObject<Pipeline>()(
  "Pipeline",
  Effect.gen(function* () {
    const ci = yield* CiClient.make;
    const projects = yield* Project;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const state = kv.state;

      const load = (id: string) => kv.get(Stored, `p:${id}`).pipe(Effect.map(Option.getOrNull));

      const save = (stored: Stored) => kv.put(Stored, `p:${stored.pipeline.id}`, stored);

      const watch = Effect.suspend(() => state.storage.setAlarm(Date.now() + WATCH_MS));

      /** Newest first. */
      const all = kv
        .list(Stored, "p:", { reverse: true, limit: PIPELINES_KEPT * 2 })
        .pipe(Effect.map((rows) => rows.map(([, stored]) => stored)));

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

      const pointTo = (sha: string, id: string) =>
        state.storage.put(`sha:${sha}`, id).pipe(Effect.orDie);

      /** Close a pipeline's record. One that ended already stays as it is. */
      const close = (id: string, to: PipelineState, note: string | null) =>
        Effect.gen(function* () {
          const stored = yield* load(id);

          if (stored === null || !live(stored.pipeline.state)) return;

          const now = Date.now();

          yield* save({
            ...stored,
            // Nobody waits for the end of a pipeline that somebody cancelled.
            untold: to !== "cancelled",
            pipeline: {
              ...stored.pipeline,
              state: to,
              steps: Checks.closeSteps(stored.pipeline.steps, now),
              note: note ?? stored.pipeline.note,
              endedAt: now,
            },
          });

          yield* prune;
          // By alarm, so that a project that cannot be reached now is told later.
          yield* state.storage.setAlarm(now);
        });

      /** Tell the project of a pipeline that ended, for its agents. */
      const tell = (stored: Stored) =>
        Effect.gen(function* () {
          const { pipeline } = stored;
          const failed = pipeline.steps.findIndex((step) => step.state === "failure");

          const log =
            failed === -1
              ? Option.none()
              : yield* kv.get(PipelineLog, `log:${pipeline.id}:${failed}`);

          yield* projects.getByName(stored.projectId).pipelineEnded({
            pipeline,
            defaultBranch: stored.defaultBranch,
            fork: stored.fork ?? null,
            output: Option.isSome(log) ? log.value.text.slice(-OUTPUT_LIMIT) : "",
          });

          yield* save({ ...stored, untold: false });
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("ci: project not told", cause)));

      /** End a pipeline from this side: close the record, then stop its Workflow. */
      const stop = (stored: Stored, to: PipelineState, note: string) =>
        close(stored.pipeline.id, to, note).pipe(
          Effect.andThen(
            stored.pipeline.state === "running"
              ? ci
                  .stop(stored.instance)
                  .pipe(Effect.catchCause((cause) => Effect.logWarning("ci: no stop", cause)))
              : Effect.void,
          ),
        );

      const launch = (stored: Stored) =>
        Effect.gen(function* () {
          const { pipeline } = stored;

          // Saved first: the first report can arrive before the start is answered.
          yield* save({
            ...stored,
            pipeline: { ...pipeline, state: "running", startedAt: Date.now() },
          });

          yield* watch;

          const answer = yield* ci
            .start({
              run: { store: stored.store, id: pipeline.id, key: stored.key },
              instance: stored.instance,
              repository: pipeline.repository,
              branch: pipeline.branch,
              defaultBranch: stored.defaultBranch,
              sha: pipeline.sha,
              fork: stored.fork ?? null,
              host: stored.host ?? "farstep",
              accountId: stored.accountId ?? null,
              trigger: pipeline.trigger,
              action: pipeline.action ?? null,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("ci: no start", cause).pipe(
                  Effect.as(
                    Checks.Started.cases.Refused.make({ message: "The pipeline did not start." }),
                  ),
                ),
              ),
            );

          yield* Checks.Started.match(answer, {
            Refused: ({ message }) => close(pipeline.id, "failure", message),
            Running: ({ sha }) =>
              Effect.gen(function* () {
                const current = yield* load(pipeline.id);

                if (current === null || current.pipeline.sha === sha) return;

                yield* save({ ...current, pipeline: { ...current.pipeline, sha } });
                yield* pointTo(sha, pipeline.id);
              }),
          });
        });

      /**
       * Start what can start. Pipelines of the default branch take turns, so an
       * older deploy never ends after a newer one; the rest do not wait.
       */
      const next = Effect.gen(function* () {
        const list = yield* all;

        for (const { pipeline } of list.toReversed()) {
          // A start waits for the Ci Worker: a later one can be cancelled meanwhile.
          const item = yield* load(pipeline.id);

          if (item?.pipeline.state !== "queued") continue;

          const busy =
            item.pipeline.branch === item.defaultBranch &&
            (yield* all).some(
              (other) =>
                other.pipeline.state === "running" &&
                other.pipeline.branch === item.pipeline.branch,
            );

          if (!busy) yield* launch(item);
        }
      });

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

      /** The live pipeline a call from the Ci Worker names, when it has the right key. */
      const opened = (id: string, key: string) =>
        load(id).pipe(
          Effect.map((stored) =>
            stored !== null && stored.key === key && stored.pipeline.state === "running"
              ? stored
              : null,
          ),
        );

      return {
        /**
         * Queue a pipeline. A live one for the same commit and branch is given
         * back as it is. Only the newest commit of a branch needs checks, so an
         * older one is cancelled, but never while it runs on the default branch:
         * it may be in its deploy.
         */
        start: (input: StartInput) =>
          Effect.gen(function* () {
            const same = (yield* all).find(
              (item) =>
                live(item.pipeline.state) &&
                input.sha !== "" &&
                item.pipeline.sha === input.sha &&
                (item.pipeline.action ?? null) === (input.action ?? null) &&
                sameLine(item, input),
            );

            if (same !== undefined) return same.pipeline;

            const now = Date.now();

            const pipeline: PipelineInfo = {
              id: Checks.pipelineId(now, input.sha, randomKey()),
              repository: input.repository,
              sha: input.sha,
              branch: input.branch,
              trigger: input.trigger,
              ...(input.action == null ? undefined : { action: input.action }),
              state: "queued",
              steps: [],
              note: null,
              createdAt: now,
              startedAt: null,
              endedAt: null,
            };

            const older = (yield* all).filter(
              (item) =>
                sameLine(item, input) &&
                replaces(input, item.pipeline) &&
                (item.pipeline.state === "queued" ||
                  (item.pipeline.state === "running" && input.branch !== input.defaultBranch)),
            );

            yield* save({
              pipeline,
              projectId: input.projectId,
              defaultBranch: input.defaultBranch,
              store: input.store,
              fork: input.fork ?? null,
              host: input.host ?? "farstep",
              accountId: input.accountId ?? null,
              instance: crypto.randomUUID(),
              key: randomKey(),
            });

            if (input.sha !== "") yield* pointTo(input.sha, pipeline.id);

            for (const item of older) yield* stop(item, "cancelled", "A newer commit was pushed.");

            // By alarm, so that a push does not wait for the start.
            yield* state.storage.setAlarm(Date.now());

            return pipeline;
          }),

        /** The actions of the CI file, as the last pipeline of the default branch read them; null: none known. */
        actions: () => kv.get(Actions, "actions").pipe(Effect.map(Option.getOrNull)),

        /** The project whose network a sandbox of a live pipeline uses; null for a wrong key. */
        projectOf: (id: string, key: string) =>
          opened(id, key).pipe(Effect.map((stored) => stored?.projectId ?? null)),

        /** What the Ci Worker says about a live pipeline. False: it is not live, or the key is wrong. */
        report: (id: string, key: string, report: Checks.Report) =>
          Effect.gen(function* () {
            const stored = yield* opened(id, key);

            if (stored === null) return false;

            const { pipeline } = stored;
            const now = Date.now();

            yield* Checks.Report.match(report, {
              Listed: ({ actions }) =>
                actions === null ? kv.remove("actions") : kv.put(Actions, "actions", actions),
              StepStarted: ({ name, kind, command }) =>
                save({
                  ...stored,
                  pipeline: {
                    ...pipeline,
                    steps: Checks.startStep(pipeline.steps, { name, kind, command }, now),
                  },
                }),
              StepEnded: ({ name, success, exitCode, log }) =>
                Effect.gen(function* () {
                  const index = pipeline.steps.findIndex((step) => step.name === name);

                  if (index === -1) return;

                  yield* kv.put(PipelineLog, `log:${id}:${index}`, Checks.keepLog(log));

                  const addresses =
                    success && pipeline.steps[index]?.kind === "deploy"
                      ? [...new Set([...(pipeline.addresses ?? []), ...Checks.deployedTo(log)])]
                      : (pipeline.addresses ?? []);

                  yield* save({
                    ...stored,
                    pipeline: {
                      ...pipeline,
                      ...(addresses.length === 0 ? undefined : { addresses }),
                      steps: Checks.endStep(pipeline.steps, { name, success, exitCode }, now),
                    },
                  });
                }),
              Ended: ({ error }) =>
                close(
                  id,
                  Checks.endState(pipeline.steps, error),
                  error ?? (pipeline.steps.length === 0 ? Checks.NO_CHECKS_NOTE : null),
                ).pipe(Effect.andThen(state.storage.setAlarm(now))),
            });

            return true;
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

            yield* stop(stored, "cancelled", "Cancelled.");
            yield* state.storage.setAlarm(Date.now());

            return true;
          }),

        /** A thread's copy goes away: end its live pipelines, which could not read it any more. */
        cancelFork: (fork: string) =>
          Effect.gen(function* () {
            for (const item of yield* all) {
              if (item.fork === fork && live(item.pipeline.state))
                yield* stop(item, "cancelled", "The thread was merged or deleted.");
            }
          }),

        /** Start what waits, and close a pipeline whose Workflow is gone or takes too long. */
        alarm: () =>
          Effect.gen(function* () {
            const now = Date.now();

            for (const item of yield* all) {
              const { pipeline } = item;

              if (pipeline.state !== "running") continue;

              const age = now - (pipeline.startedAt ?? pipeline.createdAt);

              if (age > Checks.PIPELINE_MS) {
                yield* stop(
                  item,
                  "failure",
                  `The pipeline ran longer than ${Checks.PIPELINE_MS / 60_000} minutes and was stopped.`,
                );
              } else if (age > WATCH_MS) {
                const alive = yield* ci
                  .alive(item.instance)
                  .pipe(Effect.catchCause(() => Effect.succeed(true)));

                if (!alive) yield* close(pipeline.id, "failure", "The pipeline stopped early.");
              }
            }

            yield* next;

            for (const item of yield* all) if (item.untold === true) yield* tell(item);

            if ((yield* all).some((item) => live(item.pipeline.state) || item.untold === true))
              yield* watch;
          }),
      };
    });
  }),
) {}
