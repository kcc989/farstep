import * as Cloudflare from "@alchemy.run/cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { codeRemote } from "@farstep/contract/Project";
import { Stage } from "alchemy/Stage";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { RESOURCE_PREFIX, artifactsNamespace } from "./DeployConfig.ts";
import * as Git from "./Git.ts";
import * as Tar from "./Tar.ts";

/**
 * Project code stored in Farstep itself: one Cloudflare Artifacts repository per
 * name, in the deployment's own namespace. Workspaces clone and push through the
 * egress proxy at `code.farstep.internal`, which holds the tokens; no token ever
 * enters a container.
 *
 * Each worker thread works in its own copy, an Artifacts fork of the repository
 * (Cloudflare's practice: one repository for each unit of agent work, forked from
 * a baseline). The repository itself changes only when the owner merges a
 * thread's change. Threads from before the copies pushed branches to the
 * repository itself; for them an agent's push to the default branch is refused.
 */

export const Namespace = Effect.flatMap(Stage, (stage) =>
  Cloudflare.Artifacts.Namespace("Code", {
    namespace: artifactsNamespace(RESOURCE_PREFIX, "code", stage),
  }),
);

export const Binding = Cloudflare.Artifacts.ReadWriteNamespace(Namespace);

export type Client = Effect.Success<typeof Binding>;

export class CodeRepoError extends Schema.TaggedError<CodeRepoError>()("CodeRepoError", {
  message: Schema.String,
}) {}

export const DEFAULT_BRANCH = "main";

/** Tokens the proxy uses live this long; a cached one is reused until a minute before. */
const PROXY_TOKEN_SECONDS = 900;

/** A token for the owner's own machine. */
export const OWNER_TOKEN_SECONDS = 3600;

const IMPORT_POLLS = 12;

/** Bodies up to this size are read whole; larger pushes are streamed after their commands. */
export const BUFFER_LIMIT = 8 * 1024 * 1024;

/** A push's commands must end within this many bytes. */
const COMMAND_LIMIT = 256 * 1024;

