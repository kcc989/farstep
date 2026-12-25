# Issues and changes

The **Issues** tab of a project chat (beside Threads and Context, web and Mac)
lists the project's issues. An issue is a note of work to do: a title and a
description. The project keeps it; no code host is needed, and GitHub issues are
not copied here. Agents can read and write both kinds with their tools
(docs/agent-tools.md).

- **New issue** writes one. Numbers count from 1 in each project and are not
  used again. Changes stored in Farstep take their numbers from the same count, so
  "#12" is one issue or one change.
- **Start work** starts a thread with the issue as its task. The issue then
  shows that thread's state: In progress, Ready for review.
- When the thread's change merges, in Farstep or on GitHub, the issue closes by itself. You can
  also close, reopen, edit or delete an issue at any time.
- An issue whose thread was resolved without a merge is open again and offers
  **Start again**.
- An issue can have criteria (what must be true when it is done) and issues that
  must close first. The project chat's agent sets both when it plans a goal
  (docs/goals.md), and the open row shows them. **Start work** does not wait for
  other issues: only a goal does.

## Changes

A change belongs to its thread, so it shows in the **Threads** tab, on the line
under the thread's title: the number of the pull request, or of the change
request on a repository stored in Farstep, and its size. The line also says when the change is
ready to merge. For a change request, checks that run or failed show in place of
that; a failed check does not stop a merge. Threads that are ready to merge are
listed first, after those that need you.

## Limits

- No labels, comments or people on issues.
- The Threads tab does not show the checks of a pull request on GitHub. The
  thread itself shows them.

Code: `packages/contract/src/Issue.ts`, the issue methods in
`packages/server/src/Project.ts`, `packages/web/src/components/Issues.ts`,
`native/mac/src/issues.rs` and `native/mac/src/ui/issues.rs`.
