# Checks and deploys

A repository stored in Farstep (see `code-repos.md`) gets its checks and its
deploy from Farstep too. One pass over one commit is a **pipeline**. Pipelines
run on Cloudflare's CI SDK (`@cloudflare/ci`): a Workflow, and one fresh sandbox
for each step.

## Set it up

Farstep emits an event when something happens to a repository. `.farstep/ci.ts` has the
actions of the repository, and each one says which events start it. A deploy is an action
like the checks:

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

- `on` is one event or a list. An action with no `on` runs only by hand.
- One event starts one pipeline. Its actions run in the order of the file, and when one
  fails, the later ones do not start.
- Each action begins with a clean checkout. The log names its steps `<action> / <step>`.
- The file can also export one function in place of the object. It then runs on each event,
  and its deploy steps run after a merge.
- `ci.runner` starts a step from a clean checkout and waits for it. `runner` on
  its result starts a step from the workspace that step left.
- Steps in one `Promise.all` run side by side. A step that fails throws, so the
  code after it does not run.
- Steps cost time: each one starts a machine and loads the files. So put short commands together in one
  step, and give each install a `cache`. The same cached install in two actions runs once in a pipeline.
- `ci.event` (`push`, `merge` or `manual`), `ci.branch`, `ci.defaultBranch`, `ci.sha` and `ci.repository` name the commit.

The options of a step:

