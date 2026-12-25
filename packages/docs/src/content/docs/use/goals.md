---
title: Goals
description: Give Farstep an outcome, and let it work until the outcome is met.
---

A goal is for work that takes several threads and several rounds. Farstep plans the work, starts it step by step, and checks the result. You decide when it starts and what it may use.

1. In the project chat, write what you want, such as `Goal: people can import notes from any app`.
2. Your agent proposes a goal on a card over the message box: the outcome, what must be true when it is done, and limits for money, hours and threads.
3. Press **Start**, or **Edit** it first. Nothing runs before you start it.

Your agent then writes the plan as [issues](/use/issues/). Farstep starts each issue in its own thread when the issues before it are closed. Changes merge as in any other thread. If your project asks you before each merge, the project chat tells you when one is ready, and the goal goes on after your yes. You can also answer **Merge it, and don't ask again for this goal**: the goal's other changes then merge by themselves while it is active. Files that always ask still ask. **Ask before merges** on the goal's card ends this.

When all issues are closed, a separate agent checks each criterion and writes down what it saw. If one is not met, the work goes on.

Open the card to see the criteria, the issues, and what the goal used. **Pause** starts nothing new. **Stop** ends the goal and stops its threads.

## A goal in one thread

For work that fits in one thread, write `/goal` and the outcome there, such as `/goal all tests pass and the README describes the import`. The agent goes on, round after round, until a small model that reads along says that the outcome is met. You can write to it while it works. `/goal clear` ends the goal.

This is Claude Code's own goal mode, so it works in threads and chats that run on a Claude plan. It has no spending limit: to set a bound, add one to the outcome, such as `or stop after 10 rounds`.

## When a goal pauses

The goal pauses and tells you why when it reaches a limit, when one issue ends without a result twice, when checks bring no progress, or when it needs something from you. Press **Resume** to go on, or **Raise the limits** first.

The money limit is checked between steps, so threads that already run can go a little over it. A project has one goal at a time.
