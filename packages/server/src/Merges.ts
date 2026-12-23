import * as Cloudflare from "@alchemy.run/cloudflare";
import type { WorkspaceSize } from "@farstep/contract/Environment";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Box from "./lib/Box.ts";
import { InterceptProps } from "./lib/Props.ts";
import { Workspace } from "./Workspace.ts";

export interface MergeJob {
  readonly projectId: string;
  readonly threadId: string;
  readonly size: WorkspaceSize | undefined;
  /** Git commands only: the files of a change are data here and must never run. */
  readonly script: string;
}

/**
 * Where the changes of repositories stored in Farstep are merged: one object for each thread,
 * with a container of its own that starts empty and goes after the merge. Its requests may
 * move a default branch, so no agent and no code of a repository ever runs in it.
 */
export default class Merges extends Cloudflare.DurableObject<Merges>()(
  "Merges",
  Effect.gen(function* () {
    const box = yield* Workspace;

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      const lock = yield* Semaphore.make(1);

      const loopback = Effect.fn(function* (props: InterceptProps) {
        const entry = state.exports["default"];

        if (entry === undefined) return yield* Effect.die(new Error("no default entrypoint"));

        return yield* entry({ props });
      });

      return {
        run: ({ projectId, threadId, size, script }: MergeJob) =>
          Effect.gen(function* () {
            yield* Box.start(
              box,
              {
                egress: yield* loopback(
                  InterceptProps.cases.Egress.make({
                    projectId,
                    threadId,
                    extraHosts: [],
                    system: true,
                  }),
                ),
                mcp: yield* loopback(InterceptProps.cases.Mcp.make({ projectId: "" })),
              },
              size,
            );

            return yield* Box.sh(box, script);
          }).pipe(
            Effect.ensuring(box.destroy().pipe(Effect.ignore)),
            Semaphore.withPermit(lock),
            Effect.orDie,
          ),
      };
    });
  }),
) {}
