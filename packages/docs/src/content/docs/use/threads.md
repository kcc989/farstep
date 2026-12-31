---
title: Projects and threads
description: Give a project work, follow its threads, and step in when a thread needs you.
---

You give a project work in its chat. The project chat starts threads, sends your follow-ups to the right one and tells you what they report.

## Start work

Write what you want in the project chat. To start several tasks, put them in one message:

> Update our dependencies, fix the flaky login test, and tell me why the build got slower last week.

Each task of its own gets its own thread, and all of them start together: up to 20 for one message. Small or related tasks can share a thread. Many threads at the same time use up a plan faster. When a plan reaches its limit, its threads go on by themselves after the reset.

A thread starts with your own message and its files, marked **Forwarded from project chat**. The project chat adds a short note when the thread needs one: press the line to read it.

The project chat says in one sentence what the work will find out or change. The row below it is the thread: press it to open the thread.

Small questions get an answer in the chat, with no thread. New work in an area where a thread already works goes to that thread.

You decide how the project chat hands out work. Tell it, for example:

- "Propose threads first, and wait for my yes."
- "Run at most two threads at a time."
- "Answer that here, with no thread."

It remembers what you want for later work too. These are instructions that the agent follows, not a fixed limit.

You can also ask how a thread's work goes, for example "How is the login fix going?". The thread answers in the project chat, under its own title, and goes on with its work. It answers after its current step, so a long command can delay the answer.

## Try a task several times

For a task with more than one good answer, let 2 to 4 threads do it and keep the best result. Ask for it in the project chat:

> Redesign the search page. Try it 3 times, and I pick one.

You can also press **Try several times** in the menu of a thread. That thread goes on as the first attempt, and the others start from the beginning. Each attempt costs about as much as the task itself.

When all attempts end, the project chat compares them and says which one it would keep. The **Attempts** tab in each of these threads shows them side by side, with the report, the size of the change, its checks and the cost. Press **Keep this one**, or tell the project chat which one to keep. The others stop, and their changes are closed without a merge. Their branches stay.

No attempt merges by itself before you choose. When you merge one, you also keep it.

## Follow threads

The **Threads** tab beside the project chat lists every thread once, in four groups. Each group has its own icon:

- **Waiting on you**, a ring that is half full: the thread has a question, a tool to approve, a sign-in to renew, or a finished change for you to merge.
- **Working**, a spinner: the agent works, or the checks, the reviews or the merge of its change still run.
- **Idle**, a ring of dots: nothing runs, and nothing needs you.
- **Resolved**, a check: the work is over. This group is closed at first.

Press the name of a group to close or open it. A closed group has a blue dot when something in it needs you, and a gray dot when something in it is unread. Each row says what the thread asks, does now or said last. Below that are its pull requests, such as **#577** or **3 merged**, and the newest artifact it made. Press **Merge** on a row to put its change in the [merge queue](/use/review/#merge). Search by title, or filter by **All**, **Needs you** and **Resolved**. **Needs you** also has the threads with an unread answer.

A thread with an answer that you have not seen has a bold title and a gray dot. Open the thread to mark it as read, or right-click it and press **Mark as read**. When you merge or resolve a thread yourself, it counts as read. The number on the tab counts the threads that need you or are unread, each one once. In a shared project, an answer is read when one person has seen it.

Press a thread to open it beside the chat. In a narrow window it opens as a page. You can change the width of the panel, close it, or make it full screen.

Right-click a thread in the list for its menu. You can open it in a new window, share it, hide its attachments, rename it, pin it to the top, resolve it or delete it. The letter beside a row picks it while the menu is open.

**Add a reminder** sets a thread aside for some hours or days. It is under **Idle** with the time of the reminder, and out of the inbox. When the time comes, you get a notification and the thread is back under **Waiting on you**, until you press **Clear the reminder** or write to it. A thread that needs an answer before that comes back early.

Inside a thread you see each step the agent took. Press ⌘' to show more or less detail: **Normal**, **Thinking** or **Everything**.

An agent can give a part of its work to a subagent, such as a search through many files. On Claude, ChatGPT, OpenRouter and Anthropic API, the subagent has one row among the steps. Open it to see what it was asked, its own steps and its answer.

An agent can leave a command or a subagent running in the background. A button over the message box then says how many run, also when the agent itself has stopped. Press it to see what each one does and for how long. What a subagent does while the agent rests shows when the agent goes on.

A thread that only waits for such a command, for checks or for another thread shows as working. It goes on by itself, so you need not write to it.

