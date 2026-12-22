import { ModelChoice } from "@farstep/contract/Credential";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { Repository } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RpcClientError } from "effect/rpc";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { keepDraft } from "./Drafts.ts";
import { putFile } from "./Files.ts";
import { FilesTag, ProjectsTag, ThreadsTag } from "./Rpc.ts";

const reasonOf = (error: ApiError | RpcClientError.RpcClientError) =>
  error instanceof Invalid ? error.message : "The project could not be created. Try again.";

/**
 * Make a project with all it starts with: repositories, a model, context files
 * and its first message. Null when the project is ready, else why it is not.
 * A second try with the same id goes on with the same project.
 */
export class SetUpProject extends Command.Service<SetUpProject>()("farstep/SetUpProject", {
  args: {
    id: ProjectId,
    name: Schema.String,
    repositories: Schema.Array(Repository),
    model: Schema.NullOr(ModelChoice),
    files: Schema.Array(Schema.instanceOf(File)),
    /** The first message of the project's chat, or "". */
    message: Schema.String,
  },
  success: Schema.NullOr(Schema.String),
  invalidates: () => [ProjectsTag, ThreadsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ id, name, repositories, model, files, message }) =>
        Effect.gen(function* () {
          const project = yield* client
            .CreateProject({ id, name, instructions: "", repositories: [...repositories] })
            .pipe(Effect.mapError(reasonOf));

          // Also brings a project from an earlier try up to date with the form.
          yield* client
            .UpdateProject({ projectId: id, name, repositories: [...repositories], model })
            .pipe(Effect.mapError(reasonOf));

          yield* Effect.forEach(files, (file) => putFile(id, file.name, file), {
            concurrency: 3,
            discard: true,
          });

          if (message === "") return null;

          const threadId = ThreadId.make(project.orchestratorId);

          // With no model nobody can answer yet, and a failed send loses nothing: the
          // message waits in the chat's message box.
          yield* model === null
            ? keepDraft(threadId, message)
            : client
                .SendMessage({ threadId, text: message, requestId: `first-${id}`, attachments: [] })
                .pipe(Effect.catch(() => keepDraft(threadId, message)));

          return null;
        }).pipe(Effect.catch((reason) => Effect.succeed(reason)));
    }),
  );
}
