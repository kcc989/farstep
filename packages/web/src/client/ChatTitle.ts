import { ProjectId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { ProjectsTag } from "./Rpc.ts";

/**
 * After a chat's first message the server writes a better title in the
 * background. Wait for the new name (about 15 s at most), then refresh the
 * sidebar and the header. False when the name did not change.
 */
export class AwaitChatTitle extends Command.Service<AwaitChatTitle>()("farstep/AwaitChatTitle", {
  args: { projectId: ProjectId, name: Schema.String },
  success: Schema.Boolean,
  invalidates: () => [ProjectsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ projectId, name }) =>
        client.GetProject({ projectId }).pipe(
          Effect.flatMap((project) =>
            project.name === name ? Effect.fail("unchanged") : Effect.succeed(true),
          ),
          Effect.retry({ times: 10, schedule: Schedule.spaced("1500 millis") }),
          Effect.orElseSucceed(() => false),
        );
    }),
  );
}
