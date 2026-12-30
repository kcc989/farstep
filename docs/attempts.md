# Several attempts at one task

A person can let 2 to 4 threads (`ATTEMPT_LIMIT`) do the same task, compare what they did, and keep
one. Each attempt costs as much as the task, so only a person starts them.

An attempt is a worker thread like any other, with `attempt` in its summary: the `group` that the
attempts share, its `number`, and `kept` once the owner chose. The number is also in the title, so
that an older app shows it. The kept one gets its plain title back.

## Start

- **In words.** `start_thread` in the project chat takes `attempts`. The server refuses it in a turn
  that no message of a person started. Each attempt counts for the limit of threads for one message.
- **From a thread.** "Try several times" in the menu of a thread. That thread is attempt 1 and goes
  on. The others start from the beginning with its first message and what people asked later
  (`Attempts.taskOf`), on the same model and controls. A tool that a person always allows in one chat
  is allowed only there.

The app sends the second as `ForkThread` with `attempts`, and the choice as `ResolveThread` with
`keep`. They are fields and not calls of their own, because the types of the contract have no room
for more calls. An older server ignores an unknown field, so there "Try several times" makes a fork,
and "Keep this one" only opens the thread again.

A thread with a merged change, a folder on a Mac or attempts already cannot start more
(`attemptsProblem`).

## While they work

An attempt knows that it is one (`Attempts.guide` in its prompt), and works alone. It cannot merge:
the merge queue takes one of several attempts by no rule and no grant (`isOneOfSeveral` in
`MergeQueue.ts`), and `change_merge` refuses the attempt itself, also when the owner's words for the
task ask for a merge. The owner has to choose first.

One attempt that ends is no news. One that a person stopped ended too, also before its first turn
(`stopped` in its summary). When the last one ended:

- the project chat gets one turn with all reports. It compares them, says which one it would keep and
  asks (`Attempts.COMPARE`).
- the inbox has one item for the task, and people get one notification.

An attempt that waits for an answer is told at once, like any thread.

## Keep one

A press on "Keep this one" in the tab **Attempts**, `attempt_keep` by the project chat when the owner
named one or asked it to choose, or a person's yes to the merge of an attempt, also on its Git host.
Then `Project.closeOthers` does this for each other attempt:

1. Its issue, its Linear session, new comments on its GitHub issue, and the thread or the workflow that
   waits for it move to the kept one.
2. It leaves the merge queue, stops, and is resolved, which gives its workspace back.
3. Its open pull requests are closed on the Git host. Changes stored in Farstep are marked as closed,
   and their previews end. The branches stay, so a person can open one again.

The choice is stored first, and a timer does the work, so a restart does not leave it half done. When
a Git host does not answer, it tries again up to 5 times over about 10 minutes, and then the attempt
says in its chat which change is still open.

After the choice the rules for merges count again for the kept one.

Attempts stand in the line for a place like all other threads ([places](places.md)). One that waits is
at work, so the comparison starts only after it ended too.
