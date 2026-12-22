---
title: Work with others
description: Share a project or a chat, and work in the same threads with other people.
---

A shared project is one place for several people. Everyone in it sees the same threads, writes to them, and can stop or correct the agent. There is no lock and no hand-over: you write, and the agent reads it with your name.

## Before you start

A shared project runs on your organization's API keys, never on one person's sign-in. An [admin](/deploy/people/) adds a key first, in **Settings > Organization**. See [Organization keys](/deploy/organization/).

## Share a project

1. Open **Project settings > People**. For a chat, choose **Share with people** in its menu in the sidebar.
2. Choose **Everyone here** or **Picked people**, and add the people.
3. Press **Share project**.

You can also choose this when you make a project, under **Who can use it?**

:::caution
The people you add can read all of it: each thread so far, its files and its memory. A shared project cannot become private again.
:::

An agent must not be at work while you share. Wait for it, or stop it.

## What changes

| Moves with the project                           | Stays with you                                     |
| ------------------------------------------------ | -------------------------------------------------- |
| Threads, files, project memory                   | Your sign-ins and API keys                         |
| Instructions, repositories, project skills       | Your general memory, skills and preferences        |
| The environment's setup script and network rules | Environment variables and network secrets          |
| MCP connections, only if you keep them           | Workspace files that are not saved to a repository |

If you keep the MCP connections, everyone in the project uses the sign-ins they have. Add the environment variables and secrets again if the project needs them.

Everyone in the project can change its settings, model and memory. Only the person who shared it and admins can remove other people, open it to everyone or close it again.

## When Farstep answers

In a project's main chat people also talk to each other. Farstep reads each message, and answers when it thinks a message is for it. Write `@Farstep` to get an answer for certain. To get answers only on `@Farstep`, change **When Farstep answers in the main chat** in **Project settings > People**.

In the other threads, Farstep always answers.

If it reads a message and does not answer, the message says so.

## Leave

Press **Leave** beside your name in **Project settings > People**. The person who shared the project cannot leave it.
