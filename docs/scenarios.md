# Farstep tests itself

Scenarios say in plain words what a person does in the web app and what they must see. A cheap
model with a browser plays them on a fresh [test deployment](test-deployments.md), looks for new
faults, and writes what it finds to the issues of the repository.

## The loop

1. **Play.** Each night a new Farstep is deployed. Players do the scenarios of
   `.farstep/acceptance/` and of the issues with the label `scenario`.
2. **Search.** Other players take four pages of the user docs, other ones each night, and try what
   the docs promise and what people do by accident.
3. **Doubt.** What did not pass is played again in a new window, by a player who does not know
   of it. Only a fault that happens twice counts. A found fault must first get past a reader who
   has the docs and the known issues.
4. **Write down.** Each fault becomes an issue with the scenario, what happened and the actions.
   At most five new ones a night.
5. **Learn.** The scenario of an issue is played every night from then on. When it passes, the
   issue closes. When the fault comes back, the issue opens again. An issue that a person closes
   **as not planned** is not played and not reported again.

**What may be a security weakness is not written down in public.** The log, the results and the
issues of this repository are open to everyone. A report that did not pass is first read by a model
that asks if it shows a way to attack a Farstep. If so, or if it gives no clear answer, the run says
only `withheld`, opens no issue and fails. Then play it at your desk, where only you see the words.

So a fault that was found once cannot come back without a word, and nobody has to write a test.
A person can teach it too: write an issue with a part `## Scenario` and give it the label
`scenario`. Only issues of the bot and of people with access to the repository count.

The plays change no code. The fix is a workflow of its own.

## The fix

`fix.yml` takes the oldest open issue and lets Farstep fix itself. Start it by hand, or set the
repository variable `FARSTEP_FIX` to `on`, and it runs each night, an hour after the plays. The
nights also need `FARSTEP_TEST_GUARD` ([test deployments](test-deployments.md)):

1. **Work.** A new test deployment gets a copy of this repository and the issue. Farstep's own
   agent works on it in a thread, as it would for any person.
2. **Judge.** Its change is checked (format, lint, types, tests), deployed as a second Farstep, and
   all scenarios are played there. The one of the issue must pass, and no other may break.
3. **Propose.** A fix that holds becomes a pull request with the proof. **A person merges it.** One
   that does not hold becomes a comment on the issue, and the next try reads why.

An issue for a fault that no player can see names a check of `scripts/acceptance.ts` in place of a
scenario, under the heading `## Check`: `smoke`, `pipeline`, `copies`, `flow` or `artifacts`. The
check must pass then, and all scenarios too.

After three tries, or when a person closes the pull request without a merge, no agent tries the
issue again.

An agent must not weaken what judges it. A change is thrown away when it touches anything outside
`packages/{contract,docs,server,web}/src` (so the scenarios, the players, workflows, dependencies
and the deploy), a test that is there already, or the code that reads scenarios. The rules are in
`scripts/fix/rules.ts`. The job that runs the changed code cannot write to the repository. It does
have the Cloudflare token, to deploy: so a change is looked at by the rules first.

```sh
gh workflow run fix.yml                                   # the oldest open issue
gh workflow run fix.yml -f issue=159 -f model=openai/…    # one issue, with a stronger model
```

## Write a scenario

`.farstep/acceptance/*.md`, one scenario for each `##`: the same files that the
[verifier](review-agents.md) reads. Say the steps, then what must be seen when the app is right.
Start from a new project or chat, because players work at the same time on one deployment.

## Run it

```sh
gh workflow run diag.yml -f config='{"checks":[{"name":"scenarios"}]}'   # on a new deployment
gh workflow run diag.yml -f config='{"checks":[{"name":"search"}]}'
gh workflow run diag.yml -f issues=true -f config='…'                    # and write the issues (main only)
```

At a desk, on any deployment that may be played with:

```sh
export FARSTEP_WEB_URL=… FARSTEP_API=… FARSTEP_TOKEN=… OPENROUTER_API_KEY=…
FARSTEP_PLAY_WATCH=1 bun scripts/play.ts scenarios "phone"   # those with this word in the name
bun scripts/play.ts search use/issues,use/chats
bun scripts/play.ts issues --dry                             # what it would change
```

| Variable             | What                                                                               |
| -------------------- | ---------------------------------------------------------------------------------- |
| `OPENROUTER_API_KEY` | Pays the player. Without it, the same model on Workers AI, with the deploy's token |
| `FARSTEP_PLAY_MODEL` | Another model for the player. The default is DeepSeek V4.1 Flash 1214              |
| `FARSTEP_PLAY_USD`   | No new play starts after this much, in US dollars. The default is 2                |
| `FARSTEP_FIX_USD`    | The agent of a fix is stopped after this much, in US dollars. The default is 2     |
| `FARSTEP_CHROME`     | The path of a Chrome or Chromium, when Chrome is not installed                     |
| `FARSTEP_PLAY_WATCH` | `1` prints each action                                                             |

The results, with a picture of each window that did not pass, are in `test-results/`, and in
GitHub in the artifact of the run.

## What it cannot see

- The Mac app, and sign-in at other services (GitHub, Linear, a Claude or ChatGPT account).
- A wrong scenario. When one fails, first ask if its words are still true.
- The player is a small model. It can miss a fault that shows only in the look of a page.

Code: `scripts/play.ts`, `scripts/play/`, `scripts/fix.ts`, `scripts/fix/`.
