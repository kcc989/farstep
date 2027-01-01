import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  Pipeline as PipelineInfo,
  PipelineLog,
  type PipelineState,
  PIPELINES_KEPT,
  type PipelineTrigger,
  PREVIEW_ONLY,
  Action,
} from "@farstep/contract/Checks";
import { RepositoryHost } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as BackupParts from "./lib/BackupParts.ts";
import * as Checks from "./lib/Checks.ts";
import * as CiClient from "./lib/CiClient.ts";
import * as DeploymentSecrets from "./lib/DeploymentSecrets.ts";
import * as DeployRisks from "./lib/DeployRisks.ts";
import * as Kv from "./lib/Kv.ts";
import { PreviewOwner } from "./lib/Vault.ts";
import * as PreviewGate from "./lib/PreviewGate.ts";
import * as VaultClient from "./lib/VaultClient.ts";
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
  /** The change whose preview its deploy steps deploy; missing: none. */
  previewOf: Schema.optionalKey(Schema.String),
  /** What the Wrangler files of the change want from production. */
  plans: Schema.optionalKey(Schema.Array(DeployRisks.Plan)),
  /** It ended, and the project does not know yet. */
  untold: Schema.optionalKey(Schema.Boolean),
  /** The Workflow that runs it. */
  instance: Schema.String,
  /** The secret the Ci Worker shows on each call for this pipeline. */
  key: Schema.String,
});

type Stored = typeof Stored.Type;

const Actions = Schema.Array(Action);

