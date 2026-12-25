# Farstep against native Claude Code

`scripts/native-eval` gives the same real tasks to Claude Code alone and to Farstep, with one
model on one machine, and adds Farstep's differences step by step. The step where the result drops
names the cause.

| Side     | What it adds                                                                 |
| -------- | ---------------------------------------------------------------------------- |
| `native` | Nothing: `claude -p` in the repository.                                      |
| `box`    | Native on the old default: 1/2 vCPU, 4 GB.                                   |
| `thread` | Farstep's prompt, tools and turn scripts, from the tree of `--main`.         |
| `today`  | Also the project chat between the owner and the thread, and 1/2 vCPU, 4 GB.  |
| `fixed`  | The project chat and thread of this checkout, with the machine's full speed. |

```sh
git worktree add /var/tmp/before 47ad5fa   # and its packages: bun install
EVAL_UPSTREAM=https://openrouter.ai/api/v1 EVAL_KEY=… EVAL_MODEL=anthropic/claude-sonnet-5.6 \
  bun scripts/native-eval/all.ts --out /var/tmp/eval --main /var/tmp/before --repeat 1 --limit 20
```

- For an Anthropic key: `EVAL_UPSTREAM=https://api.anthropic.com/v1 EVAL_MODEL=claude-sonnet-5-6`.
  Compare only runs on the same provider: speed and cache differ.
- Run each side twice at least and read the first run apart: its cache is cold.
- `box` and `today` use the old default size, to show what the machine costs.
- Without `EVAL_UPSTREAM` a stand-in answers, which tries the test at no cost.
- `meter.ts` counts the cost of each call and refuses more at `--limit` (USD). Calls that run at
  that moment still end, so the total can be a little higher.
- Each run has its answers, change and checks in `<out>/<side>-<task>-<number>`. A run that has a
  `result.json` is not done again.
- Each thread has its own copy of the code. Its changes are merged at the end, before the checks.
- Threads that Farstep runs at the same time run one after the other here, so the time of a message
  is the project chat's time plus the longest thread's.
- Two saved folders can be compared, with checks and cost per success
  ([offline-eval.md](offline-eval.md)). The same page has checks that need no model.
- It needs Linux, root, and `claude` of the version in `packages/server/workspace/image/Dockerfile`.

The checks are hidden from the agent (`tasks.ts`, `checks/`): tests for code, and facts to find in
answers. Read the answers too, because a fact can be there in other words.

- `EVAL_BODIES=<folder>` keeps the body of each model request, to see what fills the context.

## Results (2026-12-24, Sonnet 5.6 on the Anthropic API, 4 cores, medians)

| Task                           | Side             | Seconds | Requests | Tokens read | USD   |
| ------------------------------ | ---------------- | ------- | -------- | ----------- | ----- |
| `bugs`: two small bugs         | native           | 15      | 4        | 82k         | 0.045 |
|                                | Farstep, before¹ | 21      | 7        | 261k        | 0.086 |
|                                | Farstep          | 17      | 5        | 129k        | 0.047 |
| `csv`: a feature, two messages | native           | 49      | 6        | 134k        | 0.122 |
|                                | Farstep, before¹ | 65      | 15       | 615k        | 0.208 |
|                                | Farstep          | 49      | 8        | 219k        | 0.128 |
| `recall`: three questions      | native           | 30      | 10       | 387k        | 0.163 |
|                                | Farstep, before¹ | 42      | 13       | 768k        | 0.301 |
|                                | Farstep          | 36      | 11       | 545k        | 0.183 |
| `start`: a bug in a large code | native           | 295     | 22       | 1,670k      | 0.614 |
|                                | Farstep, before¹ | 297     | 22       | 1,680k      | 0.559 |
|                                | Farstep          | 251     | 16       | 966k        | 0.440 |

¹ With one call at the end of a small task, before the changes below.

`bugs` and `csv` have six runs a side (before: two or more), `recall` and `start` two, so read a
difference of a fifth in those two as noise. These two ran before the last change of the prompt. All runs passed all hidden checks. A blind judge
(Opus 5.6, each pair in both orders) gave the small tasks 7.8 for Farstep and 7.9 for native, and
the large ones 7.9 and 7.1. That is no real difference.

What closed the gap:

- Fewer tools in each request (`RareTools.ts`): the first request went from 103 KB to 75 KB, and
  native's is 53 KB.
- The report ends the turn (`EndTurn.ts`), so nobody pays for a last request that says nothing.
- The prompt asks for the commit of a small change in the same command as the last test run.

What stays is the project chat, which takes 2 to 3 seconds to pass a message to a thread.

What it does not show: the adapter, scripts, prompts and tool lists are Farstep's own, but the work
of the `Thread` and `Project` objects between turns is written again in `stand-ins.ts`, and the
permission check is a wait of its median time.
