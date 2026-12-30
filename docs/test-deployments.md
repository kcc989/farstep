# Test deployments

A test deployment is a whole new Farstep for one test: its own Workers, objects, buckets,
memory and code. It starts empty, it shares no data with production, and it goes away at the end.

```sh
export CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=…

bun scripts/test-deploy.ts run                      # deploy, run the checks, remove
bun scripts/test-deploy.ts up --config my-test.json # deploy, print the address and the owner token
bun scripts/test-deploy.ts list
bun scripts/test-deploy.ts down test-hv2k9-3fa1
bun scripts/test-deploy.ts sweep                    # remove those whose hours are over
```

In GitHub, a run on `main` uses the secrets of the environment `prod`. Make it in Settings >
Environments, and let only the branch `main` use it. A run on a branch uses the repository secrets,
and the code of the branch can read those. So keep only a model key with a spend limit there, such
as `OPENROUTER_API_KEY`, and `FARSTEP_TEST_TOKEN` if you want it.

A branch run also names the environment `test`, which GitHub makes by itself. Its secrets, if you add
any, come before those of the repository.

A branch gets no Cloudflare token. Its requests go through [the test guard](#the-test-guard).
Without the guard, a branch needs a `CLOUDFLARE_API_TOKEN` in `test`. Then add yourself there as a
required reviewer, and read the change before you approve a run.

A pull request that changes the server gets a small run by itself: [the owner's path](#the-owners-path).

To start one with all checks: put the label `diag` on a pull request, or Actions > **Test deployment** > Run
workflow, with the settings as JSON. Runs do not wait for each other.

The checks `scenarios` and `search` play the web app in a browser. They run each night, and only
when you ask for them: [scenarios.md](scenarios.md).

## Settings

`--config` takes a file or JSON. Everything has a default.

| Setting    | What                                                                                                                      | Default                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hours`    | How long it may live, 1 to 72                                                                                             | 2                                                                                                                                                             |
| `keep`     | `run` leaves it for its hours, so that you can look at it                                                                 | `false`                                                                                                                                                       |
| `keys`     | Model keys to store: provider (`openrouter-key`, `anthropic-key`) and the variable that has the key                       | `OPENROUTER_API_KEY`, when it is set                                                                                                                          |
| `models`   | The only OpenRouter models it offers, first choice first                                                                  | `deepseek/deepseek-v4.1-flash-1214`                                                                                                                           |
| `projects` | Projects to start with: `name`, `instructions`, and `code` (a stored repository: `name`, `importUrl`)                     | none                                                                                                                                                          |
| `checks`   | Which checks of `scripts/acceptance.ts` run: `name`, `only` for its argument, and `optional` when a failure is only shown | `CHECKS` in `scripts/test-stage.ts`: `smoke`, `probe`, `pipeline`, `vault`, `preview`, `copies`, `journey`, `flow`, `speed`, `signin`, `signin-agy`, `backup` |
| `settings` | `FARSTEP_EMAIL_FROM`, the sender of sign-in emails                                                                        | none                                                                                                                                                          |

```json
{
  "hours": 4,
  "keep": true,
  "keys": { "anthropic-key": "ANTHROPIC_API_KEY" },
  "projects": [
    { "name": "Demo", "instructions": "Keep changes small.", "code": { "name": "demo" } }
  ],
  "checks": [{ "name": "smoke" }]
}
```

The name, the domains and Cloudflare Access cannot be set, and a `.env` in the folder does not
set them either: they would reach what belongs to production.

The check `preview` deploys the preview of a real change: static files, a database, a second push
and the removal. It makes a Cloudflare token for the test and deletes it at the end. The token of
the run needs **Account API Tokens: Edit** for that. Without it the check does nothing and says so.

## The owner's path

The check `journey` does what the owner does with each piece of work, on a real deployment:

1. asks for work in the project chat, and a thread starts,
2. finds the thread's question in the inbox, and gives the answer that the agent did not recommend,
3. sees the finished change, with checks that passed,
4. says yes on the merge card. The change must not be merged before that,
5. hears in the project chat that it is live, at an address that has the answer in it.

The agents are the real Claude Code in real workspaces, with `scripts/stand-in-model.cjs` as their
model, so it needs no key and does the same each time. The deploy action runs, but it puts nothing
on Cloudflare: that needs a token, which the test of a branch does not have. The check `preview` does deploy there, in a run on `main`.

It starts by itself on each pull request that changes the server, the contract, the deploy or the scripts of these
tests, when `FARSTEP_TEST_GUARD` is set and the branch is in this repository. The merge queue waits
for it as for all checks. A new push that leaves these files as they were in a run that passed, such as newer work of `main`,
does not play it again.

When you add a step that every owner takes, add it here. Keep it short: each such pull request waits for it.

## The first run

The check `first-run` (`scripts/first-run.ts`) is the person who just installed Farstep. In a browser
it opens the claim link, connects a model, adds a passkey, gets an answer, signs out and signs in
again. It needs a deployment with no owner, so it runs alone: `{"checks":[{"name":"first-run"}]}`.
The pictures of each screen are in the artifact `test-results` of the run.

## The eval of auto mode

The check `guard-eval` runs `scripts/guard-eval.ts` on the models of Workers AI, for a person or an
agent with no Cloudflare token. `only` is the set. It deploys no Farstep, only a small Worker with the
AI binding, so it runs alone and takes about two minutes:

```json
{ "hours": 1, "checks": [{ "name": "guard-eval", "only": "workflow" }] }
```

The check `merge-eval` does the same for `scripts/merge-eval.ts` ([merge-eval.md](merge-eval.md)), three
runs of each chat. `only` is its `--only`, such as `grant,rule`.

## Agent work

The check `work` gives Farstep's agents real development tasks and keeps what they did. It passes
when each task ends; whether the answers are good is for a reader. It runs only when it is named:

```json
{ "hours": 2, "checks": [{ "name": "work", "only": "question,advice" }] }
```

- The tasks are in `scripts/agent-work/tasks.ts`: a bug, a feature in two messages, a question and
  advice on code, a question on a large repository, a plain chat, and a web page to read. `only` picks some of them.
- The code of the first four is `scripts/agent-work/app`, a small app with faults planted in it.
- Each transcript goes to `test-results/work/<task>/` and to the log, with every tool call. Read
  the calls that failed or came back empty first: they show what a tool or a prompt lacks.
- A full run takes about 35 minutes and costs a few cents with the default model.

## Claude Code without a sign-in

The check `background` runs the real Claude Code in a workspace, with `scripts/stand-in-model.cjs` as
its model. It needs no key and costs no model use. It shows what happens between two turns: a command
in the background that ends, a message at that time or during a long command, a workspace that stops,
and whether the thread shows as working while it waits. It takes about 19
minutes and runs only when it is named: `{"checks":[{"name":"background"}]}`.

The check `busy` does the part with a message during a long command for our own agent and for
Antigravity, with `scripts/stand-in-agents.js` as their model. Two messages must be answered while the
command runs, its result must come after them, and Stop must end it. Antigravity asks the stand-in in
its workspace. Our own agent asks its model from the server, so a deployment for this check is made with
the stand-in in the place of OpenRouter: do not name a check beside it that needs a real model. It
needs a stored OpenRouter key, which it does not spend. It runs only when it is named.

The check `context` uses the same model as `background` for a long project chat: the owner decides something, the chat
grows past its limit, Workers AI saves the decision, and the old turns are cut. Then the decision must
be in memory and `search_history` must find it. It deletes the accounts of the deployment first, and
runs only when it is named.

The check `threads` uses it for five threads at the same time: one gets an error from the model, two
report, one fills its context and goes on in a new session, and one has room again when it reports and
goes on in its own. Then one message asks for one thread
more than the limit: 20 must start and finish, and the last one must not start. It runs only when it is named.

The check `types` uses it for the type errors that an agent gets after an edit: in a small project, in
one with no TypeScript, and in a copy of this repository, alone and beside a full type check. It
prints the least memory that was free, and runs only when it is named.

## The test guard

The guard is a small Worker that holds the Cloudflare token for the tests of branches. A job shows it
a token that GitHub signs, with the repository and the environment of the job. In return it gets a
new stage and a key for that stage, which is good for 100 minutes. All Cloudflare requests of the job
then go to the guard, and it sends on only what a deploy or a removal of that stage needs. It refuses
each other name, binding, image and setting, and all that it does not know.

To set it up, add the repository variable `FARSTEP_TEST_GUARD` with the address
`https://<name>-testguard-prod-guard.<subdomain>.workers.dev`: `<name>` is `FARSTEP_NAME` in lower
case, and `<subdomain>` is the one of your account. The next deploy of `main` publishes the guard
and gives it the token of `prod`.

What differs in a run through the guard:

- It uses the workspace image that is in the account, and cannot make one. To test a change of
  `packages/server/workspace/image`, start the run from a machine with a token.
- The check `preview` does not run, because it makes a Cloudflare token.
- `FARSTEP_EMAIL_FROM` is refused, and so is a new type of resource or binding. Add it to
  `scripts/test-guard/rules.ts`, which is a change that a person must read.
- The AI and browser bindings of Cloudflare belong to the whole account. A test can use them, and so
  spend money there.

## Removal

`down` runs `alchemy destroy`, deletes the memory and code repositories (Alchemy does not know
them), and then removes by its name each thing in the account that is still there. Through the guard
it does all by name. It fails
when something is left. It takes only names that `up` and `run` make, so it cannot remove
production.

Cloudflare does not stop a running container when its Worker and its application are deleted. So a
run first deletes the projects and the accounts of its deployment (`acceptance.ts clear`), which
stops their containers. A sweep, a `down` by hand and a killed run have no owner token: there the
containers run on until their idle time is over, about 20 minutes.

The time at which a deployment may be removed is part of its name, `test-<time>-<random>`. Every
run on `main` first removes the ones whose time is over, and so does a schedule every six hours.

To keep a deployment from GitHub, add the secret `FARSTEP_TEST_TOKEN` to the repository: it becomes the
owner token. The log of a run is public, so a token made there is never shown.

Not removed: the previews of projects that deployed from the test deployment, and the logs that
Cloudflare keeps.

Code: `scripts/test-deploy.ts`, `scripts/test-stage.ts`, `scripts/test-guard`.