## Let the project chat keep you up to date

You do not need to ask how the work stands. When a thread finishes, gets stuck or needs you, the project chat writes to you. For a finished change it waits until the checks and reviews ended, and then says what is ready.

It also does the next step that you asked for. For example:

> Fix the export bug and merge it when it passes. Then start on the import page.

Tell the chat when you want less news, such as "only write when something needs me". When you talk with a thread directly, you get its answer there.

## See what needs you in all projects

**Inbox**, in the sidebar or in the bar at the bottom on a phone, lists everything that waits for you, from every project and chat. Its number counts questions, approvals, sign-ins to renew, merges that broke something, finished changes to merge, and unread messages. Something that needs you and is also unread counts once. An item goes away by itself when it is done.

You also see it from outside Farstep. The icon of the browser tab has a blue dot while the number is not zero. The Dock icon of the Mac app shows the number, and so does the icon of the installed web app where the browser supports it.

Under these is **Unread messages**: answers that you have not seen and that need no action. An item above that has an unread answer shows a gray dot. Open the thread or press **Mark as read** to take one away. **Mark all as read** at the top of the inbox does this for all threads of all projects. Your questions, approvals and changes stay in the list. In a shared project, this marks the answers as read for everyone.

- Answer a question, allow a tool or merge a change with the buttons on the item. When there is more to read first, the button opens the thread.
- Press an item to open its thread in its project, beside the project chat.
- Press the clock to put an item away for a day. It comes back sooner if it changes.
- Right-click an item for its menu, also to mark its answer as read. On a touch screen, press and hold.
- Press the cross to dismiss an item. It stays away until there is something new, such as another question or a new commit. This does not answer the agent: a thread that waits for you still waits.
- **History** shows what you dismissed, what you answered or merged, and what ended without you. Open the thread from there, or answer or put back an item that is still open.
- **Suggested by your agents** holds changes that agents propose to how they work. They do not count in the number.

## Ask another project

Each project has its own context. When you need something from another one, ask in the project chat, for example: "Ask my Newsletter project which day the January issue goes out." The answer comes back to your chat.

You see the first message before it goes:

- **Allow once** sends this message, and the other project can answer it.
- **Always allow** lets the two projects message each other from then on.
- **Deny** sends nothing.

To turn this off for a project, open **Project settings > General** and turn off **Let this project and other projects message each other**. That also clears what you always allow. Shared projects cannot send or get such messages.

## Step in

Write to a thread at any time. You do not need to stop it first: the agent reads your message after its current step and goes on with it. When a thread shows **Needs you**, it has one of these:

- **A question.** Pick an answer, write your own, or skip it.
- **A tool to approve.** Pick an answer or press its number. You can also write what to do instead. See [Agent controls](/agents/controls/).
- **A plan.** Approve it, or write what to change.
- **A sign-in to renew.** Sign in again, or choose another credential.

The card of a question or an approval is also at the end of the project chat, under the name of its thread. Answer it there, and the thread goes on. When there is more to read first, its button opens the thread. The chat shows the newest three, with a link to the inbox for the others.

Threads can also message each other when one depends on another's work. When a thread finds other work, it says so in its report and does not start a thread for it. You see these messages in both threads. An agent can read what was written in another thread of the same project. When an agent needs the result of a thread that it started, it goes on by itself as soon as that thread ends.

## Choose a model for a thread

**Project settings > General > Models** has the model of the project chat, and the model and effort of the threads. You can choose another model or effort for one thread, or another model for the project chat, below its message box. You can also ask for it in the project chat, for example "Fix the login bug with Opus, high effort".

## Finish

Press **Resolve** when you are done with a thread. A merge resolves its thread for you. To go on with a resolved thread, write to it: your message opens it again.

The project chat can also stop, resolve, reopen and rename threads. Tell it, for example, "Stop the dark mode thread" or "Resolve the threads that are done".

**Delete** removes a thread and its transcript for good.

## Get notified

Open **Settings > General** and turn on notifications on each device. You hear about threads that wait on you or are ready for review, also while Farstep is closed.

- **Browser**: they come through your browser's push service, which cannot read them. On a laptop or desktop, the browser itself must run.
- **iPhone and iPad**: first press **Share**, then **Add to Home Screen**. Open Farstep from there, sign in, and turn notifications on.
- **Mac app**: they come from every deployment that you are signed in to, also while the window is closed. After you quit the app, none come.

A device that you sign out gets no more notifications.
