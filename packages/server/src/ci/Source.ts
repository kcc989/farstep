import { codeForkRemote, codeForkStore, codeRemote } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import * as Checks from "../lib/Checks.ts";

/**
 * Where a pipeline's code is: a repository stored in Farstep (Cloudflare
 * Artifacts), a thread's copy of one, or a repository on GitHub. GitHub is read
 * through the Api's egress proxy, which puts the App's token on.
 */

export interface Source {
  /** The commit a branch or a sha names, or null. */
  readonly commit: (ref: string) => Promise<string | null>;
  readonly text: (sha: string, path: string) => Promise<string | null>;
  /** The hash of all files of a commit; null: not known. Two commits with the same one have the same code. */
  readonly tree: (sha: string) => Promise<string | null>;
  /** The paths of all files of a commit; null: they cannot be listed. */
  readonly paths: (sha: string) => Promise<ReadonlyArray<string> | null>;
  /** The remote a step's sandbox clones, through the egress proxy. */
  readonly remote: string;
}

interface Bindings {
  readonly API: Fetcher;
  readonly ARTIFACTS: Artifacts;
}

const GITHUB = "https://api.github.com";

const TREE_PAGES = 50;

const runHeader = Schema.encodeSync(Schema.fromJsonString(Checks.RunRef));

const forkOf = (request: Checks.RunRequest) => request.fork ?? null;

export const isGithub = (request: Checks.RunRequest) => request.host === "github";

/** The Artifacts repository that holds the commit; for GitHub, the name its pipelines are kept under. */
export const storeOf = (request: Checks.RunRequest) => {
  const fork = forkOf(request);

  return fork === null || isGithub(request)
    ? request.run.store
    : codeForkStore(request.run.store, fork);
};

/** Read GitHub as this pipeline. Null: not found. */
const github = async (env: Bindings, request: Checks.RunRequest, path: string, accept: string) => {
  const response = await env.API.fetch(`${GITHUB}/repos/${request.repository}${path}`, {
    headers: {
      accept,
      "user-agent": "farstep",
      [Checks.RUN_HEADER]: runHeader(request.run),
      [Checks.STEP_HEADER]: "check",
    },
  });

  const text = await response.text();

  if (response.status === 404 || response.status === 422) return null;

  if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${text.slice(0, 200)}`);

  return text;
};

const pathOf = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export const sourceOf = (env: Bindings, request: Checks.RunRequest): Source => {
  if (isGithub(request))
    return {
      commit: async (ref) => {
        const sha = await github(
          env,
          request,
          `/commits/${encodeURIComponent(ref)}`,
          "application/vnd.github.sha",
        );

        return sha !== null && Checks.isSha(sha.trim()) ? sha.trim() : null;
      },
      text: (sha, path) =>
        github(env, request, `/contents/${pathOf(path)}?ref=${sha}`, "application/vnd.github.raw"),
      // GitHub's own checks run on GitHub, so there is no result to use again.
      tree: () => Promise.resolve(null),
      paths: async (sha) => (await githubFiles(env, request, sha))?.map(({ path }) => path) ?? null,
      remote: `https://github.com/${request.repository}.git`,
    };

  const fork = forkOf(request);
  const open = () => env.ARTIFACTS.get(storeOf(request));

  return {
    commit: async (ref) => {
      const [commit] = await (await open()).log({ ref, limit: 1 });

      return commit?.hash ?? null;
    },
    text: async (ref, path) =>
      (await (await (await open()).readFile({ ref, path }))?.text()) ?? null,
    tree: async (sha) => (await (await open()).readCommit(sha))?.treeHash ?? null,
    paths: async (sha) => {
      const repo = await open();
      const lookup: ArtifactsTreeLookup = { ref: sha, recursive: true };
      const paths: Array<string> = [];

      for (let page = 0; page < TREE_PAGES; page++) {
        const found = await repo.readTree(lookup);

        if (found === null) return null;

        paths.push(...found.entries.map(({ path }) => path));

        if (found.cursor === undefined) return found.truncated ? null : paths;

        lookup.cursor = found.cursor;
      }

      return null;
    },
    remote:
      fork === null ? codeRemote(request.repository) : codeForkRemote(request.repository, fork),
  };
};

const Tree = Schema.fromJsonString(
  Schema.Struct({
    truncated: Schema.Boolean,
    tree: Schema.Array(
      Schema.Struct({ path: Schema.String, type: Schema.String, sha: Schema.String }),
    ),
  }),
);

/** Every file of a commit on GitHub, or null when it is too large to list: the step then runs without a cache. */
export const githubFiles = async (env: Bindings, request: Checks.RunRequest, sha: string) => {
  const text = await github(
    env,
    request,
    `/git/trees/${sha}?recursive=1`,
    "application/vnd.github+json",
  );

  if (text === null) return null;

  const { tree, truncated } = Schema.decodeUnknownSync(Tree)(text);

  return truncated
    ? null
    : tree.flatMap((item) => (item.type === "blob" ? [{ path: item.path, sha: item.sha }] : []));
};
