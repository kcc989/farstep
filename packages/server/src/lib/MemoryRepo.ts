import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type { MemoryFile, MemoryVersion } from "@farstep/contract/Project";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Git from "./Git.ts";
import { MEMORY_INDEX } from "./Memory.ts";
import { RESOURCE_PREFIX, artifactsNamespace } from "./DeployConfig.ts";

/**
 * Memory repositories in Cloudflare Artifacts: `general` for the owner, and
 * `project-<id>` for each project. The binding reads (tree, files, log); writes are
 * commits pushed with a short-lived token. Every change is one commit whose author
 * says who made it, so history and undo come from git.
 */

export const Namespace = Effect.flatMap(Stage, (stage) =>
  Cloudflare.Artifacts.Namespace("Memory", {
    namespace: artifactsNamespace(RESOURCE_PREFIX, "memory", stage),
  }),
);

export const Binding = Cloudflare.Artifacts.ReadWriteNamespace(Namespace);

export type Client = Effect.Success<typeof Binding>;

export class MemoryError extends Schema.TaggedError<MemoryError>()("MemoryError", {
  message: Schema.String,
}) {}

const BRANCH = "main";
const TOKEN_TTL_SECONDS = 300;
const READ_CONCURRENCY = 8;
const WRITE_ATTEMPTS = 3;

export const repoName = (projectId: string | null) =>
  projectId === null
    ? "general"
    : projectId.startsWith("general-")
      ? projectId
      : `project-${projectId}`;

/** Who made a change: shown in history and kept as the commit author. */
export interface Author {
  readonly name: string;
  readonly email: string;
}

export const OWNER: Author = { name: "Owner", email: "owner@farstep.internal" };

export const threadAuthor = (title: string, threadId: string): Author => ({
  name: title.replaceAll(/[<>\n]/g, " ").slice(0, 80) || "Thread",
  email: `${threadId}@farstep.internal`,
});

const textOf = (blob: Blob | null) =>
  blob === null ? Effect.succeed(null) : Effect.promise(() => blob.text());

const failed = (what: string) => (cause: unknown) =>
  new MemoryError({ message: `${what}: ${String(cause)}` });

const isNotFound = (cause: { readonly code?: string | undefined }) => cause.code === "NOT_FOUND";

/** One file for the prompt, with the fewest calls. Null while it or its repository does not exist. */
export const readOne = (client: Client, projectId: string | null, path: string) =>
  client.get(repoName(projectId)).pipe(
    Effect.flatMap((repo) =>
      repo.readFile({ ref: BRANCH, path }).pipe(
        Effect.flatMap(textOf),
        Effect.catch(() => Effect.succeed(null)),
      ),
    ),
    Effect.catchIf(isNotFound, () => Effect.succeed(null)),
    Effect.mapError(failed(`read ${path} of ${repoName(projectId)}`)),
  );

/**
 * A scope's index for the prompt: no repository is made and none is filled. `ready` is false
 * while the repository or its index does not exist yet; `open` makes them, and the index of such
 * a scope is empty.
 */
export const readIndex = (client: Client, projectId: string | null) =>
  Effect.map(readOne(client, projectId, MEMORY_INDEX), (index) => ({
    index,
    ready: index !== null,
  }));

