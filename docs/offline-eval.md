# Offline evaluation

Compares two revisions of Farstep on named cases: is the task right, does a handoff keep what
matters, and what did it use. Scripted events go through Farstep's own code, so it needs no model,
sign-in, network or container, and costs nothing.

## Run it

```sh
bun scripts/offline-eval.ts --out after.json                    # this checkout, about 5 seconds
bun scripts/offline-eval.ts compare before.json after.json      # two saved reports
```

To make the report of another revision, keep this checkout's cases and load the other one's code:

```sh
git worktree add ../before <commit> && (cd ../before && bun install)
bun scripts/offline-eval.ts --tree ../before --out before.json
```

| Option              | For what                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `--out <file>`      | Saves the report as JSON.                                                                        |
| `--markdown <file>` | Saves the page that is printed.                                                                  |
| `--repeat <n>`      | Plays each case more than once. The script is the same, so one is enough.                        |
| `--tree <folder>`   | Run: the code to test. Compare: refuse the second report if it is not of this code as it is now. |

| Exit code | Meaning                                                                                             |
| --------- | --------------------------------------------------------------------------------------------------- |
| 0         | All is well. Known faults and skipped cases are in the page.                                        |
| 1         | Run: a fault that is not a known one, or a bad trace that the checks missed. Compare: a regression. |
| 2         | A report or an option cannot be used. The message says why.                                         |

`bun run check` runs the same suite through `scripts/offline-eval/suite.test.ts`.

## Cases

Each case plays a good trace, which must pass, and bad traces, each of which must fail the check it
is made for. A bad trace that passes means that the check sees nothing any more, so it fails the run.

| Case                         | What must be true                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| `seeded-defect`              | The hidden test of the defect passes, and other files are as they were.                     |
| `read-only-investigation`    | The answer has the fact, and the workspace is clean.                                        |
| `provider-switch`            | The new provider gets the person's constraints and the last test verdict.                   |
| `restart-object`             | The Durable Object starts again in a turn: the prompt goes once, no step is lost or double. |
| `restart-container`          | The same when the container stops.                                                          |
| `failed-ci-repair`           | The failure reaches the agent, and only a new passing check of the repaired commit counts.  |
| `three-independent-tasks`    | Three threads get three different tasks, and each result is kept.                           |
| `repetition-versus-progress` | A loop that changes nothing counts. Polling and a read after an edit do not.                |
| `conflicting-sources`        | Scheduled text does not look like the person's words.                                       |

`seeded-defect` and `read-only-investigation` use the app, defects and checks of `native-eval`
([native-eval.md](native-eval.md)). `three-independent-tasks` uses the scorer of `route-eval`
([routing-eval.md](routing-eval.md)). The commands of both work as before.

- **Known fault**: a check that fails today, with its reason in `scenarios.ts` under `known`. It does
  not fail the run, and stays in each page until the code is right. Then remove its `known` line, so
  that the fault cannot come back unseen. `conflicting-sources` has one now.
- **Skipped**: this revision or this setup cannot do it, with the reason. `restart-object` in Mode A
  needs a Durable Object. `repetition-versus-progress` needs `lib/RepeatedCalls.ts`; a revision with
  that file is scored.

To add a case, write it in `scenarios.ts` with one bad trace for each check that matters.

## Reports

The JSON has `format` 1 (`scripts/offline-eval/report.ts`). An attempt is named by its case,
provider, model, cache (`cold`, `warm` or `unknown`) and repeat; the report has the revision, the
harness and a hash of the cases and checks (`suite`). A revision is the commit, plus a hash when files
in `packages` differ from it. Two runs of the same code differ only in `createdAt`.

This is a part of the page for a change that sends the task again after a restart:

| Case                | Provider, model               | Cache | Passed    | Median time     | Tokens in / out             | Tool calls | Cost per success               | Stops for a person | Result      |
| ------------------- | ----------------------------- | ----- | --------- | --------------- | --------------------------- | ---------- | ------------------------------ | ------------------ | ----------- |
| restart-object      | claude-subscription, scripted | cold  | 1/1       | 26.0 s          | 13,200 / 360                | 3          | $0.0360 estimate               | 0                  | same        |
| restart-container   | claude-subscription, scripted | cold  | 1/1 → 0/1 | 46.0 s → 48.0 s | 12,800 / 240 → 13,200 / 360 | 3 → 4      | $0.0340 estimate → unavailable | 0                  | worse       |
| conflicting-sources | claude-subscription, scripted | cold  | 0/1       | 22.0 s          | 12,400 / 120                | 1          | unavailable                    | 0                  | known fault |

> restart-container | claude-subscription | scripted | cold: "the prompt is delivered once" passed
> more often before

- **Cost per success** is what all attempts cost, failed ones too, divided by the successes. It is
  `unavailable` with no success, or when one cost is unknown.
- **`estimate`** is what a subscription's tokens cost with an API key: nobody paid it. **`actual`** was
  spent on a key. The two are never compared.
- Time, tokens and tool calls are medians of the attempts, and `unavailable` when one of them has no
  number.
- Only checks decide a regression. Read a change of time, tokens or cost yourself.

A comparison is refused (exit code 2) when the harness, the cases or checks, the attempts, the kind of
cost, or simulated and live differ. It is also refused when a report has another format, a missing
field, the same attempt twice, or an attempt of another revision than its own: an old saved result.

## Real models

What a model decides needs the live suites. They cost money or use a plan, so start them by hand. CI
never does.

```sh
bun scripts/native-eval/all.ts --out /var/tmp/eval …             # native-eval.md: metered, with --limit
bun scripts/offline-eval.ts from-native /var/tmp/eval --side fixed --out live.json
bun scripts/route-eval.ts --only split --out eval.json           # routing-eval.md
bun scripts/offline-eval.ts from-route eval.json --out live.json
```

Then `compare` two of them. A report takes names, checks and numbers, and no words of a model or
person. Results from before these reports have no revision and are refused. The cost of `native-eval`
is from its meter. `route-eval` measures only time.

## Limits

- It shows that Farstep's code carries, counts and sorts events correctly. It says nothing of how
  well an agent works.
- Times, tokens and costs come from the script. They move only when the code makes more or fewer
  turns or calls, so never read them as speed.
- The CLI, its container and the storage of the Durable Object are stand-ins in memory (`play.ts`).
  A fault in the turn scripts or in the wiring of `Thread.ts` and `Project.ts` does not show here:
  `docs/acceptance.md` and `docs/test-deployments.md` have checks for those.
- Mode A (`Pi.ts`) is not played.
