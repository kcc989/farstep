---
title: Chats
description: Use a chat for questions and one-off work, with files, voice, commands and a side chat.
---

A chat is one conversation with an agent, with no project around it. Use it to ask a question, search the web, write a script or make an artifact. Press **New chat**, or ⇧⌘O. You can also type a question in search (⌘K) and pick **Ask Farstep**: a new chat opens with your words in the message box.

A chat with an answer that you have not seen has a blue dot in the sidebar, and is under **Unread messages** in the **Inbox**. Open the chat to mark it as read.

For work on a codebase, make a [project](/start/first-project/) instead. It can run many threads and remembers more about the work.

## The message box

| To do this                          | Use                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Add files or images                 | **+**, or paste them, or drop them on the chat. Up to 10, 30 MB each.    |
| Run a skill or command              | Type `/`                                                                 |
| Name a file, thread or connection   | Type `@`                                                                 |
| Run a command yourself              | Type `!` before it, in a thread                                          |
| Speak your message                  | The microphone. Farstep writes your words in the box, and you send them. |
| Change model, effort or permissions | The controls below the box                                               |

Press an image or a file in the message box or in the chat to open it over the app. From there you can download a file that was sent. A PDF opens in a new tab, or in Quick Look in the Mac app.

When you paste more than 4,000 characters, the text becomes a file on the message, and the box stays free for your own words. Shorter text goes in the box. So does a paste after `!`, because a command takes no files.

A new chat gets its `@` list, and the commands below, with its first message.

Voice input uses your OpenRouter key. Without one, the microphone uses your browser's own dictation, where the browser has it.

These commands work in every chat:

| Command                   | What it does                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `/stop`                   | Stops the current turn                                                                                                                |
| `/resolve`                | Marks the thread resolved                                                                                                             |
| `/context`                | Opens the project's context panel                                                                                                     |
| `/land`                   | Merges the thread's pull request or change (threads only)                                                                             |
| `/goal [outcome]`         | Works until the outcome is met. In a project chat, it starts one thread for the [goal](/use/goals/). Elsewhere it needs a Claude plan |
| `/compact [instructions]` | Summarizes the earlier conversation to free context (not on Antigravity, and not in a project chat)                                   |

Your own [skills and commands](/agents/skills/) are in the same list.

## Run a command yourself

In a thread, start the message with `!` to run it as a command in the workspace, such as `!bun test`. No model takes part, so it costs nothing and the answer is the output itself. The agent reads the output with your next message, so you can write "fix this" after a failed test.

The command runs in the agent's folder, with the project's environment variables. While the agent works, it waits for the end of the turn. It stops after 10 minutes, or when you press Stop. Files that it changes are pushed with the agent's next turn.

## Write while the agent works

A message you send while the agent works reaches it after its current step, so you can correct its course without a stop. It does not wait for a long command either: after some seconds the command goes on in the background, and the agent reads your message. When the command ends, the agent goes on with its result. A message that starts with `/` or `!` waits for the end of the turn.

With ChatGPT, OpenRouter or an API key, a message still waits for a subagent that works. On Antigravity, steps that the agent takes while a command runs in the background show only when that command ends. Its answers show at once.

Until the agent has it, you can edit your message, remove it, or press **Send now**. The agent then reads it at once if it can. If it cannot, its turn stops and your message comes next.

Press Esc to stop the agent.

## Reply to one message

In a project chat, point at a message and press **Reply**. It shows in a small card above your text, and **×** takes it away. Your sent message shows what it answers: press that line to go to the message. The agent, and a thread that gets your message from the project chat, see it too.

## React with an emoji

Point at a message and press the smiley to put an emoji on it. Press the emoji under the message to take it off.

- When the agent's newest message asks a question, 👍 or ✅ means yes and 👎 or ❌ means no. The agent goes on at once.
- The agent sees every other reaction to its messages with your next message. It does not start work for them.
- The agent can react to your messages too. 👀 means that it has seen your message and the answer takes a while. The 👀 goes away when the answer is there. When no words are needed, an emoji can be the whole answer.

## Ask on the side

Press ⌘; to open the side chat, and ask something such as "Why did it change that file?" Another agent answers while the agent of the chat goes on with its work. It reads the chat, the code and the changes, and can search the web. It cannot change a file or run a command. In a thread, **Open side chat** is also in the menu at the top.

Nothing goes into the main chat by itself. Press **Send to main chat** under an answer to give it to the agent there. That agent does not read it as your yes to a merge.

The side chat uses the model of the chat where it can, and its cost counts with the chat. It stays until you press **Clear**, close the browser tab or quit the Mac app. With only Antigravity connected, or with Claude in a chat that has no files, it needs a ChatGPT sign-in, an OpenRouter key or an Anthropic key too.

## Change what you said

Point at a message to copy or edit it. **Edit** removes the messages after it and sends your new text. In a thread, the files go back to that point too, unless you clear **Bring the files back to that point too**. The later work stays in the branch's history, and changes that others merged stay. A message that the agent read in the middle of its work has no point of its own, so there the files do not change.

**Fork from here** starts a new thread with a copy of the conversation to that point. The first thread stays as it is.

## Share and export

**Share or export**, in the chat's menu, makes a read-only link. People with the link see the messages up to that moment and the names of the tools. They do not see tool output, thinking or files. Press **Update to now** to include newer messages, or **Turn off link** to end access.

If your deployment is behind [Cloudflare Access](/deploy/access/), people must pass Access to open the link.

You can also export the conversation as Markdown (with or without tool calls) or JSON.

## How much context is left

The ring below the message box shows [how much of your plan's weekly limit is used](/deploy/usage/#usage). Press it to also see how full the model's context is, and press **Compact** there to summarize the earlier conversation. A project chat has no **Compact**: each message starts from memory and the recent turns.

A thread of a project does not need this. When its context is nearly full, the agent reports what is done and what is left, and the thread goes on in a new session, with your requests, that report and the end of the conversation. (Not on Antigravity.)
