# Farstep's own tools for agents

Every thread has a built-in MCP server, `project`, with Farstep's own actions. Pi,
Claude Code and Antigravity threads get the same tools. Antigravity asks no one before a call,
so its thread applies the chat's controls (`GATED` in `lib/McpBridge.ts`). A chat that belongs to no project gets only `CHAT_TOOLS` in `lib/ProjectMcp.ts`: questions, reminders,
automations, `network_request`, `share_files`, `react` and `customize`.

| Tools                                                                                                             | What they do                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `thread_list`, `thread_read`, `start_thread`, `message_thread`                                                    | Other threads. The result says at once whether a thread started or a message was sent.                                                                                               |
| `stop_thread`, `thread_update`                                                                                    | Only the project chat: stop, or resolve, reopen or rename a worker thread.                                                                                                           |
| `attempt_keep`                                                                                                    | Only the project chat: keep one of several attempts at a task ([attempts.md](attempts.md)).                                                                                          |
| `remember`, `search_history`                                                                                      | Only the project chat: save a decision with its reason to memory, and search all that happened in the chat ([architecture.md](architecture.md), "Context of the project chat").      |
| `message_project`                                                                                                 | Only the project chat: write to another project of the owner, after the owner asked for it in words or on a card ([project-messages.md](project-messages.md)).                       |
| `issue_list`, `issue_read`, `issue_create`, `issue_update`, `issue_start`                                         | The project's issues, or with `repository` the issues of a GitHub repository.                                                                                                        |
| `change_list`, `change_read`, `change_diff`, `change_open`, `change_comment`                                      | Pull requests on GitHub and change requests on stored repositories.                                                                                                                  |
| `change_review`                                                                                                   | Start a review, only when a review agent is on ([review-agents.md](review-agents.md)). Never asks the owner.                                                                         |
| `reviewer_test_read`, `reviewer_test_cases`, `reviewer_test_start`, `reviewer_test_stop`, `reviewer_rule_suggest` | Test a review agent on old changes that caused bugs, and suggest better rules ([reviewer-tests.md](reviewer-tests.md)). Threads only. A test and new rules need the owner's yes.     |
| `change_merge`                                                                                                    | Merge, when the owner's words, a card or the merge rule allow it.                                                                                                                    |
| `merge_grant`                                                                                                     | Let finished changes merge without a question until a time, when the owner's words or a card allow it, or end that.                                                                  |
| `ci_status`, `ci_log`, `ci_start`, `ci_wait`                                                                      | GitHub checks and Farstep pipelines. `ci_wait` wakes the thread when they end, and with `deploy` when the deploy after the merge ends (`lib/DeployWait.ts`).                         |
| `preview_cleanup`                                                                                                 | A worker can end its own change's preview early, without approval. No resource names or URLs to delete.                                                                              |
| `preview_read`, `app_errors`, `app_usage`                                                                         | Where the preview of a change runs, and the errors and the CPU time of the app there or in production ([checks.md](checks.md)).                                                      |
| `deploy_read`, `deploy_start`                                                                                     | What ran on the default branch, its logs and the live address, and running a failed deploy again after the owner's yes ([checks.md](checks.md), "Production for agents").            |
| `settings_read`, `settings_update`, `secret_request`                                                              | The environment, deploys, how changes merge (`lib/ProjectRules.ts`), the review agents how to run the app, learning, and the default model and effort. Changes need the owner's yes. |
| `network_request`                                                                                                 | Ask the owner to open blocked hosts, all in one card, with a reason.                                                                                                                 |
| `customize_read`, `customize`                                                                                     | Skills, subagents, commands, hooks, plugins, instructions and buttons, with Undo.                                                                                                    |
| `wake_me`, `ask_owner`                                                                                            | Reminders, and a question card: each choice can say what it leads to, and one can be recommended.                                                                                    |
| `automation_list`, `automation_create`, `automation_update`, `automation_runs`                                    | Work that starts at a time or on an event ([automations.md](automations.md)).                                                                                                        |
| `workflow_run`, `workflow_read`, `workflow_save`, `workflow_stop`                                                 | Programs that start many agents in steps ([workflows.md](workflows.md)).                                                                                                             |
| `share_files`                                                                                                     | Pictures and files in the chat, from the workspace or the project.                                                                                                                   |
| `react`                                                                                                           | An emoji on the message that the agent answers.                                                                                                                                      |

