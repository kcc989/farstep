/**
 * The diff of a thread's branch for review. A code host's answer becomes a
 * BranchDiff (`@farstep/contract/Review`), which names no host, so another
 * source (repositories in Cloudflare Artifacts) only needs its own mapping here.
 * This file holds the GitHub shapes and the pure mapping; Thread.ts does the requests.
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
  commits: Schema.Array(Schema.Struct({ sha: Schema.String })),
  files: Schema.optional(Schema.Array(GitHubFile)),
});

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

/** A git ref inside a URL path: slashes stay, the rest is encoded. */
export const refPath = (ref: string) => encodeURIComponent(ref).replaceAll("%2F", "/");
