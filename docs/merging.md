# Merging finished changes

A project has a **merge rule**. It says when a finished change merges with no question. A person
can also give a **grant**: until a time, finished changes merge with no question. Changes that may
merge go through a **merge queue**, one at a time for each repository.

## Who can change what

Only a person loosens the rule or gives a grant. The server enforces this:

- `SaveMergeRule`, `GrantMerges`, `QueueMerge` and `AnswerBrokenMerge` are calls of the API, which
  needs a person's sign-in. No agent, automation or page has a tool for them.
- An agent can ask with `merge_grant`. The tool is in `ALWAYS_ASKED`, so the person answers a card
  each time, and "allow in this chat" is not offered. The card shows the end time.
- The owner's own words in a chat ("merge it when it passes") allow a merge too, see
  [Words and cards](#words-and-cards). The server checks them; an agent cannot say yes for the owner.
- `Egress` lets an agent write on a Git host only what `lib/MergeGuard.ts` lists: issues, pull
  requests, releases, runs of checks, and branches other than the default one, in the project's own
  repositories. A merge, a push to the default branch and every request that is not on the
  list are refused.
- Farstep merges from outside the workspace. The `Thread` object calls the API of the host, and a
  stored repository is merged in a container of its own (`Merges.ts`), where no agent and no code
  of the repository runs. The props of these requests say `system`; a workspace cannot set them.
- Farstep's git steps in the workspace (clone, fetch, push the thread's branch) send a key that
  works only while the step runs. With it a request may read the project's repositories and push the
  thread's own branch, also when the chat's controls are stricter. It allows nothing else.
- A push that changes a file in `.github/workflows` waits for the owner's yes, for exactly that
  commit (see [github.md](github.md)).

## The rule

`MergeRule` in `packages/contract/src/Merge.ts`, for the project, and for a repository that has its
own. The default is `ask`, as before. With `auto`, a change merges by itself when:

- its thread reported `done`,
- no review runs, and none has an open finding of high severity,
- its checks passed on top of the newest base (`needsChecks`: a change with no checks asks),
- with `needsProof` (off at first), the verifier ran the commit that the thread finished, and
  `proofState` says `passed`,
- it is under the size limit,
- it touches none of the paths that always ask.

If not all files of a change can be read, it asks. A grant takes the place of the mode and of the
size limit and of proof, but a scenario that failed still stops it. The paths that always ask still ask, unless the grant includes them.

## Words and cards

With the rule `ask`, an agent calls `change_merge` as soon as the owner wants the merge, also while
checks and reviews run: the queue waits for them. One of two things allows it:

- **The owner's words in that chat.** `lib/MergeWords.ts` gives a second model the last messages of
  the chat and the change. It must answer with the exact words of the owner that ask for this merge,
  and the server looks for them in a message that a person wrote. What an agent, an automation or a
  file says does not count. Open cards about the change are closed then.
- **A yes on a card**, when the words do not settle it.

It is always a card when:

- the change touches a path that always asks, or its files cannot all be read,
- a person took this commit out of the merge queue, or no thread of the project made the change,
- the owner said no on a card about it and nothing newer asks for the merge,
- the owner wrote a message that the agent did not read yet,
- no model answers.

Both hold for the commit that is at the tip then. Later work needs `change_merge` again, which reads
the words again.

A yes and the queue are one thing, wherever the person says it:

- A yes on a card puts the change in the queue at once (`AnswerApproval` calls `approveMerge`). The
  agent hears that it need not call `change_merge` again. When the change is not as the card said, the
  agent calls again, and that asks anew.
- **Merge** in the Threads panel, in the inbox or on the thread answers the open cards about the change,
  in every chat of the project that waits for the person (`answerCards`).
- `change_merge` for a change that a person put in the queue already asks nothing.

## The queue

`lib/MergeQueue.ts` runs in the `Project` object. It gives the change at the front a ticket, and the
change's thread does the merge (`lib/MergeTicket.ts`):

1. Merge the newest base into the branch, in the thread's workspace, and push.
2. Wait for the checks of that commit (`checksEnded` starts the next look, and a timer does for GitHub). Newer work on the base starts this again, up to three times.
3. Ask the project once more (`MayMerge`). A grant that ended stops the merge here.
4. Merge exactly that commit, and say how it ended (`MergeEnded`).

A conflict or a failed check goes to the change's own thread. After its repair the change goes on,
up to three times; then a person looks at it. An approval of an agent's `change_merge` holds only
for the work that the person saw, so a repair asks again.

There is no other way to merge a thread's change: the buttons, `/land`, an agent's `change_merge`, the
rule and a grant all put it in the queue. Only a change that no thread made merges by itself
(`mergePull`).

**Merge** on a thread's page (`LandThread`) is for a person who sees the checks and reviews there. If
its checks failed already, a review has an open finding, or the host refused the last try, that does
not stop the merge: the ticket is `asIs`. It skips steps 1 and 2, does not wait for another merge,
and lets the host merge it later when the host's own rules allow. After a repair the change is new,
so it has to pass as usual. **Merge** in the inbox and the Threads panel (`QueueMerge`) never does
this, because the row does not show what is wrong.

A pull request with no checks waits two minutes after its last push, because checks can show up late.

## After a merge

Each merge has a record with what allowed it: a person, an approval, the rule or a grant. The queue
watches the default branch after it, up to an hour. When its checks or deploy fail:

- A merge that no person looked at gets a thread that finds the cause and reverts it, if the rule or
  a grant still allows merges. That revert goes through the queue too.
- Any other merge shows **Revert** in the inbox and the Threads panel.
- Other merges with no question wait until the default branch passes again, or until a person
  presses **Go on without a revert**.

## Limits

- The rule is about merges. GitHub runs a workflow from any branch as soon as it is pushed, and that
  workflow gets the secrets of the repository. Keep a secret that matters in a GitHub environment
  that only the default branch can use. `.github/**` always asks at first, but only before a merge.
- For a repository stored in Farstep, the list of changed files comes from git in the thread's
  container. An agent that breaks its own git could hide a path. On GitHub the list comes from GitHub.
- The guard knows the default branch that the project has saved. When it gets a new name on the host,
  save the new one in the project too. Branch protection on the host is a second lock.
- Proof is about the commit that the thread finished. The queue then brings in the newest base. The
  checks run again on the result, but the verifier does not.
