import type { CloudflareAccount } from "@farstep/contract/Cloudflare";
import { type Project, type Repository, repositoryHost } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { TOKEN_PLACEHOLDER } from "./Checks.ts";

/** The Cloudflare account projects deploy to: what a token reaches, and when a pipeline may use it. */

const API = "https://api.cloudflare.com/client/v4";

export class CloudflareError extends Schema.TaggedError<CloudflareError>()("CloudflareError", {
  message: Schema.String,
}) {}

const Reply = Schema.Struct({
  success: Schema.Boolean,
  result: Schema.optional(Schema.Unknown),
});

const Accounts = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));

/** The result of a read, or null when the token may not make it. */
const read = (token: string, path: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(`${API}${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });

      return { status: response.status, text: await response.text() };
    },
    catch: () => new CloudflareError({ message: "Cloudflare did not answer. Try again." }),
  }).pipe(
    Effect.flatMap(({ status, text }) =>
      status >= 500 || status === 429
        ? Effect.fail(new CloudflareError({ message: `Cloudflare answered ${status}. Try again.` }))
        : Effect.succeed(
            Schema.decodeUnknownOption(Schema.fromJsonString(Reply))(text).pipe(
              Option.filter((reply) => reply.success),
              Option.getOrNull,
            ),
          ),
    ),
  );

/** The accounts a token reaches. */
export const accountsOf = (token: string) =>
  read(token, "/accounts?per_page=50").pipe(
    Effect.flatMap((reply) => {
      const list =
        reply === null ? Option.none() : Schema.decodeUnknownOption(Accounts)(reply.result);

      return Option.isNone(list) || list.value.length === 0
        ? Effect.fail(
            new CloudflareError({
              message:
                "Cloudflare did not show any account. Connect again, and pick the account on Cloudflare's page.",
            }),
          )
        : Effect.succeed(list.value.map(({ id, name }): CloudflareAccount => ({ id, name })));
    }),
  );

/** Fails when the token cannot work with Workers in the account. A role that can only read shows at the first deploy. */
export const checkWorkers = (token: string, account: CloudflareAccount) =>
  read(token, `/accounts/${account.id}/workers/scripts`).pipe(
    Effect.flatMap((reply) =>
      reply === null
        ? Effect.fail(
            new CloudflareError({
              message: `This connection cannot use Workers in ${account.name}. Your role there must allow it.`,
            }),
          )
        : Effect.void,
    ),
  );

/** Only a request that carries the placeholder gets the token: an asset upload brings a token of its own. */
export const wantsToken = (authorization: string | null) =>
  (authorization ?? "").includes(TOKEN_PLACEHOLDER);

/** The account a pipeline's deploy steps use: only on the default branch, in a project that has deploys on. */
export const accountFor = (input: {
  readonly deploys: Project["deploys"];
  readonly accountId: string | null;
  readonly repository: Repository;
  readonly branch: string;
  readonly fork: string | null;
}) =>
  input.deploys === true && input.fork === null && input.branch === input.repository.defaultBranch
    ? input.accountId
    : null;

/** The name a GitHub repository's pipelines have in a project. A stored repository's name has no colon. */
export const githubStore = (projectId: string, slug: string) =>
  `github:${projectId}:${slug.toLowerCase()}`;

/** The GitHub repositories whose merges start a project's actions. */
export const githubDeploysOf = (project: Project): ReadonlyArray<string> =>
  project.deploys === true
    ? project.repositories
        .filter((repo) => repositoryHost(repo) === "github")
        .map((repo) => repo.slug)
    : [];
