---
title: Models and sign-ins
description: Connect Claude, ChatGPT, Antigravity, OpenRouter or an Anthropic key, and choose which model does what.
---

Agents run on your own plan or API key. Open **Settings > Credentials** and press **Connect**. You connect each one once, and every project of yours can use it. [Shared projects](/use/sharing/) run on your organization's keys instead.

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
- **[Agent controls](/agents/controls/)** are only partly enforced on Antigravity. They apply to MCP tools. Its CLI has no setting for its own tools or effort, so Farstep asks the model to follow those.
- **Chat titles, side questions and suggested messages** use ChatGPT, OpenRouter or Anthropic API. With only Claude or Antigravity, a chat keeps its first line as its title.
- **Voice input** uses OpenRouter.

If you connect both a Claude plan and an Anthropic API key, Farstep uses the key for chats and the plan for threads that work on code. A model you choose for one thread stays as you set it.

## Sign in

**Claude and Antigravity**: press **Connect**, approve the sign-in in the new tab, and paste the code that the page shows. A Claude sign-in lasts one year.

**ChatGPT**: Farstep shows a code to enter on the ChatGPT page. First turn on device code sign-in in ChatGPT, under **Settings > Security**.

**OpenRouter**: approve it on the OpenRouter page, or paste a key. **Anthropic API**: paste a key.

You can also sign in from your own machine with the [command line](/reference/cli/#connect-a-provider) or the Mac app. Then there is no code to copy.

If a sign-in stops working, threads that use it wait for you. Sign in again and they continue. Your user menu shows how many sign-ins need you.

## Choose what the pickers show

**Settings > Models** lists each provider's models. Turn models on or off, add a model by its id, and star the ones you use most to put them first.

## Choose a model

| For                 | Set it in                                           |
| ------------------- | --------------------------------------------------- |
| A new chat          | The picker below the message box                    |
| A project's threads | **Project settings > General > Thread model**       |
| A project's chat    | **Project settings > General > Orchestrator model** |
| One thread          | The picker below its message box                    |

**Effort** sets how long the model thinks before it answers. More effort is slower and uses more tokens. The levels depend on the model.

To see what is left on each plan, open [Usage](/deploy/usage/).
