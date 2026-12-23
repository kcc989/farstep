import * as Schema from "effect/Schema";
import { GitHubRepository, slugIn } from "./GitHub.ts";
import { GITHUB, GitServer, type Repository, repositoryHost } from "./Project.ts";

/**
 * Git hosts beside github.com: GitHub Enterprise Server and GitLab. An admin connects one
 * with an access token; github.com has the GitHub App in place of a token.
 */

export const GitHostInfo = Schema.Struct({
  ...GitServer.fields,
  /** Whose token it is, by the host's own name for them. */
  account: Schema.String,
  /** Unix milliseconds. */
  connectedAt: Schema.Number,
});

export type GitHostInfo = typeof GitHostInfo.Type;

/** What the token of one host reaches, the last changed first. */
export const GitHostRepositories = Schema.Struct({
  server: GitServer,
  repositories: Schema.Array(GitHubRepository),
  /** Why they could not be read, or null. */
  problem: Schema.NullOr(Schema.String),
});

export type GitHostRepositories = typeof GitHostRepositories.Type;

const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The host name in what a person typed or pasted: a name, or any address on the host. */
export const addressIn = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "");

/** Why Farstep cannot use a host at this address, or null. */
export const addressProblem = (address: string): string | null => {
  if (!HOST_NAME.test(address))
    return "Give the host's name, such as gitlab.example.com. A port or an IP address does not work.";

  if (address === GITHUB.address || address.endsWith(".github.com"))
    return "github.com is connected with the GitHub App.";

  return address.endsWith(".internal") || address.endsWith(".local")
    ? "Farstep must reach the host from the internet."
    : null;
};

const PART = /^[\w.-]*[\w-][\w.-]*$/;

/** The path of a repository in a typed name or a pasted address: owner/name, or more groups. */
const pathIn = (server: GitServer, path: string) => {
  // GitLab puts /-/ between the project and its pages.
  const parts = (path.split(/[?#]/)[0] ?? "").split("/-/")[0]?.split("/") ?? [];
  const named = parts.filter((part) => part !== "");
  const slug = (server.kind === "gitlab" ? named : named.slice(0, 2)).join("/");
  const clean = slug.replace(/\.git$/, "");

  return clean.includes("/") && clean.split("/").every((part) => PART.test(part)) ? clean : null;
};

export interface Named {
  readonly server: GitServer;
  readonly slug: string;
}

/**
 * The repositories that a typed name or a pasted address can mean. An address names its host;
 * a plain owner/name can be on github.com or on any host that is connected.
 */
export const repositoriesIn = (
  text: string,
  servers: ReadonlyArray<GitServer>,
): ReadonlyArray<Named> => {
  const typed = text.trim();

  const [, host = "", path = ""] =
    /^(?:https?:\/\/|git@)?([^/:@\s]+\.[^/:@\s]+)[/:](.+)$/.exec(typed) ?? [];

  const there = servers.find((server) => server.address === host.toLowerCase());

  if (there !== undefined) {
    const slug = pathIn(there, path);

    return slug === null ? [] : [{ server: there, slug }];
  }

  const onGitHub = slugIn(typed);

  if (/^(?:https?:\/\/|git@)/.test(typed))
    return onGitHub === null ? [] : [{ server: GITHUB, slug: onGitHub }];

  // Three parts are a group, a subgroup and a project, which only GitLab has.
  const grouped =
    typed.split("/").length > 2 &&
    !typed.includes("github.com") &&
    servers.some((server) => server.kind === "gitlab");

  return [
    ...(onGitHub === null || grouped ? [] : [{ server: GITHUB, slug: onGitHub }]),
    ...servers.flatMap((server) => {
      const elsewhere =
        typed.toLowerCase().startsWith("github.com/") || (grouped && server.kind === "github");

      const slug = elsewhere ? null : pathIn(server, typed);

      return slug === null ? [] : [{ server, slug }];
    }),
  ];
};

/**
 * Why a project cannot have these repositories, or null. A change, a review and a pipeline
 * name their repository by its slug, so two hosts cannot both give the same one.
 */
export const repositoriesProblem = (repositories: ReadonlyArray<Repository>): string | null => {
  for (const [index, repo] of repositories.entries()) {
    if (repo.server === undefined) continue;

    if (repositoryHost(repo) === "farstep") return `${repo.slug} cannot be on two hosts.`;

    const problem = addressProblem(repo.server.address);

    if (problem !== null) return problem;

    if (pathIn(repo.server, repo.slug) !== repo.slug)
      return `"${repo.slug}" is not the name of a repository.`;

    const same = repositories.some(
      (other, at) => at !== index && other.slug.toLowerCase() === repo.slug.toLowerCase(),
    );

    if (same) return `The project has a repository with the name ${repo.slug} already.`;
  }

  return null;
};
