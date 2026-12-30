---
title: Automations
description: Start agent work at a time, or when something happens in your project.
---

An automation gives an agent a prompt by itself: every Monday, or each time an issue is opened, checks fail or a deploy fails.

To make one, ask in the project chat. Say what starts it and what the agent must do:

- "Update the dependencies every Monday at 7."
- "When an issue with the word crash is opened, reproduce it."
- "When a deploy fails, find the cause."

Each run starts fresh, in a new thread. If you want, say that the project chat or the thread that the event is about gets the work. For an event, the agent also gets the details of what happened.

**Project settings > General** lists the automations, with the time of the next run and of the last one. The switch turns an automation off and on. To change or delete one, or to see its last runs and why one was skipped, ask in the project chat.

## Ideas for upkeep

Ask for work that a project needs again and again: remove dead code, fix flaky tests, make CI faster, reduce the bundle size, find crashes, or keep the docs current.

## Events

| Event                                           | When                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------- |
| An issue is opened or closed                    | In the project's Issues tab, or on GitHub                            |
| A thread starts, reports or waits for you       | A report says done, blocked, failed or no report                     |
| A change is opened, updated, merged or closed   | A change request in Farstep, or a pull request on GitHub             |
| A change cannot merge                           | Newer work changed the same lines, in a repository stored in Farstep |
| Checks pass or fail, a deploy finishes or fails | When Farstep runs them (see [Checks and deploys](/agents/checks/))   |
| A preview is ready or fails                     | For a project with [deploys on](/connect/cloudflare/#previews)       |
| A review finishes                               | A review agent is done with a change                                 |
| A workflow ends                                 | It is done, it failed, or it was stopped                             |
| Production reports an error                     | A service posts an error to the project's address                    |

Events from GitHub need the [GitHub App](/connect/github/). To listen to less, say so, such as "only on the branch main" or "only titles with crash in them".

Anyone can write an issue or a pull request in a public repository, and an agent reads its text. So work from people outside the repository's team starts nothing, unless you ask for it.

### Errors from production

Ask for an automation that starts when production reports an error. Then press **Copy the address** beside it in **Project settings > General**. Let your error tracker, your alerts or your app send a POST there with JSON or text. Add `?source=sentry` to tell services apart. The same error again within six hours counts once. The address is a secret.

## Events of a connected server

Some MCP servers report events, such as a new issue. Name the server and the event in the project chat, such as "when Sentry reports a new issue, look into it". The server sends only the events that fit.

This works with the [MCP connections](/connect/mcp/) that this project uses. Farstep listens while the automation is on. If the connection needs a sign-in or the server has a problem, the automation says so.

Farstep cannot use an event that a server sends only over a connection that stays open.

## Code in place of an agent

For work that needs no agent, or to set a check on a change, write an action that [reacts to the same events](/agents/checks/#react-to-other-events).

## Limits

An automation does not run on an event that its own work led to. Only after a failure, such as a failed deploy, it may try again: three times at most. A chain of automations stops after five.

Events start at most 20 runs of one automation in 24 hours (you can ask for another number), and 20 runs of a project in an hour.

## Schedules

Runs must be at least 15 minutes apart. An agent that makes a schedule for you uses your time zone. It is the zone of the device you used last, unless you set one in **Settings > Preferences**.

To start a thread when something happens in Linear, see [Linear](/connect/linear/).
