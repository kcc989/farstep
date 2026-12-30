# Repositories stored in Farstep

A project's code can live on GitHub or in the deployment itself. A stored
repository is a git repository in Cloudflare Artifacts, in the namespace
`<name>-code` (`farstep-code` by default). A stage other than `prod` has its own,
`<name>-code-<stage>`, so a test never touches the code of production.
It needs no GitHub account or App.

## Add one

New project > **In Farstep** makes new code with the project. Its name follows the
project's name until you change it. A name that Farstep already stores is refused
there, so two projects do not share code by accident.

For a project that exists: Context > Repositories > +, or Project settings > General > Repositories > Add repository.
Pick **Store in Farstep** and give a name (lower-case letters, digits, `.`, `_`,
`-`). Optional: a public https git URL to import. Without an import the
repository starts with one commit (a README) on `main`.

A name that exists already is added as it is, so two projects can use one
repository. Remove takes the repository off the project; the code stays.

## How threads use it

Each worker thread works in **its own copy** of the repository: an Artifacts
fork. This is Cloudflare's practice for Artifacts (one repository for each unit
of agent work, forked from a baseline; branches only for people who share one
lifecycle). The project's repository changes only when you merge.

- The copy is stored as `<name>--<thread id>`. It takes a few seconds, so the
  thread asks for it at its first message, while the workspace boots (the job `copy`
  only starts the request, so the turn does not wait for it).
- In the workspace, `origin` is the copy
  (`http://code.farstep.internal/fork/<thread>/<name>.git`) and `base` is the
  project's repository (`http://code.farstep.internal/<name>.git`). The egress
  proxy answers both: it checks that the repository is in the thread's project,
  puts a short-lived Artifacts token on the request and sends it on. No token
  enters a container.
- Only the thread itself can push to its copy. Other threads and pipelines of
  the project can read it. Nothing an agent does reaches the project's
  repository: only Farstep's own merge writes it, from a container that no agent uses (`Merges.ts`).
- Artifacts does not keep a copy up to date, so the thread does. When a turn
  starts and when it ends, newer work on the default branch of `base` is merged
  into the thread's branch, if nothing is uncommitted and it merges cleanly. The
  thread shows "Took in 2 new commits from main."
- The change says how it stands (`baseState`): `current`, `behind` (another
  change was merged since; the merge puts the two together) or `conflict`. A
  push from your machine is seen at the next turn or at the merge.
- At the end of a worker turn the thread pushes its branch to its copy and
  records a **change request**: commits, files, lines and the diff against the
  default branch of the repository. It takes the place of a pull request.
- A change request has a **number** (`ChangeRequest.number`), from the same count as the
  project's issues (`nextNumber` in `Project.ts`). The thread asks for it when it records the
  change; work after a merge is a new change with a new number. A change from before this gets
  its number when someone opens its thread. Agents can name a change by it (`#12`).
- A thread has its branch in every repository of its project (`lib/WorkTree.ts`).
  At the end of a turn each one with commits gets its own change: a pull request
  or a change request. `ThreadSummary.changes` lists them; read it with
  `changesOf`. The copy of a repository beside the first one is made at the first
  push, so a repository that the thread only reads costs nothing.
- The thread's tab **Pull requests** (**Change request** for a stored repository) shows the change: its title
  and state, a card with **Merge** and the checks, then its description, commits and files. The chip over the
  message box has the number and one status, and **Merge** is next to it while you can press it. The chip
  opens that tab. **Review changes** opens the diff. **Merge**
  (or `/land`) makes a fresh clone of the repository, fetches the branch from
  the copy, puts it into the default branch (as one commit, or by the project's merge method, which
  the owner sets in the project chat), pushes, removes the copy and
  resolves the thread. A change that does not merge cleanly goes back to its
  agent, up to three times, and then merges by itself. You are asked again only when it is
  substantially different ([merging.md](merging.md)).
  Nothing reaches the repository before that.
- A push to a copy starts a pipeline that reads the commit from the copy. It
  never deploys; only the default branch of the repository deploys. A merge or a
  delete ends the live pipelines of the copy (Cancelled, not Failed) before the
  copy goes.
- A thread forked from another thread starts from that thread's branch, read
  from that thread's copy.
- Deleting a thread or a project removes the copies.

`bun scripts/acceptance.ts copies` tests all of this on a real deployment, with
no model ([test deployments](test-deployments.md) run it).

Threads made before the copies pushed branches to the repository itself. They
keep working: a checkout that exists goes on as it was (an agent's push to the
default branch is still refused there), a new checkout finds the old branch in
the repository, and the merge takes the branch from wherever it is.

## Use it from your machine

Project settings > General > Repositories > **Clone** gives a `git clone` command with a
token that reads and pushes for one hour. You can push to the default branch.

## Limits

- Cloudflare Artifacts: 1 GB for each repository, 32 MiB for each file, 64 MiB
  for each push. Import takes public https remotes only.
- Checks and deploys: see `checks.md`. Issues: see `issues.md`. Reviews: see
  `review-agents.md`. Auto-fix reads only failed
  checks here, because review comments need a Git host.
- The saved diff is cut at 300 kB.
- No repository browser in the app yet.

Code: `packages/server/src/lib/CodeRepo.ts`, the `codeHost` handler in
`packages/server/src/Api.ts`, `readDiff` and `mergeStored` in
`packages/server/src/Thread.ts`.