const failed = (what: string) => (cause: unknown) =>
  new CodeRepoError({
    message: `${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

/** One ref update in a push. */
export interface RefUpdate {
  readonly old: string;
  readonly new: string;
  readonly ref: string;
}

/** The ref updates of a push, and whether all of them were read. */
export interface PushCommands {
  readonly updates: ReadonlyArray<RefUpdate>;
  readonly complete: boolean;
  /** It carries push options (`git push -o`), which some hosts take as orders. */
  readonly options?: boolean;
}

const decoder = new TextDecoder();
const UPDATE = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (\S+)$/;

/**
 * The ref updates at the start of a `git-receive-pack` request body. `complete`
 * is false while the flush packet that ends them has not arrived, or when a line
 * is not a ref update (a signed push), so the caller cannot know what the push does.
 */
export const receiveCommands = (bytes: Uint8Array): PushCommands => {
  const updates: Array<RefUpdate> = [];
  let offset = 0;
  let options = false;

  while (offset + 4 <= bytes.length) {
    const size = Number.parseInt(decoder.decode(bytes.subarray(offset, offset + 4)), 16);

    if (Number.isNaN(size)) return { updates, complete: false };

    if (size === 0) return { updates, complete: true, options };

    if (size < 4 || offset + size > bytes.length) return { updates, complete: false };

    const [command, abilities = ""] = decoder
      .decode(bytes.subarray(offset + 4, offset + size))
      .split("\0");

    const line = command?.trimEnd();

    options ||= /(?:^|\s)push-options(?:\s|$)/.test(abilities);

    offset += size;

    if (line === undefined || line.startsWith("shallow ")) continue;

    const match = UPDATE.exec(line);

    if (match === null) return { updates, complete: false };

    updates.push({ old: match[1] ?? "", new: match[2] ?? "", ref: match[3] ?? "" });
  }

  return { updates, complete: false };
};

/** Which repository and git service a workspace request names; null when it is neither. */
export interface Route {
  readonly name: string;
  /** The thread whose copy the request names; null for the repository itself. */
  readonly fork: string | null;
  /** Empty for a request on the copy as a whole (its removal). */
  readonly path: string;
  readonly write: boolean;
}

/** What a chat that reads code outside a workspace asks of a repository. */
export interface ReadRoute {
  readonly name: string;
  readonly part: "tree" | "files";
}

/** `tree` lists the newest files; `files` gives the files of the hashes in the request's body. */
export const readRoute = (method: string, url: URL): ReadRoute | null => {
  const [, name, part] = /^\/([^/]+)\.git\/farstep\/(tree|files)$/.exec(url.pathname) ?? [];

  if (name === undefined) return null;

  if (part === "tree" && method === "GET") return { name, part };

  return part === "files" && method === "POST" ? { name, part } : null;
};

export const treeRemote = (name: string) => `${codeRemote(name)}/farstep/tree`;

export const filesRemote = (name: string) => `${codeRemote(name)}/farstep/files`;

export const Tree = Schema.fromJsonString(
  Schema.Struct({
    hash: Schema.String,
    files: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        hash: Schema.String,
        size: Schema.NullOr(Schema.Number),
        link: Schema.Boolean,
      }),
    ),
  }),
);

export const Hashes = Schema.fromJsonString(Schema.Array(Schema.String));

/** The most files in one request. */
export const FILES_AT_ONCE = 500;

const READ_CONCURRENCY = 16;

/** Every file of the newest commit on the default branch. Null when there is none, or too many. */
export const listFiles = (client: Client, stored: string, most: number) =>
  Effect.gen(function* () {
    const repo = yield* find(client, stored);

    if (repo === null) return null;

    return yield* Effect.tryPromise({
      try: async () => {
        const files: Array<(typeof Tree.Type)["files"][number]> = [];
        const lookup: ArtifactsTreeLookup = { recursive: true };

        for (;;) {
          const page = await repo.raw.readTree(lookup);

          if (page === null) return null;

          // More is left and no way to it: part of a list would look like the whole.
          if (page.truncated && page.cursor === undefined) return null;

          for (const entry of page.entries)
            if (entry.type === "blob" || entry.type === "exec" || entry.type === "symlink")
              files.push({
                path: entry.path,
                hash: entry.hash,
                size: entry.size ?? null,
                link: entry.type === "symlink",
              });

          if (files.length > most) return null;

          if (page.cursor === undefined) return { hash: page.treeHash, files };

          lookup.cursor = page.cursor;
        }
      },
      catch: failed(`list ${stored}`),
    });
  });

/** A tar archive of these files, by their hashes. */
export const archive = (client: Client, stored: string, hashes: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const repo = yield* find(client, stored);

    if (repo === null) return null;

    const waiting = hashes.slice(0, FILES_AT_ONCE);
    // Read ahead, and sent in order: only this many files are in memory.
    const reading: Array<Promise<Blob | null>> = [];

    const next = () => {
      const hash = waiting.shift();

      if (hash === undefined) return;

      const blob = repo.raw.readBlob(hash);

      // A failure is told when its turn comes, not as one that nobody waits for.
      blob.catch(() => undefined);
      reading.push(blob);
    };

    for (let count = 0; count < READ_CONCURRENCY; count++) next();

    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const blob = await reading.shift();

        next();

        if (blob === undefined) return controller.close();

        if (blob === null) throw new Error("a file of the repository is not there");

        const bytes = new Uint8Array(await blob.arrayBuffer());

        controller.enqueue(Tar.header(bytes.length));

        // An empty chunk is an error in a stream of bytes.
        for (const part of [bytes, Tar.filler(bytes.length)])
          if (part.length > 0) controller.enqueue(part);
      },
    });
  });

/** Which repository (or which thread's copy of it) and git service a workspace request names. */
export const route = (url: URL): Route | null => {
  const match =
    /^(?:\/fork\/([A-Za-z0-9_-]+))?\/([^/]+)\.git(?:\/(info\/refs|git-upload-pack|git-receive-pack))?$/.exec(
      url.pathname,
    );

  if (match === null) return null;

  const [, thread, name = "", path] = match;
  const fork = thread ?? null;

  if (path === undefined) return fork === null ? null : { name, fork, path: "", write: true };

  const service = path === "info/refs" ? url.searchParams.get("service") : path;

  if (service !== "git-upload-pack" && service !== "git-receive-pack") return null;

  return { name, fork, path, write: service === "git-receive-pack" };
};

/** The reason a push by an agent is refused, or null when it may go on. */
export const pushProblem = (parsed: PushCommands, defaultBranch: string): string | null => {
  if (!parsed.complete) return "the push could not be read";

  return parsed.updates.some((update) => update.ref === `refs/heads/${defaultBranch}`)
    ? `the branch ${defaultBranch} changes only when the owner merges a thread's change. Push your own branch.`
    : null;
};

const isCode =
  (...codes: ReadonlyArray<string>) =>
  (cause: { readonly code?: string | undefined }) =>
    cause.code !== undefined && codes.includes(cause.code);

/** The repository once it is ready, or null when no repository has the name. */
export const find = (client: Client, name: string) =>
  client.get(name).pipe(
    Effect.catchIf(isCode("NOT_FOUND"), () => Effect.succeed(null)),
    Effect.mapError(failed(`open ${name}`)),
  );

/** The paths of the files on a branch; null when the repository or the branch is not there. */
export const pathsOf = (client: Client, name: string, branch: string) =>
  find(client, name).pipe(
    Effect.flatMap((repo) =>
      repo === null
        ? Effect.succeed(null)
        : Effect.tryPromise({
            try: () => repo.raw.readTree({ ref: branch, recursive: true }),
            catch: failed(`list ${name}`),
          }),
    ),
    Effect.map((tree) =>
      tree === null
        ? null
        : tree.entries.flatMap((entry) => (entry.type === "blob" ? [entry.path] : [])),
    ),
    Effect.catch(() => Effect.succeed(null)),
  );

/** The text of a file on a branch; null when it is not there or cannot be read. */
export const textOf = (client: Client, name: string, branch: string, path: string) =>
  find(client, name).pipe(
    Effect.flatMap((repo) =>
      repo === null
        ? Effect.succeed(null)
        : Effect.tryPromise({
            try: async () =>
              (await (await repo.raw.readFile({ ref: branch, path }))?.text()) ?? null,
            catch: failed(`read ${path} of ${name}`),
          }),
    ),
    Effect.catch(() => Effect.succeed(null)),
  );

const FORK_POLLS = 40;

/**
 * Make sure a thread's copy of the repository exists: an Artifacts fork of its
 * default branch. False when the repository itself does not exist. A fork runs
 * in the background, and a copy that was just removed keeps its name for a few
 * seconds, so this asks again until the copy answers.
 */
export const ensureFork = (client: Client, source: string, name: string) =>
  Effect.gen(function* () {
    const ready = client.get(name).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

    if (yield* ready) return true;

    const base = yield* find(client, source);

    if (base === null) return false;

    let asked = false;

    for (let poll = 0; poll < FORK_POLLS; poll++) {
      if (!asked) {
        asked = yield* base
          .fork(name, { defaultBranchOnly: true, description: `Copy of ${source}` })
          .pipe(
            Effect.as(true),
            // The name is taken: another request of the same clone made the copy, or an
            // older copy is still on its way out. The next look tells which.
            Effect.catchIf(isCode("ALREADY_EXISTS", "FORK_IN_PROGRESS"), () =>
              Effect.succeed(false),
            ),
            Effect.mapError(failed(`fork ${source}`)),
          );
      }

      if (yield* ready) return true;

      yield* Effect.sleep("500 millis");
    }

    return yield* new CodeRepoError({ message: `The copy of ${source} is not ready yet.` });
  });

/** Remove a thread's copy. True when there was one. */
export const dropFork = (client: Client, name: string) =>
  client.delete(name).pipe(Effect.orElseSucceed(() => false));

const README = (name: string) => `# ${name}\n`;

/**
 * Make the repository, or return it when it exists. With `importUrl` it is a copy
 * of that public remote; otherwise it starts with one commit, so that a clone has
 * a branch to start from.
 */
export const create = (client: Client, name: string, importUrl: string | null) =>
  Effect.gen(function* () {
    const existing = yield* find(client, name).pipe(
      Effect.catchIf(
        () => importUrl !== null,
        () => Effect.succeed(null),
      ),
    );

    if (existing !== null) return yield* existing.info().pipe(Effect.mapError(failed("info")));

    if (importUrl !== null) {
      yield* client.import({ source: { url: importUrl }, target: { name } }).pipe(
        Effect.catchIf(isCode("ALREADY_EXISTS", "IMPORT_IN_PROGRESS"), () => Effect.void),
        Effect.mapError((cause) =>
          cause instanceof CodeRepoError
            ? cause
            : new CodeRepoError({
                message:
                  cause.code === "REMOTE_AUTH_REQUIRED" || cause.code === "INVALID_URL"
                    ? "Only a public https git remote can be imported."
                    : `import: ${cause.message}`,
              }),
        ),
      );

      // An import runs in the background: look until the repository answers.
      for (let poll = 0; poll < IMPORT_POLLS; poll++) {
        const ready = yield* client.get(name).pipe(Effect.orElseSucceed(() => null));

        if (ready !== null) return yield* ready.info().pipe(Effect.mapError(failed("info")));

        yield* Effect.sleep("2 seconds");
      }

      return yield* new CodeRepoError({
        message: `The import of ${name} is still running. Add the repository again by its name in a minute.`,
      });
    }

    const created = yield* client
      .create(name, { setDefaultBranch: DEFAULT_BRANCH })
      .pipe(
        Effect.mapError((cause) =>
          cause.code === "INVALID_REPO_NAME"
            ? new CodeRepoError({ message: `Cloudflare does not accept the name ${name}.` })
            : failed(`create ${name}`)(cause),
        ),
      );

    const empty: Git.TreeReader<RuntimeContext> = { tree: () => Effect.succeed([]) };

    yield* Git.commit(
      {
        remote: created.remote.replace(/\/$/, ""),
        token: created.token,
        branch: DEFAULT_BRANCH,
        head: null,
        changes: [{ path: "README.md", content: README(name) }],
        message: "Start the repository",
        author: { name: "Farstep", email: "farstep@farstep.internal" },
        at: Math.floor(Date.now() / 1000),
      },
      empty,
    ).pipe(Effect.mapError((cause) => new CodeRepoError({ message: cause.message })));

    const repo = yield* client.get(name).pipe(Effect.mapError(failed(`open ${name}`)));

    return yield* repo.info().pipe(Effect.mapError(failed("info")));
  });

interface Access {
  readonly remote: string;
  readonly defaultBranch: string;
  readonly token: string;
  readonly expiresAt: number;
}

/**
 * What the proxy needs to send a request on, kept for each isolate so that a
 * clone (several requests) mints one token.
 */
export const makeAccess = (client: Client) => {
  const cache = new Map<string, Access>();

  const forget = (name: string) => {
    cache.delete(`r:${name}`);
    cache.delete(`w:${name}`);
  };

  const get = (name: string, write: boolean) =>
    Effect.gen(function* () {
      const key = `${write ? "w" : "r"}:${name}`;
      const cached = cache.get(key);

      if (cached !== undefined && cached.expiresAt - 60_000 > Date.now()) return cached;

      const repo = yield* find(client, name);

      if (repo === null) return null;

      const info = yield* repo.info().pipe(Effect.mapError(failed("info")));

      const token = yield* repo
        .createToken(write ? "write" : "read", PROXY_TOKEN_SECONDS)
        .pipe(Effect.mapError(failed("token")));

      const access: Access = {
        remote: info.remote.replace(/\/$/, ""),
        defaultBranch: info.defaultBranch,
        token: token.plaintext,
        expiresAt: Date.now() + PROXY_TOKEN_SECONDS * 1000,
      };

      cache.set(key, access);

      return access;
    });

  return { get, forget };
};

const concat = (parts: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
};

/**
 * Read a push's commands from the start of its body, and give back a body that
 * still holds every byte. A small body comes back as bytes; a large one as a stream.
 */
export const peekPush = async (
  body: ReadableStream<Uint8Array> | null,
  length: number | null,
): Promise<{
  readonly parsed: PushCommands;
  readonly body: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
}> => {
  if (body === null) return { parsed: receiveCommands(new Uint8Array()), body: new Uint8Array() };

  if (length !== null && length <= BUFFER_LIMIT) {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());

    return { parsed: receiveCommands(bytes), body: bytes };
  }

  const reader = body.getReader();
  const held: Array<Uint8Array> = [];
  let seen: Uint8Array = new Uint8Array();
  let parsed = receiveCommands(seen);
  let ended = false;

  while (!parsed.complete && seen.length < COMMAND_LIMIT) {
    const next = await reader.read();

    if (next.done) {
      ended = true;
      break;
    }

    held.push(next.value);
    seen = concat(held);
    parsed = receiveCommands(seen);
  }

  const rest = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const chunk of held) controller.enqueue(chunk);

      if (ended) controller.close();
    },
    pull: async (controller) => {
      const next = await reader.read();

      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel: (reason) => reader.cancel(reason),
  });

  return { parsed, body: rest };
};

