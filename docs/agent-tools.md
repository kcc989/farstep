# Farstep's own tools for agents

Every thread has a built-in MCP server, `project`, with Farstep's own actions. Pi,
Claude Code and Antigravity threads get the same tools. Antigravity asks no one before a call,
so its thread applies the chat's controls (`GATED` in `lib/McpBridge.ts`). A chat that belongs to no project gets the last group only.

| Tools                                                                          | What they do                                                                           |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `thread_list`, `thread_read`, `thread_start`, `thread_message`                 | Other threads. The result says at once whether a thread started or a message was sent. |
| `issue_list`, `issue_read`, `issue_create`, `issue_update`, `issue_start`      | The project's issues, or with `repository` the issues of a GitHub repository.          |
| `change_list`, `change_read`, `change_diff`, `change_open`, `change_comment`   | Pull requests on GitHub and change requests on stored repositories.                    |
| `change_merge`                                                                 | Merge, always with the owner's approval.                                               |
| `ci_status`, `ci_log`, `ci_start`, `ci_wait`                                   | GitHub checks and Farstep pipelines. `ci_wait` wakes the thread when they end.         |
| `settings_read`, `settings_update`, `secret_request`                           | Instructions and environment. A change always needs the owner's approval.              |
| `wake_me`, `ask_owner`                                                         | Reminders and a question card.                                                         |
| `automation_list`, `automation_create`, `automation_update`, `automation_runs` | Work that starts at a time or on an event ([automations.md](automations.md)).          |
| `react`                                                                        | An emoji on the message that the agent answers.                                        |

## One name for a change

`change` is a thread id, or `owner/name#12` for a GitHub pull request. Without it, the tools
use the caller's own change. The same tools work on both hosts.

## Permissions

- The tools pass the same gate as every tool (`lib/Approvals.ts`). The server also applies the
  chat's "off" rules itself, for a CLI that asks no one.
- `change_merge` and `settings_update` (`ALWAYS_ASKED` in `contract/Controls.ts`) ask the owner
  each time. One yes is good for one call with the same input, and there is no
  "allow in this chat". For a merge the input holds the commit: a push after the approval asks
  again, and the merge itself takes only that commit.
- GitHub requests go out through the thread's `Egress`, so the chat's GitHub controls and the
  environment's network access apply. Only repositories of the project can be named. Job logs
  are read by the Api Worker, with the App's token.
- No tool shows the value of a variable or a secret. `secret_request` asks the owner to add
  one in Settings.

## Reports

A worker ends each turn with `work_report` (`lib/Report.ts`). The thread keeps the report with
the running turn, and the last call counts. A message that joins the turn drops an earlier
report. The tool is never asked about.

A turn with no report never counts as done: the thread waits for the owner, opens no pull
request, and shows "No report" with the agent's last message (`missing` in `WorkerReport`).
An agent whose prompt is from before the tool may still write a `farstep-report` block.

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

A review agent's thread ([review-agents.md](review-agents.md)) gets only `review_submit`,
`ci_status` and `ci_log`. In other threads `change_read` shows the findings, and
`change_merge` refuses while a high one is open.

## Limits

| What                                         | Limit                                                       |
| -------------------------------------------- | ----------------------------------------------------------- |
| Threads started by one worker's agent        | 3 an hour                                                   |
| Threads started by all agents of a project   | 10 an hour (`thread_start` by the project chat not counted) |
| Threads the project chat starts or continues | 4 for one message                                           |
| Messages from one worker                     | 6 an hour, with the `farstep-message` blocks                |
| Issues created by one thread                 | 20 an hour                                                  |
| Times a thread wakes itself (reminder or CI) | 20, until the owner writes in it again                      |
| Automations made by agents                   | 10 in a project; a schedule at most once an hour            |

## The project chat

The project chat hands out work with the same `thread_start` and `thread_message`, with a
description of its own (`FOR_PROJECT_CHAT` in `lib/ProjectMcp.ts`). `Project.routeFromChat` runs
the call for the message that is answered now, so the thread gets that message's files and
author. The chat learns in the same turn when a call fails. A call starts the work at once: a
Stop after it does not take it back. The chat's controls apply, so a rule that turns
`thread_start` off stops the project chat from starting threads.

It wrote `farstep-route` blocks in its reply before. A task that quoted a code fence broke them.

## GitHub App permission

`ci_start` runs failed jobs again, which needs "Actions: write". New Apps ask for it. For an
App made before, the owner changes it on GitHub (App settings, Permissions) and accepts it for
each installation. Without it `ci_start` says so, and the other tools work.

Code: `lib/ProjectMcp.ts` (server, threads, issues), `lib/ChangeTools.ts`, `lib/OwnerTools.ts`,
`lib/GitHubWork.ts`, `lib/SelfWake.ts` (reminders, CI, questions), and `projectServer` in `Api.ts`.
