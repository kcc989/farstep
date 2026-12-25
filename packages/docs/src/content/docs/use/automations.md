---
title: Automations
description: Start agent work at a time, or when something happens in your project.
---

An automation gives an agent a prompt by itself: every Monday, or each time an issue is opened, checks fail or a deploy fails.

1. Open **Project settings > Advanced > Automations** and press **New automation**.
2. Choose what starts it: a schedule, or an event.
3. Write the prompt. Each run starts fresh, so put everything the agent needs in it. For an event, the agent also gets the details of what happened.
4. Choose who gets the prompt: a new thread, the project chat, or the thread that the event is about.

You can also ask an agent for one, such as "When a deploy fails, find the cause". The switch turns an automation off and on. Open an automation to see its last runs, what started each one, and why one was skipped.

## Ready-made routines

Under your automations, the same page offers routines for upkeep: remove dead code, fix flaky tests, make CI faster, reduce the bundle size, find crashes, keep the docs and dependencies current, reproduce new bugs, and fix errors from production. It shows only the ones that your code can use.

Press **Turn on** to start one as it is, or **Customize** to change its prompt or time first. None is on by itself. After that it is a normal automation, so you can change it, turn it off or delete it.

A routine with a schedule skips its time while the change from its last run is still open.

## Events

| Event                                           | When                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| An issue is opened or closed                    | In the project's Issues tab, or on GitHub                            |
| A thread starts, reports or waits for you       | A report says done, blocked, failed or no report                     |
| A change is opened, updated, merged or closed   | A change request in Farstep, or a pull request on GitHub             |
| A change cannot merge                           | Newer work changed the same lines, in a repository stored in Farstep |
| Checks pass or fail, a deploy finishes or fails | When Farstep runs them (see [Checks and deploys](/agents/checks/))   |
| A review finishes                               | A review agent is done with a change                                 |
| Production reports an error                     | A service posts an error to the project's address                    |

Events from GitHub need the [GitHub App](/connect/github/). Fill in a filter to listen to less: `main`, or `*crash*` for any text with that word in it.

Anyone can write an issue or a pull request in a public repository, and an agent reads its text. So work from people outside the repository's team starts nothing, unless you fill in the filter **from** with `outside` or `*`.

### Errors from production

Choose **Production reports an error** and press **Show the address**. Let your error tracker, your alerts or your app send a POST there with JSON or text. Add `?source=sentry` to tell services apart. The same error again within six hours counts once. The address is a secret; **Make a new one** stops the old one.

## Events of a connected server

Some MCP servers report events, such as a new issue. Choose **A connected server reports an event**, then the server and the event. Fill in what the event asks for, such as the name of a project. The server sends only the events that fit.

The list has the [MCP connections](/connect/mcp/) that this project uses. Farstep listens while the automation is on. If the connection needs a sign-in or the server has a problem, the automation says so.

Farstep cannot use an event that a server sends only over a connection that stays open. Such events are not in the list.

## Limits

An automation does not run on an event that its own work led to. Only after a failure, such as a failed deploy, it may try again: three times at most. A chain of automations stops after five.

Events start at most 20 runs of one automation in 24 hours (you can change this number), and 20 runs of a project in an hour. A run that a limit stops is in the list of runs, with the reason.

## Schedules

Runs must be at least 15 minutes apart. A cron expression has five fields: minute, hour, day, month and weekday. For example, `30 8 * * 1-5` runs at 8:30 on weekdays.

An agent that makes a schedule for you uses your time zone. It is the zone of the device you used last, unless you set one in **Settings > Preferences**.

To start a thread when something happens in Linear, see [Linear](/connect/linear/).
