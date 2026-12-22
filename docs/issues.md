# Issues and changes

The **Issues** tab of a project chat (beside Threads and Context, web and Mac)
is the one place for the project's open work.

## Changes to review

Every thread with a change that waits for you: a change request on a repository
stored in Farstep, or a pull request on GitHub. A press opens the thread, where
you review the diff and merge. Merged and resolved threads leave the list.

## Issues

An issue is a note of work to do: a title and a description. The project keeps
it; no code host is needed, and GitHub issues are not copied here. Agents can read and
write both kinds with their tools (docs/agent-tools.md).

- **New issue** writes one. Numbers count from 1 in each project and are not
  used again.
- **Start work** starts a thread with the issue as its task. The issue then
  shows that thread's state: In progress, Ready for review.
- When the thread's change request merges, the issue closes by itself. You can
  also close, reopen, edit or delete an issue at any time.
- An issue whose thread was resolved without a merge is open again and offers
  **Start again**.

## Limits

- A pull request merged on GitHub does not close the issue; close it yourself.
- No labels, comments or people on issues.
- Check status from CI does not show on a change row yet. A change request
  keeps the sha of its branch tip (`head`) for that.

Code: `packages/contract/src/Issue.ts`, the issue methods in
`packages/server/src/Project.ts`, `packages/web/src/components/Issues.ts`,
`native/mac/src/issues.rs` and `native/mac/src/ui/issues.rs`.