/** The preview of one change: what it serves, and what its deploy step did so far. */
const StoredPreview = Schema.Struct({
  owner: Schema.optionalKey(PreviewOwner),
  /** The start of all its names on Cloudflare. */
  prefix: Schema.String,
  projectId: Schema.String,
  branch: Schema.String,
  /** The commit it serves; empty until the first deploy ended well. */
  sha: Schema.String,
  addresses: Schema.Array(Schema.String),
  left: Schema.Array(Schema.String),
  /** What the live pipeline's step deployed, and what it was not allowed to do. */
  pending: Schema.Struct({
    addresses: Schema.Array(Schema.String),
    left: Schema.Array(Schema.String),
    refused: Schema.NullOr(Schema.String),
    /** Its Durable Objects, and permissions that the token lacks. */
    uploads: Schema.optionalKey(Schema.Array(DeployRisks.Upload)),
    missing: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  /** The change ended: when the removal may run next. Null: the change is open. */
  removeAt: Schema.NullOr(Schema.Number),
  /** All was gone once. A second look finds what a request under way made meanwhile. */
  gone: Schema.Boolean,
});

type StoredPreview = typeof StoredPreview.Type;

const NOTHING: StoredPreview["pending"] = { addresses: [], left: [], refused: null };

/** The Workers that deploys of the default branch put into the account, the newest deploy last. */
const Deployed = Schema.Array(
  Schema.Struct({ worker: Schema.String, sha: Schema.String, at: Schema.Number }),
);

const DEPLOYED_KEPT = 100;

/** The live addresses that Cloudflare gave last. */
const Live = Schema.Struct({ at: Schema.Number, addresses: Schema.Array(Schema.String) });

/** A person can move a domain on Cloudflare at any time. */
const LIVE_MS = 10 * 60 * 1000;

/** The actions that passed, the newest last. */
const PassedActions = Schema.Array(Checks.PassedAction);

/** When a pull request closed, on its host's clock, by the name of its preview. */
const closedKey = (line: string) => `closed:${line}`;

/** No delivery of a Git host comes later than this. */
const CLOSED_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** Between two looks of a removal: longer than a request of a cancelled step can take. */
const REMOVE_AGAIN_MS = 3 * 60 * 1000;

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
  /** The change's own name in this repository, when the pipeline may deploy a preview of it. */
  readonly previewOf?: string | null;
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
  (input.action ?? undefined) === older.action &&
  (older.action === undefined || older.action === PREVIEW_ONLY) &&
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
    const vault = yield* VaultClient.make;

    return Effect.gen(function* () {
      const kv = yield* Kv.make;
      const state = kv.state;

      const load = (id: string) => kv.get(Stored, `p:${id}`).pipe(Effect.map(Option.getOrNull));

      const save = (stored: Stored) => kv.put(Stored, `p:${stored.pipeline.id}`, stored);

      /**
       * Look again later, unless a sooner alarm is set. A push can ask for its start while the alarm
       * of another pipeline still works, and must not wait for this look.
       */
      const watch = Effect.gen(function* () {
        const at = Date.now() + WATCH_MS;
        const set = yield* state.storage.getAlarm();

        if (set === null || set > at) yield* state.storage.setAlarm(at);
      });

      const previewAt = (line: string) =>
        kv.get(StoredPreview, `preview:${line}`).pipe(Effect.map(Option.getOrNull));

      const savePreview = (line: string, preview: StoredPreview) =>
        kv.put(StoredPreview, `preview:${line}`, preview);

      const previews = kv
        .list(StoredPreview, "preview:")
        .pipe(
          Effect.map((rows) =>
            rows.map(([key, preview]) => ({ line: key.slice("preview:".length), preview })),
          ),
        );

      /** Kept before the first request of a preview, so that its end always finds it. */
      const openPreview = (stored: Stored, line: string) =>
        Effect.gen(function* () {
          if (!stored.accountId) return;
          const generation = crypto.randomUUID();

          const fresh = yield* Effect.promise(() =>
            PreviewGate.prefixOf(
              stored.projectId,
              stored.store,
              JSON.stringify([line, generation]),
            ),
          );

          // The change can have ended just now, and its pipeline with it.
          if ((yield* load(stored.pipeline.id))?.pipeline.state !== "running") return;

          const previous = yield* previewAt(line);

          const known =
            previous?.removeAt === null &&
            previous.projectId === stored.projectId &&
            previous.owner?.accountId === stored.accountId
              ? previous
              : null;

          // A new push must not adopt a preview that is still being removed.
          if (previous !== null && known === null) {
            yield* kv.put(StoredPreview, `ending:${previous.prefix}`, {
              ...previous,
              removeAt: previous.removeAt ?? Date.now(),
            });
          }

          yield* savePreview(line, {
            owner: known?.owner ?? { accountId: stored.accountId, generation },
            prefix: known?.prefix ?? fresh,
            projectId: stored.projectId,
            branch: stored.pipeline.branch,
            sha: known?.sha ?? "",
            addresses: known?.addresses ?? [],
            left: known?.left ?? [],
            pending: NOTHING,
            removeAt: null,
            gone: false,
          });
        });

      /** The change ended: its preview goes, by alarm. */
      const endPreview = (line: string) =>
        Effect.gen(function* () {
          const known = yield* previewAt(line);

          if (known === null || known.removeAt !== null) return;

          yield* savePreview(line, { ...known, sha: "", addresses: [], removeAt: Date.now() });
          yield* state.storage.setAlarm(Date.now());
        });

      const removeEnded = Effect.gen(function* () {
        const rows = [
          ...(yield* kv.list(StoredPreview, "ending:")),
          ...(yield* kv.list(StoredPreview, "preview:")),
        ];

        for (const [key, preview] of rows) {
          if (preview.removeAt === null || preview.removeAt > Date.now()) continue;

          // Legacy previews have no proof of creation. Never sweep their names.
          const clean =
            preview.owner === undefined ||
            (yield* vault
              .removePreview(preview.prefix, preview.owner)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("ci: preview not removed", cause).pipe(Effect.as(false)),
                ),
              ));

          // A new push can have opened it again while Cloudflare worked.
          const current = kv.get(StoredPreview, key).pipe(Effect.map(Option.getOrNull));
          const now = yield* current;

          if (now === null || now.removeAt === null || now.prefix !== preview.prefix) continue;

          if (clean && now.gone) {
            const ended = yield* projects
              .getByName(now.projectId)
              .endPreviewKeys(now.prefix)
              .pipe(
                Effect.as(true),
                Effect.catchCause((cause) =>
                  Effect.logWarning("ci: test keys left", cause).pipe(Effect.as(false)),
                ),
              );

            if (ended && (yield* current)?.prefix === now.prefix) yield* kv.remove(key);
          } else
            yield* kv.put(StoredPreview, key, {
              ...now,
              gone: clean,
              removeAt: Date.now() + REMOVE_AGAIN_MS,
            });
        }
      });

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
          const failed = Checks.failedAt(pipeline.steps);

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

      /** The actions of a project that passed not long ago, on any branch. */
      const passedIn = (projectId: string) =>
        kv.get(PassedActions, "passed").pipe(
          Effect.map(Option.getOrElse((): typeof PassedActions.Type => [])),
          Effect.map((rows) =>
            rows.filter(
              (item) => item.projectId === projectId && item.at > Date.now() - Checks.PASSED_MS,
            ),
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

          if (stored.previewOf !== undefined) yield* openPreview(stored, stored.previewOf);

          if ((yield* load(pipeline.id))?.pipeline.state !== "running") return;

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
              preview: stored.previewOf !== undefined,
              trigger: pipeline.trigger,
              action: pipeline.action ?? null,
              ...(pipeline.trigger === "merge"
                ? {
                    passed: (yield* passedIn(stored.projectId)).map(({ tree, sha, action }) => ({
                      tree,
                      sha,
                      action,
                    })),
                  }
                : undefined),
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
        Effect.gen(function* () {
          const stored = yield* bySha(sha);

          if (stored === null) return Checks.noChecks(repository, sha);

          return { ...Checks.summaryOf(stored.pipeline), repository };
        });

      const deployed = kv
        .get(Deployed, "deployed")
        .pipe(Effect.map(Option.getOrElse((): typeof Deployed.Type => [])));

      /** Add the check of what the deploy after the merge would do, when a change has something to compare. */
      const addRisks = (stored: Stored) =>
        Effect.gen(function* () {
          const { id } = stored.pipeline;

          if (stored.previewOf === undefined) return;

          const pending = (yield* previewAt(stored.previewOf))?.pending;
          // Only what this repository deployed: the change could name any Worker of the account.
          const own = new Set((yield* deployed).map(({ worker }) => worker));
          const plans = (stored.plans ?? []).filter(({ worker }) => own.has(worker));
          const uploads = (pending?.uploads ?? []).filter(({ worker }) => own.has(worker));
          const workers = [...new Set([...plans, ...uploads].map(({ worker }) => worker))];

          const inProduction =
            workers.length === 0 ? [] : ((yield* vault.production(workers)) ?? []);

          const found = DeployRisks.judge({
            plans,
            uploads,
            missing: pending?.missing ?? [],
            live: inProduction,
          });

          const now = yield* load(id);

          if (found === null || now === null || !live(now.pipeline.state)) return;

          const { steps } = now.pipeline;
          const { name } = DeployRisks.STEP;
          const at = Date.now();

          yield* kv.put(PipelineLog, `log:${id}:${steps.length}`, Checks.keepLog(found.log));

          yield* save({
            ...now,
            pipeline: {
              ...now.pipeline,
              steps: Checks.endStep(
                Checks.startStep(steps, DeployRisks.STEP, at),
                { name, success: found.success, exitCode: null },
                at,
              ),
            },
          });
        }).pipe(Effect.catchCause((cause) => Effect.logWarning("ci: risks not read", cause)));

      /** The live pipeline a call from the Ci Worker names, when it has the right key. */
      const opened = (id: string, key: string) =>
        load(id).pipe(
          Effect.map((stored) =>
            stored !== null && stored.key === key && stored.pipeline.state === "running"
              ? stored
              : null,
          ),
        );

      /**
       * Queue a pipeline. A live one for the same commit and branch is given
       * back as it is. Only the newest commit of a branch needs checks, so an
       * older one is cancelled, but never while it runs on the default branch:
       * it may be in its deploy.
       */
      const start = (input: StartInput) =>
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
            ...(input.previewOf == null ? undefined : { preview: true }),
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
            ...(input.previewOf == null ? undefined : { previewOf: input.previewOf }),
            instance: crypto.randomUUID(),
            key: randomKey(),
          });

          if (input.sha !== "") yield* pointTo(input.sha, pipeline.id);

          for (const item of older) yield* stop(item, "cancelled", "A newer commit was pushed.");

          // By alarm, so that a push does not wait for the start.
          yield* state.storage.setAlarm(Date.now());

          return pipeline;
        });

      return {
        ...BackupParts.make(state),

        /** Its data came from a backup: a pipeline that ran then is gone, and the alarm finds that. */
        restored: () => state.storage.setAlarm(Date.now()).pipe(Effect.orDie),

        start,

        /**
         * The preview of a pull request, for commits that came at `at`. Null: it closed after that,
         * and this delivery is late.
         */
        startPreview: (input: StartInput, line: string, at: number) =>
          Effect.gen(function* () {
            const closed = Option.getOrNull(yield* kv.get(Schema.Number, closedKey(line)));

            if (closed !== null && at <= closed) return null;

            yield* kv.remove(closedKey(line));

            return yield* start(input);
          }),

        /** The actions of the CI file, as the last pipeline of the default branch read them; null: none known. */
        actions: () => kv.get(Actions, "actions").pipe(Effect.map(Option.getOrNull)),

        /** The project whose network a sandbox of a live pipeline uses, and its preview; null for a wrong key. */
        projectOf: (id: string, key: string) =>
          Effect.gen(function* () {
            const stored = yield* opened(id, key);

            if (stored === null) return null;

            const line = stored.previewOf;
            const preview = line === undefined ? null : yield* previewAt(line);

            const active =
              preview?.removeAt === null &&
              preview.projectId === stored.projectId &&
              preview.owner?.accountId === stored.accountId
                ? preview
                : null;

            // A missing or retired preview must never turn into production access.
            if (line !== undefined && !active) return null;

            return {
              projectId: stored.projectId,
              preview: active?.prefix ?? null,
              owner: active?.owner ?? null,
            };
          }),

        /** A preview step uploaded a Worker, or was refused something. */
        notePreview: (id: string, key: string, said: Omit<PreviewGate.Passed, "response">) =>
          Effect.gen(function* () {
            const line = (yield* opened(id, key))?.previewOf;
            const preview = line === undefined ? null : yield* previewAt(line);

            if (line === undefined || preview === null) return;

            const { pending } = preview;
            const address = said.uploaded?.address ?? null;
            const objects = said.uploaded?.objects ?? null;

            yield* savePreview(line, {
              ...preview,
              pending: {
                addresses: [
                  ...new Set([...pending.addresses, ...(address === null ? [] : [address])]),
                ],
                left: [...new Set([...pending.left, ...(said.uploaded?.left ?? [])])],
                refused: said.refused ?? pending.refused,
                uploads: [
                  ...(pending.uploads ?? []).filter((item) => item.worker !== objects?.worker),
                  ...(objects === null ? [] : [objects]),
                ],
                missing: [
                  ...new Set([
                    ...(pending.missing ?? []),
                    ...(said.missing === null ? [] : [said.missing]),
                  ]),
                ],
              },
            });
          }),

        /** Where a live pipeline put its preview so far. */
        pendingAt: (id: string, key: string) =>
          Effect.gen(function* () {
            const line = (yield* opened(id, key))?.previewOf;
            const preview = line === undefined ? null : yield* previewAt(line);

            return preview?.pending.addresses ?? [];
          }),

        productionSource: (id: string, key: string) =>
          opened(id, key).pipe(
            Effect.map((stored) => (stored === null ? null : DeploymentSecrets.production(stored))),
          ),

        /** A deploy step put a Worker into the account: its errors are this repository's. */
        noteDeployed: (id: string, key: string, worker: string) =>
          Effect.gen(function* () {
            const stored = yield* opened(id, key);

            if (stored === null) return;

            const { sha } = stored.pipeline;

            const before = yield* deployed;

            yield* kv.put(
              Deployed,
              "deployed",
              [
                ...before.filter((item) => item.worker !== worker || item.sha !== sha),
                { worker, sha, at: Date.now() },
              ].slice(-DEPLOYED_KEPT),
            );
          }),

        deployed: () => deployed,

        /** Where the Workers of this repository answer, as Cloudflare says it. */
        live: () =>
          Effect.gen(function* () {
            const known = Option.getOrNull(yield* kv.get(Live, "live"));

            if (known !== null && known.at > Date.now() - LIVE_MS) return known.addresses;

            const rows = Option.getOrElse(
              yield* kv.get(Deployed, "deployed"),
              (): typeof Deployed.Type => [],
            );

            const found = yield* vault
              .live({ workers: [...new Set(rows.map((item) => item.worker))] })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("ci: live addresses not read", cause).pipe(Effect.as(null)),
                ),
              );

            if (found === null) return known?.addresses ?? [];

            yield* kv.put(Live, "live", { at: Date.now(), addresses: found });

            return found;
          }),

        cleanupPreview: (projectId: string, line: string, branch: string) =>
          Effect.gen(function* () {
            if ((yield* all).some((item) => item.previewOf === line && live(item.pipeline.state)))
              return "The pipeline is still running. Wait for it to end.";
            const preview = yield* previewAt(line);

            if (preview === null || preview.removeAt !== null) return "No active preview.";

            if (preview.projectId !== projectId || preview.branch !== branch || !preview.owner)
              return "No proof that this thread owns the preview.";
            yield* endPreview(line);

            return "Cleanup scheduled. Farstep retries if Cloudflare cannot remove everything.";
          }),

        /** The preview of a change; null: it has none. `known`: the newest commit that its thread knows. */
        previewOf: (line: string, known?: Checks.KnownHead) =>
          Effect.gen(function* () {
            const preview = yield* previewAt(line);

            if (preview === null || preview.removeAt !== null) return null;

            const own = (yield* all)
              .filter((item) => item.previewOf === line)
              .map(({ pipeline }) => pipeline);

            const head =
              known === undefined
                ? null
                : Checks.newestCommit(
                    known,
                    own.map(({ sha }) => sha),
                  );

            return {
              ...Checks.previewOf(own[0], preview),
              ...(head === null ? undefined : { head }),
            };
          }),

        /** The hosts of all previews of a project. */
        previewHosts: (projectId: string) =>
          previews.pipe(
            Effect.map((rows) =>
              rows
                .filter(({ preview }) => preview.projectId === projectId)
                .flatMap(({ preview }) => [...preview.addresses, ...preview.pending.addresses])
                .map((address) => new URL(address).hostname),
            ),
          ),

        /**
         * A pull request closed at `at`. A pipeline that waits or runs would open its preview again,
         * so it ends too.
         */
        closePreview: (line: string, at: number) =>
          Effect.gen(function* () {
            for (const [key, closed] of yield* kv.list(Schema.Number, closedKey("")))
              if (at - closed > CLOSED_KEPT_MS) yield* kv.remove(key);

            const before = Option.getOrElse(yield* kv.get(Schema.Number, closedKey(line)), () => 0);

            yield* kv.put(Schema.Number, closedKey(line), Math.max(before, at));
            yield* endPreview(line);

            for (const item of yield* all)
              if (item.previewOf === line && live(item.pipeline.state))
                yield* stop(item, "cancelled", "The pull request was closed.");
          }),

        /** The project goes, or stops to deploy: all its previews in this repository end. */
        endPreviews: (projectId: string) =>
          Effect.gen(function* () {
            for (const { line, preview } of yield* previews)
              if (preview.projectId === projectId) yield* endPreview(line);
          }),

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

                  const line = stored.previewOf;

                  const preview =
                    line === undefined || pipeline.steps[index]?.kind !== "preview"
                      ? null
                      : yield* previewAt(line);

                  yield* kv.put(PipelineLog, `log:${id}:${index}`, Checks.keepLog(log));

                  if (line !== undefined && preview !== null) {
                    const { addresses, left, refused } = preview.pending;

                    if (success && addresses.length > 0)
                      yield* savePreview(line, { ...preview, sha: pipeline.sha, addresses, left });

                    const ended = Checks.endStep(pipeline.steps, { name, success, exitCode }, now);

                    // What a preview cannot do is not a fault of the change.
                    const barred = !success && refused !== null && Checks.endedByRefusal(log);

                    return yield* save({
                      ...stored,
                      pipeline: {
                        ...pipeline,
                        ...(success && addresses.length > 0 ? { addresses } : undefined),
                        ...(barred ? { note: `No preview: ${refused}.` } : undefined),
                        steps: barred
                          ? ended.map((step) =>
                              step.name === name ? { ...step, state: "skipped" as const } : step,
                            )
                          : ended,
                      },
                    });
                  }

                  // The deploy can have made or moved an address.
                  if (pipeline.steps[index]?.kind === "deploy") yield* kv.remove("live");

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
              ActionPassed: ({ action, tree }) =>
                Effect.gen(function* () {
                  const { projectId } = stored;

                  const before = yield* kv
                    .get(PassedActions, "passed")
                    .pipe(Effect.map(Option.getOrElse((): typeof PassedActions.Type => [])));

                  const steps = Checks.stepsOf(pipeline.steps, action).map(
                    ({ name, kind, command }) => ({ name, kind, command }),
                  );

                  yield* kv.put(
                    PassedActions,
                    "passed",
                    [
                      ...before.filter(
                        (item) =>
                          item.tree !== tree ||
                          item.action !== action ||
                          item.projectId !== projectId,
                      ),
                      { tree, sha: pipeline.sha, action, projectId, at: now, steps },
                    ].slice(-Checks.PASSED_KEPT),
                  );
                }),
              ActionReused: ({ action, tree }) =>
                Effect.gen(function* () {
                  const found = (yield* passedIn(stored.projectId)).find(
                    (item) => item.tree === tree && item.action === action,
                  );

                  // The install tests nothing, and a deploy can run its own under the same name.
                  const steps = (found?.steps ?? []).filter(
                    (step) =>
                      step.kind === "check" &&
                      !pipeline.steps.some((other) => other.name === step.name),
                  );

                  for (const index of steps.keys())
                    yield* kv.put(
                      PipelineLog,
                      `log:${id}:${pipeline.steps.length + index}`,
                      Checks.keepLog(Checks.reusedLog(found?.sha ?? "")),
                    );

                  yield* save({
                    ...stored,
                    pipeline: {
                      ...pipeline,
                      steps: [
                        ...pipeline.steps,
                        ...steps.map((step) => ({
                          ...step,
                          state: "success" as const,
                          startedAt: now,
                          endedAt: now,
                          exitCode: 0,
                        })),
                      ],
                    },
                  });
                }),
              Planned: ({ plans }) => save({ ...stored, plans }),
              Ended: ({ error }) =>
                Effect.gen(function* () {
                  yield* addRisks(stored);

                  const { steps } = (yield* load(id))?.pipeline ?? pipeline;

                  yield* close(
                    id,
                    Checks.endState(steps, error),
                    error ??
                      pipeline.note ??
                      (steps.length === 0 && pipeline.action !== PREVIEW_ONLY
                        ? Checks.NO_CHECKS_NOTE
                        : null),
                  );
                  yield* state.storage.setAlarm(now);
                }),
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
            yield* endPreview(fork);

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

            yield* removeEnded;
            yield* next;

            for (const item of yield* all) if (item.untold === true) yield* tell(item);

            const ending =
              (yield* kv.list(StoredPreview, "ending:")).length > 0 ||
              (yield* previews).some(({ preview }) => preview.removeAt !== null);

            if (
              ending ||
              (yield* all).some((item) => live(item.pipeline.state) || item.untold === true)
            )
              yield* watch;
          }),
      };
    });
  }),
) {}