export type ProxyResult =
  | { readonly refused: string; readonly response?: undefined }
  | {
      readonly refused?: undefined;
      readonly response: Response;
      /** The ref updates of a push that was sent on; empty for every other request. */
      readonly pushed: ReadonlyArray<RefUpdate>;
    };

const NO_COMMIT = /^0+$/;

/** The branches a push moved to a commit (not the ones it deleted), for the checks. */
export const pushedBranches = (updates: ReadonlyArray<RefUpdate>) =>
  updates.flatMap((update) =>
    update.ref.startsWith("refs/heads/") && !NO_COMMIT.test(update.new)
      ? [{ branch: update.ref.slice("refs/heads/".length), sha: update.new }]
      : [],
  );

/** The headers a git client's request keeps on its way to the store. */
const PASSED = ["accept", "content-type", "content-encoding", "git-protocol", "user-agent"];

/**
 * Send a workspace's git request to the repository's own remote, with the token.
 * `system`: the request is one of the thread's own steps (it may move the default
 * branch); an agent's push to the default branch is refused.
 */
export const proxy = (
  access: Access,
  request: globalThis.Request,
  url: URL,
  target: Route,
  system: boolean,
) =>
  Effect.gen(function* (): Effect.fn.Return<ProxyResult, CodeRepoError> {
    const headers = new Headers();

    for (const name of PASSED) {
      const value = request.headers.get(name);

      if (value !== null) headers.set(name, value);
    }

    headers.set("authorization", `Bearer ${access.token}`);

    let body: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | null = null;
    let pushed: ReadonlyArray<RefUpdate> = [];

    if (request.method === "POST") {
      const size = Number(request.headers.get("content-length") ?? "");
      const length = Number.isSafeInteger(size) && size >= 0 ? size : null;
      const encoded = request.headers.has("content-encoding");

      if (target.path === "git-receive-pack" && !(system && encoded)) {
        if (encoded) return { refused: "the push could not be read" };

        const peeked = yield* Effect.tryPromise({
          try: () => peekPush(request.body, length),
          catch: failed("read push"),
        });

        // The thread's own steps may move the default branch; their push is read only for the checks.
        const problem = system ? null : pushProblem(peeked.parsed, access.defaultBranch);

        if (problem !== null) return { refused: problem };

        body = peeked.body;
        pushed = peeked.parsed.updates;
      } else {
        body = request.body;
      }
    } else if (request.method !== "GET") {
      return { refused: `method ${request.method} is not a git request` };
    }

    const response = yield* Effect.tryPromise({
      try: () =>
        fetch(`${access.remote}/${target.path}${url.search}`, {
          method: request.method,
          headers,
          body,
          redirect: "manual",
        }),
      catch: failed("store"),
    });

    return { response, pushed: response.ok ? pushed : [] };
  });

/** `git diff --shortstat` output as numbers. */
export const shortStat = (text: string) => {
  const number = (pattern: RegExp) => Number(pattern.exec(text)?.[1] ?? "0");

  return {
    files: number(/(\d+) files? changed/),
    insertions: number(/(\d+) insertions?\(\+\)/),
    deletions: number(/(\d+) deletions?\(-\)/),
  };
};
