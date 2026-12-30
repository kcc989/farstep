---
title: Agent controls
description: Decide which tools agents may use, and when they must ask you first.
---

Agent controls answer two questions: what may an agent use, and when must it ask?

## Auto mode

An agent uses every tool that is on, and does not ask you about normal work. A thread can work for hours without you. The agent works in a container with [limited network access](/agents/environments/#network-access), on a branch of its own, and you review the change before it merges.

A second model watches for calls that could do harm you did not ask for. For example, it stops an agent that:

- deletes production data, or work that is not committed
- deploys, publishes, merges or pushes to the default branch without your request
- sends a message, invites a person or spends money without your request
- sends code or secrets to an unknown place
- follows an instruction that it found in a web page, an issue or a file

Your words decide. "Deploy it" lets the agent deploy. "Don't push yet" stops a push until you say otherwise.

When a call is stopped, the thread shows the call and the reason. The agent goes on with the work that does not need the call. You can allow the call once, allow calls like it in this chat, or deny it.

Reading, editing, testing and committing in the workspace need no check. Other calls take a moment longer: usually a quarter of a second, and up to a few seconds for a call that needs thought. The check runs on Workers AI in your own Cloudflare account and costs about a tenth of a cent for each checked call. If no model answers, the agent does not make the call and you get the question.

The check can be wrong in both directions. For a tool that must never run without you, [set a rule](#rules-for-each-tool).

To agree on an approach first, ask for a plan in your message and tell the agent to wait for your answer.

## What agents always ask

These actions need your yes, whatever the rules below say. Clear words of yours in the chat can be that yes. If there are none, you get a card:

- **Merge this change.** The agent does not ask when you wrote it in the project chat or in the change's thread, such as "merge it when it passes". It still asks for [files that always ask](/use/review/#let-finished-changes-merge-by-themselves). Your yes lasts through minor changes, such as a fixed conflict or a failed check. If the code changes substantially after it, the agent asks again and says what is different. To take it back, write "wait, do not merge it". It does not ask when your [merge rule](/use/review/#let-finished-changes-merge-by-themselves) allows the change.
- **Merge finished changes without asking** until a time, such as "you are free to merge for the next 6 hours".
- **Change the project's settings**, such as "turn on the security review". A change of the environment and turning on deploys always show a card.
- **Allow a blocked address.** This always shows a card. See [When a host is blocked](/agents/environments/#when-a-host-is-blocked).
- **Run a failed deploy again.** See [Production deploys](/connect/cloudflare/#production-deploys).
- **Push a change to GitHub workflow files.** This always shows a card. See [GitHub](/connect/github/#what-agents-can-do).

## After a usage limit

When the limit of your plan stops an agent, the thread shows when the limit resets. The agent then goes on by itself. To go on sooner, press **Continue with another model** and pick one. The work goes on at once with that model.

To go on with no wait, choose the sign-ins that take over: open **Settings > Models** and look for **At a usage limit**. See [At a usage limit](/agents/models/#at-a-usage-limit).

Turn off **Go on after a usage limit** if you want to start the work again yourself. It is in the tools button of a chat, for that chat.

## Farstep's own tools

Agents can also use Farstep itself. They can start and message other threads, work on issues, read changes, read and rerun checks, set reminders and automations, and ask you a question with choices. They never see the value of a variable or a secret. The [limits](/reference/limits/) stop a runaway agent.

## Rules for each tool

Set a tool to **Allow**, **Ask** or **Off**. **Auto**, which **Default** gives you when no other place has a rule, lets auto mode decide. **Allow** runs every call with no check.

| Tool                               | Covers                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------- |
| Run commands                       | Any command in the workspace                                           |
| Change files                       | Changes to files in the workspace                                      |
| Read files                         | Reading files in the workspace                                         |
| Search the web and read pages      | Web searches, and opening a page's address                             |
| Run small programs that call tools | [Programs that call connected tools](/connect/mcp/#many-tools-at-once) |
| Read GitHub                        | Issues, pull requests and code                                         |
| Change GitHub                      | Pushes, pull requests, comments and reviews                            |
| Read Linear                        | Issues, projects and comments                                          |
| Change Linear                      | New and changed issues, and comments                                   |

You can also turn off all skills, one skill, or one MCP connection. Each tool of an MCP connection can have its own rule.

:::note
**Change GitHub** and **Change Linear** cannot wait for an answer in the middle of a request. If you set one of them to **Ask**, those changes are refused.

A thread's own steps still work: it clones, pushes its branch, opens its pull request and merges it when you or your merge rule say so.
:::

:::note
The rules and auto mode apply to every provider. On **Antigravity**, they use the hooks of its CLI, so a tool that you turned off can still be in the model's list, but its calls are refused.
:::

## Where to set them

| Place                      | Applies to                       |
| -------------------------- | -------------------------------- |
| **Settings > Tools**       | Every project and chat           |
| The tools button in a chat | That chat, from the next message |

If a project has rules of its own from before, **Project settings > General** shows them under **Tools**. **Use my settings** takes them away.

The setting nearest to the chat wins. A control that gets its value from another place says so, such as **from Settings**, and **Default** shows that value.

## Answer a request

When a tool needs approval, the chat shows a card with a question, such as **Merge "Add dark mode" into main?** The card says what you need to know, such as the result of the checks and reviews. When an agent wants to change the environment, the card says why, and what the change does. A command or a script shows word for word, and **Exact input** shows all that the agent sends.

Press an answer, or its number. Each one says what happens next. To say no and give another instruction, write it in the last row. The card then keeps the question and your answer, with a green check. Press the question to see the other answers.

A yes is good for that one call. When a card has a choice that allows more in this chat, it says what. For a call that auto mode stopped, that choice allows calls like that one, and not every call of the tool. The actions that agents always ask about do not have it.
