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
- `Egress` refuses an agent's own change of a project repository's default branch on GitHub or GitLab
  (`lib/MergeGuard.ts`): a merge or a ref change by REST or GraphQL, a file write with no branch,
  and a push. The thread's own steps carry the system key and pass. Stored repositories already
  refused such a push.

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

Merge on a card still merges at once, with no queue. "Merge when ready" uses the queue.

## After a merge

Each merge has a record with what allowed it: a person, an approval, the rule or a grant. The queue
watches the default branch after it, up to an hour. When its checks or deploy fail:

- A merge that no person looked at gets a thread that finds the cause and reverts it, if the rule or
  a grant still allows merges. That revert goes through the queue too.
- Any other merge shows **Revert** in the Threads panel.
- Other merges with no question wait until the default branch passes again, or until a person
  presses **Go on without a revert**.

## Limits

- A GitHub Actions workflow with write access can merge by itself. `.github/**` always asks at first,
  so an agent cannot add such a workflow without a person.
- For a repository stored in Farstep, the list of changed files comes from git in the thread's
  container. An agent that breaks its own git could hide a path. On GitHub the list comes from GitHub.
- The thread's own git steps run in the same container as the agent, with the system key in their
  environment. An agent that reads another process could take that key and pass the guard. Branch
  protection on GitHub closes this gap.
- Proof is about the commit that the thread finished. The queue then brings in the newest base. The
  checks run again on the result, but the verifier does not.
