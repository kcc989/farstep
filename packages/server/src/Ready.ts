import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Box from "./lib/Box.ts";
import { InterceptProps } from "./lib/Props.ts";
import * as ReadyWorkspace from "./lib/ReadyWorkspace.ts";
import { Workspace } from "./Workspace.ts";

/** The saved workspace, and the last try to make one. */
const SAVED = "saved";
const TRIED = "tried";

/** A callback has 15 minutes in all, with the start of the container and the save. */
const BUILD_LIMIT = Duration.minutes(11);

/**
 * Makes the ready workspace of a project (lib/ReadyWorkspace.ts): one object for each project,
 * with a container of its own that is gone when the save is made. No agent ever runs in it.
 */
export default class Ready extends Cloudflare.DurableObject<Ready>()(
  "Ready",
  Effect.gen(function* () {
    const box = yield* Workspace;

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      const lock = yield* Semaphore.make(1);

      /** Goes up when the save must not be used any more, also for a build that runs. */
      let age = 0;

      const loopback = Effect.fn(function* (props: InterceptProps) {
        const entry = state.exports["default"];

        if (entry === undefined) return yield* Effect.die(new Error("no default entrypoint"));

        return yield* entry({ props });
      });

      const saved = state.storage
        .get<ReadyWorkspace.Saved>(SAVED)
        .pipe(Effect.map((value) => value ?? null));

      const make = (spec: ReadyWorkspace.Spec) =>
        Effect.gen(function* () {
          const script = ReadyWorkspace.build(spec);

          if (script === null) return;

          const from = Date.now();
          const started = age;

          // A deploy can cut a build: its container is still there, half done.
          yield* box.destroy().pipe(Effect.ignore);
          yield* Box.start(
            box,
            {
              // What a check may do: read the project's code and install, but push nothing.
              egress: yield* loopback(
                InterceptProps.cases.Egress.make({
                  projectId: spec.projectId,
                  threadId: null,
                  extraHosts: [],
                  ci: "check",
                  // As in a thread: only a setup script saves the setup cache.
                  snapshotWrite: spec.setup.script.trim() !== "",
                }),
              ),
              mcp: yield* loopback(InterceptProps.cases.Mcp.make({ projectId: "" })),
            },
            spec.size,
          );

          const out = yield* Box.sh(box, script, {}, BUILD_LIMIT);

          if (out.exitCode !== 0)
            return yield* Effect.logWarning(
              `project ${spec.projectId}: no ready workspace: ${out.stderr.trim().slice(-400)}`,
            );

          const missing = ReadyWorkspace.notInstalled(out.stderr);

          if (missing.length > 0)
            yield* Effect.logWarning(
              `project ${spec.projectId}: ready workspace without ${missing.join(", ")}`,
            );

          const snapshot = yield* Box.snapshot(box, `ready-${spec.projectId}`);

          if (started !== age) return;

          const made: ReadyWorkspace.Saved = { key: ReadyWorkspace.keyOf(spec), snapshot };

          yield* state.storage.put(SAVED, made);
          yield* Effect.logInfo(
            `project ${spec.projectId}: ready workspace made ${JSON.stringify({ bytes: snapshot.bytes, ms: Date.now() - from })}`,
          );
        }).pipe(
          Effect.ensuring(box.destroy().pipe(Effect.ignore)),
          Semaphore.withPermit(lock),
          // The next thread that starts tries again, not this callback.
          Effect.catch((error) =>
            Effect.logWarning(`project ${spec.projectId}: no ready workspace`, error),
          ),
        );

      const build = yield* Alchemy.makeCallback("build", make);

      const plan = (spec: ReadyWorkspace.Spec) =>
        Effect.gen(function* () {
          const key = ReadyWorkspace.keyOf(spec);
          const tried = yield* state.storage.get<{ key: string; at: number }>(TRIED);

          if (!ReadyWorkspace.mayBuild(tried ?? null, key, Date.now())) return;

          yield* state.storage.put(TRIED, { key, at: Date.now() });
          yield* build.schedule("build", { after: 0, payload: spec });
        });

      return {
        /** The save that a new thread starts from, or null. Plans a new one when it is time. */
        take: (spec: ReadyWorkspace.Spec) =>
          Effect.gen(function* () {
            const last = yield* saved;

            const { usable, renew } = ReadyWorkspace.look(
              last,
              ReadyWorkspace.keyOf(spec),
              yield* box.image,
              Date.now(),
            );

            if (renew) yield* plan(spec);

            return usable && last !== null ? last.snapshot : null;
          }).pipe(Effect.orDie),

        /** A thread had to install again after it started from the save. */
        renew: (spec: ReadyWorkspace.Spec) => plan(spec).pipe(Effect.orDie),

        /** The platform does not have this save any more. */
        drop: (id: string) =>
          Effect.gen(function* () {
            if ((yield* saved)?.snapshot.id === id) yield* state.storage.delete(SAVED);
          }).pipe(Effect.orDie),

        /** The owner wants a new setup, or the project is gone. */
        forget: () =>
          Effect.gen(function* () {
            age++;
            yield* state.storage.delete(SAVED);
            yield* state.storage.delete(TRIED);
          }).pipe(Effect.orDie),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }),
) {}