Tools that few messages need are not in each model call: the agent finds them with tool search,
or calls them from a program ([architecture.md](architecture.md), "Tool search" and "Code
mode"). The lists are in `lib/RareTools.ts`: one for all agents, and one more for worker threads
and one for the project chat, because each has its own routine. A tool that a prompt names as a
routine for that agent stays out of its list.

## One name for a change

`change` is a thread id, or `owner/name#12` for a GitHub pull request. Without it, the tools
use the caller's own change. The same tools work on both hosts.

## Permissions

- The tools pass the same gate as every tool (`lib/Approvals.ts`). The server also applies the
  chat's "off" rules itself, for a CLI that asks no one.
- `change_merge`, `merge_grant`, `settings_update`, `network_request`, `reviewer_test_start`, `reviewer_rule_suggest` and a push that changes GitHub workflow files (`ALWAYS_ASKED` in `contract/Controls.ts`) ask the owner
  each time. One yes is good for one call with the same input, and there is no
  "allow in this chat". For a merge the yes lasts through repairs, until the change is
  substantially different (see [merging](merging.md)). `change_merge` does not ask when the
  owner's own words in the chat, the project's merge rule or a grant allow the change (see
  [merging](merging.md)). A card comes only when the checks and reviews ended, and says how. A clear
  permission in the owner's words needs no card, for any of these tools: also the environment, network
  access, deploys, an extension, a message to another project and `customize`
  (`said` in `Api.ts`, `lib/SettingWords.ts`). It covers all that the words cover ("open whatever hosts you
  need"), and a limit in them holds. A second model reads the words; with any doubt, the card comes.
  They end when the owner says no on a card about the same thing, or takes it back in the settings
  (`topicOf` in `lib/ProjectRules.ts`).
- GitHub requests go out through the thread's `Egress`, so the chat's GitHub controls and the
  environment's network access apply. Only repositories of the project can be named. Job logs
  are read by the Api Worker, with the App's token.
- No tool shows the value of a variable or a secret. `secret_request` shows a prompt
  in the chat. The app sends the key with `GiveSecret` straight to the environment, not as an answer, and
  the agent only reads that the secret is there. Words typed on such a card are dropped, because an
  older app has a text field there (`lib/SelfWake.ts`).

## How agents change the way agents work

`customize` (`lib/AgentEdits.ts`) is the only way in. Each change is an `AgentEdit` with the
agent's reason and the changed lines. The project (or the person's general storage) keeps it
with the text from before, so Undo puts that back. Undo and Apply refuse when someone changed
the text since. The thread and the project chat show a card, and Plugins > Changes by agents
lists them all. Its title says what happened or what a yes does, such as “Updated the “verify”
skill” (`titled`). It is made when the edit is read, so it follows the state.

| Group                                 | What                                                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| At once                               | Taking a button away.                                                                                                                                                                                                          |
| Waits for a yes, or needs clear words | Skills, subagents and commands, also plain text and a delete, because later agents follow them. Instructions, a button in the project chat with new words (`Project.buttons`), hooks, plugins and everything for all projects. |
| No target at all                      | Controls, credentials, people, sharing, spending limits, and other keys of `settings.json` such as `permissions` and `env`.                                                                                                    |

What an agent does to an automation is recorded too (`automation:<id>`), with Undo; it takes
effect at once. When an automation started the agent's work, no person asked for it, so every
`customize` waits for a yes.

A proposal does not stop the agent: it goes on with its task. `customize_read` shows what the
owner dismissed or undid, so that it is not proposed again. A chat's rule for
`mcp__project__customize` (ask or off) holds as for any tool.

## Reports

A worker ends each turn with `work_report` (`lib/Report.ts`). The thread keeps the report with
the running turn, and the last call counts. A message that joins the turn drops an earlier
report. The tool is never asked about.

The project chat gets a structured handoff with `result`, `decisions`, `openQuestions` and `files`.
The last field lists paths and is separate from shared attachments. Older reports supply their
summary as the result, with empty lists. `thread_read` also gives this handoff.

A report has two texts for people, because it has two places. `summary` says what the work gives. The project
chat, the inbox and the merge commit show it, so the tool asks for plain words about the result, not
a record of the work or of its tests. `reply` answers the owner in the thread's own chat. A turn that
changes nothing in the work, such as after "Merge it", keeps the result and changes the `reply`.
For an older agent that gives only a reply, the last summary stands (`complete`). With one text for both places, each short turn told the whole work again.
Linear gets the thread's own answer (`saidLately`).

A report "done" ends the work: Farstep pushes the commits, opens the pull request with the
report's `title` and `body` (or the thread's title and the summary), and follows its checks
and comments (`lib/AutoFix.ts`). A failed check wakes the agent, once for each commit, and a new
comment of the team does, but not when the owner turned auto-fix off. An open pull request is
followed after any other report too: an agent that waits for its owner can still repair its build. So a small task needs one call at its end. `change_open` and
`ci_wait` are for work that depends on the open pull request in the same turn. Before this, each
small fix ended with four calls (`docs/native-eval.md`).

