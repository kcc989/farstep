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
- It needs Linux, root, and `claude` of the version in `packages/server/workspace/Dockerfile`.

The checks are hidden from the agent (`tasks.ts`, `checks/`): tests for code, and facts to find in
answers. Read the answers too, because a fact can be there in other words.

What it does not show: the adapter, scripts, prompts and tool lists are Farstep's own, but the work
of the `Thread` and `Project` objects between turns is written again in `stand-ins.ts`, and the
permission check is a wait of its median time.
