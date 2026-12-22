import type { PageChecks, PageProject } from "@farstep/contract/Artifact";
import type { Check } from "@farstep/contract/Checks";
import { hasOpenChange, type Issue, issueStatus, sortIssues } from "@farstep/contract/Issue";
import type { ThreadSummary } from "@farstep/contract/Thread";

/**
 * What an artifact's page reads about its project: threads, issues and checks,
 * shaped for a page and with no messages. The page asks through the app's
 * bridge, so it sees no more than the person who has it open.
 */

/** The most threads and issues of one answer. */
const ITEM_LIMIT = 200;

/** The most pull requests whose checks one answer asks GitHub for. */
const PULL_LIMIT = 20;

const NO_CHECKS: PageChecks = { state: "none", checks: [] };

/** The state of a pull request's checks as one: a failure first, then what still runs. */
export const checksOf = (checks: ReadonlyArray<Check>): PageChecks => ({
  state:
    checks.length === 0
      ? "none"
      : checks.some((check) => check.state === "failure")
        ? "failure"
        : checks.some((check) => check.state === "pending")
          ? "pending"
          : "success",
  checks: checks.map(({ name, state }) => ({ name, state })),
});

/** The threads whose checks the page gets: work that is not merged or closed. */
export const checkable = (threads: ReadonlyArray<ThreadSummary>) => {
  const open = threads.filter((thread) => thread.kind === "worker" && hasOpenChange(thread));

  return {
    /** Changes stored in Farstep, with the commit to read. */
    stored: open.flatMap(({ id, change }) =>
      change?.head === undefined
        ? []
        : [{ threadId: id, commit: { repository: change.repository, sha: change.head } }],
    ),
    pulls: open
      .filter((thread) => thread.change === undefined)
      .slice(0, PULL_LIMIT)
      .map((thread) => thread.id),
  };
};

const repositoryOf = (url: string) =>
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? null;

/** `checks`: by thread id. `threads`: the newest first. */
export const pageProject = (
  name: string,
  threads: ReadonlyArray<ThreadSummary>,
  issues: ReadonlyArray<Issue>,
  checks: ReadonlyMap<string, PageChecks>,
): PageProject => ({
  name,
  threads: threads
    .filter((thread) => thread.kind === "worker")
    .slice(0, ITEM_LIMIT)
    .map((thread) => ({
      id: thread.id,
      title: thread.title,
      state: thread.state,
      waitingReason: thread.waitingReason,
      updatedAt: thread.updatedAt,
      change:
        thread.change !== undefined
          ? {
              repository: thread.change.repository,
              url: null,
              state: thread.change.state,
              checks: checks.get(thread.id) ?? NO_CHECKS,
            }
          : thread.prUrl === null
            ? null
            : {
                repository: repositoryOf(thread.prUrl),
                url: thread.prUrl,
                state: null,
                checks: checks.get(thread.id) ?? NO_CHECKS,
              },
    })),
  issues: sortIssues(issues)
    .slice(0, ITEM_LIMIT)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      status: issueStatus(
        issue,
        threads.find((thread) => thread.id === issue.threadId),
      ),
      threadId: issue.threadId,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
    })),
});
