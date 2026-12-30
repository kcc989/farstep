---
title: Models and sign-ins
description: Connect Claude, ChatGPT, Antigravity, OpenRouter or an Anthropic key, and choose which model does what.
---

Agents run on your own plan or API key. Open **Settings > Models** and press **Connect**. You connect each one once, and every project of yours can use it. [Shared projects](/use/sharing/) run on your organization's keys instead.

| Provider               | You need                           | How it runs                                       |
| ---------------------- | ---------------------------------- | ------------------------------------------------- |
| **Claude**             | A Claude plan                      | Claude Code, in the thread's container            |
| **ChatGPT**            | A Plus or Pro plan                 | Farstep's own agent, with your Codex access       |
| **Google Antigravity** | A Google account with Antigravity  | The Antigravity CLI, in the thread's container    |
| **OpenRouter**         | An OpenRouter account              | Farstep's own agent, with any model on OpenRouter |
| **Anthropic API**      | An API key from the Claude Console | Farstep's own agent, with Claude models           |

## Differences between them

All of them can chat, work on code, use [skills](/agents/skills/) and search the web. Some features depend on the provider:

- **Chats start faster** on ChatGPT, OpenRouter and Anthropic API, because a plain chat does not need a container. Claude and Antigravity start one.
- **[Plugins](/agents/skills/#plugins)** work on Claude only.
- **[Agent controls](/agents/controls/)** apply to every provider. The effort setting does not: Antigravity's CLI has no setting for it that Farstep uses.
- **Chat titles and suggested messages** use ChatGPT, OpenRouter or Anthropic API. With only Claude or Antigravity, a chat keeps its first line as its title.
- **The [side chat](/use/chats/#ask-on-the-side)** works with every provider but Antigravity. With Claude it needs a thread or chat that has files.
- **Voice input** uses OpenRouter.

## When more than one sign-in runs a model

Each model shows once, and Farstep chooses the sign-in: first your subscriptions, then the Anthropic API key, then OpenRouter.

If you connect both a Claude plan and an Anthropic API key, Farstep uses the key for chats and the plan for threads that work on code. The key answers faster and uses API credits. To use your plan for chats too, set **Settings > Models > Claude in chats** to **Subscription**. The change applies from your next message. A thread with a model that you chose for it changes when you choose a model again.

The model menu of a thread says which sign-in the thread runs on.

## At a usage limit

When a plan is used up, a thread waits until the limit resets. To go on at once, open **Settings > Models**, look for **At a usage limit**, and press **Add** for each sign-in that can take over. You see this with two or more sign-ins. The arrows change the order.

- The thread goes on with the first of them that is not used up. The conversation and the files go along, and a line in the chat says which model works now.
- It keeps the same model if the sign-in has it. If not, it uses the first model of your list that the sign-in has.
- It comes back to its own model with its first turn after the reset. If the provider does not say when that is, it tries again after an hour.
- An API key costs credits. Farstep never uses one here unless you add it.

If all of them are used up, the thread waits for the first one that resets. A thread that waits already takes the new order when you press **Try again**. [Go on after a usage limit](/agents/controls/#after-a-usage-limit) turns this off for one chat.

## Sign in

**Claude and Antigravity**: press **Connect**, approve the sign-in in the new tab, and paste the code that the page shows. A Claude sign-in lasts one year.

**ChatGPT**: Farstep shows a code to enter on the ChatGPT page. First turn on device code sign-in in ChatGPT, under **Settings > Security**.

**OpenRouter**: approve it on the OpenRouter page, or paste a key. **Anthropic API**: paste a key.

You can also sign in from your own machine with the [command line](/reference/cli/#connect-a-provider) or the Mac app. Then there is no code to copy.

If a sign-in stops working, threads that use it wait for you. Sign in again and they continue. Your user menu shows how many sign-ins need you.

## Make your list of models

**Settings > Models** is one list of models for all your sign-ins. Every model menu shows it in your order. The first 8 models show at once, and the rest are under **More models**.

The list starts with the newest models that your sign-ins offer, such as the newest Claude Opus. Farstep reads what they offer once a day (Antigravity: once), so a newer version joins the list on its own if your version of Farstep can run it. Models that you sorted or added stay, and models that you removed stay out.

- **Add**: press **Add model** and search all your providers. You can also type a model id.
- **Sort**: drag a model, or use its arrows.
- **Remove**: press the cross. Threads that use the model keep it.

## Choose a model

| For                              | Set it in                               |
| -------------------------------- | --------------------------------------- |
| A new chat                       | The picker below the message box        |
| A project's chat and its threads | **Project settings > General > Models** |
| One thread, or the project chat  | The picker below its message box        |

In a project's chat you can also name the model for a new thread, such as "start a Fable thread" or "redo the UI with Neon". A short name means the first model in your list that fits it. If none fits, it means the newest one that your sign-ins can run. If the name is not clear, the chat asks you.

**Effort** sets how long the model thinks before it answers. More effort is slower and uses more tokens. The levels depend on the model, and each thread shows the one that it runs at. Set it for all threads of a project in **Project settings > General > Models**, or for one thread in the picker below its message box. **Settings > Models > How long agents think** sets it for all your projects and chats that have no level of their own. When you set none, it is the level that the model's maker suggests, such as medium for Opus 5.6. In a project's chat there is nothing to set: the model chooses by itself.

You can also say it in the project chat, such as "use high effort by default" or "start a thread on Opus with max effort".

To see what is left on each plan, open [Usage](/deploy/usage/).
