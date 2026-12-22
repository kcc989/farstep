# Checks and deploys

A repository stored in Farstep (see `code-repos.md`) gets its checks and its
deploy from Farstep too. One pass over one commit is a **pipeline**. Pipelines
run on Cloudflare's CI SDK (`@cloudflare/ci`): a Workflow, and one fresh sandbox
for each step.

## Set it up

Add `.farstep/ci.ts` to the repository:

```ts
export default async function build(ci) {
  const installed = await ci.runner({
    name: "install",
    command: "bun install --frozen-lockfile",
    cache: { inputs: ["bun.lock", "package.json"] },
  });

  await Promise.all([
    installed.runner({ name: "lint", command: "bun run lint" }),
    installed.runner({ name: "test", command: "bun test" }),
  ]);

  await installed.runner({
    name: "deploy",
    command: "bunx wrangler deploy",
    deploy: true,
  });
}
```

- `ci.runner` starts a step from a clean checkout and waits for it. `runner` on
  its result starts a step from the workspace that step left.
- Steps in one `Promise.all` run side by side. A step that fails throws, so the
  code after it does not run.
- `ci.branch`, `ci.defaultBranch`, `ci.sha` and `ci.repository` name the commit.

The options of a step:

| Option           | What it does                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `name`           | The name of the check. Each step needs its own.                              |
| `command`        | The shell command.                                                           |
| `cwd`            | A folder in the repository to run it in.                                     |
| `env`            | Plain values. Do not put a secret there.                                     |
| `cache.inputs`   | Files (globs). When none of them changed, the last result is used instead.   |
| `config.timeout` | Milliseconds. 15 minutes when not given, 30 minutes at most.                 |
| `deploy`         | A deploy step. It runs only on the default branch, and is skipped on others. |

The file must stand alone: it cannot import another file or a package. Types are
taken out, not checked.

With no file, Farstep reads `package.json`: it installs with the package manager
of the lockfile (bun, pnpm, yarn or npm), and the `lint`, `typecheck`, `test` and
`build` scripts become checks. With no file and no such script, the commit has no
checks.

## When a pipeline starts

- A thread pushes its branch (the end of a worker turn).
- A change is merged: the push to the default branch.
- A pull request on GitHub is merged, in a project that deploys after each merge.
- **Deploy** in Project settings > Deploys, or on the Checks page.
- **Run checks** on the Checks page (Project settings > Repositories > Checks):
  the tip of the default branch.

A push from your own machine with the Clone command goes to Cloudflare
Artifacts directly, so Farstep does not see it. Use Run checks after it.

A newer push to a branch cancels the older pipelines of that branch. On the
default branch, pipelines take turns, so an older deploy never ends after a
newer one.

## Deploy to Cloudflare

The account is a setting of the deployment, not of a project. An admin connects
it once: in the welcome flow, step **Choose where projects deploy**, or later in
Settings > Integrations > Cloudflare. **Create a token on Cloudflare** opens
Cloudflare's form for an account token with the permissions filled in
(`CLOUDFLARE_TOKEN_URL`). Farstep checks that the token works for Workers in the
account, and keeps it sealed in the first space's `Owner` Durable Object.

Then each project says when it deploys, in Project settings > Deploys:

| Mode                | What deploys                                                   |
| ------------------- | -------------------------------------------------------------- |
| Off (the default)   | Nothing uses the account                                       |
| When I press Deploy | The tip of the default branch, when a person presses Deploy    |
| After each merge    | Also each merge to the default branch, after its checks passed |

It works for repositories stored in Farstep and for repositories on GitHub. For
GitHub, the App's `pull_request` webhook tells Farstep about a merge, and the
sandbox clones through the egress proxy. Farstep runs no checks on GitHub pull
requests: GitHub Actions does that. Other branches and a thread's copy never deploy.

What a deploy runs:

