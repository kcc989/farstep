import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { GITHUB, type GitServer } from "@farstep/contract/Project";
import type { PushCommands } from "./CodeRepo.ts";
import { GITLAB_PARTS } from "./GitServers.ts";
import { mutationsOf } from "./GraphQl.ts";

/**
 * What an agent's own requests to a Git host may change. A merge goes through Farstep, where
 * the project's merge rule or a person allows it, so nothing sent from a workspace may move a
 * default branch. The lists here name what an agent may write. All other writes are refused:
 * a host can have more than one address for a repository, and it gets new requests with time.
 */

const REFUSED =
  "The default branch changes only by a merge that the project's merge rule or the owner allows. Push your own branch, and call change_merge.";

const UNKNOWN =
  "Farstep does not allow this change on a Git host from a workspace. Name a repository of this project as owner/name, and use issues, pull requests, your own branch or change_open.";

const OUTSIDE = "This repository is not in the project, so its code cannot change from here.";

/** The GraphQL mutations that an agent may send. None of them moves a branch that is there. */
const MUTATIONS = new Set([
  "addAssigneesToAssignable",
  "addBlockedBy",
  "addComment",
  "addDiscussionComment",
  "addLabelsToLabelable",
  "addPullRequestReview",
  "addPullRequestReviewComment",
  "addPullRequestReviewThread",
  "addPullRequestReviewThreadReply",
  "addReaction",
  "addSubIssue",
  "clearLabelsFromLabelable",
  "closeDiscussion",
  "closeIssue",
  "closePullRequest",
  "convertPullRequestToDraft",
  "createDiscussion",
  "createIssue",
  "createLabel",
  "createLinkedBranch",
  "createPullRequest",
  "createRef",
  "deleteDiscussionComment",
  "deleteIssue",
  "deleteIssueComment",
  "deleteLabel",
  "deletePullRequestReview",
  "deletePullRequestReviewComment",
  "disablePullRequestAutoMerge",
  "dismissPullRequestReview",
  "lockLockable",
  "markDiscussionCommentAsAnswer",
  "markPullRequestReadyForReview",
  "minimizeComment",
  "pinIssue",
  "removeAssigneesFromAssignable",
  "removeBlockedBy",
  "removeLabelsFromLabelable",
  "removeReaction",
  "removeSubIssue",
  "reopenIssue",
  "reopenPullRequest",
  "replaceActorsForAssignable",
  "reprioritizeSubIssue",
  "requestReviews",
  "requestReviewsByLogin",
  "resolveReviewThread",
  "revertPullRequest",
  "submitPullRequestReview",
  "transferIssue",
  "unlockLockable",
  "unminimizeComment",
  "unpinIssue",
  "unresolveReviewThread",
  "updateDiscussion",
  "updateDiscussionComment",
  "updateIssue",
  "updateIssueComment",
  "updateLabel",
  "updatePullRequest",
  "updatePullRequestReview",
  "updatePullRequestReviewComment",
]);

const PROJECT_BOARD = /^[a-z]+ProjectV2\w*$/;

const Branch = Schema.fromJsonString(Schema.Struct({ branch: Schema.optionalKey(Schema.String) }));

/** The default branch of a repository of the project, or undefined for any other repository. */
export type DefaultBranchOf = (slug: string) => string | undefined;

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/** A path as the host reads it, or null for one that it could read in another way. */
const plainPath = (raw: string) => {
  const path = decoded(raw)?.replace(/\/{2,}/g, "/") ?? null;

  // oxlint-disable-next-line no-control-regex -- A control character has no place in a path.
  return path === null || /(?:^|\/)\.{1,2}(?:\/|$)|[\\\x00-\x1f]/.test(path) ? null : path;
};

/**
 * Whether the path writes a letter, a digit, `-` or `_` as a code. No client does that, and each
 * check here and the host would have to read it the same way. A dot or a tilde can come as a code.
 */
export const isDisguised = (url: URL) =>
  /%(?:2D|3\d|4[1-9A-F]|5[\dAF]|6[1-9A-F]|7[\dA])/i.test(url.pathname);

