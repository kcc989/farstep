# Review agents

A review agent reads the change of a thread and reports findings. It changes no code. The
idea is from entire.io: agents that review and agents that fix are apart, and work until the
change is good.

One of them, the **Verifier**, does not read the change but runs it: see
[Proof that a change works](#proof-that-a-change-works). It is on at first.

A project also starts with three that read, all off: **Code review**, **Slop** and **Security**.
The owner turns them on, edits them and adds more in the project chat (`settings_update`), up to 8
besides the Verifier. There is no page for them. Project settings > General lists the ones that differ from a new
project, with a button to turn each one off or on (`InForce.ts`, `ui/in_force.rs`). Each has
instructions, optional path patterns, a model, and a switch that says whether open high findings go
back for a fix.

An agent that is off does nothing: it starts no review, also not for a fix that it asked for before,
and nobody can ask it for one. The change's card shows **Run a review** and **Check that it works**
only when an agent for it is on.

On the card, each review is one line with its result, as the checks are. Folded, it shows only what
stops the merge: failed scenarios and open findings of high severity. A press shows the rest, with the
buttons to check again and to open the reviewer's thread.

The change's card is on the thread's tab Pull requests. Over the message box, the change has one chip
with one status (`chipStatus` in the contract): how its merge goes, else failed or running checks,
open problems, or "In review". It opens that tab. A new fact about a change goes on the card, not in a
chip of its own: the row had up to five, and the owner found it too busy. The tab of a reviewer opens
its thread.

## Agents as files

A file `.farstep/agents/<name>.md` makes an agent (`parseAgentFile` in `packages/contract/src/AgentFile.ts`).
It is one more source for the same engine: `Reviews.make` adds the agents of the files to the ones in the
project's settings, and all that follows (rounds, findings, `standing`) is the same. The Verifier and the three
agents that read are written in this format too. The keys are in the docs for users (`use/review.md`).

- **Where they are read.** `lib/AgentFiles.ts` keeps the texts in the project. The project chat's
  thread reads them (`agentFiles` in `Thread.ts`), because a thread holds the access to the Git host.
  It looks before a review and before a merge, at most once a minute, and at the default branch only.
- **It only gets stricter.** A host that does not answer leaves the last files in place. A 404 is an
  empty folder only when the repository itself answers. A file with a mistake holds merges, and an
  unknown key is a mistake: `path` for `paths` would change what is covered. Only a person turns an agent
  off, and that is all that the settings keep of it (`agent-files-off`).
- **A shell** (`tools: [read, shell]`, `hasShell`) gives the workspace, the setup and the controls of the
  verifier, but the result is `review_submit`. Such an agent looks again after newer work of the base came in,
  because what it ran is about one exact commit.
- **A proof** (`result: proof`, stored as `kind: "verify"`) makes an agent work like the verifier: the same
  rules, start, scenarios and `proof_submit`, with the text of the file as "How the owner wants it checked".
  Code asks what an agent gives (`isVerifier` for an agent, `isProof` for a review), never which one it is.
  Only three things belong to the one built-in Verifier: a project always has it, it cannot be deleted, and
  its reviews from before `Review.kind` are known by its id.
- **Several proofs.** `proofState` takes the worst one, so a file can never give a proof that the Verifier
  did not give. Only when the Verifier is off does the proof of a file count alone.
- **Time.** `limitOf` in `lib/ReviewAgents.ts` is for each agent that gives a proof, has a shell or has `minutes`.
- **An open change** waits for an agent that came with a later merge: `standing` starts it.
- **From another repository**: [extensions.md](extensions.md).
- `on` takes only `change.opened` and `change.updated` together. Other events have automations.

- **How good an agent is** on the project's own past bugs: [reviewer-tests.md](reviewer-tests.md).

## What the thread's agent knows and can do

The prompt of the project chat and of each thread says which review agents are on
(`ReviewAgents.guide`). With none, it says that no review runs, and that the agent must not wait
for one or ask the owner for one. The merge card then does not mention a missing review.

With one on, the agent has the tool `change_review` and starts a review itself, with no question to
the owner. Reviews start by themselves, so this is for one that crashed or was left out:

- A commit that has a result is not reviewed again, and the 3 rounds are not counted anew.
- While the thread works, the request waits until its turn ends.
- The path patterns of an agent still count.

When a merge rule needs proof and nothing else is missing, `change_merge` starts the verifier. The
owner gets a card only when the verifier is off, or ran and did not pass.

## The loop

1. A thread ends a turn with a change: a change request on a stored repository, or its own
   pull request on GitHub.
2. Each agent that is on, and whose patterns fit the change, reviews the newest commit.
3. When no review runs, the open findings of high severity go to the thread as one message. They
   also go to a thread that ended its turn with "I need this from you" (`waitsWithReport` in
   `lib/Report.ts`), with the words to ask for it again. They wait while a card, an error, a usage
   limit or a sign-in holds the thread. A scenario that the verifier saw fail
   [does not wait](#a-failure-goes-to-the-thread-at-once).
4. The thread pushes a fix, or says why a finding is wrong. The same reviewer looks again, and
   closes what is fixed or was wrong.
5. After 3 rounds the thread waits for the owner.

A reviewer that cannot start tries again by itself, 4 times in about 18 minutes (`RETRY_MS`). While a
deployment updates, its objects run different versions for some minutes, and calls between them can
fail. Only after the last try does the change say that the reviewer could not start.

`next` in `lib/ReviewAgents.ts` decides each step from what is stored, so a step that runs
twice does nothing the second time. `Reviews.advance` runs in a callback of the `Project`
object.

When the author replaces the commit that the verifier runs, that run ends and one of the new commit
starts, in the same thread and workspace (`outdated` in `lib/ReviewAgents.ts`): a result about the old
commit is no proof, and the new one would wait for it. The run goes on while the author still works,
and when only newer work of the base, or documents and tests, came in. An agent that reads always ends its round, because its
findings stay.

When the change merges while the verifier runs, that run ends with no result (`endMerged` in
`lib/Reviews.ts`), wherever the merge was made. The change's card says why. A run that gave its result
already ends as usual, and so does an agent that reads.

For an agent that reads, a commit with the same `git patch-id` as the reviewed one, such as after newer
work of the base came in, keeps its result and starts no review.

### When the verifier runs again

Farstep compares the commit that the verifier really checked last (`ranAt`) with the newest one. That
takes in the author's work and what came from the default branch. A run that was stopped or timed out has no
result, so the next one compares with the one before it.

| What is new since the last result                           | What happens                                          |
| ----------------------------------------------------------- | ----------------------------------------------------- |
| Only documents, tests or settings of tools (`nothingToRun`) | The result is kept for the new commit, with no run    |
| The same, while a run works                                 | The run goes on, and its result is kept               |
| Other files, only from the default branch                   | The verifier reads them. The app can stay off         |
| Other files of the author, or files that both changed       | The app runs, for what is new and what that can reach |

- **Who compares.** The Git host first (`changedFiles` in `lib/GitHost.ts`), because that needs no container.
  When it cannot say (a rebase on GitHub, 300 files or more, a stored repository), a run starts and
  its workspace compares the two commits exactly (`newSince` in `lib/Acceptance.ts`).
- **What the verifier gets.** `since-last.diff` has what the author did, with files that the default branch
  changed too. `since-main.diff` has the rest of what came in. When the old commit is gone, there are no such
  files and it plays all again.
- **What it may leave out.** Each scenario that passed and that the new work cannot reach, also a listed one
  with the same words. It keeps its result, with "Not played again" and the commit in its notes
  (`withEarlier`). What failed or could not run needs a new result.
- **When the app may stay off.** All passed before, and all that is new and runs came from the default branch,
  in files that this change does not touch. The server reads that from git (`onlyFromBase`) and refuses it else.
  The verifier decides if that work can reach the change, because a list of files cannot tell.
- A result with a failed scenario is never kept: the verifier runs again.
- A result that was kept with no run says in its summary which commit was really checked. It counts as proof for
  the merge rule too.
- **Check again**, **Check that it works** and a `change_review` for a commit with no result play all again. So
  does a change whose files could not be read.

## Which run was about which change

A thread can open a second pull request after the first one was merged or closed. The first one then
goes to `earlier` of its summary, with how it ended (`replacedBy` in the contract). Threads from before
this look for theirs on the Git host once, by the name of their branch (`findingEarlier` in `Thread.ts`).

A review is one record for each agent and repository, about the newest run. Before the next run starts,
that run goes to `runs` in short: the commit, how it ended, when it started and ended, and the change that
it read (`runOf`, `isAbout`). Runs from before `endedAt` was kept show no duration.
The newest 30 stay. The scenarios of one change do not go over to the next change.

The tab Pull requests shows each change that the thread works on, then a card for each earlier one, all
with their own runs (`pullsPage` in `ThreadPage.ts`, `ui/pulls.rs`). A press on a run shows it in the
reviewer's chat. A change has, from top to bottom: its title, state, branch and size; the card with what
stops the merge, Merge, the checks and the reviews; its description, commits and files (`ChangeDetails.ts`).
A press on a file opens the diff of the change, at its top. With several repositories, one card at the top merges all of them.

`GetThreadDiff` with `about` gives the files without their lines, the description and the commits. The last
two come from the Git host, or for a stored change from what the thread kept with its diff. The apps read
them only while the tab is on show (`GetChangeAbout` in `Rpc.ts`, `pulls.rs` on the Mac). A server from
before this gives no description and no commits, and the apps then leave those parts out. A check that runs
has `startedAt`, and its time counts up in the app.

The tab Changes shows the diff of one change, and a list picks which (`changesToRead` in `ThreadPage.ts`,
`choices` in `review.rs`). For an earlier one, `GetThreadDiff` takes its `change`. The Git host still has
the diff of an ended pull request. Of a stored change the thread keeps it when newer work takes its place
(`endedDiffKey` in `Thread.ts`), so one that was replaced before this has none.

A reviewer has one chat for all its runs, and the tab shows one run at a time (`chatRuns`, `pickRun`). A
run starts with a task from Farstep. The commit in the text of the task finds the run in `runs`, so
those words must stay as they are.

## The reviewer is a thread

Each (thread, agent) pair has one thread of kind `reviewer`, kept over all rounds, so it knows
what it said before. It is in no list. Its tab opens it, and so does **Open its thread**, under the
agent's opened line on the change's card.

Its chat is a tab of the thread that made the change. A thread has one navigation (`threadTabs` in the
web app, `tabs` in `ui/thread.rs`): Chat, Pull requests, Changes, one tab for all reviewers, and the page or the
browser while it is open. With one reviewer that tab has its name; with several it is **Reviews**, it
opens the one with a problem first, and a list over the chat goes to the others. The bar above it, its menu and the panel beside it are of the thread on
every tab; a tab changes only what is between them. Beside the project chat, all tabs open on the same
side, and they stand in the thread's one slim bar. The bar of the side panel stays
over it (`panelHead`, `panel_head`): a press on a tab there gives the panel its place back. The bar is a path, project › thread › reviewer, and each part before the last one leads up to it.
A new part of a thread gets a tab there. When the thread changed several repositories, each card
opens its own diff on every tab, and Changes on a reviewer's tab opens the change that it read. To
find the thread of a reviewer, the apps ask `ListReviews` with the reviewer's id.

The thread shows its task as a card with one line, which opens to the whole text (`briefOf` in the
contract, `brief_of` in the Mac app). When the reviewer gives its result, the server also writes it
in the thread as text, with the screenshots (`resultText` in `lib/ReviewAgents.ts`).

A person cannot write in it (`takesMessages` in the contract). The check stays neutral, and the agent
that can change the work reads only its own thread. In place of the message box there is a bar
(`ReviewerBar`, `reviewer_bar` in the Mac app):

- **Stop** while the reviewer works. The review then has no result, and does not start again by itself
  for this commit.
- **Run again** when its agent is on and the change is open.
- **Message the main thread** opens the thread whose change it checks.

The server refuses a message, a reaction, an edit and line comments there too, because an older app
still shows the box. A sign-in that ended or an error can still be answered in the thread.

It gets the task in its message, the diff in `/workspace/farstep-review`, and a checkout of the exact
commit. The task is the thread's first message and all that people asked for after it, in their own
words (`laterRequests`). Messages that agents and events sent are left out, and a long thread keeps
the newest requests. Each round has the task as it is then. The reviewer does not get the author's report or the commit messages, because the author's own view
would steer what it looks for. Only while findings are open does a later round have the author's last
report, which can say why a finding is wrong. The verifier's first run has no report either.

The code is not trusted: it can hold text that tries to steer the reviewer. So:

- It has read tools only: no shell, no edits, no web. The verifier has a shell, and so does an agent
  whose file asks for one.
- It gets no project secrets. Only one with a shell gets the environment variables. `Egress` refuses a push and every
  change on GitHub. In the Antigravity CLI, a hook refuses the tools that are off
  ([auto mode](auto-mode.md)). That page also says how the verifier's shell is checked.
- It does not load `.claude` settings or MCP servers of the repository.
- `REVIEW.md`, the owner's rules, comes from the default branch, never from the change. So do
  `PRODUCT.md`, `DESIGN.md` and `SECURITY.md` (at the root or in `docs/`), the owner's principles.
- It reports only through the tool `review_submit`, which checks the paths, lines and ids.

## A model from another vendor

An agent runs on the model of the project's threads, on one that the owner picked, or on **a model
from another vendor** (`otherVendor`, off at first). For the last one, `offerOfOtherVendor` in the
contract takes the first model of the owner's list (Settings > Models) that a working sign-in runs
and whose vendor is not the one of the model that the author's thread runs on now.

- The vendor comes from the model's id, not from the sign-in: Claude over OpenRouter is still
  Anthropic (`vendorOf`).
- With no such model, or when the id does not name a vendor, the agent runs on the model of the
  project's threads. One sign-in is enough for all reviews.
- It is read again for each round, because the author's model or the sign-ins can change.
- It can use a paid key while the author runs on a plan.

**What it finds.** `scripts/review-eval.ts` gives a reviewer ten merged changes of this repository
whose fault a later change corrected. On 2026-12-25 it ran the code reviewer twice on Claude
Sonnet 5.6 and once on GPT-6.2 Sol, for $11.82 in all (OpenRouter prices):

| Reviews of each change         | Changes with a known fault found | Cost of a review |
| ------------------------------ | -------------------------------- | ---------------- |
| Sonnet, first run              | 6 of 10                          | $0.48            |
| Sonnet, second run             | 5 of 10                          | $0.38            |
| Sol                            | 6 of 10                          | $0.28            |
| Sonnet twice, together         | 6 of 10                          |                  |
| Sol and one of the Sonnet runs | 7 of 10                          |                  |

- Sol found one fault that both Sonnet runs missed (change 232), and missed one that both found
  (105). Nobody found the faults of 180, 206 and 256.
- One change more out of ten is not a proof: two runs of the same model also differ by one.
- Sol wrote more findings (52, against 39 and 31) and rated more of them high (32, against 12 and
  11). At least one of the high ones was wrong. The other findings were not all checked.
- Claude compared the findings with the known faults, and the style of a text shows its model.
- All three read the same prompt, with no report of the author. The tasks were written afterwards.

So it stays a choice, and no agent has it on.

## Proof that a change works

A report is the author's own word. The verifier is a second agent that starts the software at
the exact commit, uses it like a person, tries to break what changed, and keeps what it saw. Every
project has this one agent, on at first. It uses the same loop as the reviewers: a failed
scenario goes back to the author, at most 3 rounds.

**When it does not run.** The card says so, and **Check that it works** runs it anyway:

- The change touches only documents, tests or settings of tools (`nothingToRun`). A new
  acceptance check is played once.
- The last 3 checks of the repository could run nothing. It then waits for the owner's help
  (`MAX_STUCK`), so that a project that cannot run in a container does not pay for each change.

**Projects from before.** The verifier was off at first until December 2026. A project whose
owner never saved its settings has it on now. One that has the old instructions and is off is
turned on too (`turnedOn` in `lib/Reviews.ts`), because saving another agent also saved that. An
owner who turns it off after that keeps it off.

**How it knows to run the project.** Nobody has to set it up. In this order it uses:

1. Skills with the name `verify` (or `verify-<repository>`, when the project has more than one):
   those of the project, then `.claude/skills/verify/SKILL.md` on the default branch.
2. Its notes from earlier checks. With each result it can give `how_to_run`: what to install, how
   to start, the address, traps. The next check starts from there. The owner reads and changes the
   notes in the project chat (`runNotes` of `settings_update`), and what the owner says is not changed.
3. The README and the scripts.

A repository with no such skill gets one offer: after a check that found out how to run it, a card
in the thread asks if the notes may become the skill `verify`. With a yes, every agent has them. A
change cannot write to any of the three for its own check.

**What it plays.** Three lists, and each result says which one it comes from:

- `project`: acceptance checks, in `.farstep/acceptance/*.md` on the default branch. Each `## `
  heading is one scenario, and the text below it says what a person does and must see. A file
  with no such heading is one scenario. At most 40 scenarios and 100 KB for a run. It plays all of
  them when there are at most 8. With more, it may leave out those that the change cannot reach
  (`left_out`). It must say why, and the summary says how many. It cannot leave out one that failed
  in an earlier round, or one that the change adds.
- `change`: new scenarios that the change adds. A scenario that the change edits or removes is
  played as the default branch has it, so an author cannot weaken its own judge.
- `task`: those that the verifier writes from the task when the checks do not cover it. In later
  rounds it plays them again when what is new can reach them. **Keep as an acceptance check** asks the thread to add one to the
  repository.

It writes them from the task and the diff: what is asked for, then where this change is most
likely wrong. It does things twice, with odd input or after a reload, as fits the change, and uses the one
thing next to it that is most likely to break. Before it calls something failed it does it again, and does the same on the code before
the change. A fault that was there before goes in the summary and does not fail the change.

### A failure goes to the thread at once

When the verifier is sure that a scenario failed, it calls `proof_failed` and goes on with the others.
`Reviews.failed` keeps the failure in `early`, beside the last full result, and `tellFailures` sends it.

- It does not wait for the run or for other review agents. A thread that works gets it between two steps
  (`soon` in the queue of `Thread.ts`), and an agent that cannot take a message then gets it as its next turn.
- `told` holds what was sent, so the result at the end sends only failures that are new. One run is one round.
- The card says "1 failed, still checking" (`Review.failing`), and a merge counts the failure already.
- A message that did not reach the thread is kept (`review-ask:`) and sent again until the thread has it.
- When the run ends early, the failure stays. The next run gets it with the last full result. With no full result
  yet, it plays all scenarios (`partial`).

The review itself ends with the result (`Reviews.submit`), and not with the reviewer's turn. `proof_submit` and
`review_submit` also end that turn (`lib/EndTurn.ts`).

A new run can start while the old one still gives its result. So the proof names its commit, and the review
refuses it for another one. The end of a turn names its round (`round` of `Changed`): only the end of the
newest round can end the review.

**What it gives.** `proof_submit` takes one result for each scenario: passed, failed, or
blocked (it could not run, which is never a pass). The server refuses a result that

- leaves out a scenario of the list, which the thread reads from git at the start of the turn
  and keeps outside the workspace (a [smaller check](#how-much-it-checks) may),
- leaves out a scenario that failed in an earlier round, or one of its own that could not run then,
- says passed or failed with no output and no screenshot,
- has no screenshot when the change touches files of a page, and does not say why, or
- comes from a checkout that is at another commit.

**What keeps it fast.** In 17 rounds on this repository (2026-12-24), the median round took 10
minutes and the longest 33. The model had about 20% of that time, and commands had the rest. So:

- It starts from the project's [ready workspace](architecture.md#ready-workspace), as a worker does.
- It does not run again what the repository's checks run for the same commit, such as all tests or
  all scripted flows. The checks and the proof stand side by side.
- The code before the change, in `/tmp/before`, stays for the next round with what was built there.
- A turn that another `Thread` object takes over, which happens after about 15 minutes, goes on in
  the workspace as it is. The commit is shown once for each turn (`showReviewed` in `Thread.ts`).
- A run has 5 minutes (`RUN_MS`). Then its turn ends, and it gets one more to give what it has
  (`hurryText`): what it did not get to is `blocked`. After 2 minutes more with no result, Farstep ends the
  run (`keepTime` in `lib/Reviews.ts`), and the card says so. The time counts from the start of the review,
  with the start of the workspace.
- It writes 1 to 4 scenarios (the server takes up to 8), and is told to stop after about 25 commands.
- It builds no stand-in for a service or a platform. What needs one is `blocked`.
- It runs again only for [what is new](#when-the-verifier-runs-again).
- A project that compiles for minutes can build ahead with `.farstep/prebuild.sh`
  ([ready workspace](architecture.md#ready-workspace)). The verifier then builds only what changed. For
  the Mac app of this repository that is seconds in place of 6 minutes (2026-12-26).
- A trial of these rules on change 375, with the builds and the browser in place, took 3.5 minutes for the web
  app and the Mac app (2026-12-26, one run by a subagent, not on a deployment).
- It gives commands a time limit. In two rounds one command took 7 and 11 minutes, with the same load
  all the time, as one that hangs.

**With a preview.** When the project deploys previews ([checks.md](checks.md)), the verifier
can use the one of its change, for example for a scenario that needs a test key. `preview_read`
gives it an address only when the preview serves the exact commit that it checks. `app_errors`
gives it the errors of that preview, never those of production. The result does not depend on a
preview: with none, the verifier uses the checkout.

**What it is about.** One commit. `proofState(reviews, { repository, head }, now)` in the contract says what a
change can show for itself, and only `passed` is proof. A new commit makes it `old`, until the result
is kept for it or a new run ends.

**What it may do.** It has a shell and the browser, the environment variables of the project,
and its setup script when the change is to the project's first repository. It has no secrets, no push, no merge and no web search, and it can save
only its own screenshots into the project's files. Software that needs a secret to start
gives `blocked`.

The verifier is a model: it can misread a page. Its thread shows each command that it ran.

**How good it is.** `scripts/verify-eval.ts` gives it changes with one planted fault, and right
changes that it must not refuse. It uses the same prompt, rules and browser. The apps are a small
web app, a command, a library, and this repository.

With DeepSeek V4.1 Flash (2026-12-23) and the rules as they are now:

| Changes                               | Faults found | Right changes refused | One check             |
| ------------------------------------- | ------------ | --------------------- | --------------------- |
| 14 to the small apps                  | 7 of 7       | 0 of 7                | $0.014, 20 s to 3 min |
| 6 to this repository, a large web app | 3 of 3       | 0 of 3                | $0.07, about 5 min    |

These are small numbers, from planted faults, and two rules came from what earlier runs did wrong:
a refusal for an input that nobody gives, and no result at all because it played each of this
repository's 24 acceptance checks for a change to one field. A run before those rules found 15 of
15 faults in the small apps. A model with a higher price for each token costs more in the same
proportion.

It runs on the model of the project's threads. Ask for another one in the project chat.

## How much it checks

The verifier decides for each commit, before it starts anything. The author has no say in it, and there is
no setting. Farstep decides only that nothing runs for documents, tests and settings of tools
(`nothingToRun`).

| Level         | When                                                                | What the card says         |
| ------------- | ------------------------------------------------------------------- | -------------------------- |
| Nothing       | Only documents, tests or settings of tools                          | "Skipped: nothing to run"  |
| Read only     | The diff or the author's pictures show that it is right             | "Change read, app not run" |
| A smaller run | One test, command, request or small program shows all that can fail | "2 passed, app not run"    |
| The app       | It can fail in what a person does or sees, or where parts meet      | "4 passed"                 |

**How it decides.** `chooseText` in `lib/Acceptance.ts` asks for the smallest check that would show a fault,
and for a larger one when that leaves a real question open. In a trial on five past changes of this
repository (2026-12-26, one subagent, only the choice, with almost this text), it read one, took one command for two, and took the
app for the two that changed how something looks. Before 2026-12-26 the server allowed a smaller check only by paths, size
and pictures. Those rules are gone: a path or a number of lines does not say what can go wrong.

**What the server still holds.** The verifier gives the reason in `app_not_run`, and the review shows it with
the number of acceptance checks that were not played. `Review.noApp` says that the app did not run: `change`
when it never ran for this change, `newest` when it ran for an earlier commit ("4 passed, app not run
again"). A smaller check

- plays the acceptance checks that the change adds,
- gives a new result for each scenario that failed or could not run before,
- holds up no merge, and is no proof (`proofState` says `none`), and
- does not change the notes on how to run the project.

After smaller checks only, the first run of the app is about the whole change, and not only what is new.

**When the app always runs.**

- A person pressed **Check that it works** or **Check again**. When an agent calls `change_review`, the verifier decides.
- The merge rule needs proof. Then the app stays off only when nothing of the author's is new.
- The files of the change could not be read.

**The short check plan is gone.** In December 2026 the verifier first played a short plan and then its
usual check, to compare the two. After 14 changes the plans had taken 104 minutes and the usual checks 74
minutes more. The plans missed a failure in 2 changes and found one in 4. So the plan did not replace the
usual check, and doing both made each run longer.

## Merge

`change_merge` refuses while a scenario failed or a high finding is open (`mergeProblem`). While a review runs, the merge queue waits for it. The
owner's Merge button always works; the card says what is open. While a review runs it says **Merge when
verified** and waits too, with **Merge now** in a menu ([merging.md](merging.md#merge-when-verified)). The merge queue waits for a review
that runs, and leaves a change with a failed scenario or an open high finding to the owner. A merge
rule can also need proof ([merging.md](merging.md)).

## The result on the pull request

When a review ends, its result goes on the pull request (merge request) as one comment for each
agent, and later rounds change that comment (`lib/ReviewComment.ts`). A review that crashed writes
none.

- The comment has the count, and each scenario with its result. It never has output, screenshots or
  addresses. On a public repository it also leaves out notes, summary, findings and the names of
  failed scenarios (it says how many), because they can tell of a weakness that is still open. They are on the change's card in Farstep.
- It carries the mark of Farstep's own comments, so auto-fix does not handle the findings twice.
- It is written as the thread's agent. When writes to the Git host are off or ask first, there is none.

A change can merge before its review ends, because a person's yes does not wait for it. The verifier
then stops, and an agent that reads goes on. If that one finds a serious problem, the project chat hears it ([project-news.md](project-news.md)).

## Limits

- Only changes of Farstep threads. Pull requests that other people open are not reviewed.
- There is no GitHub check, and findings are not on their lines in the pull request.
- A review that has no result after an hour counts as lost and holds nothing up. The verifier ends sooner.
- Reviews use the project's model and credentials, so each commit of a change costs tokens.
  Runs of a reviewer are in the project's spend.

Code: `packages/contract/src/ReviewAgent.ts`, `packages/server/src/lib/Acceptance.ts`, `packages/server/src/lib/ReviewAgents.ts`,
`packages/server/src/lib/Reviews.ts`, `packages/web/src/components/ReviewAgents.ts`,
`native/mac/src/reviews.rs` and `native/mac/src/ui/reviews.rs`.
