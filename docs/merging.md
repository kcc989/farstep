# Merging finished changes

A project has a **merge rule**. It says when a finished change merges with no question. A person
can also give a **grant**: until a time, finished changes merge with no question. Changes that may
merge go through a **merge queue**. What a yes or a grant allows merges when its checks pass;
the others go one at a time for each repository.

## Who can change what

Only a person loosens the rule or gives a grant. The server enforces this:

- `SaveMergeRule`, `GrantMerges`, `QueueMerge`, `LandThread` and `AnswerBrokenMerge` are calls of the API, which
  needs a person's sign-in. No agent, automation or page has a tool for them.
- An agent asks with `merge_grant` for a grant, and with `settings_update` for a change of the rule
  or the merge method. The owner's own words ("free to merge for the next 6 hours") are enough, see
  [Words for a grant or a rule](#words-for-a-grant-or-a-rule). Else the person answers a card, and
  "allow in this chat" is not offered. `settings_read` says when a grant holds. An agent ends a grant with no question: that only makes
  merges ask again.
- The owner's own words in a chat ("merge it when it passes") allow a merge too, see
  [Words and cards](#words-and-cards). The server checks them; an agent cannot say yes for the owner.
- Project settings show the rule only while something merges by itself, with a button that ends it.
  There is nothing to set there. No screen shows a grant: the owner asks about it or ends it in the chat.
  Only older apps still call `GrantMerges`, for their **End now**.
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
- A push that changes a file in `.github/workflows` goes out only for exactly the commit that auto
  mode or the owner let through (see [github.md](github.md)). The merge of such a change still asks,
  as the rule for paths says.

## The rule

`MergeRule` in `packages/contract/src/Merge.ts`, for the project, and for a repository that has its
own. The default is `ask`, as before. With `auto`, a change merges by itself when:

- its thread reported `done`,
- it is not one of several attempts at a task that the owner still compares ([attempts.md](attempts.md)),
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
checks run: with the owner's words the queue waits for them, and a card waits until they ended
(see [When a card comes](#when-a-card-comes)). One of two things allows it:

- **The owner's words**, in the project chat, in the thread that made the change, or in the chat
  that asks. `lib/MergeWords.ts` puts the last messages of these chats in one order of time, so a
  "wait" in one of them ends a "merge it" in another. It gives them and the change to a second model. It must answer with the exact words of the owner that ask for this merge,
  and the server looks for them in a message that a person wrote. What an agent, an automation or a
  file says does not count. Open cards about the change are closed then.
- **A yes on a card**, when the words do not settle it.

It is always a card when:

- a person took this commit out of the merge queue, or no thread of the project made the change,
- the owner said no on a card about it and nothing newer asks for the merge,
- the owner wrote a message in one of these chats that its agent did not read yet,
- no model answers.

The model also says if the words want the merge only after a review ("merge it when the Verifier
passes"). Then the change waits for all its reviews, as after **Merge when verified** (below). A review by a
person, or by a review agent that is off, is a condition that Farstep cannot see: that is a card.

Both hold until the change is merged or is substantially different (see [A yes lasts](#a-yes-lasts)).

The paths that always ask need words, not a card: "merge it" covers them for that change, and "merge
whatever passes" for all. The model gets these files (`askingFiles` in `lib/MergeQueue.ts`), so that it can keep a
limit such as "show me the migrations first".

### When a card comes

A person who says yes must see the results, and the yes must not end because of a repair that was on
its way. So a card about a merge comes only when all of these ended: the checks, the reviews and the
turn of the change's own thread, unless that thread is the one that asks.

- Until then `change_merge` answers that the owner has no question yet, and the thread that asked waits
  (`askLater` in `lib/SelfWake.ts`). It is woken when two looks in a row, a minute apart, say that all
  ended, and calls `change_merge` again. It is woken once for each commit.
- When a check failed, its thread repairs it first, and nobody is asked about the old commit.
- After three hours, or when the thread cannot wait any more, the card comes anyway and says what still
  runs. A deploy that waits for an approval on the host does not hold the card back.

Each answer has the name of its change ("Merge “Add search” into main", `said` of `AskChoice`) where it
stands without its card: in the history of the inbox and in what the agent reads.

### One yes for several changes

For changes that depend on each other, an agent gives `changes` to `change_merge`: 2 to 10 of them, in
the order to merge. The rule, a grant, words or one card allow all of them (`approve` in
`lib/MergeQueue.ts`):

- All go in the queue or none does. One new commit since the card stops the whole yes.
- Each one waits until the one before it merged (`after`). The lines of that one are then no new work in
  this one, so they do not end its yes.
- When one was taken out, was closed or its thread is resolved, those after it are left to the person,
  with that reason. When one needs a repair or a new yes, those after it wait.
- **Merge** on one of them alone takes it out of the order, and the card still asks about the others. When
  each of them has a yes or merged, the card is answered. A press on "Don't merge them" also takes out the
  ones with a yes of their own; with the person's own words, the agent does what they say.
- A new yes in another order replaces the old order (`keptBefore`), so two changes never wait for each other.
- Each one is a merge of its own, so the checks and deploys of the default branch run for each.

When the owner wants to wait after all, the agent calls `change_merge` with `stop`, which takes the
change out of the queue. New words put it back.

### Taken out

What a person takes out, or their agent for them, stays out until they ask for its merge again or the
change has a new commit. A new rule, a grant or the end of one does not put it back, and with an agent's
`change_merge` it is a card or new words.

- **On its way.** After the last question (`MayMerge` with `last`) the merge goes to the host, and nothing
  takes it back. The queue keeps that last yes (`merge-sent:`). Who takes the change out then hears that it
  can still go in. The record of the merge says what allowed it, also when the change left the queue.
- **Auto-merge of the host.** A ticket `asIs` can leave the merge to the host. When such a ticket ends with
  no merge, the thread turns that off (`notLater`). If the host refuses, the thread says so.
- **Between two calls.** The queue waits for other objects: the files, the diff, the start in a thread.
  A person can act in that time. So after each such call it reads the entry again before it saves. A yes
  that is on its way in ends when the change is taken out (`outsOf`), and words count only when no person
  wrote or took it out after they were read (`heardAt`, `isNews`).
- **A lost answer.** For a repository stored in Farstep, the thread's copy stays until the merge is saved
  (`dropMergedCopy`). When the answer of the merge is lost, the same merge runs again, finds its work in
  the base and says "merged".

A yes and the queue are one thing, wherever the person says it:

- A yes on a card puts the change in the queue at once (`AnswerApproval` calls `approveMerge`). The
  agent hears that it need not call `change_merge` again. When the change is not as the card said, the
  chat says "Your yes did not count", with the reason, and the agent asks anew.
- **Merge** in the Threads panel, in the inbox or on the thread answers the open cards about the change,
  in every chat of the project that waits for the person (`answerCards`).
- `change_merge` for a change that a person put in the queue already asks nothing.
- A card ends with no answer when its change is merged or closed in another place, such as on GitHub
  (see [Inbox](architecture.md#inbox)). `change_merge` with `stop` ends the open cards too.
- A card also ends when the owner writes to the thread of the change, there or through the project chat
  (`repliedTo` in `Project.ts`). That is no "no": "merge it" in the thread still merges. A question that the project
  chat passes on, and a command with `!`, leave the card open.

`bun scripts/merge-eval.ts` tests how well the models read such words ([merge-eval.md](merge-eval.md)).

### Words for a grant or a rule

`lib/SettingWords.ts` does the same for a grant, the rule, the merge method and a review agent
(`said` in `lib/OwnerTools.ts`). The model reads the project chat and the chat that asks, with what
holds before and after the change, in the owner's time zone. The words must cover all of the change:
a later end, a missing limit or a question that wants an answer ("can you merge on your own?") is a card. A
polite request in the form of a question ("could you merge on your own for 2 hours?") counts.

Words that put no limit on which changes merge ("whatever changes you want", "merge anything") also cover
the paths that always ask (`allPaths`), with no card. The agent then says once which files that includes.
A limit in the words holds ("anything but the migrations"), and words that only give a time ("you have an
hour to merge on your own") leave these paths out.

A yes on the card for a grant saves it at once (`AnswerApproval`), as a yes to a merge does. Before, the
yes only let the agent call `merge_grant` again, and was lost when it did not.

Words count once. The project keeps when each of these last changed (`steeredAt` in `Project.ts`),
also by a button, and only words after that count. So an agent cannot use an old "for 6 hours" after
the owner ended the grant. A no on a card ends the words before it too, also when the agent then
asks for another end.

"Ask me again before each merge" ends the project's rule and the rules of its repositories in one
save (`alsoAsk` in `lib/ProjectRules.ts`), as the button **Ask me each time** does. After any other
change of the project's rule, the agent hears which repositories keep a rule of their own.

## What the agents know

The prompt of each thread and of the project chat has the rule and the grant, with its end (`# Merges`,
`mergesPrompt` in `lib/ProjectRules.ts`). Before, only `settings_read` had them, so a thread asked for a
yes that the owner had given in the project chat.

When the rule or the grant changes, the project tells each open thread (`mergesChanged`). A worker in a
turn hears it after its next step, where its provider can take a message then. The others hear it ahead
of their next message. The section names the end of a grant, so nothing is sent when it ends by itself.

`change_read` says for one open change whether it needs the owner's yes. The section cannot know that,
because it depends on the files of the change.

## The queue

`lib/MergeQueue.ts` runs in the `Project` object. It gives a change a ticket, and the change's thread
does the merge (`lib/MergeTicket.ts`).

**A person's yes** (words, a card or a button) gives a `direct` ticket. It waits for no other merge.
**A grant** gives one too, but these also wait for their reviews, and for a broken default branch:

1. Wait for the checks of the commit, if they still run. The base does not come in first.
2. Ask the project once more (`MayMerge`), and merge exactly that commit.
3. Only when its checks failed, or the host refuses twice (a conflict, or a rule that the branch must
   be up to date), merge the newest base into the branch, push, and go back to step 1.

Before, a yes also brought in the base first. Each update runs all checks again, and in a busy
repository the base moves on before they end. On 2026-12-25 four green changes with a yes took 15
minutes or more, each behind the one before. The price: two changes that pass alone can fail together. The
checks of the default branch find that after the merge, and the person can revert it (below). A
repository that wants no such risk turns on the host's rule that a branch must be up to date.

**The rule**: no person looked at the change or said yes for now, so these merge one at a time, on top
of the newest base:

1. Merge the newest base into the branch, in the thread's workspace, and push.
2. Wait for the checks of that commit (`checksEnded` starts the next look, and a timer does for GitHub). Newer work on the base starts this again, up to three times.
3. Ask the project once more (`MayMerge`). A review can have found a problem since the start: that stops
   the merge too. A rule that asks again now stops the merge here, as a grant
   that ended does above.
4. Merge exactly that commit, and say how it ended (`MergeEnded`).

The rule and a grant are only about finished changes. For a thread that did not report `done`,
`change_merge` looks for the owner's words, also while a grant holds, and then the change waits for its
reviews too. With no such words it is a card, or the end of the turn decides when the thread still works.
A finished change that differs from what a yes was about needs no new yes while a grant covers it.

What allowed a merge stays with it: an agent that calls `change_merge` again for a change in the queue
changes nothing. The queue takes nothing from a resolved thread, so `change_merge` and a yes on a card
open the thread of a change that is still open again (`reopenForMerge`).

The apps read the threads and the merges at different times. A change with a record of its merge counts
as merged there, also when the list of threads is older (`withMerged`, `mark_merged` in the Mac app). A
press on Merge for a change that is in already is no error: the app reads its threads again.

A conflict or a failed check goes to the change's own thread. After its repair the change goes on,
up to three times; then a person looks at it.

### A yes lasts

A person's yes to a merge (words, a card or a button) means "merge it", not "merge this commit":

- **It lasts until the change is substantially different.** `lib/MergeSeen.ts` keeps the added and
  removed lines of the change at the yes and compares them with those of each new commit. Newer work
  of the base is not in these lines, so with nothing else new no model is asked. Else a second model,
  not the agent that wrote the code, says if the difference is minor (fitting in newer work, a fix for
  a check, a small correction) or substantial. The repair of a conflict is the usual case and long to
  read, so this model gets 90 seconds and much room to think, where the other checks have 10 seconds.
  With 10 seconds it often had no answer, and the owner was asked again for nothing
  ([merge-eval.md](merge-eval.md)). The measure is always the commit of the yes, so many
  small steps cannot add up unseen.
- **It asks again**, and says in one line what is different, when the model finds a substantial
  difference or gives no answer, when a file that always asks is different, or when the lines cannot
  be compared or are too many. Then only words from after the new work, a card or a button count.
- **It does not wait for a review that still runs**, unless the person said so. Reviews take minutes, start again after each
  repair, and the base moves on meanwhile. The checks must pass. A serious finding in this commit
  that is there before the merge stops it, also in the last question (`MayMerge`). The agent repairs
  it and the yes goes on; when it does not, the change is left to the person.
- **It never stops in silence.** When a new commit ends a yes, the project chat shows "A new commit canceled
  your yes to merge …", and the inbox and the next card start with that reason (`CANCELED`). When the
  queue leaves a change to the person for another reason, the project chat hears why at once (`stopped` in [project-news.md](project-news.md)).

A rule or a grant looks at no single change, so these merges still wait for their reviews.

### Merge when verified

While a review of the change runs, the button is a quiet **Merge when verified**, and **Merge now** is in
a small menu beside it (`MergeButton` and the review pane, in both apps). It is a yes that waits for
the reviews (`afterReviews` of `QueueMerge`). Words such as "merge it when the Verifier passes" do the same
through `change_merge`:

- The change waits in the queue until all its reviews ended, also after a repair by its thread. Then it
  merges as after any other yes.
- A serious problem that the thread does not repair, or a review that did not finish, leaves the
  change to the person.
- **Merge now** ends the wait, also for a change that is in the queue already. So do later words of the
  owner in a chat ("merge it now"). An agent that calls `change_merge` without such words changes nothing.
- An older deployment does not know the wait and would merge at once. `canWait` in `GetMerges` says that
  this one does; without it the Mac app shows **Merge**.

The Threads panel and the inbox show no merge button while a review runs.

A thread says one status everywhere (`threadStatus` in `ChangeStatus.ts`, `thread_status` in the Mac
app): a change in the queue is "Merging", not "Ready for review", and the note about a conflict
names the button that is there. `ListAllThreads` sends that status, because the search has not the
queue, checks and reviews of each project.

There is no other way to merge a thread's change: the buttons, `/land`, an agent's `change_merge`, the
rule and a grant all put it in the queue. Only a change that no thread made merges by itself
(`mergePull`).

**Merge** on a thread's page (`LandThread`) is for a person who sees the checks and reviews there. If
its checks failed already, a review has an open finding, or the host refused the last try, that does
not stop the merge: the ticket is `asIs`. It waits for no checks, and lets the host merge it later when the host's own rules allow. After a repair the change is new,
so it has to pass as usual. **Merge** in the inbox and the Threads panel (`QueueMerge`) never does
this, because the row does not show what is wrong.

### Force merge

A change that Farstep stores has no Git host where a person could merge past the checks. So the menu
beside **Merge** in the tab Change request has **Force merge** (`force` of `LandThread`), while
something holds the merge. It asks once more, and then:

- The ticket is `asIs`, whatever the checks and reviews say, also while they run. When the change waits
  in the queue or its thread holds a ticket already, that ticket ends and a new one starts. A plain yes
  to the same commit does not take that back.
- It is for the commit that is there. New work of the thread has to pass as usual. A conflict still goes
  to the thread, and its repair has to pass too.
- It is refused while the agent works, because nobody saw the end of that work, and for a pull request
  on a Git host, which has its own rules and its own way past them (`forceProblem`).
- Only a person can do it. No tool, no words in a chat, no rule and no grant lead to it, and `change_merge`
  refuses `force`.
- An older deployment would wait for the checks. `canForce` in `GetMerges` says that this one does not.

A pull request with no checks waits two minutes after its last push, because checks can show up late.

## After a merge

Each merge has a record with what allowed it: a person, an approval with who gave it, the rule or a
grant. The records of a project end after some time, so the change itself keeps the same words
(`mergedBy` of `ThreadChange`). For a merge on the Git host it has the name from there. The card of the
change shows it in both apps, and `change_read` tells agents. The queue
watches the default branch after it, up to an hour. When its checks or deploy fail:

- A merge that no person looked at gets a thread that finds the cause and reverts it, if the rule or
  a grant still allows merges. That revert goes through the queue too.
- Any other merge shows **Revert the merge** in the inbox and **Revert** in the Threads panel.
- Other merges with no question wait until the default branch passes again, or until a person
  presses **Go on without a revert**.

## Limits

- The comparison with an earlier yes does not see a new picture or other binary file under the same
  name, because the host shows no lines of it.
- The rule is about merges. GitHub runs a workflow from any branch as soon as it is pushed, and that
  workflow gets the secrets of the repository. Keep a secret that matters in a GitHub environment
  that only the default branch can use. `.github/**` always asks at first, but only before a merge.
- For a repository stored in Farstep, the list of changed files comes from git in the thread's
  container. An agent that breaks its own git could hide a path. On GitHub the list comes from GitHub.
- The guard knows the default branch that the project has saved. When it gets a new name on the host,
  save the new one in the project too. Branch protection on the host is a second lock.
- Proof is about the commit that the thread finished. The queue then brings in the newest base. The
  checks run again on the result, but the verifier does not.
