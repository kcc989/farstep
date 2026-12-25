import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import { type Source, Unfit } from "./CodeFiles.ts";
import * as CodeRepo from "./CodeRepo.ts";
import * as GitHubWork from "./GitHubWork.ts";
import * as Tar from "./Tar.ts";

/** Where a project chat gets a repository's files from: GitHub's API, or Farstep's own store. */

export interface Opened {
  readonly ok: boolean;
  readonly status: number;
  readonly location: string | null;
  readonly body: ReadableStream<Uint8Array<ArrayBuffer>> | null;
}

/** One request with this chat's access. A redirect comes back as it is. */
export type Open = (
  url: string,
  body: string | null,
) => Effect.Effect<Opened, never, RuntimeContext>;

type From = Source<RuntimeContext>;

const unfit = (what: string) => (cause: unknown) =>
  new Unfit({ message: `${what}: ${String(cause)}` });

const bodyOf = (what: string, { ok, status, body }: Opened) =>
  ok && body !== null
    ? Effect.succeed(body)
    : Effect.fail(new Unfit({ message: `${what}: status ${status}` }));

const GitHubFiles = Schema.Struct({
  sha: Schema.String,
  truncated: Schema.Boolean,
  tree: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      mode: Schema.String,
      type: Schema.String,
      sha: Schema.String,
      size: Schema.optional(Schema.Number),
    }),
  ),
});

const GitHubBlob = Schema.Struct({ content: Schema.String, encoding: Schema.Literal("base64") });

const LINK_MODE = "120000";

/** From the API's address to the archive's; a renamed repository has one more on the way. */
const REDIRECTS = 3;

/** `api` makes the address of an API path. HEAD is the default branch, as for a clone. */
export const github = (
  call: GitHubWork.Call,
  open: Open,
  api: (path: string) => string,
  slug: string,
): From => {
  const root = GitHubWork.repoPath(slug);

  return {
    tree: GitHubWork.ask(call, GitHubFiles, "GET", `${root}/git/trees/HEAD?recursive=1`).pipe(
      Effect.mapError(unfit(slug)),
      Effect.flatMap(({ sha, truncated, tree }) =>
        truncated
          ? Effect.fail(new Unfit({ message: `${slug} is too large to list` }))
          : Effect.succeed({
              hash: sha,
              files: tree.flatMap((item) =>
                item.type === "blob"
                  ? [
                      {
                        path: item.path,
                        hash: item.sha,
                        size: item.size ?? null,
                        link: item.mode === LINK_MODE,
                      },
                    ]
                  : [],
              ),
            }),
      ),
    ),

    // The archive has every file, whatever is asked.
    atOnce: Number.MAX_SAFE_INTEGER,
    archive: () =>
      Effect.gen(function* () {
        let response = yield* open(api(`${root}/tarball/HEAD`), null);

        for (let hops = 0; hops < REDIRECTS; hops++) {
          if (response.location === null) break;

          response = yield* open(response.location, null);
        }

        const body = yield* bodyOf(`archive of ${slug}`, response);

        return body.pipeThrough(new DecompressionStream("gzip"));
      }),

    blob: (hash) =>
      GitHubWork.ask(call, GitHubBlob, "GET", `${root}/git/blobs/${hash}`).pipe(
        Effect.flatMap(({ content }) => Effect.fromResult(Encoding.decode(content))),
        Effect.map((bytes) => new Uint8Array(bytes)),
        Effect.mapError(unfit(`${slug} ${hash}`)),
      ),
  };
};

/** A repository stored in Farstep: the egress proxy reads it, after it checked the project. */
export const stored = (open: Open, name: string): From => {
  const files = (hashes: ReadonlyArray<string>) =>
    Effect.flatMap(open(CodeRepo.filesRemote(name), JSON.stringify(hashes)), (response) =>
      bodyOf(name, response),
    );

  return {
    tree: open(CodeRepo.treeRemote(name), null).pipe(
      Effect.flatMap((response) => bodyOf(name, response)),
      Effect.flatMap((body) => Effect.tryPromise(() => new Response(body).text())),
      Effect.flatMap(Schema.decodeUnknownEffect(CodeRepo.Tree)),
      Effect.mapError(unfit(name)),
    ),
    atOnce: CodeRepo.FILES_AT_ONCE,
    archive: files,
    blob: (hash) =>
      files([hash]).pipe(
        Effect.flatMap((archive) =>
          Effect.tryPromise(async () => {
            for await (const bytes of Tar.files(archive, Number.MAX_SAFE_INTEGER)) return bytes;

            return new Uint8Array(0);
          }),
        ),
        Effect.mapError(unfit(`${name} ${hash}`)),
      ),
  };
};
