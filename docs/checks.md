# Checks and deploys for stored repositories

A repository stored in Farstep (see `code-repos.md`) gets its checks and its
deploy from Farstep too. One pass over one commit is a **pipeline**: an optional
setup step, the checks, and an optional deploy.

## Set it up

Add `.farstep/ci.json` to the repository:

```json
{
  "setup": "npm ci",
  "checks": [
    { "name": "lint", "run": "npm run lint" },
    { "name": "test", "run": "npm test" }
  ],
  "deploy": { "run": "npx wrangler deploy", "branch": "main" },
  "env": { "NODE_ENV": "test" }
}
```

- `setup` runs first. If it fails, nothing else runs.
- Every check runs, in order, so one pipeline shows every failure.
- `deploy` runs only on a push to its branch (the default branch when `branch`
  is not given), and only when setup and every check passed.
- `env` holds plain values. Do not put a secret there.

With no file, Farstep reads `package.json`: the `lint`, `typecheck`, `test` and
`build` scripts become checks, and the lockfile picks the package manager
(bun, pnpm, yarn or npm). With no file and no such script, the commit has no
checks.

## When a pipeline starts

- A thread pushes its branch (the end of a worker turn).
- A change is merged: the push to the default branch.
- **Run checks** on the Checks page (Project settings > Repositories > Checks):
  the tip of the default branch.

A push from your own machine with the Clone command goes to Cloudflare
Artifacts directly, so Farstep does not see it. Use Run checks after it.

A repository runs one pipeline at a time. A newer push to a branch cancels the
pipelines of that branch that still wait.

## Deploy to Cloudflare

The deploy command runs in the same container, with no token in it. To let it
reach your Cloudflare account, open the project's environment and:

1. Add a network secret: host `api.cloudflare.com`, header `authorization`,
   template `Bearer {secret}`, value: a Cloudflare API token that can edit
   Workers (and what else the project deploys).
2. Make sure `api.cloudflare.com` is in the allowed hosts.
3. If the token reaches more than one account, set `CLOUDFLARE_ACCOUNT_ID` in
   `env` in `.farstep/ci.json`.

The deploy step sets `CLOUDFLARE_API_TOKEN` to a placeholder, so wrangler does
not ask for a login. The egress proxy puts the real token on the request after
it left the container.

## How it runs

- One `Pipeline` Durable Object for each repository holds the queue, the last
  50 pipelines and their logs (the last 256 kB of each step).
- A pipeline runs in a workspace container (the image threads use: Node 22,
  npm, git). It has no direct internet. git and every request go through the
  egress proxy with the network rules and secrets of the project the push came
  from.
- A step can run 20 minutes, a pipeline 45 minutes.
- Steps see `CI=true`, `FARSTEP_SHA`, `FARSTEP_BRANCH` and `FARSTEP_REPOSITORY`.

## What clients read

Checks belong to a commit. `GetChecks` and `ListChecks` give a `CheckSummary`
for a repository name and a sha (`none`, `pending`, `success`, `failure`, and
one row for each step). `ListPipelines`, `GetPipeline` and `GetPipelineLog`
give the pipelines and logs. The web component `checksBlock` draws a summary.

## Limits

- A check on a thread's branch runs with the same network secrets as the
  deploy. A secret for `api.cloudflare.com` is as open to a branch's check
  script as it is to an agent in a thread of that project today.
- No cache of installed packages between pipelines yet.
- No pipeline for a push that does not go through Farstep (see above).
- A failed check does not block Merge and does not start a fix by the thread.
- The Mac app has no Checks page.

Code: `packages/contract/src/Checks.ts`, `packages/server/src/lib/Checks.ts`
(plan, scripts, state), `packages/server/src/Pipeline.ts` (the Durable Object),
the `codeHost` handler in `packages/server/src/Api.ts` (start on push),
`packages/web/src/components/Checks.ts`.
