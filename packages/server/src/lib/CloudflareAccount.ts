import type { CloudflareAccount } from "@farstep/contract/Cloudflare";
import { type Project, type Repository, repositoryHost } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type DeployPlan, NO_DEPLOY, TOKEN_PLACEHOLDER } from "./Checks.ts";

/** The Cloudflare account projects deploy to: its token, and when a pipeline may use it. */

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
                "Cloudflare did not accept this token, or it cannot read its account. Make it with the link above, and copy the whole token.",
            }),
          )
        : Effect.succeed(list.value.map(({ id, name }): CloudflareAccount => ({ id, name })));
    }),
  );

/** Fails when the token cannot work with Workers in the account. A token without Edit shows at the first deploy. */
export const checkWorkers = (token: string, account: CloudflareAccount) =>
  read(token, `/accounts/${account.id}/workers/scripts`).pipe(
    Effect.flatMap((reply) =>
      reply === null
        ? Effect.fail(
            new CloudflareError({
              message: `This token cannot use Workers in ${account.name}. It needs the permission Workers Scripts: Edit.`,
            }),
          )
        : Effect.void,
    ),
  );

/** Only a request that carries the placeholder gets the token: an asset upload brings a token of its own. */
export const wantsToken = (authorization: string | null) =>
  (authorization ?? "").includes(TOKEN_PLACEHOLDER);

/**
 * Whether a pipeline deploys. A project that never chose keeps the older way: the
 * deploy steps of its CI file run, with a token from its environment.
 */
export const deployPlan = (input: {
  readonly mode: Project["deploy"];
  readonly accountId: string | null;
  readonly repository: Repository;
  readonly branch: string;
  readonly fork: string | null;
  /** The person pressed Deploy. */
  readonly asked: boolean;
}): DeployPlan => {
  const mode = input.mode ?? "off";

  if (mode === "off") return NO_DEPLOY;

  const now =
    input.fork === null &&
    input.branch === input.repository.defaultBranch &&
    (input.asked || mode === "merge");

  return { accountId: now ? input.accountId : null, skipDeploy: !now };
};

/** The name a GitHub repository's pipelines have in a project. A stored repository's name has no colon. */
export const githubStore = (projectId: string, slug: string) =>
  `github:${projectId}:${slug.toLowerCase()}`;

/** The GitHub repositories a project deploys after each merge. */
export const githubDeploysOf = (project: Project): ReadonlyArray<string> =>
  project.deploy === "merge"
    ? project.repositories
        .filter((repo) => repositoryHost(repo) === "github")
        .map((repo) => repo.slug)
    : [];
