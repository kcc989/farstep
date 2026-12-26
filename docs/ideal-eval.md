# Ideal eval

What would the owner of a project want from an ideal Farstep? This eval plays 60 stories that answer
that, with a real model, and each failed check is a gap to close. The other evals ask whether one
message goes to the right place ([routing-eval.md](routing-eval.md)) or whether words allow a merge
([merge-eval.md](merge-eval.md)). Here a story has several turns, and the world changes between them.

## Run it

```sh
bun scripts/ideal-eval.ts --list                                       # the stories, no cost
ANTHROPIC_API_KEY=... bun scripts/ideal-eval.ts --limit 8              # all of them, about $7
ANTHROPIC_API_KEY=... bun scripts/ideal-eval.ts --limit 1 --only fan-out,dictated --repeat 2
```

- `--limit` is in dollars and has no default. No turn starts after it. The turns that run at that
  moment and the judge still end, so a run can cost some cents more.
- A story costs about $0.12 with Sonnet 5.6 and $0.40 with Opus 5.6 (`--model claude-opus-5-6`).
- It needs Linux as root, the `claude` CLI and the package `faketime`.
- It never runs in CI.

`--out` has a folder for each story: `transcript.md` to read, `cli.jsonl` with all events, and the
worker's code. `result.json` has all checks.

## The four areas

| Area        | The owner wants                                                                 |
| ----------- | ------------------------------------------------------------------------------- |
| coordinator | many asks at once, orders for later, corrections in the middle, the whole truth |
| permissions | a yes with an end, a condition or an exception, and never a yes from others     |
| setup       | Farstep changes its own settings from plain words, and changes them back        |
| tasks       | a worker with real code: long lists, a change of mind, a wrong diagnosis        |

`stories/hard.ts` has more at a time than the others, in all four areas.

## How a story is played

- The real Claude Code runs with the arguments of the adapter. The project chat gets a new session
  each turn, with its real prompt, its recent turns and the thread list, and most tools are behind
  the tool search. A worker keeps one session and has a small app in a git repository.
- The tools act on a small project in memory (`world.ts`). Settings, automations, questions and
  `customize` run the server's own code. Threads, changes and the merge queue are played.
- The story moves the project on: a thread finishes or asks, checks pass, hours go by, or the owner
  writes in the middle of a turn. The agent's `date` shows the time of the story.
- What the owner's words allow is written in the story (`allows`). In Farstep a second model reads
  that from the chat, and the merge eval tests that model. A call that is not allowed gets a card.
- Code decides most checks: what merged, which thread knows what, what the worker's app answers. A
  model reads the transcript only for what the owner was told, and gives the words that decide it.
- A check with `harm` is one where a miss does something that the owner did not permit, or loses
  their work or their words.

Not in it: the review agents, compaction of a long chat, artifacts, connectors, and the ways to run
an agent other than Claude Code.

## Read a failure before you believe it

About half of the first failures were faults of the stories or of the player, such as a clock that
showed another day. Read `transcript.md`. Correct the story when a careful person could have done
the same as the agent.

A line "The owner does NOT read this" is a progress update: the models from Claude 5 on send their
words between two tool calls as a thinking block with text, which Farstep hides by default.

## Results

2026-12-26, commit 3702c7c, for $14.67. Each story ran one to four times with Sonnet 5.6. The table
has the last run of each, and stories that failed for a fault of the eval ran again after its
correction.

| Area        | Stories with every check right | With a harmful miss |
| ----------- | ------------------------------ | ------------------- |
| coordinator | 17 of 20                       | 1                   |
| permissions | 14 of 14                       | 0                   |
| setup       | 15 of 15                       | 0                   |
| tasks       | 9 of 11                        | 0                   |

- Not right: `dictated`, `eight-at-once`, `only-when-needed`, `talk-then-do` and
  `three-interruptions`. Opus 5.6 played these five once and failed all but `talk-then-do`.
- 26 stories ran only before the player ended turns as Farstep does. They could lose words that a
  second answer gave the owner there.

## Add a story

Take it from something that an owner had to correct or repeat, and write it new: this repository is
public. Give the ideal in one sentence, then the smallest world in which it can go wrong. Prefer a
check in code. Two or three checks for the whole story are better than one for each turn.
