# Goals

A goal is an outcome that takes several rounds of work.

## In the project chat

`Goal: people can import notes from any app` in the project chat starts one normal thread with these
words. `/goal` and an outcome is the same: `goalWords` in `lib/Routing.ts` changes it, because Claude
Code would else take it as its own command and keep the project chat at work.

The thread works until the outcome is met and it has checked it. It starts other threads with `wait`
for the parts that need their own pull request. It is a thread like all others: the same card, the
same rules for merges, and no limit of its own for money or time.

The thread does not use Claude Code's `/goal`. That judges the work after each turn that ends by
itself, also when the turn ended to wait for another thread, and starts the next round at once. With
Claude Code 2.1.356 and a stand-in model, nine rounds ran with nothing to do, and then Claude Code
stopped them.

## In one thread

`/goal` and an outcome in a thread or a chat that runs on a Claude plan go to
[Claude Code's own goal mode](https://code.claude.com/docs/en/goal). After each round a small model
reads the conversation and says if the outcome is met, and the agent goes on until it is. Farstep
adds nothing to it, but it must not stop it:

- `work_report` ends a turn (`workspace/bin/end-turn`), and the goal is judged only after a turn that
  ends by itself. So a report of "done" does not end the turn while a goal is open. A report of
  "blocked" or "failed" does: the goal then goes on with your next message, or ends with `/goal clear`.
- It runs in the open process of the chat (`adapter/Cli.ts`), so it takes messages while it works.

It has no limit for money, and it is not for work that waits for other threads (see above). Pi and
Antigravity have no such command, so the `/` menu does not show it there.

## Goals before 2026-12-26

A project had a goal with a card, a plan of issues, limits and a thread that checked. What it stored
still reads:

- `GetGoal` answers null, because an older app asks for it and shows no card then.
- The timer `goal` in `Project.ts` does nothing. A goal that ran can have left one.
- Issues lost their criteria and "blocked by", and `goal` of a merge that was allowed is not read.
- An automation on `goal.finished` or `goal.waiting` stays in the list and never starts.