The report ends the turn (`lib/EndTurn.ts`). Its reply, or else its summary, is the agent's last message, so
the agent writes the result one time and there is no model call only to say goodbye. The thread adds
it to the chat when the agent wrote nothing after its last tool call
(`lacksLastWords`). A note on the way to the next step does not count: Claude Code sends what Claude
writes to the person between two steps as a thinking block with text, and its reasoning as one with none.
`Cli.ts` makes the first kind a message with `note`, so the chats show it and later sessions read it. Such a
block can hold only a summary that the API made, without the links of the text, so a long answer goes in `reply`. In the project chat, the last `start_thread` or `message_thread` of a turn
can have `last: true`, which ends the turn, also when the agent wrote no text: the chat shows a row for
the thread. Before, it had to write in the same step. When a thread started only at the second try, or
the step had no text, the model was asked again and wrote "The thread is running and will report
here". A call that fails ends nothing. In Mode A, Pi stops after the tool result, also when the step
has other MCP calls and none failed (`lastCallsIn`). In Claude Code, the hook `workspace/bin/end-turn` does it. A project with its own Stop hooks or plugins keeps the usual end, so that they run.

A turn with no report never counts as done. When it ends by itself and the thread waits for nothing,
Farstep asks the agent for the report in one more turn (`askAfter` in `lib/Report.ts`), and the thread
stays Working. With an open question, a reminder or a message that waits, it does not ask. If
there is no report again, or the turn ended with an error, the thread waits for the owner, opens no pull
request, and shows "No report" with the agent's last message (`missing` in `WorkerReport`).

## Questions to a thread

The owner asks in the project chat how a thread's work goes, doubts its design or wants advice on it.
The project chat does not answer for the thread: it calls `message_thread` with `question: true` and writes nothing. The thread gets the
question between two steps of its running turn, or as a new turn when it is idle, with a line on how
to answer (`forwardedText` in `lib/Routing.ts`). It calls `chat_answer`, and its turn goes on.

- `Project.answerChat` puts the answer in the project chat as a message from the thread. It starts
  no turn there. The thread's own chat shows it as a message to the project chat.
- One question takes one answer. With no open question in the running turn, `chat_answer` fails.
- A turn that was only answered questions needs no report: the thread goes back to the state and
  report from before (`onlyAnswered`).
- `message_thread` refuses a question to a resolved thread, to one that waits for the owner in the
  middle of a turn, and to a busy one whose provider takes no message then (`Thread.canAnswer`). The
  project chat then answers from the report and `thread_read`.
- The agent reads the question only when its present step ends, so a long command delays the answer.