/** One scope's repository. `seed` fills a new repository (older memory, or a fresh index). */
export const open = <R>(
  client: Client,
  projectId: string | null,
  seed: Effect.Effect<ReadonlyArray<MemoryFile>, never, R>,
) =>
  Effect.gen(function* () {
    const name = repoName(projectId);

    const repo = yield* client.get(name).pipe(
      Effect.catchIf(isNotFound, () =>
        client.create(name, { setDefaultBranch: BRANCH }).pipe(
          Effect.catchIf(
            (cause) => cause.code === "ALREADY_EXISTS",
            () => Effect.void,
          ),
          Effect.andThen(client.get(name)),
        ),
      ),
      Effect.mapError(failed(`open ${name}`)),
    );

    /** The branch tip, or null while the repository is empty. */
    const head = repo.log({ ref: BRANCH, limit: 1 }).pipe(
      Effect.map((commits): Git.Head | null => {
        const tip = commits[0];

        return tip === undefined ? null : { commit: tip.hash, tree: tip.treeHash };
      }),
      Effect.catch(() => Effect.succeed(null)),
    );

    const reader: Git.TreeReader<RuntimeContext> = {
      tree: (hash) =>
        repo.readTree(hash).pipe(
          Effect.map((entries) =>
            (entries ?? []).map((entry) => ({
              name: entry.name,
              mode: entry.mode === "040000" ? "40000" : entry.mode,
              hash: entry.hash,
            })),
          ),
          Effect.mapError(
            (cause) => new Git.GitError({ message: `read tree: ${cause.message}`, stale: false }),
          ),
        ),
    };

    const readAt = (ref: string, path: string) =>
      repo.readFile({ ref, path }).pipe(
        Effect.flatMap(textOf),
        Effect.catch(() => Effect.succeed(null)),
      );

    /** Every file path on the branch; none while the repository is empty. */
    const list = Effect.tryPromise({
      try: async () => {
        const listing = await repo.raw.readTree({ ref: BRANCH, recursive: true });

        return (listing?.entries ?? [])
          .filter((entry) => entry.type === "blob")
          .map((entry) => entry.path)
          .toSorted();
      },
      catch: failed(`list ${name}`),
    }).pipe(Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([])));

    const read = (path: string) => readAt(BRANCH, path);

    const files = list.pipe(
      Effect.flatMap((all) =>
        Effect.forEach(
          all,
          (path) =>
            read(path).pipe(
              Effect.map((content): MemoryFile => ({ path, content: content ?? "" })),
            ),
          { concurrency: READ_CONCURRENCY },
        ),
      ),
    );

    /**
     * Commit changes computed from the current files. `plan` sees the current content
     * of each path it names and returns the new content (null deletes). A branch that
     * moved meanwhile is read again and planned again.
     */
    const change = (
      planned: ReadonlyArray<string>,
      plan: (
        current: ReadonlyMap<string, string | null>,
      ) => Effect.Effect<ReadonlyArray<Git.FileChange>, MemoryError, RuntimeContext>,
      message: string,
      author: Author,
    ) =>
      Effect.gen(function* () {
        for (let attempt = 1; ; attempt++) {
          const tip = yield* head;
          const current = new Map<string, string | null>();

          for (const path of planned) current.set(path, yield* read(path));

          const changes = yield* plan(current);

          if (changes.length === 0) return null;

          const token = yield* repo
            .createToken("write", TOKEN_TTL_SECONDS)
            .pipe(Effect.mapError(failed("token")));

          const info = yield* repo.info().pipe(Effect.mapError(failed("info")));

          const result = yield* Git.commit(
            {
              remote: info.remote.replace(/\/$/, ""),
              token: token.plaintext,
              branch: BRANCH,
              head: tip,
              changes,
              message,
              author,
              at: Math.floor(Date.now() / 1000),
            },
            reader,
          ).pipe(
            Effect.map((built) => built.commit),
            Effect.ensuring(repo.revokeToken(token.id).pipe(Effect.ignore)),
            Effect.catchIf(
              (cause) => cause.stale && attempt < WRITE_ATTEMPTS,
              () => Effect.succeed(null),
            ),
            Effect.mapError((cause) => new MemoryError({ message: cause.message })),
          );

          if (result !== null) return result;
        }
      });

    /** History of the branch, newest first; with a path, only commits that name it. */
    const history = (path: string | null, limit: number) =>
      repo.log({ ref: BRANCH, limit: 100 }).pipe(
        Effect.map((commits) =>
          commits
            .filter((item) => path === null || item.message.split("\n")[0]?.endsWith(` ${path}`))
            .slice(0, limit)
            .map((item): MemoryVersion => ({
              commit: item.hash,
              at: item.authoredAt * 1000,
              author: item.author.name,
              message: item.message.split("\n")[0] ?? "",
            })),
        ),
        Effect.catch(() => Effect.succeed<ReadonlyArray<MemoryVersion>>([])),
      );

    // A new repository starts from the seed, so older memory and the index carry over.
    if ((yield* head) === null) {
      const initial = yield* seed;

      const start =
        initial.length > 0 ? initial : [{ path: MEMORY_INDEX, content: "# Memory index\n" }];

      yield* change(
        [],
        () => Effect.succeed(start.map((file) => ({ path: file.path, content: file.content }))),
        "start memory",
        OWNER,
      ).pipe(Effect.ignore);
    }

    return { name, list, read, readAt, files, change, history };
  });

export type Repo = Effect.Success<ReturnType<typeof open<never>>>;
