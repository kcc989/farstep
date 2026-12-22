# Repositories stored in Farstep

A project's code can live on GitHub or in the deployment itself. A stored
repository is a git repository in Cloudflare Artifacts, in the namespace
`<name>-code` (`farstep-code` by default). It needs no GitHub account or App.

## Add one

New project > **In Farstep** makes new code with the project. Its name follows the
project's name until you change it. A name that Farstep already stores is refused
there, so two projects do not share code by accident.

For a project that exists: Context > Repositories > +, or Project settings > Repositories > Add repository.
Pick **Store in Farstep** and give a name (lower-case letters, digits, `.`, `_`,
`-`). Optional: a public https git URL to import. Without an import the
repository starts with one commit (a README) on `main`.

A name that exists already is added as it is, so two projects can use one
repository. Remove takes the repository off the project; the code stays.

## How threads use it

- Workspaces clone `http://code.farstep.internal/<name>.git`. The egress proxy
  answers that host: it checks that the repository is in the thread's project,
  puts a short-lived Artifacts token on the request and sends it on. No token
  enters a container.
- An agent can push any branch but the default one. The proxy reads the ref
  updates at the start of each push and refuses one that names the default
  branch. Only the thread's own steps (with its system key) move it.
- At the end of a worker turn the thread pushes its branch and records a
  **change request**: commits, files, lines and the diff against the default
  branch. It takes the place of a pull request.
- The thread shows a change card. **View changes** opens the diff. **Merge**
  (or `/land`) squashes the branch into the default branch from a fresh clone,
  pushes it, deletes the branch and resolves the thread. A change that does not
  merge cleanly goes back to you with the reason.

## Use it from your machine

Project settings > Repositories > **Clone** gives a `git clone` command with a
token that reads and pushes for one hour. You can push to the default branch.

## Limits

- Cloudflare Artifacts: 1 GB for each repository, 32 MiB for each file, 64 MiB
  for each push. Import takes public https remotes only.
- Checks and deploys: see `checks.md`. Issues: see `issues.md`. No reviews for stored
  repositories yet. Auto-fix needs a GitHub pull request.
- The saved diff is cut at 300 kB.
- No repository browser in the app yet.

Code: `packages/server/src/lib/CodeRepo.ts`, the `codeHost` handler in
`packages/server/src/Api.ts`, `readChange` and `landChange` in
`packages/server/src/Thread.ts`.