## Replies

A person can answer one message of the project chat with Reply. The client sends only the id of its
entry (`replyTo` of `SendMessage`), and the server keeps `replyTo` on the `User` entry: the id, who
wrote the message, and its text (`lib/Replies.ts`). The text is never part of the person's words, so
nothing takes it for what they said.

- The agent gets it in an `<in-reply-to>` block after the words. A command that starts with `/` goes
  without it.
- A forwarded message takes it along to the thread, without the id, which means nothing there.
- An edited or repeated message keeps it (`rewoundReply`), and so does a fork, with the new id.
- A deployment from before this field ignores it: the message arrives with no link.

## Reactions

`Thread.react` (a person, from the `React` RPC) and `Thread.agentReact` (the `react` tool) keep
emoji on the entry itself (`reactions`). Watchers get the entry again as `Appended` with the
same id; older clients skip an id they know. The rules are in `lib/Reactions.ts`:

- 👍, ✅, 👎 or ❌ on the newest message, when that message asks a question, starts a turn
  (`react:<entry id>`, once for each message). It answers that question and nothing else.
- Any other reaction to the agent's messages waits in `reacted` and goes ahead of the next
  message in a `<reactions>` block. It starts no turn, so it costs nothing.
- The agent's 👀 goes when it answers or is stopped. A turn that only reacted ends with no
  notice and no new report. The `react` step is not in the transcript.

## Reviewers

A review agent's thread ([review-agents.md](review-agents.md)) gets only `review_submit` (the verifier `proof_submit` and `proof_failed`),
`ci_status` and `ci_log`. The verifier also gets `preview_read` and `app_errors`, for its own
change only. In other threads `change_read` shows the findings, and
`change_merge` refuses while a high one is open.

## Explain a change

`page_guide` with `about` set to `change` says how to make the page that explains a change or a part
of the code ([explanations.md](explanations.md)). The page is saved with `page_write`, as any other.

## Limits

| What                                                                | Limit                                                            |
| ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Threads started by one worker's agent                               | 5 in 15 minutes                                                  |
| Threads started by all agents of a project                          | 60 an hour (`start_thread` by the project chat not counted)      |
| Threads the project chat starts or continues                        | 20 for one message of a person, 4 for news or a thread's message |
| Messages from one worker                                            | 6 an hour                                                        |
| Issues created by one thread                                        | 20 an hour                                                       |
| Times a thread wakes itself (reminder, CI or a thread it waits for) | 20, until the owner writes in it again                           |
| Changes with `customize`                                            | 20 an hour in one project; the last 100 are kept                 |
| Automations made by agents                                          | 10 in a project; a schedule at most once an hour                 |

## The project chat

The project chat hands out work with the same `start_thread` and `message_thread`, with a
schema of its own (`FOR_PROJECT_CHAT` in `lib/ProjectMcp.ts`). A new thread gets a `brief` for its
agent with the goal, constraints and definition of done. The `part` number identifies this assignment
within the event. The project reserves the worker id before starting it, so a retry of that part
can reword its title or brief without starting a duplicate. Older callers use the task text as before. The thread
gets the person's message word for word, with its files and author, and clients show it as
"Forwarded from project chat" (`forwarded` on the `User` entry). The chat may add a `note` of at
most 200 characters, folded behind that line: which ask is the thread's part, or a fact from the chat. When a thread's
message started the turn there are no words to forward, so the note is the whole message.

A thread that a worker starts gets the worker's own task, with a first line that names the worker's
thread (`taskFrom` in the contract). Clients take that line off and show the task as a card with a
link to that thread (`originOf`, and `origin_of` in the Mac app). They trust the line only on a
message with `relayed`, because a person can type it too.

`Project.routeFromChat` runs the call for the message that is answered now. The chat learns in
the same turn when a call fails. A call starts the work at once: a Stop after it does not take
it back. The chat's controls apply, so a rule that turns `start_thread` off stops the project
chat from starting threads.

