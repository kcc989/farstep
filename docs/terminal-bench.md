# Farstep on Terminal-Bench

`scripts/terminal-bench` runs tasks of the public benchmark
[Terminal-Bench 4.1](https://github.com/harbor-framework/terminal-bench/releases/tag/v4.1.0) through
its runner [Harbor](https://github.com/harbor-framework/harbor), with one model on three sides:

| Side     | What runs                                                                       |
| -------- | ------------------------------------------------------------------------------- |
| `native` | Claude Code alone: Harbor's own agent for it.                                   |
| `claude` | A Farstep thread on Claude Code: Farstep's prompt, tools and container scripts. |
| `own`    | A Farstep thread on Farstep's own agent (`Pi.ts`), which runs other models too. |

The model is the same, so a difference between the sides comes from the harness, or from luck: one
run of a task says little.

```sh
EVAL_UPSTREAM=https://api.anthropic.com/v1 EVAL_KEY=… bun scripts/terminal-bench/all.ts \
  --suite /var/tmp/tb/suite --tools /var/tmp/tb/tools --harbor /var/tmp/tb/venv/bin/harbor --limit 25
```

- `--limit` is for all, and `--each` for one trial (USD). The meter of
  [native-eval](native-eval.md) counts each call. A trial that reaches its limit is still graded.
- The three sides of a task run at the same time. A trial that has a result is not done again.
- `<out>/results.json` has the reward, minutes, requests, tokens and cost of each trial, and
  `<out>/jobs` what the agent did.
- `EVAL_UPSTREAM` can be a stand-in, to try the setup at no cost.
- The tasks and what is the same on all sides (model, effort, no web) are in `setup.ts`.

## Set it up

It needs Linux, root, Docker with Compose, and Python 3.12 with `harbor==0.31.0`.

1. Put the folders of the tasks (`tasks/*` of the tag `v4.1.0`) in the suite folder.
2. Put `claude` (of the version in `packages/server/workspace/image/Dockerfile`), `node` and `rg` in
   `<tools>/bin`, and `libstdc++.so.6`, `libgcc_s.so.1` and `libpcre2-8.so.0` in `<tools>/lib`.
3. Run the reference solutions first: `harbor run --path <suite> --agent oracle`. A task that fails
   there cannot be passed on this machine.

In a Farstep workspace, also:

- Install `docker.io` with apt, and the Compose and Buildx plugins from `download.docker.com`.
- Before `dockerd` starts, move all processes of `/sys/fs/cgroup` to a group below it, then turn on
  `cpuset cpu io memory pids` in its `cgroup.subtree_control`. Else no container starts.
- Make the images `tb-uv:0.12.7` and `tb-uv:0.9.7`: `FROM scratch`, with `/uv` and `/uvx` from the
  packages on PyPI.
- `python3 -I scripts/terminal-bench/prepare.py <suite> /etc/cloudflare/certs/cloudflare-containers-ca.crt`

## What it does not show

- One agent gets one task. The project chat, parallel threads, reviews and the Verifier take no part.
- The services behind Farstep's tools are stand-ins (`../scripts/native-eval/stand-ins.ts`), and a
  thread cannot start another one.
- The tasks are the shortest that fit a machine with 4 GB, so the score is not one for the whole
  benchmark, and not one to compare with its leaderboard.
