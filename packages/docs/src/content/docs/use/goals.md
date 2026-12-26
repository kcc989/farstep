---
title: Goals
description: Give Farstep an outcome, and let it work until the outcome is met.
---

A goal is for work that takes several rounds. You say what must be true at the end, and the agent works until it is.

## A goal in a project

In the project chat, write what you want, such as `Goal: people can import notes from any app`. Your agent starts one thread with your words. That thread works until the outcome is met and checked, and it can start other threads for parts that need their own pull request.

It is a normal thread: you can write to it, stop it, and see its work as in any other thread. Changes merge by the rules of your project. It has no spending limit of its own.

## A goal in one thread

For work that fits in one thread, write `/goal` and the outcome there, such as `/goal all tests pass and the README describes the import`. The agent goes on, round after round, until a small model that reads along says that the outcome is met. You can write to it while it works. `/goal clear` ends the goal.

This is Claude Code's own goal mode, so it works in threads and chats that run on a Claude plan. It has no spending limit: to set a bound, add one to the outcome, such as `or stop after 10 rounds`. Do not use it for work that waits for other threads, because it starts new rounds while it waits.
