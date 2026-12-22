---
title: Agent controls
description: Decide which tools agents may use, and when they must ask you first.
---

Agent controls answer two questions: what may an agent use, and when must it ask?

## Permission modes

| Mode             | What agents do                                                     |
| ---------------- | ------------------------------------------------------------------ |
| **Auto**         | Use every tool that is on. This is the default.                    |
| **Accept edits** | Edit files without asking. Commands and other tools ask you first. |
| **Ask**          | Ask you before any tool that changes something.                    |
| **Plan**         | Read and plan only. Nothing changes until you approve the plan.    |

In Auto, a thread can work for hours without you. The agent works in a container with [limited network access](/agents/environments/#network-access), on a branch of its own, and you review the change before it merges. Use **Plan** when you want to agree on the approach first.

To change the mode of one chat, use the control below the message box, or press ⇧⌘ and the period key.

## What agents always ask

In every mode, an agent's tools for these two actions ask you each time:

- **Merge this change.** Your approval covers one commit. If a new commit arrives, the agent asks again.
- **Change the project's settings.** This covers instructions and environments.

## Farstep's own tools

Agents can also use Farstep itself, except on Antigravity. They can start and message other threads, work on issues, read changes, read and rerun checks, set reminders and scheduled tasks, and ask you a question with choices. They never see the value of a variable or a secret. The [limits](/reference/limits/) stop a runaway agent.

## Rules for each tool

A rule for one tool wins over the mode. Set a tool to **Allow**, **Ask** or **Off**. **Default** follows the mode.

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
**Change GitHub** and **Change Linear** cannot wait for an answer in the middle of a request. In the Ask and Accept edits modes, those changes are refused. To permit them there, set the rule to **Allow**.

A thread's own steps still work: it clones, pushes its branch, opens its pull request and merges it when you say so.
:::

:::caution
On **Antigravity**, Farstep cannot enforce the mode or the rules for shell commands, files and the web. It tells the model to follow them. The network, GitHub and Linear rules are enforced for every provider.
:::

## Where to set them

| Place                                 | Applies to                       |
| ------------------------------------- | -------------------------------- |
| **Settings > Agent controls**         | Every project and chat           |
| **Project settings > Agent controls** | One project                      |
| The tools button in a chat            | That chat, from the next message |

The setting nearest to the chat wins. Each control shows where its value comes from.

## Answer a request

When a tool needs approval, the thread shows the command or the input. Press 1 to allow it once, 2 to allow that tool in this chat, or 3 to deny it. The two actions that agents always ask about have no choice 2. When you deny, you can say what to do instead.
