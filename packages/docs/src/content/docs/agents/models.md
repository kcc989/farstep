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
- **Chat titles, side questions and suggested messages** use ChatGPT, OpenRouter or Anthropic API. With only Claude or Antigravity, a chat keeps its first line as its title.
- **Voice input** uses OpenRouter.

## When more than one sign-in runs a model

Each model shows once, and Farstep chooses the sign-in: first your subscriptions, then the Anthropic API key, then OpenRouter.

If you connect both a Claude plan and an Anthropic API key, Farstep uses the key for chats and the plan for threads that work on code. The key answers faster and uses API credits. To use your plan for chats too, set **Settings > Models > Claude in chats** to **Subscription**. The change applies from your next message. A thread with a model that you chose for it changes when you choose a model again.

The model menu of a thread says which sign-in the thread runs on.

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

| For                 | Set it in                                           |
| ------------------- | --------------------------------------------------- |
| A new chat          | The picker below the message box                    |
| A project's threads | **Project settings > General > Thread model**       |
| A project's chat    | **Project settings > General > Orchestrator model** |
| One thread          | The picker below its message box                    |

In a project's chat you can also name the model for a new thread, such as "start a Fable thread" or "redo the UI with Neon". A short name means the first model in your list that fits it. If none fits, it means the newest one that your sign-ins can run. If the name is not clear, the chat asks you.

**Effort** sets how long the model thinks before it answers. More effort is slower and uses more tokens. The levels depend on the model. **Default** is medium on an API key or ChatGPT, and the vendor's own default in Claude Code.

## Let a small model take clear decisions

**Settings > Models > Fast decisions** has two parts. Both are off until you turn them on.

- **Send clear messages straight to their thread**: in a project chat, a small model decides in less than a second where a clear message goes. The project chat still answers all that is not clear.
- **Read the result when an agent gives no report**: the thread does not stop to ask you if the agent's last message is clear.

Start with **Trial**. Farstep then compares the small model with your agent on 200 real examples and changes nothing. Where the two answers differ, you choose which was right. If the small model was right at least as often as your agent, **On** appears. For messages it must also be faster.

Only you can see the examples. **Off** deletes them. Shared projects do not take part.

To see what is left on each plan, open [Usage](/deploy/usage/).
