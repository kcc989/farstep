---
title: Agent controls
description: Decide which tools agents may use, and when they must ask you first.
---

Agent controls answer two questions: what may an agent use, and when must it ask?

## Agents work without asking

An agent uses every tool that is on, and does not ask you first. A thread can work for hours without you. The agent works in a container with [limited network access](/agents/environments/#network-access), on a branch of its own, and you review the change before it merges.

This also applies to tools that change things outside the thread, such as GitHub, Linear and your MCP connections. To make an agent ask first, or to turn a tool off, [set a rule](#rules-for-each-tool).

To agree on an approach first, ask for a plan in your message and tell the agent to wait for your answer.

## What agents always ask

An agent's tools for these actions ask you each time:

- **Merge this change.** Your approval covers one commit. If a new commit arrives, the agent asks again. It does not ask when your [merge rule](/use/review/#let-finished-changes-merge-by-themselves) allows the change.
- **Merge finished changes without asking** until a time.
- **Change the project's settings.** This covers instructions and environments.

## Farstep's own tools

Agents can also use Farstep itself. They can start and message other threads, work on issues, read changes, read and rerun checks, set reminders and automations, and ask you a question with choices. They never see the value of a variable or a secret. The [limits](/reference/limits/) stop a runaway agent.

## Rules for each tool

Set a tool to **Allow**, **Ask** or **Off**. **Default** uses the rule from the project or from Settings. If there is none, the tool runs without asking.

| Tool                 | Covers                                                                 |
| -------------------- | ---------------------------------------------------------------------- |
| Run shell commands   | Any command in the workspace                                           |
| Edit and write files | Changes to files in the workspace                                      |
| Read files           | Reading files in the workspace                                         |
| Search the web       | Web searches                                                           |
| Fetch web pages      | Opening a page's address                                               |
| Run small programs   | [Programs that call connected tools](/connect/mcp/#many-tools-at-once) |
| Read GitHub          | Issues, pull requests and code                                         |
| Change GitHub        | Pushes, pull requests, comments and reviews                            |
| Read Linear          | Issues, projects and comments                                          |
| Change Linear        | New and changed issues, and comments                                   |

You can also turn off web search, all skills, one skill, or one MCP connection. Each tool of an MCP connection can have its own rule.

:::note
**Change GitHub** and **Change Linear** cannot wait for an answer in the middle of a request. If you set one of them to **Ask**, those changes are refused.

A thread's own steps still work: it clones, pushes its branch, opens its pull request and merges it when you or your merge rule say so.
:::

:::caution
On **Antigravity**, Farstep cannot enforce the rules for shell commands, files and the web. It tells the model to follow them. The network, GitHub, Linear and MCP rules are enforced for every provider.
:::

## Where to set them

| Place                                 | Applies to                       |
| ------------------------------------- | -------------------------------- |
| **Settings > Tools**                  | Every project and chat           |
| **Project settings > Agent controls** | One project                      |
| The tools button in a chat            | That chat, from the next message |

The setting nearest to the chat wins. A control that gets its value from another place says so, such as **from Settings**.

## Answer a request

When a tool needs approval, the thread shows the command or the input. Press 1 to allow it once, 2 to allow that tool in this chat, or 3 to deny it. The two actions that agents always ask about have no choice 2. When you deny, you can say what to do instead.
