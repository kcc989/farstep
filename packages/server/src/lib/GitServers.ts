import type { GitHubRepository } from "@farstep/contract/GitHub";
import { GITHUB, type GitServer, type Repository, serverOf } from "@farstep/contract/Project";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Schema from "effect/Schema";
import type { Host } from "./GitHost.ts";
import * as GitHubHost from "./GitHubHost.ts";
import type * as GitHubWork from "./GitHubWork.ts";
import * as GitLabHost from "./GitLabHost.ts";

/**
 * The Git hosts that Farstep can work with, by their address. github.com signs in with the
 * GitHub App; any other host with the access token that an admin gave. A kind of host is here
 * once: its API's place, how a token goes on a request, and what an agent may send to it.
 */

const isGitHubCom = (server: GitServer) => server.address === GITHUB.address;

/** The address of an API request. `path` starts at the API's root, or is /graphql on GitHub. */
export const apiUrl = (server: GitServer, path: string) => {
  if (server.kind === "gitlab") return `https://${server.address}/api/v4${path}`;

  if (isGitHubCom(server)) return `https://api.github.com${path}`;

  return `https://${server.address}${path === "/graphql" ? "/api/graphql" : `/api/v3${path}`}`;
};

/** The host behind the interface that every Git host has. */
export const hostOf = (
  server: GitServer,
  call: GitHubWork.Call,
  readLog?: GitHubHost.ReadLog,
): Host =>
  server.kind === "gitlab"
    ? GitLabHost.make(call, server.address)
    : GitHubHost.make(call, server.address, readLog);

/** The ref that has the newest commit of a change, also when its branch is in a fork. */
export const headRef = (server: GitServer | null, number: number) =>
  server?.kind === "gitlab" ? `refs/merge-requests/${number}/head` : `refs/pull/${number}/head`;

/** Each Git host of these repositories, once. */
export const serversOf = (repos: ReadonlyArray<Repository>): ReadonlyArray<GitServer> => {
  const all = new Map<string, GitServer>();

  for (const repo of repos) {
    const server = serverOf(repo);

    if (server !== null) all.set(server.address, server);
  }

  return [...all.values()];
};

/** The names of the repositories that are on this host. */
export const slugsOn = (server: GitServer, repos: ReadonlyArray<Repository>) =>
  repos.flatMap((repo) => (serverOf(repo)?.address === server.address ? [repo.slug] : []));

/* ---------- requests that leave a workspace ---------- */

export interface GitRequest {
  /** It would change something on the host. */
  readonly write: boolean;
  /** How the token goes on it, or null when the request must go without one. */
  readonly auth: "basic" | "bearer" | null;
}

const GIT_PATH = /^\/(.+?)(?:\.git)?\/(info\/refs|git-upload-pack|git-receive-pack|info\/lfs\/.+)$/;

/**
 * The parts of a GitLab project that agents work on. The token of an admin can do more, such
 * as make new tokens, so every other part goes without it. A project's own page is not here:
 * its answer has the secret that registers a runner.
 */
export const GITLAB_PARTS: ReadonlySet<string> = new Set([
  "ci",
  "issues",
  "jobs",
  "labels",
  "languages",
  "merge_requests",
  "milestones",
  "pipeline",
  "pipelines",
  "releases",
  "repository",
  "search",
  "statuses",
]);

/** The parts of a GitHub repository that hold its keys, its secrets and its access. */
const GITHUB_CLOSED = new Set(["collaborators", "environments", "hooks", "invitations", "keys"]);

const GITHUB_CLOSED_ACTIONS = new Set([
  "organization-secrets",
  "permissions",
  "runners",
  "secrets",
  "variables",
]);

const NO_TOKEN: GitRequest = { write: false, auth: null };

const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

const BEARER = (write: boolean): GitRequest => ({ write, auth: "bearer" });

/**
 * What a request to a connected host is. The token goes only to the repositories of the
 * project (`slugs`), and there only to the parts that the work needs. `mutation` says what a
 * GraphQL request on GitHub does; GraphQL names no repository in its address.
 */
export const classify = (
  server: GitServer,
  slugs: ReadonlyArray<string>,
  method: string,
  url: URL,
  mutation: boolean,
): GitRequest => {
  const listed = (slug: string) => slugs.some((item) => item.toLowerCase() === slug.toLowerCase());
  const reads = method === "GET" || method === "HEAD";
  const git = GIT_PATH.exec(url.pathname);

  if (git !== null)
    return {
      write:
        git[2] === "git-receive-pack" || url.searchParams.get("service") === "git-receive-pack",
      auth: listed(decoded(git[1] ?? "")) ? "basic" : null,
    };

  const parts = url.pathname
    .split("/")
    .filter((part) => part !== "")
    .map(decoded);

  if (parts[0] !== "api") return NO_TOKEN;

  if (server.kind === "gitlab") {
    const [, version, kind, slug = "", part = ""] = parts;

    return version === "v4" && kind === "projects" && listed(slug) && GITLAB_PARTS.has(part)
      ? BEARER(!reads)
      : { write: !reads, auth: null };
  }

  if (parts[1] === "graphql") return BEARER(method === "POST" && mutation);

  if (parts[1] !== "v3") return { write: !reads, auth: null };

  // `gh` asks who it is and which version the server has.
  if (parts.length === 2 || (parts.length === 3 && ["meta", "user"].includes(parts[2] ?? "")))
    return reads ? BEARER(false) : { write: true, auth: null };

  const [, , kind, owner = "", name = "", part = "", inner = ""] = parts;

  const closed =
    (part === "" && !reads) ||
    GITHUB_CLOSED.has(part) ||
    (part === "actions" && GITHUB_CLOSED_ACTIONS.has(inner));

  return kind === "repos" && listed(`${owner}/${name}`) && !closed
    ? BEARER(!reads)
    : { write: !reads, auth: null };
};

