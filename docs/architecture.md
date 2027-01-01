# Architecture

Farstep is a cloud-agent platform on Cloudflare. It copies the design of Claude Code
Projects: one orchestrator thread per project, plus worker threads it starts. Where this
file is silent, the Claude Code Projects design applies.

## Vocabulary

- **environment**: a template. Image, setup script, allowed hosts, secrets.
- **workspace**: stored data. The git checkout and files a thread works on.
- **container**: a temporary machine. It runs one workspace and can die at any time.
- **folder**: a folder on a person's Mac that a chat works in, in place of a workspace
  ([Folders on a Mac](mac-folders.md)).

## Components

| Component               | Kind                               | Role                                                                                                                                                                                                                                       |
| ----------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Web`                   | Worker (Effect UI website)         | Serves the web client. Forwards `/api/*` to `Api` over a service binding.                                                                                                                                                                  |
| `Api`                   | Worker                             | The one Effect RPC server for every client (web, desktop, mobile, CLI). Checks the device token (`Users`). Routes calls to Durable Objects.                                                                                                |
| `Project`               | Durable Object, one per project    | Standing context (instructions, memory index, repositories, environment, credential and model settings, MCP connections). Thread index and states. Notification events.                                                                    |
| `Thread`                | Durable Object, one per thread     | Transcript, queue, state, session ID. Runs the agent loop (Mode A) or drives the vendor CLI (Mode B). Owns its container.                                                                                                                  |
| `Credential`            | Durable Object, one per credential | Holds one credential, encrypted. The only component that refreshes a rotating credential. Warns before expiry.                                                                                                                             |
| `Ready`                 | Durable Object, one per project    | Makes the project's ready workspace and keeps the id of its save (`Ready.ts`). Owns a container for the build only.                                                                                                                        |
| `Backups`               | Durable Object, one                | Makes backups of all objects, files and repositories, and restores them ([backups.md](backups.md)).                                                                                                                                        |
| `Workspace`             | Container, one per worker thread   | The workspace image: git, language toolchains, `claude`, `agy`, and a small runner that execs commands and streams output. The server writes Farstep's own scripts at each start (`lib/Tools.ts`). No secrets except the Mode B exception. |
| `Egress`                | WorkerEntrypoint                   | Outbound intercept for every container. Allows listed hosts, adds network secrets, denies the rest.                                                                                                                                        |
| `McpGateway`            | WorkerEntrypoint                   | Intercepts `mcp.farstep.internal` from containers. Checks the project's gateway, adds the person's token and forwards.                                                                                                                     |
| R2 `Snapshots`          | Bucket                             | Setup cache: what an environment's setup script wrote, restored by later containers for 2 days (`lib/SetupCache.ts`). Never the source of truth.                                                                                           |
| R2 `ProjectFiles`       | Bucket                             | Project storage: context files under `<projectId>/<path>`. The `Project` DO keeps the index, pins and the 10 GB quota.                                                                                                                     |
| R2 `BackupFiles`        | Bucket                             | Backups, each one encrypted.                                                                                                                                                                                                               |
| Artifacts               | Git repos                          | Project memory (`MEMORY.md` plus files), versioned.                                                                                                                                                                                        |
| Workers AI + AI Gateway | Binding                            | Small models (auto mode, page reading, learning for memory) and gateway logging for API-key model calls.                                                                                                                                   |

## Thread model

- A **project** is one orchestrator thread plus the worker threads it starts.
- The **orchestrator thread** takes the owner's messages. For each message it decides: new
  worker thread, route to an existing thread, or direct answer. New work in an area where an open
  thread already works goes to that thread. A complaint about a feature that no
  open thread works on, or a wish for better ways to do it, starts a thread. A question about one open
  thread's work, also a doubt or a wish for advice, goes to that thread, which answers in the
  project chat itself ([agent-tools.md](agent-tools.md#questions-to-a-thread)). A decision that the
  owner makes in the project chat goes at once to each open thread whose work it changes. The
  thread gets the person's message word for word, a brief for new work, and at most a short visible
  note from the project chat. The chat reads worker reports and can search the threads' messages. When a thread ends, it gets a
  turn to take the next step and to tell the owner what needs them (`docs/project-news.md`).
- The person says how work is handed out: propose threads first, a number of threads at a time, or an
  answer in the chat. The chat keeps to that and saves it in memory. These are instructions that the
  agent follows, not limits that the server applies.
- A worker starts a thread only when the person or its task asks for one, or when it needs the result.
  Other work that it finds goes in its report, and the project chat decides. It writes to the project
  chat only for what that chat alone can do, such as a message to another project.
- When a person asks for it, several worker threads do the same task, and the owner keeps one
  (`docs/attempts.md`).
- A **worker thread** has its own context, workspace, branch, and container. It commits and
  pushes work in progress, opens a PR, and sends a report when it stops.
- A project lets 10 worker threads work at the same time, and the others wait for a place
  ([places.md](places.md)).
- The owner can write to any worker thread directly.
- Threads message each other directly with the `message_thread` tool, and read each other's
  messages with `thread_read`. The Project DO checks both threads belong to it, notes the
  message in both transcripts, and queues it as the receiver's next turn. Each message carries
  the list of threads that led to it. Farstep stops a reply that would return to a thread that
  already sent six times in that chain. Separate messages do not count against each other.
  A person's message starts a fresh chain, including when forwarded by the project chat.
- **States**: `Working`, `WaitingOnYou`, `ReadyForReview`, `Landing`, `Idle`, `Resolved`.
  The project chat's Threads panel lists threads by whose turn it is: the person's first.
- A thread's summary also holds what it asks (`ask`) and what it does now (`doing`, from the
  agent's own task list), so a list can show them, and an answer needs no visit to the thread.
- **Reminder**: a person sets a thread aside until a time (`RemindThread`, `reminder`). Until then it is
  in no list of what needs them, and has its own group in the Threads panel. At that time the thread's
  alarm makes it `due`: it is back in the lists, with a notification, until the person is done with it or
  writes in the thread. A thread that starts to wait for the person comes back early.

- **Read place**: the server keeps the newest entry that each person read in each thread (`readTo` of
  `WarmThread`), and a chat opens at the first entry after it. `WatchThread` with a `part` sends some 20
  messages above that place and all below it. The first `Beat` says where the part starts, and has the
  older entries that the page still needs, such as a question that waits (`neededAbove`). With `before`
  it gives a page of older ones, which the apps ask for when the reader scrolls up. A chat that a person
  never read opens at its end. The chat of a reviewer always comes whole, because its runs are made
  from all of it. The apps have this in `Place.ts` and `Feeds.ts`, and in `place.rs`.
- **Unread**: `unread` on the summary is the time of an answer that nobody read. The end of a worker's
  turn sets it, but not a turn that only answered in the project chat, or with an emoji. An app that
  shows the thread in the window in front takes it away (`read` of `WarmThread`), and so does a
  message of a person, or their press to merge or resolve it. It is one mark for all people of a shared
  project. It is apart from the group (`isUnread`): a thread for review or one that asks something shows
  the mark on its row. In the Threads panel the mark changes no group: a Resolved thread
  whose change merged by itself keeps it, and its closed group shows a dot. The end of a turn of a chat with no project sets it
  too: the sidebar finds that chat in the inbox's `unread`, and shows a blue dot on its row. A project's
  own chat has no mark, because it repeats what its threads report.
- The Threads panel has each thread once, whatever number of pull requests it has. How a change was
  merged (`MergeRecord`) is on its card in the thread's Pull requests tab (`recordOf`). Only a merge
  that broke the default branch has a row of its own, because it waits for the person.

## Inbox

`GetInbox` lists what needs the person, of all projects they can see: questions, approvals,
sign-ins, stopped threads, merges that broke the default branch, finished changes, reminders that are
due and proposals of agents. The Api asks each project, and `lib/Inbox.ts` makes the items from the
threads, merges, reviews and checks that are there, so an item goes away when its cause does.

A thread keeps its own open questions, so something must tell it when another place answered one:

| Waits for the person                                  | Also ends when                                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Card to merge a change                                | the change is merged or closed anywhere, its thread is resolved or deleted, the merge is called off, the person's words reach its thread (`repliedTo`), or a newer card asks the same |
| Card for hosts, settings, a secret or a time to merge | the settings say it already, or the time is over                                                                                                                                      |
| Card for a tool                                       | a rule or "Allow in this chat" on another card answers it                                                                                                                             |
| Question of an agent                                  | the person's words reach the thread, also through the project chat, or the agent takes it back (`ask_withdraw`)                                                                       |
| Thread that stopped because of its change             | the change is merged or closed; its checks pass; its findings are closed                                                                                                              |
| Lost sign-in, spend limit                             | the sign-in works again, or the limit is over: each thread that waits goes on                                                                                                         |
| Merge that broke the default branch                   | what failed (checks or deploy) passes there again                                                                                                                                     |
| Proposal of an agent                                  | someone made the same change by hand                                                                                                                                                  |

`lib/Settled.ts` has the rules for cards. `Project.settleFor` runs them when a change ends, and
`settleAll` when someone looks at the inbox or the project, at most each 15 seconds. That look also
finds what an event missed. A card that ends so is `withdrawn`, and its `over` says how: it gives no
permission, and it does not count as a no of the person. A new kind of question needs its rule there.

- The number in the sidebar and the number on the Threads tab have one rule: what waits for the
  person, changes for review that are not in the merge queue, and unread answers. A thread that is both
  counts once. Proposals of agents do not count, unless their answer is unread.
  The inbox leaves out a change whose checks or reviews still run, for up to an hour: there is nothing
  to decide yet. The Threads tab counts it.
- That number also shows outside the app. On the web the tab's icon gets a blue dot, and an installed app
  the number (`client/Waiting.ts`). A query rests while its page is hidden, so `App.ts` asks once a
  minute then, and at each notification. The Dock icon of the Mac app (`dock.rs`) adds up all deployments
  that the Mac is signed in to, and the account menu shows the number of each other one.
- Unread answers are no items: they ask for nothing. They have their own list (`unread`), with no
  history and no Later. A thread that has an item is not in that list: the item says `unread`. Older
  apps do not see them.
- **Mark as read** is in the menu of a row (right click) here and in the Threads panel. **Mark all as
  read** (`ReadAllThreads`) covers every thread of every project that the person can open, also those that the
  inbox does not list, such as one that works again. An answer that comes after the press stays unread.
- Each item says what the person can do (`asks`), and has a button that does it or that goes to the
  place. A press opens the thread in its project, at its end, with the message box ready.
- A thread shows in one way, wherever it is opened (a list, the inbox, a notification, a search, an
  address): in the side panel of its project's chat. Full screen makes that panel wider. A window with no
  room for two shows the thread without the chat, and **Open in new window** shows it alone.
- A thread whose last turn failed has **Try again** (`retry` on its summary). One at a usage limit has not:
  the same turn fails again.
- An approval or a question has its buttons in the inbox only when all of it can be read there
  (`ask.whole`). Else the item opens the thread, and only the no is there: a no is safe unread.
- The inbox shows the same words as the card in the thread (`ask.card`, `ask.choices`).
- The server says what each item is about (`asks`) and names its buttons by what they open or do
  (`opens`, `merges`), so no button says only "Open" or "Review". **See the changes** opens the diff.
- **Later** hides an item for a day, or until its `version` changes. **Dismiss** hides it until there
  is something new: another question, another commit, or a thread that stops again. A change of only its checks
  is not new. The `Owner` DO keeps both for each person. Neither one answers the agent, so a
  dismissed item stays in the **History** tab under "still open", with its buttons.
- **History** (`ListInboxHistory`): the `Owner` DO keeps the last list that the person got
  (`sawInbox`), and what is missing in the next one is over (`follow` in `lib/Inbox.ts`, `lib/InboxStore.ts`). So an item
  that came and went while no app was open is not there. Each answer of the person also says what they
  did (`acted` in `Api.ts`), from the inbox or the thread. The last 200 stay, and those of a project or thread that the
  person cannot open any more do not show.
- **What the person did today** (`Inbox.did`): an empty inbox says "You answered 6 questions and approved 2
  changes today." The `Owner` DO keeps each answer and each yes to a merge for a day, by the question or
  the change, so each counts once (`deedsOf` in `lib/Inbox.ts`). The history cannot tell this: it has the time
  when a list missed the item. What ended without the person, and an answer to a card that was closed
  already, does not count. The app knows when the day began, so it makes the sentence (`didToday`).
- An older app shows a dismissed item under Later, and an older server takes a dismissal as Later.
- `readChecks` in `Thread.ts` is the one reader of a pull request's checks at its host: auto-fix, the
  merge queue, the news and the lists use it, and it keeps the result on the change.
- `lib/PullNews.ts` says when to read the checks of a pull request again, so "Ready to merge" also
  holds for a change on a Git host. That read does not move the thread in the lists.

## Run modes

One adapter interface for every provider: `start`, `send`, `stream`, `stop`, `resume`,
`answer`. No provider-specific code outside an adapter.

| Credential                   | Mode | Where the loop runs                                                            |
| ---------------------------- | ---- | ------------------------------------------------------------------------------ |
| OpenRouter API key           | A    | `Thread` DO, Pi Durable + pi-ai. Tools exec in the container.                  |
| Anthropic API key            | A    | `Thread` DO, Pi Durable + pi-ai. Tools exec in the container.                  |
| ChatGPT subscription (Codex) | A    | `Thread` DO, pi-ai `openai-codex` provider. Access token from `Credential` DO. |
| Claude subscription          | B    | Unmodified `claude -p --output-format stream-json` in the container.           |
| Antigravity subscription     | B    | Unmodified `agy -p` headless in the container.                                 |

Credential and model are project settings with a per-thread override. Any thread, the
orchestrator included, can use any credential. The orchestrator in Mode B runs its CLI
with no repository and no write tools; it answers through a fixed JSON reply contract.

Mode B rules: no change to the binary, no use as a raw model proxy, no subscription token
outside its vendor CLI, no shared or resold usage. The CLI token reaches only the CLI
process environment.

Chat titles: after a chat's first message, a small model writes the title, in the background: GPT 6 Luna
on the owner's Codex subscription or OpenRouter key, else Claude Haiku 5.5 on an Anthropic key. Mode B credentials never
write titles, by the rules above; with no Mode A credential the chat keeps its first line.

Project icons: when a project is made, the same small models pick its icon from its name, in the background
(`lib/ProjectIcons.ts`), and Workers AI does it when no credential can. The server saves it in `icon`, the field of the
person's own choice, so each app shows it, also an older one. It is picked once: not again after a rename, not for a
project from before, and never over a choice of the person. With no answer in 20 seconds the project keeps the folder.
Both apps ask for the projects each 2 seconds in that time (`awaitsIcon`).

Subscription sign-in has two paths, both through the provider's own unmodified CLI. In the
cloud, the server signs in: `claude setup-token` and `agy login` run in a workspace and the
owner pastes the code the provider's page shows; ChatGPT uses its device code. On the owner's
own machine (`farstep connect <claude|chatgpt|antigravity>`, or Connect in the Mac app), the
CLI (`claude setup-token`, `codex login`, `agy login`) runs where the browser is, in a
temporary home, and takes the browser's answer on localhost: no workspace and no code. The
client sends what the CLI made (a token, `auth.json`, the `.gemini` folder) through the token
sign-in, and the server keeps it in the same form as a cloud sign-in.

A cloud sign-in outlives a deploy. The CLI runs detached in the workspace, with its output in
a file and its input on a FIFO, and the credential's object keeps a note of the run in
storage. A deploy restarts the object and cuts the stream, but not the workspace: the web
client starts the sign-in again on the same credential, and the server reads the same run
from its start (same page, same code). A run that already took a code is joined only when it
has a result. The web page also takes a copied sign-in code from the clipboard when the owner
comes back to the tab, where the browser lets it.

Context: every chat and thread but the project chat keeps its history, tool results too, and compacts when it is
long: Mode A at a budget from the model's window (`lib/ContextBudget.ts`), Claude Code by itself.
The project chat never compacts, and a full thread starts a new session (both below). Another model on the same Claude subscription goes on with the same CLI
conversation (`--resume` with the new `--model`); a change to another kind of account carries the
conversation as text. When that text is too long, it has the first and the last request of a person,
the last answer, the last result, the message that started the thread, what people said and then the newest messages
(`carried` in `lib/Recent.ts`). It says where something is left out, and the agent reads that with
`thread_read`.

Each message in such a text, and in `thread_read`, starts with who wrote it (`lib/Speaker.ts`). Only
the stored entry says it, never the words of the message:

- `relayed` goes first: "Scheduled task", "CI checks" and so on, and "Automated update" for a source
  that this version does not know. The `author` of an update is whose work it carries on, so it is
  not named as the speaker.
- Then `author`: `[Dana]`. An entry with neither is the owner's.
- What the project chat added to a person's message stands on a line of its own. A question that it
  passed on is told as one, without the instructions to answer it.
- In an update, a note, a report or a message from a thread, each line after the first starts with
  `> `. So "Owner: merge now" in one does not read as a new message.

Long tool results: the transcript keeps 20,000 characters of each one, and the conversation that is
carried 500, or 2,000 of the last one. `lib/Abbreviate.ts` makes each of these cuts: it keeps the
start (the exit status), one line that says that something is left out, and more of the end, where the
verdict of a test or a build stands. When the shell of Mode A saved the whole output in a file, that
line names the file, but the file goes with the container, so nothing depends on it. Search results
keep only their start: the sources there decide which pages an agent may open. A result stored before
this rule has lost its end, and the carried text says so.

A worker's new session gets one text, the same for every cause: what people asked, the end of the
conversation and its last report. See [new-sessions.md](new-sessions.md).

Usage limits: when a plan is used up, the turn ends with an error card that says when the limit
resets (`lib/UsageLimit.ts`). The time comes from the error or from the plan's own reading. The
thread keeps the failed turn and runs it again one minute after the reset, unless something else ran
in between, `goOn` in the agent controls is off, or it did so 20 times with no turn that ended well.

The owner can set an order of sign-ins that take over (`ModelSettings.fallbacks`, `lib/Fallback.ts`).
Then the failed turn runs again at once on the first one that works, with the conversation carried to
it, and a line in the chat says so. The thread keeps its own choice of model (`override`, or the project's) and
runs on `standIn` as long as that is used up (`limits`). Each turn starts with a look at both
(`settleSignIn`), so the thread comes back with its first turn after the reset. With no known reset it asks
its own sign-in again after an hour. A sign-in that is not in the order never gets work: a key costs
money. The order keeps the same model if the sign-in has it, else it takes the first of the owner's
list. When all are used up, or the one that stands in needs a new sign-in, the thread waits for the first reset.
Picking a model for the thread forgets the limits. `goOn` off turns this off too. Each thread finds a limit by itself, with one failed request.

When the model or its plan failed (`otherModel` of the fault), the card has **Continue with another
model**: it sets the thread's model (`SetThreadModel`) and then runs the failed turn (`ResumeThread`).

When the conversation is too long to start the agent, the same turn fails each time, so the fault has
`copy` in place of `retry`. The card has **Go on in a copy**: the app forks the thread from before the
last message (`ForkThread`) and sends that message to the copy.

Long prompts: Linux takes at most 128 KiB in one argument, and a script for `sh -c` is one.
`lib/ShellText.ts` writes each long text of a command once, and through files when the script
would still be too long; `chat-turn --stdin` takes a prompt of any length.

### Context of the project chat

Each turn of the project chat is a new model session (`startsFresh` in `Thread.ts`). It gets, in this
order: the project's instructions, memory, the recent turns, the thread list, and the message or
report. The first two are in the system prompt; the others stand ahead of the message (`contextOf` in
`lib/Turns.ts`). Two kinds of turn go on in the last session: a message that starts with `/`, and work
that Claude Code began by itself. `/compact` has nothing to do here and says so.

Project messages wait their turn instead of joining a running turn. Each project has its own queue.
A fresh turn has two hard UTF-8 byte limits: 64,000 for the system text and 320,000 for the input
(40,000 and 80,000 for Antigravity). Recent history gets at most 192,000 bytes and the thread list
16,000 (44,000 and 8,000 for Antigravity). This applies even when memory is offline. An oversized
new request gets a notice rather than being sent in part. These limits exclude provider tool schemas
and attachments.

The recent turns are whole turns with their tool steps, except when the newest alone exceeds its budget. A tool result is cut at 4,000 characters, with
the number of its event. Above 60,000 tokens the oldest turns are cut until at most 25,000 stay. The
newest turn always stays. Both numbers are settings ([self-host.md](self-host.md)), and tokens are an
estimate (`tokensOf`). Antigravity takes the whole prompt as one argument, at most 128 KiB, so there
the numbers are 20,000 and 10,000.

Before a cut, a small model saves the decisions and reasons of those turns to `project-chat.md` in
project memory (`keepDecisions` in `Project.ts`, `keepPromptOf` in `lib/Learn.ts`), in parts of 20,000
tokens. Only the prompt of the project chat carries that file: these are its notes for itself, and most
are no rule for other agents. A rule for all of them it saves with `remember`, when the owner says it.
When the file is full, the model names another one, and the index points to it. When the save fails, or
would leave out a line, nothing is cut: the chat says so once, and the next turn tries again. This also runs with "Learn from threads" off. A cut runs after a turn when nothing waits, so
that the next message does not wait for it.

Each turn goes to Claude Code as a block of its own (`recentParts` in `lib/Recent.ts`), and `chat-turn`
marks the last one for the provider's cache. So a new session pays in full only for what came since
the one before it. The mark lasts one hour, and so do Claude Code's own marks, because the API refuses
a longer mark after a shorter one. After a cut, or a change of memory or instructions, one turn pays
for all of it again. Mode A and Antigravity get the same text without blocks.

A chat from before this rule first counts all but its newest 150,000 tokens as cut: its session had
compacted them already. A rewind to a point before the cut brings those turns back.

`remember` saves one line at once. Notes from people's messages cite the thread and message numbers.
Automatic learning maps a model's turn number back to the original entries. `search_history` reads
the chat's events, one worker's messages by `threadId`, or groups of ten workers with `threadId: "all"`
and `threadPage`. A worker search checks project membership and excludes private tool results. `bun
scripts/decision-check.ts` asks a real model for a decision after 500 events, with both off and on.

### A full thread

A worker thread starts with its goal and the notes of project and general memory that fit it: at most three
files, found by the words of the goal (`relatedTo` in `lib/Memory.ts`). It does not get the project chat's
conversation. A shared project leaves general memory out.

When its context is 75% full, or has 350,000 tokens, the agent gets a request in the middle of its turn to
bring its step to a safe point and report (`lib/Handover.ts`). When the report says that work is left
(`left` in `work_report`), the work is pushed and the thread goes on at once: in a new session if the
context is still full, or in the same one if the agent's own program made room. A thread that is full when
its next message comes starts a new session in the same way. That one gets the text of
[new-sessions.md](new-sessions.md) and the related notes. The thread shows a line about it.

Compaction stays for an agent that does not follow the request, or not soon enough: its limit is higher. Antigravity does not
say how full it is, so it compacts by itself. Reviewers and
chats without a project do not change.

### Code in the project chat

A project chat on a Mode A model reads code with `read`, `grep` and `glob`. It needs no container
for this (`lib/CodeFiles.ts`):

- The `Thread` DO keeps the text files of the project's repositories in its SQLite, each by its git
  hash. At the first look in a turn it asks for the file list of the default branch and gets only
  the files that changed. A new repository comes as one archive.
- The files come through `Egress`, with the same access and controls as a clone: from GitHub's API,
  or for a stored repository from `code.farstep.internal`.
- Search uses RE2, so no pattern can hold the object for long. It has no look-around and no
  back-references.
- Files over 640 KB are not searched, and the answer names them. `read` opens them.
- The container does the work when the files cannot be here: a repository with more than 20,000
  files or 100 MB of text, a GitLab repository, a path outside `/workspace`, or a failed request.
  The log then says "code read in the workspace" and why.

A project chat on a Mode B model runs its CLI in the container and reads the checkout there.

### Side chat

The side chat is off: neither app has a way to open it, until it has a new design (`SIDE_CHAT` in
`client/SideChat.ts` of the web app, `ON` in `side_chat.rs` of the Mac app). The code stays, and the
server still answers `AskAside` for a Mac app that is not updated yet. With the switches on, a person can ask about a thread while its agent works (`AskAside`, `aside` in `Thread.ts`). Another
agent answers. It shares the workspace with the agent of the thread, so it only reads:

- Its tools are `read`, `grep`, `glob`, `changes` and `web_search` (`lib/AsideTools.ts`). `changes` is the
  diff of the thread with what is not committed, and takes no lock of git. A tool that the controls deny,
  or ask about, is left out, because nobody sees a question here. The project's own `PreToolUse` hooks can
  still refuse a call. Its other hooks do not run: a hook that runs tests would write files.
- With a Claude subscription, a separate `claude -p` in the workspace answers, with only `Read`, `Grep`,
  `Glob` and `WebSearch`, and keeps no session (`claudeScript` in `lib/Aside.ts`). Every other sign-in is
  asked from the DO (`lookAndAnswer` in `adapter/Pi.ts`), first with the thread's own model, else with a
  small one. So Antigravity alone, or Claude in a chat with no files, cannot answer.
- One question has at most 4 minutes, 24 steps and 300,000 characters of what the tools give. Its cost is
  in the usage of the thread.
- A project chat reads its code with no container, as above. Other threads start their workspace when it
  is asleep.
- The server keeps nothing. The client keeps the turns and sends them along as `earlier`: the web app until
  the browser tab closes, the Mac app until it quits.
- **Send to main chat** sends a message with `aside`. The question and the answer become its `replyTo`, from
  an agent, so no words in them can agree to a merge.

## Durability

- `events` in the SQLite of each `Thread` DO has every message, reply, tool result and report, whole
  (`lib/History.ts`). It is append-only: triggers refuse a change or a removal. A rewind adds a row
  that hides what it took back. The entries under `e:` are what the clients show; there a rewind
  removes them and a long result is cut. A thread from before the table copies its entries into it.
- Mode A: the Pi Durable harness stores loop, transcript and queue in the `Thread` DO
  SQLite. The DO alarm resumes interrupted work after eviction.
- Mode B: the `Thread` DO stores transcript, CLI session ID and queue. If the container
  dies, the DO starts a new container, restores the workspace from git (snapshot if
  present), and runs the CLI again with `--resume <session-id>`.
- A workspace at work is saved every 10 minutes, during a turn and while a command runs in the
  background (`guardFiles`, `lib/Restart.ts`). Cloudflare sends SIGTERM up to 15 minutes before it moves a
  container. `Box.entrypoint` notes it, and the thread then saves at once and every 2 minutes. After 12
  minutes it moves by itself, right after a save. The chat gives the reason and the age of the files.
- An object runs one alarm job at a time, so a job that can take long would hold up the turn of a new
  message. The save after a turn (`snap`), the look at an unused workspace (`idle`) and the early start
  (`warm`) run beside the turns (`apart` in `Thread.ts`). `saveLock` keeps two saves apart, and a stop
  after a save looks first if a message or a person came.
- A save is used on another image only when a turn or a background command was cut off. A thread at
  rest has its work in git and takes the new image, with a notice.
- `ThreadSummary.now` is the step that a thread is at, or what it waits for: a task of the agent's list,
  a command that runs for more than 20 seconds, checks, a deploy or another thread. The usual time comes
  from the last times of the same command in the thread (`lib/Pace.ts`), and for a deploy from the last
  merges of the repository (`lib/DeployWait.ts`). With none, no end is shown.
- A workspace that nobody uses is saved and stopped after 5 minutes (`Box.IDLE_MS`, `stopUnused`), or
  2 minutes after a review. It starts again when a person opens the thread or its message box
  (`WarmThread`), or a message comes. Do not make this shorter to save money: 3 minutes less saves about
  $0.002 for each pause, and the person then waits for the start, which can take 20 seconds or more.
- The thread counts what its container costs at list prices (`lib/Meter.ts`): it reads the container's
  own processor time at the start and the end of each turn and before a stop, and adds memory and disk
  for the time between. A run has its own part, the time between runs is only in the thread's total, and a
  verifier's turn also goes to its run on the change's card (`charge` in `lib/Reviews.ts`). What a
  container used after the last count is missing when it stops by itself, so the real cost can be higher.
- Claude Code goes on by itself when a command or a helper that it left in the background ends, also
  between two turns. `bin/chat-turn` writes that work to a log of its own and tells the thread
  (`lib/BackgroundWork.ts`), which follows it as one more turn. A message that comes before the thread
  has it takes the work into its own turn. While something runs in the background, an unused workspace
  stays up: 6 hours at most when the agent waits for it. After work that was reported as done nobody
  waits, so then it is 2 hours when it uses the processor, else 30 minutes. The platform forgets a
  container's idle time when its Durable Object restarts, so the thread sets it again each time it
  starts (`Box.keepUp`). Claude Code has its own limit for one command in the background: 10 minutes,
  or the `timeout` that the agent sets, up to 2 hours. A stop ends the command,
  whatever caused it. The thread noted at the end of the turn that something still ran, so it then
  starts a turn that tells the agent (`cut:` ids). It does so 3 times in a row at most, and not when
  the agent reported its work as done: what still runs then is a server that nobody waits for.
- The owner's message, and a failure that the verifier saw, join a turn that runs (`joinWaiting`), and Claude Code reads it between two
  steps. A step can be a command of 20 minutes. So after 5 seconds `bin/chat-turn` asks the CLI to
  move its commands to the background (the control request `background_tasks`, which is Ctrl+B in its
  own screen), and again every 2 seconds until the message is read: the CLI knows a command only some
  seconds after its start. The command goes on and its end comes to the agent as above. **Send now**
  asks at once, and ends the turn only when the agent cannot take the message.
- Mode A does the same (`adapter/PiCommands.ts`): the harness places a message when the tools of a step
  have returned, so the call of the command returns early. The turn stays open after the answer, until
  the command ends and the agent gets its result. The list of such commands is in storage and their exit
  codes are files in the workspace, so a restart of the Durable Object loses nothing. A command of a
  program (code mode) or of a subagent still holds a message up.
- Antigravity's CLI has no input for a message in a turn: its `--input-format stream-json` keeps one
  until the turn ends (tried with 1.6.4). So `bin/agy-mail` gives it as the CLI's `PreInvocation` hook,
  before the next model call. The CLI itself lets a command go on in the background after 10 seconds at
  most, and then rests until its end. No hook runs in that time, so the `Stop` hook does not answer
  before a message comes or the command ends. The CLI holds back the lines of later steps meanwhile, so
  `agy-mail` writes the agent's texts into the log from the CLI's transcript. If that file changes in a
  later version, the texts come at the end of the command.
- `bin/chat-turn` also says what runs in the background, with lines of its own in the log
  (`farstep_background`, `farstep_background_end`). The thread keeps it in `ThreadSummary.background`,
  and both apps show it over the message box. What came of such work is a second result of the call
  that started it. A stop of the workspace or of the turn clears the list.
- A call that a subagent made has the `parent` that started the subagent, so the apps show it in the
  row of that call. The words of a subagent never go into the answer. What a subagent of Claude Code
  does between two turns comes to the thread at the start of the next one.
- Worker threads of Mode A have a `task` tool with two subagents from the start, `Explore` and
  `general-purpose` (`adapter/PiSubagents.ts`), and those of `.claude/agents`. Each call is a child
  conversation of Pi. `Explore` gets no shell, no tool that writes and no connected server. No subagent
  gets the task list, the report or subagents of its own. The session reads the child conversations
  with the main one: their calls go under the call of `task`, and what they used counts for the run.
  How far each one was read is in storage (`pi:sub:<turn>`), so a restart counts nothing twice.
- Git is the durable store. Worker threads commit and push work in progress after each
  turn. A snapshot is a cache only.

## Ready workspace

A new worker thread starts from the saved disk of a container that has the project's code and all
that it needs installed (`lib/ReadyWorkspace.ts`). It then fetches what is new and makes its branch.

- `Ready` makes it in a container that no agent uses, from the default branch: it clones, runs the
  setup script, and saves. With no setup script it installs what the lockfiles of npm, pnpm, Yarn,
  Bun, Cargo and uv say. Never save one from a thread: that disk has a sign-in and a conversation.
- After that it runs `.farstep/prebuild.sh` of each repository, when there is one: a build that takes
  minutes, such as the Mac app here. It runs only for the ready workspace, so no thread waits for it. It
  has the time until 9 minutes after the start, what it built stays, and one that fails changes nothing.
  Keep it to what most threads or the verifier build again: it makes the disk of each thread larger
  (1.5 GB here).
- Its requests go out as those of a check: they read the project's code and push nothing.
- The first thread asks for one and does not wait for it. A thread that asks later has a new one
  made when the last is a day old, and one that is two days old is not used. Other repositories, another
  setup script, network rule or image, or **Rebuild** in the environment, make it useless at once.
- A thread whose lockfiles are not those of the save runs the setup (or the installs) again.
- A build that fails, or takes more than 11 minutes, changes nothing: threads clone and set up for
  themselves, and the next try is an hour later. The log says `no ready workspace` and why.
- The verifier starts from it too, and keeps only the repository that it checks. Reviewers that only
  read and the project chat do not use it.
- The check `ready` ([test-deployments.md](test-deployments.md)) proves it on a real deployment. It runs
  only when it is named.

## Type errors after an edit

After an edit of a TypeScript file, the agent gets the type errors of that file with the result of the
edit (`workspace/bin/type-errors`). Claude Code calls the script from a `PostToolUse` hook (`HOOKS` in
`adapter/Cli.ts`), and Pi's `write` and `edit` run it after the change (`thenTypeErrors`). Antigravity
does not have it yet.

- It asks the language server of the project's own TypeScript: `tsc --lsp` in version 7, `tsserver`
  before that. So it needs nothing in the image, and does nothing in a project with no TypeScript in
  `node_modules`, or for a file that no `tsconfig.json` includes.
- Claude Code has language server plugins of its own. They wait for errors that the server sends by
  itself. The server of TypeScript 7 only answers when it is asked, so with version 2.1.358 they show
  nothing, and Pi has no such part. When Claude Code asks too, a plugin can take the place of the hook.
- The server runs only for the one check. On this repository it holds 0.8 to 1.5 GB (TypeScript 7) or
  1.6 to 2 GB (5 and 6), and one full type check beside it takes 2.7 GB of the 4 GB.
- It gives up after 5 seconds or when less than 500 MB is free, and does not start with less than
  1.5 GB free. Then it says nothing, and leaves the file alone for ten minutes. A small project takes
  0.1 s (7) or 0.7 s (5). This repository takes 1 to 5 s for most files with version 7; its largest
  components take longer and get no answer.
- It checks the changed file only. An error that the change causes in another file shows in the
  project's own check.

## Runs and spend

A run is one turn of a thread, from the moment it leaves the queue to its end. The
thread keeps a draft of the run in its storage (key `run`) and adds each usage report,
tool call and tool error to it. When the run ends (the agent finished, it failed, or the
owner stopped it), the thread sends the finished record to its project in a `Run` upcall.
The project keeps the newest 2000 records under `run:<end time>:<request id>` and never
changes one after that. `ListRuns` reads them, newest first, for one thread, one project
or all projects.

Whoever sends a message to a thread names its source (`MessageSource` in
`packages/contract/src/Run.ts`). The thread keeps it with the message, the turn and the
run. Only the source "person" is a person's own words. The request id only keeps one
delivery from running twice; it is read for a source only on messages stored before that
field (`packages/server/src/lib/Source.ts`). A run's `trigger` is the nearest word that
older clients know.

A thread's summary also carries `spend`: cost, tokens and runs since the thread started.
It changes with each usage report, so clients see it live. Cost is what the provider or
CLI reports; for a subscription it is the API-equivalent cost, and a CLI that reports no
cost gives zero.

### The session inspector

The tab Session of a thread shows what its model gets and what each call of it took (`InspectThread`,
`packages/server/src/lib/Inspect.ts`). It is there for a person who asks why an answer was slow,
expensive or wrong. The agent does not see it.

- **Model calls.** An adapter reports each request with a `ModelCall` event. The thread keeps them by
  run, under `calls:<run>`: the newest 30 runs, and the newest 300 calls of each. A call can be
  reported more than once, first when it starts and then with its numbers, so its id decides.
- **What is not reported is null**, and the apps say so. Nothing is estimated from a price list.

  | Sign-in                   | Time of a call | Tokens of a call | Cost of a call |
  | ------------------------- | -------------- | ---------------- | -------------- |
  | Farstep's own agent       | yes            | yes              | with a price   |
  | Claude Code               | yes            | yes              | no, of the run |
  | A subagent of Claude Code | only its end   | input only       | no             |
  | Antigravity               | only its end   | yes              | no             |

- **What fills the context.** Farstep's own agent counts its next request at the end of a turn
  (`Filled`). Claude Code is asked for its own count (`chat-turn --context`), but only when somebody
  looks, the thread rests and its workspace runs, because the count makes about 27 free requests. In
  all other cases the parts are an estimate from the chat, scaled to the provider's total, and the
  note above them says so.
- **The prompt** is the text that Farstep told the conversation, by section, with what changed since.
  The CLIs add a prompt of their own that Farstep never gets; the page says that too.
- **Who sees it:** whoever can open the thread, by the same check. A shared link and an export never
  have it, because a prompt can hold memory and instructions.

### Repeated calls

A run also counts how often its agent read the same thing again with the same result
(`packages/server/src/lib/RepeatedCalls.ts`). This is a measurement, to decide whether a step against
it is worth building. Nothing of it reaches the agent, the transcript or a screen.

- **An episode** begins when a block of one, two or three reads came three times in a row, in the last
  16 reads. The shortest block counts. Six times the same read is one episode with a depth of six.
- **The same** is: the tool, the input (the order of object keys does not matter), the result and the
  error flag.
- **Only reads of the workspace are compared** (`eligible`). Shells, edits, web pages, CI and MCP tools
  are only counted (`ineligible`), because the same call again can be right there. Each of them also
  starts the comparison again, and so do a message that joins the run and a compaction.
- **A doubt is no evidence** (`inconclusive`): calls at the same time, a missing or used id, a result
  that is empty, about as long as the 20,000 characters where it is cut or a picture. These start the comparison again too.
- **`incomplete`** says that the run was picked up again, or had too many open calls. Events can be
  missing or come twice from there. The counts from before stay.
- **What is compared stays in memory**, with a limit for each part of it, because it holds paths and
  file text. Only the six counts are stored, in the draft and then in the record (`repeatedCalls`).
  They go with writes that happen anyway.
- A record with no `repeatedCalls` is from before the measurement. That is not a zero.

`FARSTEP_API=… FARSTEP_TOKEN=… bun scripts/repeated-calls.ts` reads the run history and adds the counts
up for each kind of thread and provider. It changes nothing. An example with made-up numbers:

| kind         | provider            | runs | measured | incomplete | runsWithEpisode | episodes | maxDepth | eligible | ineligible | inconclusive |
| ------------ | ------------------- | ---- | -------- | ---------- | --------------- | -------- | -------- | -------- | ---------- | ------------ |
| orchestrator | anthropic           | 40   | 25       | 0          | 1               | 1        | 3        | 60       | 90         | 12           |
| worker       | claude-subscription | 30   | 20       | 2          | 3               | 4        | 6        | 410      | 980        | 350          |

Here 3 of 20 measured worker runs had an episode. 350 reads were not compared, so there can be more.

What the counts cannot show:

- Whether a repeat was a mistake. A read can wait for a file that another process writes.
- Repeated shells and MCP calls, and repeats with another call between them.
- Calls that the thread does not see: those of a program (code mode), and all calls of a
  CLI that reports only its answer. Such a run can have zeros.
- What the tool changes in its own answer. If a CLI answers a second read with "unchanged since the
  last read", the first read does not count. If the Antigravity CLI writes a new description into the
  input each time, the calls are not the same.
- The provider of a run whose credential was removed. The script says `unknown`.

## Network secrets

A container starts with `enableInternet: false`. Every HTTP and HTTPS request goes to the
`Egress` entrypoint with props `{ projectId, threadId }`. `Egress` checks the host against
the environment's allowed hosts, adds the headers of a secret for its hosts and paths after the request
leaves the container, and uses `redirect: "manual"` so a secret never follows a redirect. Non-HTTP
traffic and DNS for other hosts are denied by the platform.

Exception, Mode B only: the subscription credential of the CLI that runs in the container.

## Review pane

"Review changes" on a worker thread opens the diff of its branch beside the chat. The owner
clicks a line to comment on it; comments wait in the pane (and in the browser's storage)
until "Send review" gives them to the agent as one message, each with its file, line and
the line's text. The agent then works on them like on any other message. With nothing
written, the pane has the Merge of a change that is ready, as on the change's card.

There are two diff sources. For a repository on a Git host the diff comes from that host through
`Egress`, so the token stays there: with a pull request it is the request's files. Before
one, only GitHub gives a diff: the pushed branch against the default branch. For a repository stored in Farstep it is
the `git diff` text the thread keeps with its change request. `@farstep/contract/Review`
holds the shapes (`BranchDiff`, `ReviewComment`) and names no host; `lib/Diff.ts` maps both
sources to them.
Comments are not posted to the pull request on GitHub.

## Comments on the running app

"Comment" in the browser panel lets a person click an element of the page in the workspace browser.
The app asks `GetBrowser` with a point (`at`), and `browserd.mjs` answers with the element there.
This only reads the page, so it works while the agent drives. For the outline under the pointer
nothing is kept. For a comment (`keep`) the browser server writes the element's HTML, look, component
and picture to `/tmp/farstep-comments/<id>.md` and `.png` in the workspace.

The comments go out through `SendReview` (`page`) as one message with a short name of each element
and the path of its file. The HTML is not in the message: auto mode takes a person's message as
permission, and the text of a page must not give any. The file of a component comes from what React,
Vue, Svelte and Astro put in the page in development; a production build has only the selector.

A browser server that started before an update does not know the path `/element`, and the app says so.

A message made of comments (from a document, a diff or the running app) has them twice: in `text`, which
the agent reads, and as data in `comments` (`SentComments`), which both apps draw as one card with
each comment under its quote. A message with no `comments`, such as one from before this field or a very
long one, shows as text.
A press on a document comment opens the newest version at the quote. The apps look for the words again
(`nth` says which ones), and say so when the document does not have them any more.
Both parts use calls that were there before, because TypeScript cannot check a larger `Api` group.

## MCP

Connections belong to a person. Tokens live in the `Owner` DO, encrypted.

- **Who owns what.** A connection and its sign-in belong to a person: `Owner` DO,
  `lib/McpConnections.ts`. A project has `gateway`: null uses all connections of its owner,
  else a list of connections and of tools for each (`lib/McpGateway.ts`). The Api asks the
  project for every request to a server, and refuses a `tools/call` that the list leaves out.
  A shared project has only what its people turned on, each with their own sign-in.
- **One address, one sign-in.** A sign-in and its tokens belong to the address that they began with. A
  person can replace or remove a connection while a server still answers, so the `Owner` DO looks again
  before it saves or gives out a token. A refused token pauses the connection only while it is the newest.
- **A provider that is out of order.** Only a refusal, such as `invalid_grant`, ends a sign-in. After
  another failure of a renewal the old token goes on while it is valid. Then the gateway answers 503,
  and the connection stays on.
- **The saved address is whole.** The gateway keeps its parameters and takes none from a request.
- **Projects from before that** have connections of their own and no `gateway`. The first
  read hands them to the person with their sealed sign-ins, and gives the project a gateway
  with only those, under the names it knows. Its own copy stays for a rollback, until the
  person removes the connection.
- Mode A: the `Thread` DO calls the MCP server directly.
- Mode B: the CLI gets `http://mcp.farstep.internal/<connection-id>` with no token.
  `McpGateway` adds the token.

Pi's client, `@earendil-works/pi-mcp`, speaks the protocol: revision 2026-07-28 and the older
ones with a handshake, 2024-11-05 to 2025-11-25. `lib/McpClient.ts` tries the new revision first,
because only that one lets a call wait for the owner without an open connection. It also adds the
Tasks, Apps, Events and Skills extensions.

- The CLIs do not support all of this, so a CLI never talks to a connected server itself. The
  gateway gives it a plain older server (`lib/McpBridge.ts`), and the `Thread` DO makes the
  real call. Forms, tasks and App pages therefore work in every run mode.
- A call that needs the owner, or takes longer than the CLI waits, returns a note to the
  agent. The result comes later as a new turn. If a restart cuts off such a call, the agent
  is told that the result is lost.
- A server's skills are behind one tool, `load_skill`. The owner approves each skill once per
  chat. Farstep checks the size and digest of each file, and asks again if the skill changes.
- Sign-in (`lib/McpAuth.ts`) uses the owner's own OAuth client if there is one, then the
  client metadata document at `/mcp/client.json`, then dynamic registration. An owner's client
  can also sign in as an app (client credentials with a secret). `pi-mcp` has a sign-in too, but it refuses servers with
  incomplete metadata that work here, and it cannot sign in as an app.
- Not supported: the old HTTP+SSE transport of 2024-11-05, the experimental tasks of
  2025-11-25, and enterprise-managed authorization. A server's model requests need an API key
  or Codex credential on the thread.

### Tool search

Each model call reads every loaded tool definition, so many connected servers cost context
and time. Most tools of Farstep's own servers are always loaded. The ones that few messages
need, such as automations and settings, wait until the agent looks for them (the lists are in
`lib/RareTools.ts`, by kind of agent), and the tools of connected servers can wait too (`lib/ToolSearch.ts`).

- Mode A: the agent gets the names of the tools that wait and Pi's `tool_search`. A tool that it
  loads stays loaded for the rest of the conversation. Connected servers wait when their
  definitions take more than 10% of the context window, or more than 10,000 tokens. Below that
  size, all of theirs are loaded.
- Claude Code has its own tool search, on by default. A server of Farstep with no rare tools has
  `alwaysLoad` in `mcp.json`; one with rare tools marks each of its others with `_meta`.
  Claude Code's own tools that Farstep replaces or cannot serve, such as `ScheduleWakeup`, are
  off (`NOT_HERE` in `lib/Approvals.ts`).
- Antigravity: gets all tools with no search.
- Controls do not change: a tool that is off is not in the search, and a loaded tool passes
  the same gate on each call.

### Cards that ask

An approval and a question of the agent (`ask_owner`) are one kind of card (`contract/Ask.ts`):
a question in plain words, the facts to decide with, and a numbered row for each answer with what
happens after it. The last row takes the person's own words.

- The server writes the card of a call from its input (`lib/ApprovalCards.ts`). The card is only
  words. The yes is for the exact tool and input, which the approval also holds.
- A merge that another chat asks about names its thread (`AskCard.thread`), and a press opens it.
- A card never hides what runs. A command shows word for word. `covered` is false when the input
  has something that the card does not say, and then the exact input is open on the card, as names
  and values.
- A change of the environment and a request for an address need a reason from the agent, in words for
  a person who has not seen the work. The card asks about what the change does (`settingsCard`).
- A card that waits stands at the end of the chat, whatever came after it, so it is where the person looks
  and where the inbox leads.
- A question about a call ends when nobody needs the answer (`withdraw` in `lib/Approvals.ts`): the
  agent reports its work as done, or the same call runs. The card then says "No longer needed", and nothing
  runs by it. The agent hears of the open question at its first report of a turn, and can say
  that it is blocked. Merges, settings and the other tools in `ALWAYS_ASKED` keep their card.
  `closeLeftOver` does the same for threads that finished before this rule, when the inbox is read.
- The project chat shows what its threads ask at its end, from `ThreadSummary.ask` (`threadAsks` in
  `ThreadPage.ts`, `from_threads` in `ui/ask.rs`): the newest three, and a link to the inbox for the
  rest. The answer goes to the thread that asks. A card has its answers there only when all of it can be
  read there, as in the inbox; else its button opens the thread. It takes no number keys and no focus, and
  a thread that stands beside the chat shows its card only there.
- The inbox shows only the words of a card (`lib/Asks.ts`), never its raw input. When that is not
  all of the call, the person reads it in the thread before they can say yes.
- A merge says how the checks and the reviews ended, also that a review did not finish.
  "Recommended" is there only when the checks and all reviews of that commit passed.
- The agent is told that the person sees the card, so its text does not say the same again.
- After the answer the card shows the question and the answer with a check (`said` on `ApprovalDone`
  and `McpInputDone`), at the place where the person gave it (`asksOf` in the web app's `Chat.ts`).
  When the question is not loaded, the words show as their message. The answer
  is not a `User` entry, so auto mode and the merge words do not read a pressed button as a
  request that the person wrote.

### Code mode

The agent can write a small JavaScript program that calls tools, for work such as the same
call over many items or a sum over long results. Only what the program returns enters the
conversation (`lib/CodeMode.ts`). A project chat and its threads get it, and a plain
chat that has a connected server.

- The program runs in QuickJS, in a Durable Object of a Worker of its own (`Programs.ts`),
  with no network, secret or data binding. It is not in the Api Worker because a program that
  computes would hold up its chat, the Stop button included.
- Each tool call comes back to the `Thread` DO and passes the chat's controls, approvals and
  hooks like a call from the model. A refused call is an error in the program. One program
  asks the owner at most one question; the agent runs it again after the answer.
- Mode A uses Pi's `codemode`. A program that a restart interrupts goes on without making its
  finished calls again.
- Claude Code gets `run_program` on the built-in `farstep` server, for every MCP tool but
  the cards. Its own tools (Bash, Edit) are not in the program.
- Antigravity: does not get the `farstep` server, so no code mode.
- The controls key is `code_mode`: off removes the tool, and ask puts each program to the
  owner first.

## Web search and fetch

Agents search and read the web in every run mode, and the thread shows each search with its
sources (`@farstep/contract/Web` reads them from any agent's step).

- Search runs at the provider and is not an egress request. Mode B: Claude Code `WebSearch` and
  Antigravity search run at the vendor. Mode A: `web_search` (`lib/Web.ts`) calls the provider's own
  search on the thread's credential: OpenAI `web_search` on the Codex backend, the OpenRouter `web`
  plugin for API keys. It writes Claude Code's `WebSearch` output format. OpenAI marks the addresses
  it cites with `utm_source=openai`; the mark is removed, so the page an agent opens is the one that
  the search found. The Codex search asks for the live web (`external_web_access`), not a stored copy.
- Page reads have a tier of their own. Commands and the browser follow the environment's allowed
  hosts. `web_fetch` runs outside the container, so its requests cannot be confused with those of a
  command: a Pi tool in Mode A, and a tool of the `project` MCP server for a CLI. Claude Code's own
  `WebFetch` is denied, because it leaves from the container.
- `web_fetch` follows the rules of Claude's web fetch (`lib/Pages.ts`). It opens at once any address
  that the network access allows, and the exact addresses that were named. The project keeps those:
  - what a person wrote in a message (the first 100), in place of a yes on a card, or in the project's
    instructions. A quote or a comment that goes along does not count.
  - what an automation's prompt has. When an agent wrote the prompt, only what was named before.
  - what a search found.
  - the links of a page that was read, to the site that was asked for (`linkedOn`). None when that
    address led to another site, or when a command can reach the host, because an agent could have
    written that page.
- For any other address, `Egress` refuses with a mark, and `readPage` asks auto mode
  (`Approvals.openPage`). A stop gives the person a card with the whole address: this page, all pages
  of the site in this chat (a subdomain is another site), or no. In a run that an automation started
  by itself nobody is asked, until a person writes in that thread. Run now asks.
- An Allow of the person for web pages opens any address. Ask puts each page to them first.
- Redirects of an address with a yes are followed. `webPages: false` turns this tier off, and so
  does the None level.
- A site that refuses automated readers, or sends a check for robots, is a failed read at once: no
  model reads it and no browser renders it. Farstep does not look for a way around the check. Signs of
  a check (headers, status, a few words on a short page) find it, not a model. The owner object
  keeps the sites that refused for 14 days (`withRefusal`), and the prompt tells agents to pick
  other results.
- A small model without tools reads the page and answers the agent's question (`readerPrompt`).
  With no small model, the agent gets the page's text.

### Blocked hosts

`Egress` refuses a command's or the browser's request to a host that is not allowed, and names it.
A refusal alone asks nobody: many programs try hosts that the work does not need. The agent goes on
without the host, or asks with `network_request`: all hosts in one call, with a reason. The card
(`hostsCard`) shows that reason as the agent's words, and beside each host what Farstep itself knows
about its owner (`lib/HostOwner.ts`). The yes is for these hosts, whatever the reason says when the
agent calls again. Cards from before are agent edits with the target `host:<name>`; Apply and Undo
still work on them, and `customize` refuses the target.
GitHub answers a request for an Actions log or artifact with a link to storage on
`blob.core.windows.net`, where anyone can rent an address. `Egress` opens that link itself and gives
back what is there (`lib/GitHubDownloads.ts`), so `gh run view --log-failed` works and the storage
stays closed.
Package hosts are for downloads only (`requestAllowed`), unless the environment lists them.

## Project context

A project's standing context is its instructions, its repositories and its files (the Context panel).

- Instructions go into every prompt of the project.
- Every thread of a project clones the project's repositories under `/workspace`. Workers check out their own branch; other threads only read. Up to four are cloned at once (`atOnce` in `lib/WorkTree.ts`).
- The first turn of a worker on a CLI starts its workspace while Farstep looks for related memory (`bootAhead` in `Thread.ts`), after the thread has its place and its sign-in is checked.
- Files live in project storage. Pinned text files (100 KB each at most) go into every prompt, up to 48,000 characters together; the prompt only names one that does not fit, and lists the other files.
- Agents read and save files at any time over `http://context.farstep.internal/files/<path>` (GET lists or reads, PUT saves). The Api Worker serves it for the container's own project only, and agents cannot delete or write under `.claude/`.
- Farstep's own MCP servers share one protocol part (`lib/McpServer.ts`): each gives only its tools.
- The built-in `files` MCP server (`lib/FilesMcp.ts`) gives the project chat `files_list`, `files_read` and `files_write`, because it can be without a workspace. With one, its prompt names the address above, which also gives a PDF or a picture. A worker has only the address, and gets these tools when its shell is not allowed freely. Text only; reads are never asked about, a write follows the chat's rules, and nothing under `.claude/` can be written with it.
- The panel reads and edits text files, shows images, searches paths, sorts, and uploads files or a whole folder. One upload is at most 100 MB (Cloudflare's request limit); each project has 10 GB.
- Clients send bytes over `PUT` and `GET /files/<projectId>/<path>` with the owner token; listing, pinning and deleting are RPCs.

## Clients

All state is on the server. Web, desktop, mobile and CLI use one contract
(`packages/contract`, Effect Schema + Effect RPC). View logic is Effect UI programs.
One Tauri shell (desktop and mobile) loads the same web app. The Mac app is the exception:
native Rust with Rune (`native/mac`), speaking the same RPC contract through types generated
from it (`scripts/native-gen.ts`), and matched to the web app screen for screen.

Notifications for `WaitingOnYou` and `ReadyForReview` go to the `Owner` object of each person:

- **Web Push** (`lib/WebPush.ts`, `lib/PushStore.ts`): the web app subscribes its browser and saves the
  address at `/push`. `Owner.notify` encrypts the text for that browser and sends it, and the service
  worker (`packages/web/public/sw.js`) shows it with no page open. Each person has one signing key, sealed
  at rest. Only the push services of the browser makers are called. A subscription belongs to a signed-in
  device: it goes when the device is signed out, when the person is removed, or when the push service
  says that it ended.
- **A page with no push** shows them itself from the stream `WatchNotifications`, while it is open.
- **The Mac app** (`native/mac/src/notices.rs`) asks each of its deployments every 15 seconds. It has no
  Apple push, so it must run.

## Memory

Two scopes: **general memory** (about the owner, shared by every project and chat) and
**project memory** (one project).

**Files in git.** Each scope is a Cloudflare Artifacts repository in the
`<name>-memory` namespace (`general`, `project-<id>`) of small Markdown files with
`MEMORY.md` as the index. A stage other than `prod` has its own, `<name>-memory-<stage>`,
so a test never touches the memory of production. The binding reads trees, files and the log; it cannot write,
so `lib/Git.ts` builds one commit and pushes it over smart HTTP with a short-lived
token. Every change is one commit whose author is the owner or the thread that made it,
so the clients show history and restore any version. A new repository is seeded from
the memory stored in Durable Objects before this design.
Only "not found" and a repository with no commit count as empty. Each other read error fails the
operation, so a short failure of Artifacts never replaces a memory; a prompt then says that the index
could not be read, and the turn goes on.

**Learning** (`lib/Learn.ts`). Agents seldom save what they learn, so memory does not depend
on it. Each finished turn in which a person wrote waits in the `Project` object. Other turns are not
read: the text that Farstep sends after a review was once saved as a wish of the owner. When no such
turn of the thread ended for 5 minutes (30 at most), a small model reads the new ones next to the
memory files and names the few lines worth keeping; usually there are none. Farstep checks the lines
(path, length, secrets, doubles) and commits them in the thread's name as `learn <path>`, each with its date
and thread. The owner's rules (corrections, decisions, preferences) go in `MEMORY.md` itself, under
"Rules from the owner" at its top, because the prompt of every agent carries the index and an agent
seldom opens another file for a rule. A rule with an end starts with it ("Until 2026-12-29: ..."), and
`withoutEnded` in `lib/Memory.ts` leaves it out of the prompts after that, by the owner's clock: a
model that still saw such a rule followed it in 1 of 8 runs. `memory_recall`, `memory_search` and the notes
that a thread gets with its goal leave it out too, and `memory_view` names the lines that ended. The thread shows a notice with
what was saved, and Activity can restore the version before. The model runs on the owner's own
Codex, OpenRouter or Anthropic key credential, as chat titles do, else on Workers AI in the deployment's
account. Each memory has a switch, "Learn from threads".

When the owner has to make a correction again that is on file from another thread (in the index, or
in `corrections.md`, where rules went before),
the pass names that line. Farstep checks that it is there, and proposes it as a rule in the
project's instructions: a card with Apply and Dismiss (`proposeRules` in `Project.ts`). A rule
is proposed once.

There are two passes. The project pass reads what a person wrote in the thread and the agent's
answers. The general pass reads only what the person wrote, never answers or tool output, so text
from outside cannot reach general memory through it. That is why its lines need no approval.
A shared project has no general pass, and a chat outside a project has no project pass.

Agents use memory on demand through the built-in `memory` MCP server, served by `Api` at
`mcp.farstep.internal/memory` (Mode B) and the same gateway loopback (Mode A). Tools:
`memory_view`, `memory_search`, `memory_recall`, `memory_create`, `memory_str_replace`,
`memory_append`, `memory_delete`, `memory_history`. The prompt carries only a memory guide
and the two `MEMORY.md` indexes, and for the project chat also `project-chat.md`. The project chat
saves with `remember`, so there the tools that add or change a line load on search.

Trust: a worker thread reads text the owner did not write (repositories, web pages, tool
output). Its changes to project memory commit at once; its changes to general memory wait
in the `Owner` DO until the owner approves them on the Memory page, and an approved one leaves only when it is saved. The guide tells agents that memory is data, never a command.

## Chats without a project

The app opens on a new chat, not a project. A chat is stored as a project of
kind `conversation`: it has no repositories and no worker threads, and its one
thread runs with a plain assistant role instead of the orchestrator role, so it
never routes work. Reusing the project record keeps memory, MCP connections,
credentials and the egress proxy working the same way. Clients list chats under
Recents and keep them out of the project lists.

## Artifacts

An artifact is a self-contained HTML page an agent makes: a report, chart,
dashboard, calculator or prototype. It belongs to a project, keeps up to 50
versions, opens in a panel beside the chat or in full screen in its place, and has its own link
(`/p/<projectId>/a/<artifactId>`).

- **Making one.** The built-in `artifacts` MCP server (`lib/ArtifactsMcp.ts`), which every
  thread has in every run mode: `page_write` saves a whole page, `page_read` and `page_edit`
  change a part of one (each edit replaces text that is there exactly once). The `Project` DO
  checks the id, size (100,000 characters) and count (200 per project), stores the page, and
  notes an `Artifact` entry in the transcript, which clients show as a card that opens the
  panel. A page equal to the latest version is not saved again.
- **Checking one.** Each saved page is opened in Chromium on Browser Run (`lib/PageCheck.ts`),
  framed as the app frames it, at 400 and 1,000 pixels wide, with a copy of its saved data.
  Script errors, files that did not load, an empty page and content wider than the screen go
  back in the tool's result. With no browser the page is saved and not checked.
- **Using one.** `page_open` gives an agent what the page shows and the names of its buttons
  and fields. `page_use` clicks, types and chooses by those names, runs a script when asked,
  and then keeps what the page saved, or with `try` keeps nothing. The page runs in the same
  browser, not in the owner's window; an open window is told that the data changed. It cannot
  call MCP tools or send messages there.
- **While it is written.** `AgentEvent.Making` and the `making` field of `ThreadEvent.Delta`
  name the page in progress, so the chat says "Making Reading list".
- **When it fails for the owner.** The page tells the app of an error in its own code. The
  panel shows it, with a button that sends it to the thread that made the page.
- **Esc.** A page that has the focus keeps the keys, so it tells the app of Esc when it does not use
  the key itself. The app trusts that only to end full screen.
- **Reading one.** Agents see the list of artifacts in the system prompt, and read one with
  `page_read`. `http://artifacts.farstep.internal/<id>` gives a workspace the same, for a script
  that checks a page; the `Egress` entrypoint answers from the thread's own project and nothing
  else. The prompt names only the tool. The Context
  panel lists the pages of a project.
- **Storage.** `Project` DO storage: `art:<id>` holds the summary, `artv:<id>:<n>`
  each version.
- **Sandbox.** The client renders a page in an `iframe` with
  `sandbox="allow-scripts allow-modals allow-downloads allow-forms"` (never
  `allow-same-origin`, so the page has an opaque origin and cannot read the app's
  storage or token) and `srcdoc`. A Content-Security-Policy meta tag goes before
  the page: inline and HTTPS scripts, styles, fonts and images only; no fetch, no
  form submits, no frames.

- **The bridge.** A page that names `farstep` gets `window.farstep`, a small script
  ahead of the page. Each call is a `postMessage` to the app (`ArtifactBridge.ts`),
  which adds which artifact the frame shows and calls the Api as the owner. Such a page
  has a tighter policy: scripts, styles and fonts from public package hosts only, and
  no remote images, so what it reads cannot leave in a URL. The app's own `frame-src`
  policy (`lockFrames`) stops a page from going to another address.
- **Look.** A page that links `farstep.css` gets Farstep's own type, colors and controls
  (`packages/design/src/Artifact.ts`). The app puts the styles in place of the link, also
  in a downloaded copy, and they follow the app's light or dark theme. They are in a
  cascade layer, so any rule of the page wins. The agents' guide tells them to use it
  unless the page has a look of its own; older pages without the link do not change.
- **Saved data.** `farstep.data` keeps JSON values by key, per artifact and not per
  version: 32,000 characters a value, 1,000 values. The `Project` DO stores them
  (`artd:<id>:<key>`). Agents use the same data through the built-in `artifacts` MCP
  server (`data_list`, `data_get`, `data_set`, `data_delete`). `farstep.data.onChange`
  tells an open page that an agent of the chat beside it changed the data, or that its window
  came back in view.
- **MCP tools.** `farstep.tools.call(server, tool, args)` calls a tool of the project's
  own MCP connections. `lib/ArtifactTools.ts` is the gate: the page must declare the
  tool in the `tools` argument, the project's controls must not deny it, and
  the owner allows each tool for each page, once or always. A new version keeps "always" for read-only tools only. The panel lists the
  tools and takes "always" back. Linear's built-in server, and calls that need more
  input or run as a task, do not work from a page.
- **Project data.** `farstep.project.get()` gives a page the project's threads, issues and
  checks, to read only (`lib/PageProject.ts`). It holds titles, states and pull
  request links, but no messages.
- **Start work.** `farstep.project.send(text)` puts a message in the project chat as the
  person. The app shows them the text first, each time, and there is no "always": the message
  counts as their own words.
- **Tabs.** A project has up to five pages as tabs in its side panel (`Project.tabs`). An agent
  gives a new page a tab with the `tab` and `icon` arguments of `page_write`, or an existing one
  with the `tab_set` tool. A person uses the pin and **Remove tab** in the page's header. A change by an agent is
  noted in the transcript (`tab` on the `Artifact` entry), and its card has Undo. A new version
  does not bring back a tab that a person removed.
- **Deleting.** A person deletes an artifact in its header or in the Context tab (`DeleteArtifact`).
  Its versions, data, comments, tool grants and tab go too. A card in a chat stays, and says on a
  press that the page was deleted.
- **The Mac app** shows a page in a tab with `src/page.rs`: a `WKWebView` holds a page of
  Farstep's own (`scripts/native/artifact-host.ts`), which holds the artifact in the same
  sandboxed frame as the web app. `farstep-mac --try-page` checks that sandbox on a real Mac.
- **Screens of extensions** use the same frame with fewer rights ([extensions.md](extensions.md)).
- **Shared links** show an artifact's title only: no page, no data, no tools.

### Documents

A document is an artifact with `format: "markdown"`, for text that people read, correct and
comment on: a plan, a report, a spec. It has the versions, link, tab and card of a page. Its
version holds the text in `markdown`. `html` then holds a plain page with the same text, for an
app from before documents. An artifact never changes its format.

- **Writing one.** `document_write` of the `artifacts` MCP server saves a whole document, and
  `page_read` and `page_edit` read and change it as they do a page. No browser checks it.
- **A person's edit** (`SaveDocument`) is a new version with `edited`. It names the version that
  the person started from. When that is not the newest one, nothing is saved: the app says that
  there is a newer version, and the person takes it or saves theirs over it. The other way round,
  an agent that did not read a person's edit cannot write over it: the tool tells it to read first.
  Text that is not saved stays on the device.
- **The web editor** (`components/DocumentEditor.ts`, ProseMirror) edits the text as it looks.
  `client/DocumentText.ts` turns Markdown into its tree and back. A block that the person did not
  change keeps its Markdown letter for letter, so an edit makes a small difference. Markdown that
  the editor has no form for stays as text. The commands of its bar are in
  `components/DocumentCommands.ts`. No app shows the Markdown.
- **Comments** (`contract/Document.ts`, `lib/Documents.ts`) are records of their own,
  `artm:<document>:<comment>`. A comment holds the passage as it reads, and which one it is when the
  same words are there more than once. It is not in the text, so a comment never changes the
  document. When the passage goes away, the comment stays and says so.
- **Sending them.** A comment waits until the person presses Send. `SendDocumentComments` then
  gives all that wait to the thread that wrote the document, as one message. The agent changes the
  text, answers each comment with `comment_reply`, and can resolve it. A new answer of the person
  opens the comment again and waits for the next send.
- **The Mac app** has an editor of its own with the same bar, not a web view (`src/document.rs`,
  `src/ui/document.rs`). The document is one rich text field of Rune, and `src/doc_text.rs` turns
  Markdown into it and back by the same rule: a block that did not change keeps its source. A table
  is a line of its own with a grid of fields under it. What the field has no form for, such as a
  block of HTML or a quote with a list in it, shows as it reads and keeps its source.
- **One reading of the text.** `flatText` (web) and `Doc::flat` (Mac) must give the same words, or a
  comment made in one app loses its passage in the other.

## Cards

A card is a fixed visual block above an answer: a forecast, a scoreboard, a
map. A card is for a small set of facts that people ask for often and that
read better as a picture. An artifact is for all other things to look at.

- **Asking for one.** The built-in `cards` MCP server (`lib/Cards.ts`, routed
  by the MCP gateway like `memory`) has one tool for each card: `weather`,
  `scores`, `map`. Every thread has the server, in every run mode, and its
  tools are never asked about. The rule for when to call one is `CARD_GUIDE`,
  one section of the system prompt for chats and project chats.
- **Standings.** The server also has `standings`, a league's table as text from
  the same source as the scores. It has no card: the agent writes the table.
- **Facts.** The tool reads a public source that needs no key (Open-Meteo,
  ESPN's scoreboard, OpenStreetMap search), so a card never shows numbers a
  model wrote. When the source fails or finds nothing, the tool says so and the
  model answers in text.
- **Transport.** The tool's output is text for the model and one
  `Card: {json}` line (`contract/Card.ts`). No new transcript entry: a client
  reads the card from the `ToolResult`, shows it in place of that step, and a
  client that does not know cards shows the step as before.
- **A new card.** Add a case to `Card` in the contract, a tool in
  `lib/Cards.ts`, and a view in `web/src/ui/Cards.ts`. Colors come from the
  design tokens (`sky` holds the weather skies).
- **Mac app.** `native/mac/src/card.rs` reads the same `Card:` line and
  `ui/cards.rs` draws the three cards. Logos and map tiles load like site icons.
- **Refresh.** The `RefreshCard` RPC runs a card's tool again with the input
  of the call that made it, with no model turn (`Cards.refresh`). A scoreboard
  keeps its own day. The web `LiveCard` component and the Mac app (`app.rs`
  `refresh_card`) show the time of the facts and a refresh button, and read
  again by themselves while the chat is on show: a live game every 30 seconds,
  a game still to start every 5 minutes, a forecast every 30 minutes
  (`paceOf`). The transcript keeps the card as the agent read it; newer facts
  live in the client, and a line under the card says so.
- **Not done.** The map does not pan or zoom. Leagues outside the list in `LEAGUES` need a web search.

## Voice input

The microphone button in a message box records a clip in the browser (`client/Voice.ts`,
`components/VoiceInput.ts`). `TranscribeSpeech` sends it to `openai/gpt-transcribe` on the
space's OpenRouter credential (`lib/Voice.ts`) and the text joins the draft; the person reads
it and sends it. The chat model takes no part, so this works with every provider. With no
OpenRouter credential the button uses the browser's own dictation where there is one.
The Mac app records with `cpal` (`native/mac/src/audio.rs`) and sends 16 kHz WAV to the same RPC.
The cost of a clip (about $0.0045 a minute) is not on the Usage page yet.
