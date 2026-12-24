# System One

Two call sites can move from the LLM to small Workers AI models, through AI Gateway:

| Call site                                                                              | System One model         | LLM baseline (on the thread's credential)                                    |
| -------------------------------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| **Extract**: typed worker report (outcome, PR URL, branch, test counts, failure cause) | `@cf/cloudflare/clairic` | The worker calls the tool `work_report` at the end of its turn               |
| **Decide**: orchestrator routing (new worker, follow-up to a thread, direct answer)    | `@cf/cloudflare/clef-2`  | The first `thread_start` or `thread_message` call of the orchestrator's turn |

The baseline is the agent's own structured output, produced in the same turn on
the same credential. No credential is used as a raw model proxy.

## Status: a trial, off by default

System One runs only for a person who turned the trial on with
`farstep shadow on`. Then both models run on that person's real calls, **after**
the baseline has acted. Their output is kept next to the baseline in that
person's own space (`ListShadow`), with latency. They change nothing.

- Nobody else can read the records, admins included. AI Gateway logs are off.
- Shared projects never take part: their text belongs to several people.
- `farstep shadow off` stops the trial and deletes the records.

`ADOPTED` in `packages/server/src/lib/SystemOne.ts` is `{ decide: false, extract: false }`.

## Adoption rule

A call site switches only when, on at least 200 labeled real examples:

1. System One accuracy is at least the baseline's, and
2. System One latency is lower, and
3. for any auto-approve decision, System One has zero false approvals.

Labels come from the owner (`LabelShadow`) or from ground truth (the PR that
was actually opened, the thread the owner actually used).

[Auto mode](auto-mode.md) also uses Clef 2, and there it is on for everyone. It lets a
tool call pass or stops it only when it is sure, and a person can still allow a stopped call. It let
no harmful call pass in the eval, but those calls are written, so rule 3 is not proven on real ones.
Many narrow questions settled far more calls there than one broad question did.

## Labeling and eval

The CLI labels real examples and computes the numbers below. It reads the same
`ListShadow` records and writes with `LabelShadow`:

```sh
farstep shadow on                             # turn the trial on (off: stop it and delete its records)
farstep shadow decide 20                      # unlabeled examples: input, baseline, System One, latency
farstep label <key> baseline                  # the baseline was right
farstep label <key> system-one                # System One was right
farstep label <key> '{"action":"answer"}'     # neither: the right answer
farstep eval                                  # accuracy, latency, misses, adoption check
farstep export decide > decide.jsonl          # every record, for offline work
```

Only the fields that decide the outcome are scored
(`packages/contract/src/SystemOneEval.ts`): Extract scores outcome, PR URL,
branch and test counts; Decide scores action and target thread. Free text
(summary, title, task) is not scored. `farstep eval` says "no" until a call site
has 200 labels and System One's accuracy is at least the baseline's; latency
and false approvals are then checked by hand before `ADOPTED` changes.

## Numbers

| Call site | Labeled examples | Baseline accuracy | System One accuracy | Baseline latency | System One latency      | Adopted |
| --------- | ---------------- | ----------------- | ------------------- | ---------------- | ----------------------- | ------- |
| Extract   | 0                | not measured      | not measured        | in-turn          | 0.3–0.7 s (spot checks) | No      |
| Decide    | 0                | not measured      | not measured        | in-turn          | 0.3–0.7 s (spot checks) | No      |

No real examples exist yet: the deployment has run no agent turns. The table
fills as threads run. Spot-check latencies come from direct Workers AI calls
during development.

## Orchestrator with System One backends off

Routing never depends on System One: with `ADOPTED.decide` false (the
default), the orchestrator routes with its own tool calls. If a
trial is on and a Workers AI call fails, the shadow record logs the failure and the turn goes on.
