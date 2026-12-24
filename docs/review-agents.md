# Review agents

A review agent reads the change of a thread and reports findings. It changes no code. The
idea is from entire.io: agents that review and agents that fix are apart, and work until the
change is good.

One of them, the **Verifier**, does not read the change but runs it: see
[Proof that a change works](#proof-that-a-change-works).

A project starts with three that read, all off: **Code review**, **Slop** and **Security**. The
owner turns them on, edits them and adds more in Project settings, up to 8 in all. With none on,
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

- It has read tools only (the verifier also has a shell): no shell, no edits, no web.
- It gets no project secrets and no environment variables. `Egress` refuses a push and every
  change on GitHub. In the Antigravity CLI, a hook refuses the tools that are off
  ([auto mode](auto-mode.md)). That page also says how the verifier's shell is checked.
- It does not load `.claude` settings or MCP servers of the repository.
- `REVIEW.md`, the owner's rules, comes from the default branch, never from the change. So do
  `PRODUCT.md`, `DESIGN.md` and `SECURITY.md` (at the root or in `docs/`), the owner's principles.
- It reports only through the tool `review_submit`, which checks the paths, lines and ids.

## Proof that a change works

A report is the author's own word. The verifier is a second agent that starts the software at
the exact commit, uses it like a person, and keeps what it saw. Every project has this one
agent, off at first. **Check that it works** on a change's card runs it once. It uses the same
loop as the reviewers: a failed scenario goes back to the author, at most 3 rounds.

**What it plays.** Three lists, and each result says which one it comes from:

- `project`: acceptance checks, in `.farstep/acceptance/*.md` on the default branch. Each `## `
  heading is one scenario, and the text below it says what a person does and must see. A file
  with no such heading is one scenario. At most 40 scenarios and 100 KB for a run.
- `change`: new scenarios that the change adds. A scenario that the change edits or removes is
  played as the default branch has it, so an author cannot weaken its own judge.
- `task`: up to 8 that the verifier writes from the task when the checks do not cover it. They
  come back in every round. **Keep as an acceptance check** asks the thread to add one to the
  repository.

**What it gives.** `proof_submit` takes one result for each scenario: passed, failed, or
blocked (it could not run, which is never a pass). The server refuses a result that

- leaves out a scenario of the list, which the thread reads from git at the start of the turn
  and keeps outside the workspace,
- leaves out a scenario that the verifier wrote in an earlier round,
- says passed or failed with no output and no screenshot, or
- comes from a checkout that is at another commit.

**With a preview.** When the project deploys previews ([checks.md](checks.md)), the verifier
can use the one of its change, for example for a scenario that needs a test key. `preview_read`
gives it an address only when the preview serves the exact commit that it checks. `app_errors`
gives it the errors of that preview, never those of production. The result does not depend on a
preview: with none, the verifier uses the checkout.

**What it is about.** One commit. `proofState(reviews, { repository, head }, now)` in the contract says what a
change can show for itself, and only `passed` is proof. A new commit makes it `old`, also when
only newer work of the base came in.

**What it may do.** It has a shell and the browser, the environment variables of the project,
and its setup script when the change is to the project's first repository. It has no secrets, no push, no merge and no web search, and it can save
only its own screenshots into the project's files. Software that needs a secret to start
gives `blocked`.

The verifier is a model: it can misread a page. Its thread shows each command that it ran. The
model matters. In a trial on a small web app with a planted fault, GLM 5.3 used the browser and
found it in its one run, and gpt-oss-120b called the change good in both of its runs. Give the
verifier a strong model.

## Merge

`change_merge` refuses while a scenario failed, a high finding is open or a review runs (`mergeProblem`). The
owner's Merge button always works; the card says what is open. The merge queue waits for a review
that runs, and leaves a change with a failed scenario or an open high finding to the owner. A merge
rule can also need proof ([merging.md](merging.md)).

## Limits

- Only changes of Farstep threads. Pull requests that other people open are not reviewed.
- Findings are not posted on GitHub, and there is no GitHub check.
- A review that has no result after an hour counts as lost and holds nothing up.
- Reviews use the project's model and credentials, so each commit of a change costs tokens.
  Runs of a reviewer are in the project's spend.

Code: `packages/contract/src/ReviewAgent.ts`, `packages/server/src/lib/Acceptance.ts`, `packages/server/src/lib/ReviewAgents.ts`,
`packages/server/src/lib/Reviews.ts`, `packages/web/src/components/ReviewAgents.ts`,
`native/mac/src/reviews.rs` and `native/mac/src/ui/reviews.rs`.
