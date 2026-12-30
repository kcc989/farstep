import { ModelChoice } from "@farstep/contract/Credential";
import { type ApiError, Invalid } from "@farstep/contract/Errors";
import { ProjectId, ThreadId } from "@farstep/contract/Ids";
import { ProjectSharing, Repository, repositoryHost } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { RpcClientError } from "effect/rpc";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { keepDraft } from "./Drafts.ts";
import { putFile } from "./Files.ts";
import { discardForm } from "./Forms.ts";
import { FilesTag, ProjectsTag, ThreadsTag } from "./Rpc.ts";

const reasonOf = (error: ApiError | RpcClientError.RpcClientError) =>
  error instanceof Invalid ? error.message : "The project could not be created. Try again.";

/** The form of the New project dialog (`Forms.ts`). */
export const NEW_PROJECT = "new-project";

export const DiscardNewProject = Command.make("farstep/DiscardNewProject", {}, () =>
  discardForm(NEW_PROJECT),
);

/**
 * Make a project with all it starts with: new code in Farstep, repositories, a model, context files
 * and its first message. Null when the project is ready, else why it is not.
 * A second try with the same id goes on with the same project.
 */
export class SetUpProject extends Command.Service<SetUpProject>()("farstep/SetUpProject", {
  args: {
    id: ProjectId,
    name: Schema.String,
    /** The name of a new repository stored in Farstep, or null for none. */
    code: Schema.NullOr(Schema.String),
    /** Repositories on GitHub. */
    repositories: Schema.Array(Repository),
    model: Schema.NullOr(ModelChoice),
    files: Schema.Array(Schema.instanceOf(File)),
    /** Who else works in it, or null for a project of one person. */
    share: Schema.NullOr(
      Schema.Struct({
        access: ProjectSharing.fields.access,
        members: Schema.Array(Schema.String),
      }),
    ),
    /** The first message of the project's chat, or "". */
    message: Schema.String,
  },
  success: Schema.NullOr(Schema.String),
  invalidates: () => [ProjectsTag, ThreadsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ id, name, code, repositories, model, files, share, message }) =>
        Effect.gen(function* () {
          const project = yield* client
            .CreateProject({ id, name, instructions: "", repositories: [...repositories] })
            .pipe(Effect.mapError(reasonOf));

          const stored =
            code === null
              ? []
              : yield* client.CreateCodeRepo({ projectId: id, name: code, fresh: true }).pipe(
                  Effect.map((made) =>
                    made.repositories.filter(
                      (repo) => repositoryHost(repo) === "farstep" && repo.slug === code,
                    ),
                  ),
                  Effect.mapError(reasonOf),
                );

          // Threads work in the first repository. Also brings a project from an earlier try up to date with the form.
          yield* client
            .UpdateProject({
              projectId: id,
              name,
              repositories: [...stored, ...repositories],
              // A key of the organization can be chosen only once the project is shared.
              model: share === null ? model : null,
            })
            .pipe(Effect.mapError(reasonOf));

          yield* Effect.forEach(files, (file) => putFile(id, file.name, file), {
            concurrency: 3,
            discard: true,
          });

          if (share !== null) {
            yield* client
              .ShareProject({
                projectId: id,
                access: share.access,
                members: [...share.members],
                keepConnections: false,
              })
              .pipe(Effect.mapError(reasonOf));

            // It has a model of the organization already: a pick that fails is changed in its settings.
            if (model !== null)
              yield* client
                .UpdateProject({ projectId: id, model, orchestratorModel: null })
                .pipe(Effect.ignore);
          }

          // Here and not in the dialog, which the person can close before the project is ready.
          yield* discardForm(NEW_PROJECT);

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
