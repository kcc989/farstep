import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { GITHUB, type GitServer } from "@farstep/contract/Project";
import type { PushCommands } from "./CodeRepo.ts";

/**
 * What an agent's own requests to a Git host may not do: change a default branch. A merge goes
 * through Farstep, where the project's merge rule or a person allows it, so a `gh pr merge`
 * or a push to the default branch from a workspace would be a way around both.
 */

const REFUSED =
  "The default branch changes only by a merge that the project's merge rule or the owner allows. Push your own branch, and call change_merge.";

/** GraphQL mutations that move a branch or plan a merge. */
const MOVES =
  /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch|updateRefs?|deleteRef|createCommitOnBranch)\b/;

const Branch = Schema.fromJsonString(Schema.Struct({ branch: Schema.optional(Schema.String) }));

/** The default branch of a repository of the project, or undefined for any other repository. */
export type DefaultBranchOf = (slug: string) => string | undefined;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/** Where a request goes in the API of its host, from the API's root; null when it is not for it. */
export const apiPath = (server: GitServer, url: URL): string | null => {
  const path = url.pathname.replace(/\/{2,}/g, "/");

  if (server.kind === "gitlab") return /^\/api(?:\/v4)?(\/.*)$/.exec(path)?.[1] ?? null;

  if (server.address === GITHUB.address) return url.hostname === "api.github.com" ? path : null;

  return /^\/api(?:\/v3)?(\/.*)$/.exec(path)?.[1] ?? null;
};

/** The parts of a GitLab project whose requests can change a branch or merge. */
const GITLAB_PROJECT = /^\/projects\/([^/]+)\/(.+?)\/*$/;
const GITLAB_JUDGED = /^(?:repository|merge_requests)(?:\/|$)/;

const reads = (method: string) => method === "GET" || method === "HEAD";

/** Whether the body of this API request has to be read to judge it. */
export const readsBody = (kind: GitServer["kind"], method: string, path: string) =>
  kind === "gitlab"
    ? !reads(method) && GITLAB_JUDGED.test(GITLAB_PROJECT.exec(path)?.[2] ?? "")
    : (method === "PUT" || method === "DELETE") && /^\/repos\/[^/]+\/[^/]+\/contents\//.test(path);

interface ApiRequest {
  readonly kind: GitServer["kind"];
  readonly method: string;
  /** What `apiPath` gave. */
  readonly path: string;
  readonly search: URLSearchParams;
  /** The GraphQL query; null when this is none, or when it could not be read. */
  readonly query: string | null;
  /** The text of the body, when `readsBody` asked for it. */
  readonly body: string | null;
}

/** Why an agent may not send this request to the API of a Git host, or null. */
export const apiProblem = (request: ApiRequest, defaultBranchOf: DefaultBranchOf) =>
  reads(request.method)
    ? null
    : request.kind === "gitlab"
      ? gitLabProblem(request, defaultBranchOf)
      : gitHubProblem(request, defaultBranchOf);

