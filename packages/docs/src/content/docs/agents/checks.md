---
title: Checks and deploys
description: Run tests on code stored in Farstep, and choose what a deploy runs.
---

Code that is [stored in Farstep](/use/review/#code-stored-in-farstep) can run its checks and deploys there too. Code on GitHub keeps its checks on GitHub, but Farstep can deploy it.

With no setup, Farstep reads `package.json`. It installs with your package manager, then runs the `lint`, `typecheck`, `test` and `build` scripts that exist.

## Write your own steps

Add `.farstep/ci.ts` to the repository. It has a list of actions, and each action says which events start it. A deploy is an action too:

```ts
const install = (ci) =>
  ci.runner({
    name: "install",
    command: "bun install --frozen-lockfile",
    cache: { inputs: ["bun.lock", "package.json"] },
  });

export default {
  checks: {
    on: "push",
    run: async (ci) => {
      const installed = await install(ci);

      await Promise.all([
        installed.runner({ name: "lint", command: "bun run lint" }),
        installed.runner({ name: "test", command: "bun test" }),
      ]);
    },
  },
  deploy: {
    on: "merge",
    run: async (ci) => {
      const installed = await install(ci);

      await installed.runner({ name: "ship", command: "bunx wrangler deploy", deploy: true });
    },
  },
};
```

- `on` is one event or a list of events. An action with no `on` runs only when you start it.
- Actions run in the order of the file. When one fails, the later ones do not start.
- `ci.runner` starts a step from a clean checkout. `runner` on a result starts from the files that step left.
- Steps in one `Promise.all` run at the same time. When a step fails, the steps after it do not run.
- `ci.event`, `ci.branch`, `ci.defaultBranch`, `ci.sha` and `ci.repository` describe the commit.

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

## Events

| Event   | When it happens                                                                 |
| ------- | ------------------------------------------------------------------------------- |
| `push`  | A thread pushes its branch at the end of a turn, or you merge a change          |
| `merge` | You merge a change into the default branch. Actions on `push` run then as well. |

These two events run steps. For all other events, see [React to other events](#react-to-other-events).

For a change that is not merged, the action named `deploy` runs too, and deploys a [preview](/connect/cloudflare/#previews). Its steps then have names such as **preview / ship**.

For code on GitHub, Farstep acts on merges and previews only, and only if [deploys are on](/connect/cloudflare/) for the project.

You can also run any action yourself: press its **Run** button on the checks page.

## React to other events

An action can also listen to what happens in your project: an opened issue, a new commit on a change, a finished review, an error in production. Your code then sets a check, starts an agent or opens an issue. This works for each repository of a project, also for one on GitHub.

```ts
export default {
  // A change that touches the database needs a note about the migration.
  migration: {
    on: ["change.opened", "change.updated"],
    run: async (e) => {
      const ok = !/database/i.test(e.title) || /migration/i.test(e.text);

      await e.check({
        name: "Migration note",
        state: ok ? "passed" : "failed",
        text: "Say in the report how the data moves.",
      });
    },
  },
  triage: {
    on: "production.error",
    run: async (e) => {
      await e.agent({ title: `Find the cause: ${e.title}`, prompt: "Reproduce the error first." });
    },
  },
};
```

| Call                             | What it does                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `e.check({ name, state, text })` | Sets a check on the change that the event is about. `state` is `pending`, `passed` or `failed`.                                   |
| `e.agent({ title, prompt, to })` | Gives an agent work. `to` is `thread` (a new thread), `chat` (the project chat) or `author` (the thread that the event is about). |
| `e.issue({ title, body })`       | Opens an issue in the project.                                                                                                    |

`e.event`, `e.title`, `e.text`, `e.url`, `e.thread`, `e.repository`, `e.defaultBranch` and `e.facts` say what happened. `e.facts` can have the branch, the commit and more.

The events are `issue.opened`, `issue.closed`, `thread.started`, `thread.finished`, `thread.waiting`, `change.opened`, `change.updated`, `change.conflict`, `change.merged`, `change.closed`, `checks.passed`, `checks.failed`, `review.finished`, `deploy.finished`, `deploy.failed`, `preview.ready`, `preview.failed`, `workflow.finished` and `production.error`. [Automations](/use/automations/#events) says when each one happens.

- **Checks.** A failed or pending check holds a merge, and a failed one goes to the thread that made the change. A check stays until your code sets it again. A passed check never takes the place of your other checks.
- **New commits.** When an action listens to `change.updated`, a change waits until the action ran for its newest commit. An action that throws an error counts as a failed check.
- **The default branch counts.** Farstep reads the file there, so a change cannot loosen its own check. A new file works about a minute after its merge.
- **What the code can reach.** It has no network, no files and no secrets. It can make 10 calls and run for 10 seconds.
- **People outside your team.** Their issues and pull requests start nothing, unless the action has `outside: true` beside `on`.
- **Limits.** Agents and issues that your code starts have the [limits of automations](/use/automations/#limits).

**Project settings > General** lists each action with its last run, and a switch to turn it off. Do not mix these events with `push` or `merge` in one action.

Farstep does not see a push from your own machine, so run the action yourself after one. To open the checks page, go to **Project settings > General**, find the repository and press **Checks**.

**Merge** and the [merge rule](/use/review/#let-finished-changes-merge-by-themselves) wait for the checks. A check that failed already does not stop **Merge** on the thread's card, so look at the card before you press it.

## What agents do with the results

- **Checks fail on a change:** the thread gets the output and fixes the cause. After three tries it stops and asks you. To turn this off, use **Auto-fix** on the thread's card.
- **Checks or a deploy fail after a merge:** the project chat tells you, and can start a thread to fix it.
- **A deploy works:** the project chat shows the live address.
- **A thread has work to do after the deploy:** it waits for the merge and the deploy, and then goes on by itself. The list of threads says "Waiting for the deploy", with the time so far and, from the second deploy on, about how long is left.

## Deploy to Cloudflare

First [connect a Cloudflare account](/connect/cloudflare/), one time for all projects. A deploy step then gets the token from the proxy, and never holds it.

A project that must deploy to a different account can use its own token. Leave its deploys **Off**, open **Project settings > Environment** and add a network secret with the host `api.cloudflare.com`, the header `authorization` and the template `Bearer {secret}`.

## Limits

A pipeline can run for 60 minutes and have 40 steps. Farstep keeps the last 50 pipelines of each repository. A step's log shows when the step ends.