`start_thread` also takes a `model` and an `effort` there. A name such as "opus" or "sonnet 5.6"
means the first model of the owner's list that has all of its words, in order (`lib/ThreadSetup.ts`).
When the list has none, it means the newest such model that the owner's accounts run, so "Fable"
works without a change to the list. A model named in full always wins, and a version must fit from its
start: "Sonnet 6" is not Sonnet 5.6. A name that fits nothing, or several kinds of model, starts no
thread, and the chat asks the owner. An effort that the model does not have fails too, and the result lists those that it has. The chat's prompt lists the
model names (`modelGuide`), because a model may not know the ones newer than itself. Without them the thread
follows the project. They are the thread's own settings, as if a person chose them in the thread.

For all threads, `settings_update` takes `defaults`: the model and effort of the threads, and the model
of the project chat. The effort that a turn runs at is `levelOf` in `contract/Controls.ts`: what the
chat, the project or Settings asks for, as the nearest level of the model, or else the model's usual
level (`lib/ModelEfforts.ts`). Both apps show the same one. A project chat sends no effort, so the model
chooses.

The project chat starts with `start_thread`, `message_thread`, `stop_thread`, `remember`,
`search_history` and `stay_quiet`. The project's other tools load when it searches for them (`lib/RareTools.ts`).
`start_thread` and `message_thread` were `thread_start` and `thread_message` before. A session that is
still open calls them so, and a saved rule can have the old name: both still work.

`stop_thread` and `thread_update` do what the buttons in a thread do. "Stopped by the project chat." stands in
the transcript of a thread that it stopped. A stop ends the running turn, and a message that waits
there starts the next one. The result of the call then names that message, so that the chat does not
tell the owner of a pause that is none. `message_thread` to a resolved
thread reopens it first, also when a worker sends it; the hourly limit stops two threads that
reopen each other.

## Reading other threads

The project chat's prompt lists the open threads and the 10 newest resolved ones, with their reports
(`threadList` in `lib/Routing.ts`). A report can be older than the owner's answer to
it, so what the owner answered or wrote after it stands behind it, there and in `thread_read` (`since` in
the summary, `sinceText` in `lib/Report.ts`). A worker's prompt has only the title, state and pull requests of the
open threads (`openThreads`). `thread_list` finds the others: `query` takes words of the title, report, branch or pull request, and
gives the threads that have the most of them, 20 a page. Without a query it lists all threads.

`thread_read` gives a thread's state, its last report and its newest messages: what people and
the agent wrote, with the paths of files, without tool calls (`lib/Conversation.ts`). One read is
about 14,000 characters; `before` reads on. "project" is the project chat.

## Sharing files

`share_files` puts an answer with `attachments` in the transcript. A path that is no project file
is one in the workspace: the thread runs a script there that sends the file to the project files
host (`lib/Share.ts`), under `attachments/<thread id>/`. A chat with no workspace can show
project files only, such as a picture that a thread shared. A worker's pictures stay in its thread,
and the project chat links to them. It shows one only when the report names it (`picture`,
[project-news.md](project-news.md)). Limits: 10 files a call, 30 MB a file. They are not in share links.

## GitHub App permission

`ci_start` runs failed jobs again, which needs "Actions: write". New Apps ask for it. For an
App made before, the owner changes it on GitHub (App settings, Permissions) and accepts it for
each installation. Without it `ci_start` says so, and the other tools work.

## What the chat does not show

Text that Farstep and the agent write to each other stays out of the chat: the note of `wake_me`,
the lines that the learning pass saves to memory, and the late result of a tool or a browser's
errors on a page. The agent gets it, and people see what the agent then does. The server also leaves
these lines out of old chats (`lib/AgentNotes.ts`). A new wake calls `enqueue` with `shown` null,
unless people must know what happened, such as a failed check.

Code: `lib/ProjectMcp.ts` (server, threads, issues), `lib/ChangeTools.ts`, `lib/OwnerTools.ts`,
`lib/GitHubWork.ts`, `lib/SelfWake.ts` (reminders, CI, questions), and `projectServer` in `Api.ts`.
