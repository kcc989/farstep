import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { PushCommands } from "./CodeRepo.ts";

/**
 * What an agent's own requests to GitHub may not do: change a default branch. A merge goes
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

const REPO_PATH = /^\/repos\/([^/]+\/[^/]+)\/(.+?)\/*$/;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/** Whether the body of this API request has to be read to judge it. */
export const readsBody = (method: string, url: URL) =>
  (method === "PUT" || method === "DELETE") &&
  /^\/repos\/[^/]+\/[^/]+\/contents\//.test(url.pathname);

/** Why an agent may not send this request to GitHub's API, or null. */
export const apiProblem = (
  request: {
    readonly method: string;
    readonly url: URL;
    /** The GraphQL query; null when this is none, or when it could not be read. */
    readonly query: string | null;
    /** The text of the body, when `readsBody` asked for it. */
    readonly body: string | null;
  },
  defaultBranchOf: DefaultBranchOf,
): string | null => {
  const { method, url, query, body } = request;

  if (method === "GET" || method === "HEAD") return null;

  if (/^\/graphql\/*$/.test(url.pathname))
    return query === null || MOVES.test(query) ? REFUSED : null;

  const path = decoded(url.pathname);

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
    url.searchParams.get("branch") ??
    Option.getOrUndefined(Schema.decodeUnknownOption(Branch)(body ?? ""))?.branch;

  return named === undefined || named.replace(/^refs\/heads\//, "") === main ? REFUSED : null;
};

const NO_COMMIT = /^0+$/;

/** Why an agent may not send this push to GitHub, or null. A first push may make the branch. */
export const pushProblem = (parsed: PushCommands, defaultBranch: string): string | null => {
  if (!parsed.complete) return "The push could not be read.";

  return parsed.updates.some(
    (update) => update.ref === `refs/heads/${defaultBranch}` && !NO_COMMIT.test(update.old),
  )
    ? REFUSED
    : null;
};

/** owner/name of a push to github.com, or null when the request is none. */
export const pushedRepo = (method: string, url: URL) => {
  const [, slug] =
    /^\/([^/]+\/[^/]+?)(?:\.git)?\/git-receive-pack\/*$/.exec(decoded(url.pathname) ?? "") ?? [];

  return method === "POST" && slug !== undefined ? slug : null;
};
