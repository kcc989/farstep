# System One

Two call sites can move from the LLM to small Workers AI models, through AI Gateway:

| Call site                                                                              | System One model         | LLM baseline (on the thread's credential)                                     |
| -------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------- |
| **Extract**: typed worker report (outcome, PR URL, branch, test counts, failure cause) | `@cf/cloudflare/clairic` | The worker writes a fenced `farstep-report` JSON block at the end of its turn |
| **Decide**: orchestrator routing (new worker, follow-up to a thread, direct answer)    | `@cf/cloudflare/clef-2`  | The orchestrator writes a fenced `farstep-route` JSON block                   |

The baseline is the agent's own structured output, produced in the same turn on
the same credential. No credential is used as a raw model proxy.

## Status: shadow mode

Both System One models run on every real call, **after** the baseline has
decided. Their output is logged next to the baseline in the Owner Durable
Object (`ListShadow`), with latency. They change nothing.

`ADOPTED` in `packages/server/src/lib/SystemOne.ts` is `{ decide: false, extract: false }`.

## Adoption rule

A call site switches only when, on at least 200 labeled real examples:

1. System One accuracy is at least the baseline's, and
2. System One latency is lower, and
3. for any auto-approve decision, System One has zero false approvals.

Labels come from the owner (`LabelShadow`) or from ground truth (the PR that
was actually opened, the thread the owner actually used).

## Labeling and eval

The CLI labels real examples and computes the numbers below. It reads the same
`ListShadow` records and writes with `LabelShadow`:

```sh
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
default), the orchestrator routes from its own `farstep-route` block. If a
Workers AI call fails, the shadow record logs the failure and the turn goes on.