const REPO_PATH = /^\/repos\/([^/]+\/[^/]+)\/(.+?)\/*$/;

const gitHubProblem = (request: ApiRequest, defaultBranchOf: DefaultBranchOf): string | null => {
  const { search, query, body } = request;

  if (/^\/graphql\/*$/.test(request.path))
    return query === null || MOVES.test(query) ? REFUSED : null;

  const path = decoded(request.path);

  if (path === null) return REFUSED;

  const [, slug = "", rest = ""] = REPO_PATH.exec(path) ?? [];

  if (/^pulls\/\d+\/merge$/.test(rest) || rest === "merges" || rest === "merge-upstream")
    return REFUSED;

  const main = defaultBranchOf(slug);

  if (main === undefined) return null;

  const [, ref] = /^git\/refs\/heads\/(.+)$/.exec(rest) ?? [];

  if (ref === main) return REFUSED;

  // The new name of a branch, or its rename to the default one.
  if (rest === `branches/${main}/rename`) return REFUSED;

  if (!rest.startsWith("contents/")) return null;

  // Without a branch, GitHub writes to the default one. DELETE also takes it in the address.
  const named =
    search.get("branch") ??
    Option.getOrUndefined(Schema.decodeUnknownOption(Branch)(body ?? ""))?.branch;

  return named === undefined || named.replace(/^refs\/heads\//, "") === main ? REFUSED : null;
};

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

const textOf = Schema.decodeUnknownOption(Schema.String);

/** The fields of a body, as JSON or as a form; null when it is neither. */
const fieldsOf = (body: string): ReadonlyArray<readonly [string, unknown]> | null => {
  if (body.trim() === "") return [];

  const json = Schema.decodeUnknownOption(JsonObject)(body);

  if (Option.isSome(json)) return Object.entries(json.value);

  // A form with files has its fields between lines, where they are not read.
  return /^[[{"]/.test(body.trim()) || /[\r\n]/.test(body.trim())
    ? null
    : [...new URLSearchParams(body)];
};

/** Requests that write a commit to the branch they name. */
const GITLAB_COMMITS =
  /^repository\/(?:commits|commits\/[^/]+\/(?:cherry_pick|revert)|files\/.+|submodules\/.+|changelog)$/;

/** GitLab takes this line in a comment or a description as an order to merge. */
const MERGE_ORDER = /^\s*\/(?:merge|ship)\b/im;

const gitLabProblem = (request: ApiRequest, defaultBranchOf: DefaultBranchOf): string | null => {
  // No token goes on GitLab's GraphQL, and its mutations can merge.
  if (/^\/graphql\/*$/.test(request.path))
    return request.query === null || /\bmutation\b/.test(request.query) ? REFUSED : null;

  const [, id = "", raw = ""] = GITLAB_PROJECT.exec(request.path) ?? [];
  const slug = decoded(id);
  const rest = decoded(raw)?.replace(/\/{2,}/g, "/");

  if (slug === null || rest === undefined) return REFUSED;

  if (/^merge_requests\/[^/]+\/merge(?:\.\w+)?$/.test(rest) || /^merge_trains(?:\/|$)/.test(rest))
    return REFUSED;

  if (!GITLAB_JUDGED.test(rest)) return null;

  const sent = request.body === null ? null : fieldsOf(request.body);

  if (sent === null) return "Send the request as JSON, so that Farstep can read what it changes.";

  const fields = [...request.search, ...sent];

  if (rest.startsWith("merge_requests"))
    return fields.some(([, value]) =>
      Option.exists(textOf(value), (text) => MERGE_ORDER.test(text)),
    )
      ? REFUSED
      : null;

  const main = defaultBranchOf(slug);

  // A number does not say which repository it is.
  if (main === undefined)
    return /^\d+$/.test(slug) ? "Name the project by its path, not by its number." : null;

  if (rest === `repository/branches/${main}`) return REFUSED;

  if (!GITLAB_COMMITS.test(rest.replace(/\.json$/, ""))) return null;

  const named = fields.flatMap(([name, value]) => (name === "branch" ? [value] : []));

  // Without a branch, GitLab writes to the default one or refuses.
  return named.length === 0 ||
    named.some(
      (branch) =>
        !Option.exists(textOf(branch), (name) => name.replace(/^refs\/heads\//, "") !== main),
    )
    ? REFUSED
    : null;
};

const NO_COMMIT = /^0+$/;

/** Why an agent may not send this push to a Git host, or null. A first push may make the branch. */
export const pushProblem = (
  parsed: PushCommands,
  defaultBranch: string,
  kind: GitServer["kind"] = "github",
): string | null => {
  if (!parsed.complete) return "The push could not be read.";

  // An option can tell GitLab to merge the change when its pipeline passes.
  if (kind === "gitlab" && parsed.options === true)
    return "Push without push options (-o), and open the merge request with change_open.";

  return parsed.updates.some(
    (update) => update.ref === `refs/heads/${defaultBranch}` && !NO_COMMIT.test(update.old),
  )
    ? REFUSED
    : null;
};

/** The repository of a push to a Git host, or null when the request is none. */
export const pushedRepo = (method: string, url: URL) => {
  const [, slug] =
    /^\/(.+?)(?:\.git)?\/git-receive-pack\/*$/.exec(
      decoded(url.pathname)?.replace(/\/{2,}/g, "/") ?? "",
    ) ?? [];

  return method === "POST" && slug !== undefined ? slug : null;
};
