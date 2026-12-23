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

In GitHub, a run on `main` uses the secrets of the environment `production`. A run on a branch uses
those of the environment `test`, and waits until a person approves it: the code of the branch gets
the Cloudflare token. Look at the change before you approve. Set up both in Settings > Environments:
`production` allows only the branch `main`, and `test` has you as a required reviewer.

To start one: put the label `diag` on a pull request, or Actions > **Test deployment** > Run
workflow, with the settings as JSON. Runs do not wait for each other.

The checks `scenarios` and `search` play the web app in a browser. They run each night, and only
when you ask for them: [scenarios.md](scenarios.md).

## Settings

`--config` takes a file or JSON. Everything has a default.

| Setting    | What                                                                                                                      | Default                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `hours`    | How long it may live, 1 to 72                                                                                             | 2                                           |
| `keep`     | `run` leaves it for its hours, so that you can look at it                                                                 | `false`                                     |
| `keys`     | Model keys to store: provider (`openrouter-key`, `anthropic-key`) and the variable that has the key                       | `OPENROUTER_API_KEY`, when it is set        |
| `models`   | The only OpenRouter models it offers, first choice first                                                                  | `deepseek/deepseek-v4.1-flash-1214`         |
| `projects` | Projects to start with: `name`, `instructions`, and `code` (a stored repository: `name`, `importUrl`)                     | none                                        |
| `checks`   | Which checks of `scripts/acceptance.ts` run: `name`, `only` for its argument, and `optional` when a failure is only shown | all that talk to the server but `artifacts` |
| `settings` | `FARSTEP_EMAIL_FROM`, the sender of sign-in emails                                                                        | none                                        |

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

## The first run

The check `first-run` (`scripts/first-run.ts`) is the person who just installed Farstep. In a browser
it opens the claim link, connects a model, adds a passkey, gets an answer, signs out and signs in
again. It needs a deployment with no owner, so it runs alone: `{"checks":[{"name":"first-run"}]}`.
The pictures of each screen are in the artifact `test-results` of the run.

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

## Removal

`down` runs `alchemy destroy`, deletes the memory and code repositories (Alchemy does not know
them), and then looks in the account for Workers, buckets and repositories of the stage. It fails
when something is left. It takes only names that `up` and `run` make, so it cannot remove
production.

The time at which a deployment may be removed is part of its name, `test-<time>-<random>`. Every
run in GitHub first removes the ones whose time is over, and so does a schedule every six hours.

To keep a deployment from GitHub, add the secret `FARSTEP_TEST_TOKEN` to the environment: it becomes the
owner token. The log of a run is public, so a token made there is never shown.

Not removed: the previews of projects that deployed from the test deployment, and the logs that
Cloudflare keeps.

Code: `scripts/test-deploy.ts`, `scripts/test-stage.ts`.
