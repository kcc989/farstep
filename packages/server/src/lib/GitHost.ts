import type { MergeMethod } from "@farstep/contract/Project";
import type { BranchDiff, ChangeCommit } from "@farstep/contract/Review";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Check, CommitCi } from "./GitHubCi.ts";

/**
 * A place where repositories live and changes are proposed. Everything Farstep does with a
 * change on such a host (open, read, review, check, merge) goes through this interface, so
 * a new host is one new file. Repositories stored in Farstep have no such host: their
 * changes are ChangeRequests, merged by the thread itself.
 */

/** Why a host did not do it, in words for the agent and the owner. */
export class HostRefused extends Schema.TaggedError<HostRefused>()("HostRefused", {
  message: Schema.String,
}) {}

/** One proposed change: a pull request on GitHub. */
export interface Pull {
  readonly slug: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "draft" | "merged" | "closed";
  readonly url: string;
  readonly author: string;
  readonly branch: string;
  /** The newest commit of the branch. */
  readonly head: string;
  readonly base: string;
  /** The commit on the base after the merge; null before it. */
  readonly mergeCommit: string | null;
  /** The name of the account that merged it, when the host says it. */
  readonly mergedBy?: string | null;
}

/** A change that was merged or closed. */
export type EndedPull = Pick<Pull, "base" | "head" | "url"> & {
  readonly state: "merged" | "closed";
};

export type PullRow = Pick<Pull, "number" | "title" | "state" | "url">;

/** Something a person or a bot said on a change. */
export interface Remark {
  /** The end of a review, a comment on a line, or a comment on the whole change. */
  readonly kind: "review" | "line" | "talk";
  readonly who: string;
  readonly bot: boolean;
  /**
   * Not known to be of the team of the repository: anyone can comment on a public one. With
   * `since`, a host need not find this out for what is older.
   */
  readonly outside: boolean;
  readonly text: string;
  /** ISO time when others could read it; "" when the host does not say. */
  readonly at: string;
  /** When it was written, for a comment that waited for the end of its review. */
  readonly draftedAt?: string;
  /** For a review: the host's word for its result, in lower case. */
  readonly result: string;
  readonly path: string;
  readonly line: number | null;
}

type Answer<A> = Effect.Effect<A, HostRefused, RuntimeContext>;

export interface Host {
  /** The host's name in messages, such as GitHub. */
  readonly name: string;
  /** What the host calls a proposed change, such as "pull request". */
  readonly noun: string;
  readonly urlOf: (slug: string, number: number) => string;
  /** The change that a web address on this host names, or null. */
  readonly parse: (url: string) => { readonly slug: string; readonly number: number } | null;
  readonly pull: (slug: string, number: number) => Answer<Pull>;
  readonly openPulls: (slug: string) => Answer<ReadonlyArray<PullRow>>;
  /** The open change of a branch of this repository, or null. */
  readonly find: (slug: string, branch: string) => Answer<PullRow | null>;
  /** The changes of a branch of this repository that ended, oldest first. */
  readonly ended: (slug: string, branch: string) => Answer<ReadonlyArray<EndedPull>>;
  readonly openPull: (
    slug: string,
    draft: {
      readonly title: string;
      readonly body: string;
      readonly branch: string;
      readonly base: string;
    },
  ) => Answer<{ readonly url: string }>;
  /** Close a change without a merge. Its branch stays, so it can be opened again. */
  readonly close: (slug: string, number: number) => Answer<void>;
  /** What was said on a change; with `since` (ISO), at least all that was said after it. */
  readonly remarks: (
    slug: string,
    number: number,
    since: string | null,
  ) => Answer<ReadonlyArray<Remark>>;
  /** Comment on the whole change. The answer is the comment's address. */
  readonly remark: (slug: string, number: number, text: string) => Answer<string>;
  /** The same, for a comment that changes later: the answer is its id. */
  readonly addComment: (slug: string, number: number, text: string) => Answer<number>;
  readonly editComment: (slug: string, number: number, id: number, text: string) => Answer<unknown>;
  /** Whether everybody can read the repository. */
  readonly isPublic: (slug: string) => Answer<boolean>;
  readonly pullDiff: (slug: string, number: number) => Answer<BranchDiff>;
  /** The commits of a change, oldest first, at most 100. */
  readonly commits: (slug: string, number: number) => Answer<ReadonlyArray<ChangeCommit>>;
  /** A pushed branch against the default branch of its repository. */
  readonly branchDiff: (slug: string, base: string, branch: string) => Answer<BranchDiff>;
  /** The paths that are not the same in two commits. Null: not known, or too many. */
  readonly changedFiles: (
    slug: string,
    from: string,
    to: string,
  ) => Answer<ReadonlyArray<string> | null>;
  /** The paths of all files at a branch, tag or commit. */
  readonly files: (slug: string, ref: string) => Answer<ReadonlyArray<string>>;
  /** The files right in one folder at a branch. Empty: the folder is not there. */
  readonly folder: (
    slug: string,
    ref: string,
    path: string,
  ) => Answer<ReadonlyArray<{ readonly path: string; readonly hash: string }>>;
  readonly text: (slug: string, ref: string, path: string) => Answer<string>;
  readonly ci: (slug: string, sha: string) => Answer<CommitCi>;
  /** The log of a check's job; null when it cannot be read with this caller's access. */
  readonly jobLog: (slug: string, job: string) => Answer<string | null>;
  /** Run the failed ones of these checks again. False: none of them can run again. */
  readonly rerun: (slug: string, checks: ReadonlyArray<Check>) => Answer<boolean>;
  /**
   * Merge a change, if its newest commit is still `head`. "waiting": the host merges it by
   * itself when its checks and reviews allow. With `now`, it merges now or not at all: what
   * allows the merge can end before the host gets to it.
   */
  readonly merge: (
    pull: Pull,
    wanted: MergeMethod,
    head: string | null,
    now?: boolean,
  ) => Answer<"merged" | "waiting">;
  /** Take back "waiting": the host does not merge this change by itself any more. */
  readonly notLater: (slug: string, number: number) => Answer<void>;
}

/** A repository of the project that is on a host. */
export interface Remote {
  readonly slug: string;
  readonly host: Host;
}

/** A change on a host, by its number. */
export interface PullAt extends Remote {
  readonly number: number;
}

/** The change that a web address names, on whichever of these hosts it is. */
export const pullAt = (hosts: ReadonlyArray<Host>, url: string | null): PullAt | null => {
  for (const host of hosts) {
    const found = url === null ? null : host.parse(url);

    if (found !== null) return { ...found, host };
  }

  return null;
};
