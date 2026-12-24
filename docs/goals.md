# Goals

A goal is an outcome that takes several rounds of work. Farstep works toward it by
itself until a separate agent has seen that every criterion is met.

This page is about the goal of a project. A goal for one thread is Claude Code's own `/goal`: see
[In one thread](#in-one-thread).

1. Write what you want in the project chat, such as `Goal: people can import notes
   from any app` (`/goal` starts the line). The agent proposes a goal: the outcome,
   criteria to check, and limits.
2. The proposal is a card over the message box, on web and Mac. **Start**, **Edit** or
   **Decline** it. Nothing runs before you start it.
3. The project chat's agent writes the plan as issues of the project, with criteria
   and with the issues that must merge first.
4. Farstep starts each issue in a thread of its own when what blocks it is closed, up
   to the limit of threads at once. The issue closes when its change merges, or when
   the thread reports "done" and has no change.
5. When every issue is closed, a new thread checks each criterion in a workspace with
   the merged code, and gives evidence. The agents that did the work do not decide.
6. If all criteria pass, the goal is met. If not, the plan goes on with what is
   missing.

The card shows the criteria with the evidence, each issue and its state, money, time,
and **Pause**, **Edit** and **Stop**. Pause starts nothing new; threads that run finish
their turn. Stop also stops the threads that work, and ends the goal.

## When it asks you

The goal pauses, says why in the project chat, and sends a notification when:

- it spent its money or its hours of work (time spent on a wait for you does not count);
- work on one issue ended without a result twice;
- two checks in a row met no more criteria than before;
- nothing can start and issues are still open, or the plan has nothing left while
  criteria are not met;
- the agent needs something only you can give.

**Resume** goes on and forgets the counts of failures. At a limit, raise the limit first.

## Merges

A merge follows the project's rules for merges. With the rule `ask`, the project chat asks you when a
change of the goal is ready (docs/project-news.md), and the goal goes on when you say yes. The card
also has **Merge it, and don't ask again for this goal**. After that, finished changes of this goal
go into the merge queue by themselves:

- only changes of the goal's own threads, and the revert of one of them;
- only while the goal is active: a goal that is paused, stopped or met allows nothing;
- not a change that touches a file that always asks, or that a review found a serious problem in.

The card of the goal says that this is on, and **Ask before merges** ends it. An agent cannot allow
it: it is an answer of a person to a card, kept with the goal (`merges` in `lib/Goals.ts`).

## In one thread

`/goal` and an outcome in a thread or a chat that runs on a Claude plan go to
[Claude Code's own goal mode](https://code.claude.com/docs/en/goal). After each round a small model
reads the conversation and says if the outcome is met, and the agent goes on until it is. Farstep
adds nothing to it, but it must not stop it:

- `work_report` ends a turn (`workspace/bin/end-turn`), and the goal is judged only after a turn that
  ends by itself. So a report of "done" does not end the turn while a goal is open. A report of
  "blocked" or "failed" does: the goal then goes on with your next message, or ends with `/goal clear`.
- It runs in the open process of the chat (`adapter/Cli.ts`), so it takes messages while it works.

It has no limit for money. Pi and Antigravity have no such command, so the `/` menu does not show it
there. In the project chat, `/goal` asks for a goal of the project.

## Who may do what

Only a person starts a goal, changes it, raises a limit, or says that it is met. The
project chat's agent can propose, plan, read and pause. Only the thread that checks can give
results. A project has one goal at a time.

## Events

`goal.finished` and `goal.waiting` start automations (docs/automations.md). An issue that
is written as a step of a goal emits no `issue.opened`, so that an automation does not do
the same work.

## Limits

- The money limit is checked between steps, so threads that already run can go over it.
  Runs on a subscription count at the price the run reports.
- A goal has at most 60 issues, and 20 criteria.

Code: `packages/contract/src/Goal.ts`; `lib/Goals.ts` (what comes next, pure),
`lib/GoalRuns.ts` (records and steps) and `lib/GoalTools.ts` in `packages/server/src`;
`packages/web/src/components/Goal.ts`; `native/mac/src/goals.rs` and
`native/mac/src/ui/goals.rs`. `FARSTEP_DEV_GOAL=proposed` (or `active`, `paused`, `done`)
gives `scripts/dev-api.ts` a goal, and `--scene goal` renders the card headless.
