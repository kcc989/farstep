---
title: Memory
description: What agents remember between tasks, and how you read, change and undo it.
---

Agents save facts that a later thread will need: how you like work done, decisions, and things they learned about a codebase. You do not have to ask.

## Two kinds

| Memory             | Holds                            | Where                         |
| ------------------ | -------------------------------- | ----------------------------- |
| **General memory** | Facts about you and how you work | **Settings > Preferences**    |
| **Project memory** | Facts about one project          | **Project settings > Memory** |

General memory reaches every project and chat. Project memory stays in its project. A [shared project](/use/sharing/) uses only its project memory.

## Approve changes to general memory

Threads read text that you did not write, such as web pages and repositories. That text must not be able to change what all your agents believe. So a thread's change to general memory waits until you approve it. Your user menu shows how many changes wait.

Changes to project memory save at once.

## Read and change it

Memory is a set of short Markdown files. Search them, edit them, or add one with **Add memory**. The **Index** is what agents read first, and it points to the other files.

**Activity** shows each change and who made it. Open a file's history to bring back an older version.

You can also tell an agent: "Remember that we deploy on Tuesdays", or "Forget what I said about the old API."

## Limits

Each memory holds up to 100 files of up to 16,000 characters. Memory is a git repository in your Cloudflare account.