| Option           | What it does                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`           | The name of the check. Each step needs its own.                                                                    |
| `command`        | The shell command.                                                                                                 |
| `cwd`            | A folder in the repository to run it in.                                                                           |
| `env`            | Plain values. Do not put a secret there.                                                                           |
| `cache.inputs`   | Files (globs). When none of them changed, the last result is used instead.                                         |
| `config.timeout` | Milliseconds. 15 minutes when not given, 30 minutes at most.                                                       |
| `deploy`         | A deploy step: production on the default branch, a preview for a change (see Previews). Skipped on other branches. |

The file must stand alone: it cannot import another file or a package. Types are
taken out, not checked.

With no file, Farstep reads `package.json`: it installs with the package manager
of the lockfile (bun, pnpm, yarn or npm), and the `lint`, `typecheck`, `test` and
`build` scripts become checks. With no file and no such script, the commit has no
checks.

## What does not run again

**After a merge**, an action on `push` that passed on exactly the same files does not run again. The
merged commit shows its checks as passed, and the log of each says on which commit. The deploy then
starts at once.

- "The same files" is the tree hash of the commit. When `main` got other work since the checks, the merged
  commit has other files, and all runs.
- The result must be of the same project and at most 7 days old (`PASSED_MS`).
- An action runs again when it can do something else on `main`: it has a `deploy` step, it reads
  `ci.branch`, `ci.sha`, `ci.event` or `ci.defaultBranch`, or a command names `FARSTEP_BRANCH` or
  `FARSTEP_SHA`. Farstep does not see it when a script of the repository reads those two. Such an action
  belongs on `["push", "merge"]`: what listens to `merge` always runs.
- It works for a list of actions and for a repository with no CI file. A file that is one function always
  runs whole. So do GitHub repositories, because GitHub runs their checks.
- What a person starts by hand always runs.

The `Pipeline` object keeps which action passed on which tree (`ActionPassed`), gives the list to the
pipeline of a merge, and copies the checks into it (`ActionReused`).

**A step with `cache`** takes the workspace that the same command left, in any action and under any step
name, when its `inputs` did not change. A branch writes only its own cache and also reads the one of the
default branch, so a new change does not install the packages again. The default branch never reads the cache of
a change: its code could hide something in the packages, and production deploys from there. Two
repositories never share a cache (`cacheScopes` in `lib/Checks.ts`).

A saved workspace has what the commands made, and not the files of the commit. Each step gets those from its own
commit.

## The events

| Event   | When                                                                                                                         |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `push`  | A branch has new commits: a thread pushed (the end of a worker turn), or a merge                                             |
| `merge` | A change was merged into the default branch. Actions on `push` run too, in file order, unless they passed on the same files. |

A repository on GitHub gives only merges (the App's `pull_request` webhook), and only when
the project has deploys on. Its checks on pull requests stay on GitHub Actions.

By hand, any action runs on the tip of the default branch: the **Run** buttons on the Checks
page (Project settings > General, **Checks** beside a repository). Only that action runs. The buttons come
from the CI file as the last pipeline of the default branch read it.

To add an event: `LifecycleEvent` in the contract, the place that emits it (a `start` on the
`Pipeline` object), and which `on` values it matches in `ci/CiFile.ts`.

### Actions on other events

An action can also listen to the events of the project ([automations.md](automations.md)), on each
host. It gets no `runner`: its code runs alone and answers with calls (`agent`, `check`, `issue`).

1. `lib/AgentFiles.ts` reads the file of the default branch, with the agent files.
2. `refresh` in `lib/EventActions.ts` asks the Ci Worker which actions listen (`/listeners`), and makes one
   automation for each action and event (`Automation.file`). So the log, the switch, the chain and the
   limits are those of automations. A file that cannot be used keeps its old actions and holds changes.
3. `runCode` in `lib/Automations.ts` runs the code (`/react`) and then does the calls. The code itself
   can do nothing, so a second try of the same event does the same calls with the same request ids.
   Only agents and issues count for the limits.

**A check only makes a merge stricter.** `withActions` adds the checks to those of a commit. A passed one
does not turn "no checks" into "passed". `standing` asks for them again before a merge with no person,
because the queue can look at a merged commit that is not the change's own.

- A check belongs to the change, not to the commit, until the code sets it again. Else a new commit would
  take away what an action on `change.opened` found.
- The event of a commit can come before the thread knows that commit. The result then waits, and counts
  when the thread has it (`takeEarly`). A result of an older commit never counts for the newest one.
- An action on `change.opened` or `change.updated` that did not run for the change yet is a pending check.
  `checksOn` starts it when no event did, for a change that was open before the action came.
- The end of an action goes to the thread as the end of a pipeline (`Lifecycle.ofAction`), so auto-fix
  counts its tries together with those of the other checks.
- When Farstep itself cannot run the code, the check stays pending and the next look tries again.

A push from your own machine with the Clone command goes to Cloudflare
Artifacts directly, so Farstep does not see it. Run an action by hand after it.

A newer push to a branch cancels the older pipelines of that branch. On the
default branch, pipelines take turns, so an older deploy never ends after a
newer one. A queued merge or an action started by hand is not cancelled by a plain push.
A newer merge does cancel a queued one. A thread that waits for the deploy of the older merge then
waits for the newer deploy, which has both (`lib/DeployWait.ts`).

## What agents hear

When a pipeline ends, the `Pipeline` object tells its project (`pipelineEnded`), by alarm and
again until the project took it. `lib/Lifecycle.ts` decides what happens then:

| What ended                                          | Who hears it                                                                                                                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failed checks on the newest commit of a change      | The change's thread gets a turn with the failed step and the end of its output. After three fixes in a row that fail, it stops and asks the owner.                                |
| Failed actions after a merge                        | The project chat's agent gets a turn from an automation that every project has ([automations.md](automations.md)): it tells the owner, and starts a thread when the fix is clear. |
| A deploy that worked                                | The project chat shows a line with the live address. No turn runs.                                                                                                                |
| Cancelled, or started by hand on the default branch | Nobody, except the line for a deploy.                                                                                                                                             |

**The count of three.** Several sources tell of one commit: a pipeline, an action on an event, the Git host.
One that passed does not end the count, because another can fail on the same commit. The count starts again
at the first failure after a commit on which something passed and nothing failed (`afterChecks` in
`lib/AutoFix.ts`).

**A run by hand and the merge queue.** Checks that a person starts on the default branch do not change how a
merge went. A deploy by hand that runs one action of a list repairs a merge only when that same action
failed after it: it does not run the tests that failed. With no list of actions, a deploy by hand runs the
tests too, so it repairs all that failed here (`mainEnded` in `lib/MergeQueue.ts`). A pipeline can have several deploy steps, and one
that failed is a failed deploy (`deployed` in `lib/Checks.ts`).

**Auto-fix** on the thread's change card turns the first one off. It is on for every thread. For a
pull request on a Git host, the thread reads the host's own checks and comments every two minutes.

Agents learn how to write `.farstep/ci.ts` from the `Actions` part of their prompt, in projects
with a stored repository or with deploys on.

## Deploy to Cloudflare

The account is a setting of the deployment, not of a project. An admin connects
it once: in the welcome flow, step **Choose where projects deploy**, or later in
Settings > Tools > Cloudflare. **Create a token on Cloudflare** opens
Cloudflare's form for an account token with the permissions filled in
(`CLOUDFLARE_TOKEN_URL`). Farstep checks that the token works for Workers in the
account, and keeps it sealed in the `Vault` Worker, which also sends the deploy steps'
requests to Cloudflare ([trust-boundaries.md](trust-boundaries.md)). When the
person allows deploys in `bun run setup`, the installer makes the token instead
(`scripts/cloudflare-tokens.ts`), for the account Farstep runs in.

Then let the project use that account: the owner asks for it in the project chat ("put this live"),
the agent calls `settings_update` with `deploys: true`, and the owner answers a card. There is no page
for it. Project settings > General shows **Deploys** only while they are on, with **Turn off**
(`InForce.ts`, `ui/in_force.rs`). Turning deploys on only says that the project may use
the account. When it deploys is up to the actions. A step with `deploy: true` runs only on
the default branch. For a change it deploys a preview.

Without a CI file, a project with deploys on has a built-in action that runs on `merge`, after
the checks: the `deploy` script of `package.json`, or else `npx wrangler deploy` when the root
has `wrangler.jsonc`, `wrangler.json` or `wrangler.toml`, or `cf deploy` when it has
`cloudflare.config.ts`. A deploy started by hand fails and
says what to add when there is neither.

Older Mac apps still have a page for deploys. For them the server keeps `ListDeployPlans`, which
reads from the default branch which of these a repository has (`deployHow`), and `StartDeployHelp`,
which starts a thread that sets up or corrects a deploy (`helpTask` in `Lifecycle.ts`).

An agent that finds no preview learns what is missing: the account, or only the project's
setting (`missingOf` in `PreviewTools.ts`). For the setting it can ask in the same way. Only a
person connects an account.

The Checks page shows how each deploy went and where the project is live: the
workers.dev, pages.dev and custom addresses are read from what the deploy command
printed.

A sandbox never holds the token. A deploy step gets a placeholder as
`CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_ACCOUNT_ID`. The egress proxy puts the real
token on a request only when all of these are true: the request comes from a deploy
step, it goes to `api.cloudflare.com`, the project has deploys on, and it carries the
placeholder. Wrangler's own upload tokens for static assets pass as they are.

The older way still works while a project's deploys are off: a network secret in the
environment for host `api.cloudflare.com` (header `authorization`, template
`Bearer {secret}`). Use it when one project must deploy to a different account; set
`CLOUDFLARE_ACCOUNT_ID` in the step's `env` if its token reaches several.

## Production Worker secrets

[Set up a Worker binding](../packages/docs/src/content/docs/connect/cloudflare.md#production-worker-secrets) in Environment. The Project object stores encrypted values separately from the workspace environment and preview keys. The Api checks a live production pipeline and its current project, repository, default branch and account before adding bindings to the exact Worker’s multipart upload. The Vault forwards it. Neither CI nor Alchemy needs the values. The account is a trust boundary: another production deploy with permission to modify that Worker can change its code. Removing a stored value does not revoke a deployed one.

## Previews

In a project with deploys on, each open change runs at an address of its own before the merge:
a thread's change to a stored repository, and a pull request on GitHub whose branch is in the
same repository (never one from a fork: anyone can open that). The address is on the change's
card, in `preview_read` for agents, and in the event `preview.ready`.

The preview comes from the same deploy command as production. For a change, the action named
`deploy` runs after the actions on `push`, and its `deploy: true` steps have the kind `preview`.
Without a CI file, the built-in deploy does the same, when the repository has a Wrangler file
or `cloudflare.config.ts`. GitHub runs its own checks, so there only the deploy action runs.

What keeps it apart from production is `lib/PreviewGate.ts`, in the Vault Worker. Each request
of the deploy command to Cloudflare's API goes through it:

| The deploy names                         | The preview gets                                                   |
| ---------------------------------------- | ------------------------------------------------------------------ |
| A Worker, Workflow or queue              | The same with the prefix `fsp-<12 hex digits>-`                    |
| The list of Workers                      | Only its own, with the names that the tool gave them               |
| A KV namespace, D1 database or R2 bucket | One of its own, which starts empty                                 |
| A Durable Object class                   | The class in the preview's own Worker, so its objects start empty  |
| A Vectorize index                        | An empty one of its own, with the size and the metadata indexes    |
| A secret in the Secrets Store            | One of its own: `fsp_<12 hex digits>_` before the name             |
| Alchemy's state in Cloudflare            | A state store of its own, which stays from push to push            |
| A route, a custom domain, a schedule     | Nothing. The tool is told that all is well                         |
| Hyperdrive and the like                  | The binding is left out, and the preview says which                |
| A secret of production                   | Nothing. It has the project's test keys, and what the change sets  |
| Any other call                           | A refusal. The step then counts as not run, with the reason on top |

Answers carry the names that the tool gave, because Alchemy compares them with its own. A tool also
calls its Workers directly, as Alchemy does with its state store. It knows only the name that it
gave, and that address is production's, so the Api sends a deploy step's request for
`<name>.<account>.workers.dev` to the preview's Worker of that name (`ownAddress`).

- Alchemy makes its state store in CI only with `--yes` on the deploy command.
- Vectorize and the Secrets Store need the permissions **Vectorize: Edit** and **Secrets Store: Edit**.
  A pasted token from before 2026-12-29 does not have them.
- The card says which commit the preview runs, and that it is out of date when the change has a newer
  one. A thread can hear late of a push to its pull request, so a pipeline of a later commit counts
  too (`newestCommit`).
- `FARSTEP_PREVIEW` is `true` in the deploy command and in the Worker. Use it to add test data:
  `wrangler d1 migrations apply DB --remote && [ -z "$FARSTEP_PREVIEW" ] || bun run seed`.
- **Test keys** are in Project settings > Environment, while deploys are on. One kind is a value that all
  previews share. The other is an OpenRouter management key: Farstep makes a key for each
  preview, with a limit in US dollars and an end after 30 days, and deletes it with the preview.
- A new `workers.dev` address does not answer everywhere at once. The preview is `ready` when it
  gave five good answers in a row, or after 90 seconds.
- A new push deploys over the same preview, so its data stays. The `Pipeline` object keeps which
  commit the addresses serve.
- Farstep schedules removal when the change merges or closes, the thread is deleted, deploys are
  turned off, or the repository leaves the project. When a pull request closes, its pipelines that
  wait or run end too (`closePreview`). News of older commits starts none until it opens again.
- A worker can also call `preview_cleanup` on its own change without asking the owner. This ends the
  whole preview, including test data, not the change. It must wait for the pipeline to stop. A new push
  after cleanup starts a separate preview. There is no timeout for an idle open change.
- Both paths use the `Pipeline` alarm. It retries failed removals and checks again three minutes after
  a clean pass for late requests. The Vault records each successful creation as it happens, not at the
  end of the deploy. It checks the original account and the resource identity again before deletion.
  The shared Secrets Store stays. A Worker needs one free tag for the preview marker. No forced deletes.
- Limits: old previews and creations with no usable response or lost records can leave resources behind.
  Farstep will not guess by name. A disconnected account, missing permission or changed identity can
  prevent cleanup. Cloudflare lookups and deletes are separate calls; do not repurpose preview resources
  or attach production data to them. Separate deployment credentials and resources made outside the
  preview gate are not covered.
- An environment with Limited network lets the project's threads reach the project's previews.
- Everybody who has the address can open it. The prefix cannot be guessed, and that is all.
- Not in a preview: containers, Hyperdrive, and static assets on Workers for Platforms. An address that
  a build writes into the files of a web app is still production's.

A step counts as not run only when the end of its log names the refusal. A command that goes on after a
refusal and fails later, such as at a test of its own, is a failure. `ci_status` tells an agent that
the preview did not deploy, also when the other checks passed.

### Deploy risks

A preview starts empty, so it cannot show what a deploy does to production. At the end of a change's
pipeline, `lib/DeployRisks.ts` compares the two and adds the check **Deploy risks**, when there is
something to compare. It fails the change, so the thread gets a turn and the merge queue waits. A person
can still merge.

| It fails when                                                     | How it knows                                                                                                                                                   |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The deploy would fail on the Durable Objects of a Worker          | It does the migrations of each `wrangler*.jsonc`, `.json` and `.toml` in the repository to the classes and the migration tag that production has               |
| The deploy would delete a Durable Object class that has storage   | The same. For Alchemy, the upload of the preview names the classes, and Alchemy's tags on the Worker in production name the old ones                           |
| The Cloudflare token lacks a permission that the deploy asked for | Cloudflare answered the call of the preview with an authentication error. For a call that a preview may not make, the gate asks for a list of the same product |

- Only Workers that this repository deployed to production are read, from the list that `noteDeployed` keeps.
- When Cloudflare does not answer, there is no check.
- It does not see: a Wrangler file that a build makes, `--name` on the command line, `exports` in a Wrangler file,
  a token that may read a product and not change it, permissions for zones, and what comes after the call at
  which the preview stopped. With Alchemy it does not see `renamedFrom` and `transferredFrom`, so a change that
  uses them can fail with no reason. The log says so.

`app_errors` reads the errors of a preview or of production from Workers Logs, by commit. The
Vault asks Cloudflare, only for Workers that the project's own pipelines deployed. It needs the
permission **Workers Observability: Edit**, which Cloudflare wants for a query. A token from
before previews does not have it: the tool then says so, and the rest works. A deploy replaces
the installer's token by itself ([self-host.md](self-host.md)). Previews always
keep logs. Production does when its Wrangler file has `observability`. `app_usage` reads the number of
runs and the CPU time of the same Workers from the same logs, with the same permission (`lib/AppUsage.ts`).

## Production for agents

No change has the run after a merge, so `ci_log` cannot name it. `lib/DeployTools.ts` has the tools for it:

- `deploy_read` lists the newest runs of the default branch of each repository, gives the end of a step's log,
  and says where the project is live. For a repository on a Git host it also reads the host's own checks.
- `deploy_start` runs the newest failed deploy again: the same commit, trigger and action, so checks that
  passed on these files do not run again. It is refused when a newer run worked or still runs, because an
  older commit must not go live over a newer one. The owner's words after the failure are enough, else a card
  asks. The card closes when a newer deploy ends (`ofDeploy` in `lib/Settled.ts`). It cannot run a deploy of
  GitHub Actions again: that is `gh run rerun`.

**The live site.** With Limited network, the chats of a project can look at what it has live, in the browser,
with a command or with `web_fetch`. Only GET, HEAD and OPTIONS pass, because people use that site. The
addresses come from Cloudflare (`lib/LiveSites.ts`): the custom domains and the workers.dev address of the Workers
that the project's pipelines uploaded. They never come from the deploy's output, because a script can
print the address of anybody. The `Pipeline` object keeps them for 10 minutes, or until the next deploy. A site
on a plain Workers route or on Pages is not found this way, and needs `network_request`.

## How it runs

- The `Ci` Worker (`packages/server/src/ci/worker.ts`) holds the SDK's Workflow
  and sandboxes. No route leads to it. The `Pipeline` Durable Object in the Api,
  one for each repository, keeps the queue, the last 50 pipelines and their logs
  (the last 64 kB of each step).
- The CI file runs in a Worker that is loaded for it (Worker Loader), with no
  network, no binding and 5 seconds of CPU time. The one thing it can do is to
  start steps. An endless loop in it ends that pipeline only.
- A sandbox has no direct internet. git and every request go through the egress
  proxy with the network rules and secrets of the project the push came from. The
  proxy knows a sandbox by its pipeline's own key, which works only while that
  pipeline is live and is never in the sandbox. A step cannot push code or change
  GitHub or Linear.
- The workspace a step leaves is saved in the `PipelineWorkspaces` bucket for
  the steps after it, and deleted after 8 days. The container sends it in parts to a host that
  the Ci Worker answers with the bucket's binding (`ci/Files.ts`), so there are no keys to set. The
  SDK's own way without keys sends all as text through a Durable Object, and is many times slower.
- A step ends when its command ends, and its workspace is saved after that. A step that starts from
  it waits for the save. What still runs at the end of the pipeline is stopped, because most steps
  have none after them. Only a step with `cache` ends after its save.
- The last line of a step's log says where its time went: `[Farstep] start machine 2.1 s, load files
  12.0 s, command 9.8 s`. `load files` has the checkout, and the wait for the step before.
- Each step has 4 processors and 12 GB of memory (`Ci.ts`).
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
one row for each step). A row with `preview` serves only the change's preview: each step of the action `deploy` of a
change, also its install. Its name for people starts with `preview`, not `deploy` (`stepName`), because
production deploys only after the merge. It tests nothing, so the
apps do not count it as a running check, and the change is ready for review while only such steps are
left (`onlyPreviewLeft`). A merge still waits for its end. For a pull request, a check run with GitHub's
status `waiting` has `waits`: the job's environment has a protection rule, so nothing runs until it is
approved there. The apps say "Waits for approval" (`onlyWaits`), and a failed check beside it counts at
once. `ListPipelines`, `GetPipeline` and `GetPipelineLog`
give the pipelines and logs.

## Measure it

The check `pipeline-speed` of a test deployment ([test-deployments.md](test-deployments.md)) runs pipelines with
1.3 GB of packages and prints the times of each step: `{"checks":[{"name":"pipeline-speed"}]}`.

## Limits

- The log of a step appears when the step ends, not while it runs.
- `.git` is not in the workspace, so a step cannot run git commands on the history.
- No pipeline for a push that does not go through Farstep (see above).
- A failed check does not block a person's Merge. It does stop the merge queue.
- The Mac app has no Checks page, and does not show previews or their test keys.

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
