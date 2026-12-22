# Review agents

A review agent reads the change of a thread and reports findings. It changes no code. The
idea is from entire.io: agents that review and agents that fix are apart, and work until the
change is good.

A project starts with three, all off: **Code review**, **Slop** and **Security**. The owner
turns them on, edits them and adds more in Project settings, up to 8 in all. With none on,
**Run a review** on a change's card runs the first one once. Each has instructions, optional
path patterns, a model, and a switch that says whether open high findings go back for a fix.

## The loop

1. A thread ends a turn with a change: a change request on a stored repository, or its own
   pull request on GitHub.
2. Each agent that is on, and whose patterns fit the change, reviews the newest commit.
3. When no review runs, the open findings of high severity go to the thread as one message.
4. The thread pushes a fix, or says why a finding is wrong. The same reviewer looks again, and
   closes what is fixed or was wrong.
5. After 3 rounds the thread waits for the owner.

`next` in `lib/ReviewAgents.ts` decides each step from what is stored, so a step that runs
twice does nothing the second time. `Reviews.advance` runs in a callback of the `Project`
object.

A commit with the same `git patch-id` as the reviewed one, such as after newer work of the
base came in, keeps its result and starts no review.

## The reviewer is a thread

Each (thread, agent) pair has one thread of kind `reviewer`, kept over all rounds, so it knows
what it said before. It is in no list. The agent's name on the change's card opens it.

It gets the diff, the commits, the task and the author's last report in
`/workspace/farstep-review`, and a checkout of the exact commit. The code is not trusted: it
can hold text that tries to steer the reviewer. So:

- It has read tools only: no shell, no edits, no web.
- It gets no project secrets and no environment variables. `Egress` refuses a push and every
  change on GitHub. The Antigravity CLI has no switch for its tools, so there only this limit
  and the missing secrets apply.
- It does not load `.claude` settings or MCP servers of the repository.
- `REVIEW.md`, the owner's rules, comes from the default branch, never from the change.
- It reports only through the tool `review_submit`, which checks the paths, lines and ids.

## Merge

`change_merge` refuses while a high finding is open or a review runs (`mergeProblem`). The
owner's Merge button always works; the card says what is open.

## Limits

- Only changes of Farstep threads. Pull requests that other people open are not reviewed.
- Findings are not posted on GitHub, and there is no GitHub check.
- A review that has no result after an hour counts as lost and holds nothing up.
- Reviews use the project's model and credentials, so each commit of a change costs tokens.
  Runs of a reviewer are in the project's spend.

Code: `packages/contract/src/ReviewAgent.ts`, `packages/server/src/lib/ReviewAgents.ts`,
`packages/server/src/lib/Reviews.ts`, `packages/web/src/components/ReviewAgents.ts`,
`native/mac/src/reviews.rs` and `native/mac/src/ui/reviews.rs`.
