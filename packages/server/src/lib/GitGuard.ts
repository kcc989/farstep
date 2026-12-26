import { type GitServer, type Repository, serverOf } from "@farstep/contract/Project";
import { sameRepo } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as CodeRepo from "./CodeRepo.ts";
import * as MergeGuard from "./MergeGuard.ts";
import type { GitCaller } from "./Props.ts";

/** The query of a GraphQL request, or null when there is none to read. */
export const graphqlQuery = (request: globalThis.Request, url: URL) =>
  url.pathname.endsWith("/graphql") && request.method === "POST"
    ? Effect.tryPromise(() => request.clone().text()).pipe(
        Effect.map((text) =>
          Schema.decodeUnknownOption(
            Schema.fromJsonString(Schema.Struct({ query: Schema.String })),
          )(text).pipe(
            Option.map((body) => body.query),
            Option.getOrNull,
          ),
        ),
        Effect.orElseSucceed(() => null),
      )
    : Effect.succeed(null);

export interface GuardedRequest {
  /** Why the request may not go on, or null. */
  readonly problem: string | null;
  /**
   * The body to send on when the start of a push had to be read. Else undefined: send
   * `request.body`, and take it only then, because a clone makes the one of before unusable.
   */
  readonly body: BodyInit | undefined;
  /** It is one of Farstep's own steps: the chat's controls are not about it. */
  readonly own: boolean;
  /** It may change workflow files. */
  readonly workflows: boolean;
}

/**
 * Keep an agent from changing the default branch of a repository on a Git host: that is a
 * merge, which the merge rule or a person allows. `caller` is null for Farstep itself.
 */
export const guard = (
  caller: GitCaller | null,
  request: globalThis.Request,
  url: URL,
  server: GitServer,
  repositories: ReadonlyArray<Repository>,
) =>
  Effect.gen(function* (): Effect.fn.Return<GuardedRequest> {
    if (MergeGuard.isDisguised(url))
      return {
        problem: "Write the letters and digits of the address as they are, not as codes.",
        body: undefined,
        own: false,
        workflows: false,
      };

    if (caller === null) return { problem: null, body: undefined, own: true, workflows: true };

    const agents = { body: undefined, own: false, workflows: false };
    const unread = { ...agents, problem: "The push could not be read." };

    const branches = new Map(
      repositories.flatMap((repo) =>
        serverOf(repo)?.address === server.address
          ? [[repo.slug.toLowerCase(), repo.defaultBranch] as const]
          : [],
      ),
    );

    const branchOf = (slug: string) => branches.get(slug.toLowerCase());
    const api = MergeGuard.apiPath(server, url);
    const slug = api === null ? MergeGuard.pushedRepo(request.method, url) : null;

    if (slug !== null) {
      if (request.headers.has("content-encoding")) return unread;

      const size = Number(request.headers.get("content-length") ?? "");

      const peeked = yield* Effect.tryPromise(() =>
        CodeRepo.peekPush(request.body, Number.isSafeInteger(size) && size > 0 ? size : null),
      ).pipe(Effect.orElseSucceed(() => null));

      if (peeked === null) return unread;

      const { parsed } = peeked;
      const problem = MergeGuard.pushProblem(parsed, branchOf(slug), server.kind);
      const branch = caller.step?.branch ?? null;
      const own = problem === null && branch !== null && MergeGuard.pushesOnly(parsed, branch);
      const approved = caller.step?.workflows ?? null;

      return {
        problem,
        body: peeked.body,
        own,
        workflows:
          own &&
          approved !== null &&
          sameRepo(approved.repository, slug) &&
          parsed.updates.every((update) => update.new === approved.head),
      };
    }

    // The rest of what a git step sends only reads. Its key is good for nothing on an API.
    if (api === null) return { ...agents, problem: null, own: caller.step !== null };

    const judged = MergeGuard.readsBody(server.kind, request.method, api);

    const text =
      judged && !request.headers.has("content-encoding")
        ? yield* Effect.tryPromise(() => request.clone().text()).pipe(
            Effect.orElseSucceed(() => null),
          )
        : null;

    if (judged && text === null)
      return {
        ...agents,
        problem: "Send the request as plain JSON, so that Farstep can read what it changes.",
      };

    const query = yield* graphqlQuery(request, url);

    return {
      ...agents,
      problem: MergeGuard.apiProblem(
        {
          kind: server.kind,
          method: request.method,
          path: api,
          search: url.searchParams,
          query,
          body: text,
        },
        branchOf,
      ),
    };
  });