1. With `.farstep/ci.ts`: its steps with `deploy: true`, and nothing else.
2. Without that file: The `deploy` script of `package.json`, after the install and the checks.
3. Without that file and script: `npx wrangler deploy`, when the root has `wrangler.jsonc`, `wrangler.json` or
   `wrangler.toml`.

With no way to deploy, a pressed Deploy fails and says what to add.

The page shows how the last deploy went and where the project is live: the
workers.dev, pages.dev and custom addresses are read from what the deploy command
printed.

A sandbox never holds the token. A deploy step gets a placeholder as
`CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_ACCOUNT_ID`. The egress proxy puts the real
token on a request only when all of these are true: the request comes from a deploy
step, it goes to `api.cloudflare.com`, the project has deploys on, and it carries the
placeholder. Wrangler's own upload tokens for static assets pass as they are.

The older way still works while a project's mode is Off: a network secret in the
environment for host `api.cloudflare.com` (header `authorization`, template
`Bearer {secret}`). Use it when one project must deploy to a different account; set
`CLOUDFLARE_ACCOUNT_ID` in the step's `env` if its token reaches several.

## How it runs

- The `Ci` Worker (`packages/server/src/ci/worker.ts`) holds the SDK's Workflow
  and sandboxes. No route leads to it. The `Pipeline` Durable Object in the Api,
  one for each repository, keeps the queue, the last 50 pipelines and their logs
  (the last 28 kB of each step).
- The CI file runs in a Worker that is loaded for it (Worker Loader), with no
  network, no binding and 5 seconds of CPU time. The one thing it can do is to
  start steps. An endless loop in it ends that pipeline only.
- A sandbox has no direct internet. git and every request go through the egress
  proxy with the network rules and secrets of the project the push came from. The
  proxy knows a sandbox by its pipeline's own key, which works only while that
  pipeline is live and is never in the sandbox. A step cannot push code or change
  GitHub or Linear.
- The workspace a step leaves is saved in the `PipelineWorkspaces` bucket for
  the steps after it, and deleted after 8 days. The SDK saves it with R2 keys;
  Farstep makes it use the bucket's binding, so there are no keys to set.
- A command that fails is not run again. A sandbox that does not start is tried
  two more times.
- A pipeline can run 60 minutes and have 40 steps.
- Steps see `CI=true`. Steps without `cache` also see `FARSTEP_SHA`,
  `FARSTEP_BRANCH` and `FARSTEP_REPOSITORY`; a cached step does not, because its
  result is used for other commits.
- A sandbox has Node, npm, bun and git.

## What clients read

Checks belong to a commit. `GetChecks` and `ListChecks` give a `CheckSummary`
for a repository name and a sha (`none`, `pending`, `success`, `failure`, and
one row for each step). `ListPipelines`, `GetPipeline` and `GetPipelineLog`
give the pipelines and logs. The web component `checksBlock` draws a summary.

## Limits

- The log of a step appears when the step ends, not while it runs.
- `.git` is not in the workspace, so a step cannot run git commands on the history.
- No pipeline for a push that does not go through Farstep (see above).
- A failed check does not block Merge and does not start a fix by the thread.
- The Mac app has no Checks or Deploys page.

## Change the SDK's version

`@cloudflare/ci` pins `@cloudflare/sandbox`, and the image in
`packages/server/src/Ci.ts` must have the same version as that package. The types
in `packages/server/src/ci/sdk.d.ts` are a copy: check them too.

Code: `packages/contract/src/Checks.ts`, `packages/server/src/lib/Checks.ts`
(steps, state, what the two Workers tell each other),
`packages/server/src/lib/CloudflareAccount.ts` (the account, who may use the token),
`packages/server/src/Pipeline.ts` (the record), `packages/server/src/Ci.ts` and
`packages/server/src/ci/` (the Ci Worker), `ciCall` and `codeHost` in
`packages/server/src/Api.ts`, `packages/web/src/components/Checks.ts` and
`packages/web/src/components/Cloudflare.ts`.