/** Where a request goes in the API of its host, from the API's root; null when it is not for it. */
export const apiPath = (server: GitServer, url: URL): string | null => {
  const path = url.pathname.replace(/\/{2,}/g, "/");

  if (server.kind === "gitlab") return /^\/api(?:\/v4)?(\/.*)$/.exec(path)?.[1] ?? null;

  if (server.address === GITHUB.address)
    return url.hostname === "api.github.com" || url.hostname === "uploads.github.com" ? path : null;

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

/** What an agent may write in any repository that its token reaches: words, and no code. */
const TALK =
  /^(?:(?:issues|labels|milestones|comments)(?:\/.+)?|pulls|pulls\/\d+|pulls\/\d+\/(?:comments|reviews|requested_reviewers)(?:\/.+)?|pulls\/comments\/\d+(?:\/.+)?|commits\/[^/]+\/comments)$/;

/** What it may also write in a repository of the project. Branches are judged by their name. */
const WORK =
  /^(?:releases(?:\/.+)?|git\/(?:blobs|trees|commits|tags|refs)|git\/refs\/tags\/.+|actions\/(?:runs|jobs|artifacts|caches)(?:\/.+)?|actions\/workflows\/[^/]+\/dispatches|dispatches)$/;

/** Requests that name no repository and change none. */
const ELSEWHERE = /^\/(?:markdown(?:\/raw)?|gists(?:\/.+)?)\/*$/;

const branchName = (name: string) => name.replace(/^refs\/heads\//, "");

/** Whether a write of a file names a branch, in each place that can name one, and never `main`. */
const onOwnBranch = ({ search, body }: ApiRequest, main: string) => {
  const sent =
    body === null || body.trim() === ""
      ? Option.some<{ readonly branch?: string }>({})
      : Schema.decodeUnknownOption(Branch)(body);

  if (Option.isNone(sent)) return false;

  const { branch } = sent.value;
  const named = [...search.getAll("branch"), ...(branch === undefined ? [] : [branch])];

  // Without a branch, GitHub writes to the default one.
  return named.length > 0 && named.every((name) => branchName(name) !== main);
};

const gitHubProblem = (request: ApiRequest, defaultBranchOf: DefaultBranchOf): string | null => {
  if (/^\/graphql\/*$/.test(request.path)) {
    const mutations = request.query === null ? null : mutationsOf(request.query);

    return mutations?.every((name) => MUTATIONS.has(name) || PROJECT_BOARD.test(name)) === true
      ? null
      : REFUSED;
  }

  const path = plainPath(request.path);

  if (path === null) return UNKNOWN;

  if (ELSEWHERE.test(path)) return null;

  const [, slug = "", rest = ""] = REPO_PATH.exec(path) ?? [];

  // An update of a pull request's branch writes to it, and that branch can be the default one.
  if (
    /^pulls\/\d+\/(?:merge|update-branch)$/.test(rest) ||
    rest === "merges" ||
    rest === "merge-upstream"
  )
    return REFUSED;

  if (TALK.test(rest)) return null;

  const main = defaultBranchOf(slug);

  if (main === undefined) return slug === "" ? UNKNOWN : OUTSIDE;

  if (WORK.test(rest)) return null;

  if (rest.startsWith("contents/")) return onOwnBranch(request, main) ? null : REFUSED;

  const branch =
    /^git\/refs\/heads\/(.+)$/.exec(rest)?.[1] ?? /^branches\/(.+)\/rename$/.exec(rest)?.[1];

  if (branch === undefined) return UNKNOWN;

  return branch === main ? REFUSED : null;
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
    return request.query !== null && mutationsOf(request.query)?.length === 0 ? null : REFUSED;

  const [, id = "", raw = ""] = GITLAB_PROJECT.exec(request.path) ?? [];
  const slug = plainPath(id);
  const rest = plainPath(raw);

  if (slug === null || rest === null || !GITLAB_PARTS.has(rest.split("/")[0] ?? "")) return UNKNOWN;

  // A number does not say which repository it is.
  if (/^\d+$/.test(slug)) return "Name the project by its path, not by its number.";

  // A rebase writes to the branch of the merge request, which can be the default one.
  if (/^merge_requests\/[^/]+\/(?:merge|rebase)(?:\.\w+)?$/.test(rest)) return REFUSED;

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

  if (main === undefined) return OUTSIDE;

  if (rest === `repository/branches/${main}`) return REFUSED;

  if (!GITLAB_COMMITS.test(rest.replace(/\.json$/, ""))) return null;

  const named = fields.flatMap(([name, value]) => (name === "branch" ? [value] : []));

  // Without a branch, GitLab writes to the default one or refuses.
  return named.length === 0 ||
    named.some((branch) => !Option.exists(textOf(branch), (name) => branchName(name) !== main))
    ? REFUSED
    : null;
};

const NO_COMMIT = /^0+$/;

/** Whether a push moves only this branch, and does not delete it. */
export const pushesOnly = (parsed: PushCommands, branch: string) =>
  parsed.complete &&
  parsed.options !== true &&
  parsed.updates.length > 0 &&
  parsed.updates.every(
    (update) => update.ref === `refs/heads/${branch}` && !NO_COMMIT.test(update.new),
  );

/**
 * Why an agent may not send this push to a Git host, or null. A first push may make the branch.
 * `defaultBranch` is undefined for a repository that is not in the project.
 */
export const pushProblem = (
  parsed: PushCommands,
  defaultBranch: string | undefined,
  kind: GitServer["kind"] = "github",
): string | null => {
  if (defaultBranch === undefined) return OUTSIDE;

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
