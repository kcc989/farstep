---
title: Checks and deploys
description: Run tests on code stored in Farstep, and choose what a deploy runs.
---

Code that is [stored in Farstep](/use/review/#code-stored-in-farstep) can run its checks and deploys there too. Code on GitHub keeps its checks on GitHub, but Farstep can deploy it.

With no setup, Farstep reads `package.json`. It installs with your package manager, then runs the `lint`, `typecheck`, `test` and `build` scripts that exist.

## Write your own steps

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

- `ci.runner` starts a step from a clean checkout. `runner` on a result starts from the files that step left.
- Steps in one `Promise.all` run at the same time. When a step fails, the steps after it do not run.
- `ci.branch`, `ci.defaultBranch`, `ci.sha` and `ci.repository` describe the commit.

| Option           | What it does                                                   |
| ---------------- | -------------------------------------------------------------- |
| `name`           | The name of the check. Each step needs its own.                |
| `command`        | The shell command                                              |
| `cwd`            | A folder to run it in                                          |
| `env`            | Plain values. Do not put a secret here.                        |
| `cache.inputs`   | Files to watch. If none changed, Farstep uses the last result. |
| `config.timeout` | Milliseconds. The default is 15 minutes and the most is 30.    |
| `deploy`         | `true` for a deploy step. It runs only on the default branch.  |

The file cannot import other files or packages. A step has Node, npm, bun and git.

## When checks run

- A thread pushes its branch at the end of a turn.
- You merge a change into the default branch.
- You press **Run checks** on the checks page.

Farstep does not see a push from your own machine, so press **Run checks** after one. To open the checks page, go to **Project settings > General**, find the repository and press **Checks**.

A failed check does not stop a merge. Look at the thread's card before you merge.

## Deploy to Cloudflare

First [connect a Cloudflare account](/connect/cloudflare/), one time for all projects. A deploy step then gets the token from the proxy, and never holds it.

A project that must deploy to a different account can use its own token. Leave its deploys **Off**, open **Project settings > Environment** and add a network secret with the host `api.cloudflare.com`, the header `authorization` and the template `Bearer {secret}`.

## Limits

A pipeline can run for 60 minutes and have 40 steps. Farstep keeps the last 50 pipelines of each repository. A step's log shows when the step ends.