export const authorization = (server: GitServer, auth: "basic" | "bearer", token: string) =>
  auth === "bearer"
    ? `Bearer ${token}`
    : `Basic ${Base64.encode(
        new TextEncoder().encode(
          `${server.kind === "gitlab" ? "oauth2" : "x-access-token"}:${token}`,
        ),
      )}`;

/* ---------- Farstep's own questions to a host ---------- */

export class GitServerError extends Schema.TaggedError<GitServerError>()("GitServerError", {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

const TIMEOUT_MS = 15_000;

const ask = <S extends Schema.Top>(server: GitServer, token: string, schema: S, path: string) =>
  Effect.gen(function* () {
    const answer = yield* Effect.tryPromise({
      try: async () => {
        const response = await fetch(apiUrl(server, path), {
          headers: {
            accept: "application/json",
            authorization: `Bearer ${token}`,
            "user-agent": "farstep",
          },
          // A redirect to another host must not get the token.
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });

        return { status: response.status, text: await response.text() };
      },
      catch: () =>
        new GitServerError({
          message: `${server.address} did not answer. Farstep must reach it from the internet.`,
        }),
    });

    if (answer.status !== 200)
      return yield* new GitServerError({
        message:
          answer.status === 401
            ? `${server.address} did not take the token.`
            : `${server.address} answered ${answer.status}.`,
        status: answer.status,
      });

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(answer.text).pipe(
      Effect.mapError(
        () =>
          new GitServerError({
            message: `${server.address} sent an answer that is not from ${server.kind === "gitlab" ? "GitLab" : "GitHub Enterprise"}.`,
          }),
      ),
    );
  });

const GitHubUser = Schema.Struct({ login: Schema.String });
const GitLabUser = Schema.Struct({ username: Schema.String });

/** Whose token it is: the check that the host, its kind and the token are right. */
export const accountOf = (server: GitServer, token: string) =>
  server.kind === "gitlab"
    ? ask(server, token, GitLabUser, "/user").pipe(Effect.map(({ username }) => username))
    : ask(server, token, GitHubUser, "/user").pipe(Effect.map(({ login }) => login));

const GitHubRepo = Schema.Struct({
  full_name: Schema.String,
  default_branch: Schema.String,
  private: Schema.Boolean,
  description: Schema.NullOr(Schema.String),
  pushed_at: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
});

const GitLabProject = Schema.Struct({
  path_with_namespace: Schema.String,
  /** Missing when the repository is empty or the token may not see its code. */
  default_branch: Schema.optional(Schema.NullOr(Schema.String)),
  visibility: Schema.optional(Schema.String),
  description: Schema.NullOr(Schema.String),
  last_activity_at: Schema.optional(Schema.NullOr(Schema.String)),
});

const ofGitHub = (item: typeof GitHubRepo.Type): GitHubRepository => ({
  slug: item.full_name,
  defaultBranch: item.default_branch,
  private: item.private,
  description: item.description,
  pushedAt: item.pushed_at === null ? null : Date.parse(item.pushed_at),
});

const ofGitLab = (item: typeof GitLabProject.Type): GitHubRepository => ({
  slug: item.path_with_namespace,
  defaultBranch: item.default_branch ?? "main",
  private: item.visibility !== "public",
  description: item.description,
  pushedAt: item.last_activity_at == null ? null : Date.parse(item.last_activity_at),
});

/** The last changed 100 repositories that the token reaches; the others are found by name. */
export const listRepositories = (server: GitServer, token: string) =>
  server.kind === "gitlab"
    ? ask(
        server,
        token,
        Schema.Array(GitLabProject),
        "/projects?membership=true&archived=false&order_by=last_activity_at&per_page=100",
      ).pipe(Effect.map((all) => all.map(ofGitLab)))
    : ask(server, token, Schema.Array(GitHubRepo), "/user/repos?sort=pushed&per_page=100").pipe(
        Effect.map((all) => all.flatMap((item) => (item.archived ? [] : [ofGitHub(item)]))),
      );

/** One repository by name, or null when it is not there or the token may not see it. */
export const findRepository = (server: GitServer, token: string, slug: string) =>
  (server.kind === "gitlab"
    ? ask(server, token, GitLabProject, `/projects/${encodeURIComponent(slug)}`).pipe(
        Effect.map(ofGitLab),
      )
    : ask(
        server,
        token,
        GitHubRepo,
        `/repos/${slug.split("/").map(encodeURIComponent).join("/")}`,
      ).pipe(Effect.map(ofGitHub))
  ).pipe(
    Effect.catch((error) => (error.status === 404 ? Effect.succeed(null) : Effect.fail(error))),
  );
