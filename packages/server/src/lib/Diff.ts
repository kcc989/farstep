/**
 * The diff of a thread's branch for review. A source's answer becomes a
 * BranchDiff (`@farstep/contract/Review`), which names no host. Two sources:
 * GitHub's API, and the `git diff` text a thread keeps for a repository stored
 * in Farstep. This file holds the shapes and the pure mapping; Thread.ts reads.
 */
import type { BranchDiff, DiffFile } from "@farstep/contract/Review";
import * as Schema from "effect/Schema";

/** GitHub sends at most 100 files a page for a pull request, and 300 for a compare. */
export const PAGE = 100;
export const MAX_PAGES = 3;

export const GitHubFile = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optional(Schema.String),
  status: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  /** Missing for binary files and for files too large for the API. */
  patch: Schema.optional(Schema.String),
});

export type GitHubFile = typeof GitHubFile.Type;

export const GitHubPull = Schema.Struct({
  html_url: Schema.String,
  base: Schema.Struct({ ref: Schema.String }),
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
});

export const GitHubCompare = Schema.Struct({
  html_url: Schema.String,
  /** "ahead" when the second commit has all of the first one. */
  status: Schema.optional(Schema.String),
  commits: Schema.Array(Schema.Struct({ sha: Schema.String })),
  files: Schema.optional(Schema.Array(GitHubFile)),
});

export const GitHubTree = Schema.Struct({
  tree: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String })),
});

/** A menu that finds files by name does not need more than this. */
const MAX_FILES = 20_000;

export const filesOfTree = ({ tree }: typeof GitHubTree.Type): ReadonlyArray<string> =>
  tree.flatMap((item) => (item.type === "blob" ? [item.path] : [])).slice(0, MAX_FILES);

const statusOf = (status: string): DiffFile["status"] =>
  status === "added" || status === "copied"
    ? "added"
    : status === "removed"
      ? "removed"
      : status === "renamed"
        ? "renamed"
        : "modified";

export const fileOf = (file: GitHubFile): DiffFile => ({
  path: file.filename,
  previousPath: file.previous_filename ?? null,
  status: statusOf(file.status),
  additions: file.additions,
  deletions: file.deletions,
  patch: file.patch ?? null,
});

export const ofPull = (
  repository: string,
  pull: typeof GitHubPull.Type,
  files: ReadonlyArray<GitHubFile>,
): BranchDiff => ({
  repository,
  base: pull.base.ref,
  head: pull.head.ref,
  headSha: pull.head.sha,
  files: files.map(fileOf),
  truncated: files.length >= PAGE * MAX_PAGES,
  url: `${pull.html_url}/files`,
});

export const ofCompare = (
  repository: string,
  base: string,
  head: string,
  compare: typeof GitHubCompare.Type,
): BranchDiff => {
  const files = compare.files ?? [];

  return {
    repository,
    base,
    head,
    headSha: compare.commits.at(-1)?.sha ?? null,
    files: files.map(fileOf),
    truncated: files.length >= 300,
    url: compare.html_url,
  };
};

/** Every path that these files touch: a moved one has two. */
export const pathsOf = (files: ReadonlyArray<DiffFile>): ReadonlyArray<string> =>
  files.flatMap((file) =>
    file.previousPath === null ? [file.path] : [file.path, file.previousPath],
  );

/** A git ref inside a URL path: slashes stay, the rest is encoded. */
export const refPath = (ref: string) => encodeURIComponent(ref).replaceAll("%2F", "/");

/* ---------- `git diff` text (repositories stored in Farstep) ---------- */

/** The lines of a patch that start with this sign. */
export const countOf = (hunks: string, sign: string) =>
  hunks.split("\n").filter((line) => line.startsWith(sign)).length;

/** One file of `git diff` output: the text after its `diff --git ` marker. */
const fileOfPatch = (part: string): DiffFile => {
  const lines = part.split("\n");
  const start = lines.findIndex((line) => line.startsWith("@@"));
  const header = start === -1 ? lines : lines.slice(0, start);
  const headed = (prefix: string) => header.find((line) => line.startsWith(prefix));
  const renamedFrom = headed("rename from ")?.slice("rename from ".length) ?? null;

  const path =
    headed("rename to ")?.slice("rename to ".length) ??
    / b\/(.+)$/.exec(lines[0] ?? "")?.[1] ??
    lines[0] ??
    "";

  const patch = start === -1 ? null : lines.slice(start).join("\n").trimEnd();

  return {
    path,
    previousPath: renamedFrom,
    status:
      headed("new file") !== undefined
        ? "added"
        : headed("deleted file") !== undefined
          ? "removed"
          : renamedFrom === null
            ? "modified"
            : "renamed",
    additions: patch === null ? 0 : countOf(patch, "+"),
    deletions: patch === null ? 0 : countOf(patch, "-"),
    // A rename with no edits has no hunks, like a binary file.
    patch,
  };
};

export const filesOfPatch = (patch: string): ReadonlyArray<DiffFile> =>
  patch
    .split(/^diff --git /m)
    .filter((part) => part.trim() !== "")
    .map(fileOfPatch);

export const ofPatch = (
  change: { readonly repository: string; readonly base: string; readonly branch: string },
  patch: string,
  truncated: boolean,
): BranchDiff => ({
  repository: change.repository,
  base: change.base,
  head: change.branch,
  headSha: null,
  files: filesOfPatch(patch),
  truncated,
  url: null,
});
