---
title: Memory
description: What agents remember between tasks, and how you read, change and undo it.
---

Agents save facts that a later thread will need: how you like work done, decisions, and things they learned about a codebase. You do not have to ask.

## Farstep learns from your threads

When a thread is quiet for a few minutes, a small model reads its new messages and saves what a later agent would need: your decisions, your corrections, and facts that took effort to find. Most threads give nothing new, and then nothing is saved.

The chat does not show what was saved. To see it, open the memory. Your corrections, decisions and preferences are at the top of the **Index**, under **Rules from the owner**. Every agent gets the index with your next message to it, so a rule there needs no search.

A rule can be about anything, and it can hold for a time or at certain times only. Say it in the chat, such as "make PR titles rhyme for a week" or "after 3 PM on Tuesdays, end your sentences with an exclamation point". Agents follow it while it holds, in your time zone. To end it sooner, say so. A permission, such as to merge or deploy without asking, is not a memory rule: see [Review and merge](/use/review/).

The project chat also keeps notes for itself, in the file `project-chat.md` of the project's memory: what you decided in messages that are too old for it to read again. Other agents do not get these notes.

When you correct something in the project chat, it also passes your message to the open threads whose work it changes.

- Project memory learns from your messages and the agent's answers to them. Work that no person wrote in, such as a task from a schedule, is not read.
- General memory learns only from what you write yourself, not from agents, web pages or repositories. So it saves without asking you.

To turn it off for general memory, open it and switch off **Learn from threads**. To turn it off for a project, say so in the project chat. The project's memory then shows the switch to turn it on again.

The model runs on your ChatGPT sign-in, OpenRouter key or Anthropic key. If you have none of these, it runs on Workers AI in your Cloudflare account, which costs a small amount.

## Two kinds

| Memory             | Holds                            | Where                         |
| ------------------ | -------------------------------- | ----------------------------- |
| **General memory** | Facts about you and how you work | **Settings > Preferences**    |
| **Project memory** | Facts about one project          | **Project settings > Memory** |

General memory reaches every project and chat. Project memory stays in its project. A [shared project](/use/sharing/) uses only its project memory.

## Approve changes to general memory

Threads read text that you did not write, such as web pages and repositories. That text must not be able to change what all your agents believe. So when an agent in a thread changes general memory, the change waits until you approve it. Your user menu shows how many changes wait.

Changes to project memory save at once.

## Read and change it

Memory is a set of short Markdown files. Search them, edit them, or add one with **Add memory**. The **Index** is what agents read first, and it points to the other files.

**Activity** shows each change, with **Learned** on what Farstep saved by itself, and who made it. Open a file's history to bring back an older version.

You can also tell an agent: "Remember that we deploy on Tuesdays", or "Forget what I said about the old API."

## Limits

Each memory holds up to 100 files of up to 16,000 characters. Memory is a git repository in your Cloudflare account.
