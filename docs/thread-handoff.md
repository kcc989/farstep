# Thread handoff: the brief and the first message

How the project chat (the orchestrator) hands work to a worker thread today, what the owner
sees of it, how Claude Code and other agent products do the same, and a proposal for a
tighter design. Research done 2026-12-22.

## The problem

When the orchestrator starts a worker thread, its whole task text (often 300 to 500 words:
Goal, Background, Repo, Steps, report rules) opens the thread as a user bubble. It fills the
first screen and reads like a wall of instructions written by someone else. The thread
"Context management in threads" opens with a giant bubble that starts "Goal: find out how
Farstep manages the model context window...". This very thread opened the same way.

Claude's projects show a new thread as a title and two short first-person paragraphs ("I will
replace the provider sections on the Models page with one ordered list..."), and the project
chat shows one line, "Sent to <thread name>, updated project memory". The full brief is not
shown to the owner.

## Today in Farstep

### From route block to first message

1. The orchestrator's model ends its reply with `farstep-route` blocks, as its role tells it
   (`ORCHESTRATOR_ROLE`, `packages/server/src/lib/Routing.ts:15`). Schema:
   `{"action": "new" | "followup" | "answer", "threadId", "title", "task"}`.
2. When the turn ends, `finishOrchestratorTurn` (`packages/server/src/Thread.ts:2285`) parses
   them with `Routing.parseRouteBlocks` and sends them to the project as a `Route` upcall.
3. `Project.route` (`packages/server/src/Project.ts:1960`) takes each decision:
   - `new`, or a `followup` to a thread that does not exist: `startWorker(title, task, ...)`
     (`Project.ts:1208`) creates the thread and calls `worker.send(task, ...)` with **no
     `shown` entry**.
   - `followup`: `threads.getByName(id).send(decision.task, ...)`, also with no `shown` entry.
   - Then the orchestrator's transcript gets a `Routed` entry (`started` or `followed-up`).
4. `Thread.send` (`Thread.ts:3665`) appends `shown ?? Entry.User({ text })`. With no `shown`,
   **the task text itself becomes a `User` entry**, and the same text is queued as the turn.

That is where the big message comes from: the brief is the model's input and the owner's
first bubble at once, with no separation.

`send` already supports the separation for another case: a message from another thread is
sent to the model as `Message from the thread "…" (id …):\n\n<body>` but shown as an
`Entry.Message` card (`Project.ts:2144`). Routed tasks do not use it. Tasks started by a
worker's agent (`agentStart`, `Project.ts:2186`) and by issues, schedules and review agents
also go through `startWorker` and show the whole task.

### What the clients show

| Entry                     | Web project chat (`ui/Chat.ts`) | Web thread page (`components/ThreadPage.ts`) | Mac (`native/mac/src/ui/chat.rs`) |
| ------------------------- | ------------------------------- | -------------------------------------------- | --------------------------------- |
| `User` (the routed brief) | bubble, plain text              | bubble, plain text, full length (`:2872`)    | `Item::User`, full text (`:74`)   |
| `Routed` started          | thread row hung under the reply | "started" list of rows                       | `Item::Threads` rows              |
| `Routed` followed-up      | thread row hung under the reply | "followed" row                               | thread row                        |
| `Message` in / out        | "from thread" card / row        | message card                                 | `FromThread` / thread row         |

The bubble is plain text, so the brief's Markdown headings and lists show as raw `#` and `-`,
and nothing collapses it.

In the orchestrator's own chat the owner sees the reply prose ("I'm starting a thread to
…") and a thread row per route, which is close to Claude's "Sent to …" line. The problem is
on the worker side.

### Followups

A `followup` goes through the same `send` with no `shown` entry, so each followup is one more
full-text user bubble in the worker thread, and it reads as if the owner wrote it. The worker
model gets it as a plain user message with no sign that it came from the orchestrator.

### System prompts

Built by `Project.contextFor(kind)` (`Project.ts:1019`) and `Prompt.sections`
(`lib/Prompt.ts:101`); see [system-prompt.md](system-prompt.md) for delivery per provider
and for how changes reach a running conversation (`<farstep-update>`). Rough sizes (chars / 4):

| Section                                 | Orchestrator     | Worker          | Tokens          |
| --------------------------------------- | ---------------- | --------------- | --------------- |
| Identity, how to work, how to write     | yes              | yes             | ~660            |
| Tools, reactions                        | yes              | yes             | ~210            |
| Code rules                              | no               | yes             | ~160            |
| Role (`Routing.ts`)                     | ~620             | ~380            | 380–620         |
| Preferences, project instructions       | yes              | yes             | varies          |
| Repositories (+ Actions guide)          | yes              | yes             | ~50+            |
| Artifacts guide + tab guide             | yes              | yes             | ~1,450          |
| Memory guide + both indexes             | yes              | yes             | ~360+           |
| MCP servers, files, artifacts list      | yes              | yes             | varies          |
| Thread list (one line each, ≤600 chars) | "Worker threads" | "Other threads" | ~150 per thread |
| Now (date, model)                       | yes              | yes             | ~25             |

So a worker starts with about 4,000 to 5,000 tokens of Farstep prompt (plus Claude Code's own
prompt on a Claude subscription), and then the brief as its first user message. The brief
is the only part written for this thread; the system prompt is the same for every worker of
the project, which keeps it cacheable.

## How others do it

**Claude Code subagents (the Agent tool).** The tool takes a `description` (a short label)
and a `prompt` (the full brief). The subagent's own definition is its system prompt and the
brief is its task; it does not see the parent's history
([subagents](https://code.claude.com/docs/en/sub-agents),
[Agent SDK](https://code.claude.com/docs/en/agent-sdk/subagents),
[TypeScript reference](https://code.claude.com/docs/en/agent-sdk/typescript)). The user
sees one row with the agent name and the short description, e.g.
`code-improver(Suggest code improvements)`; the full prompt is not shown by default.
The parent gets only the final result, not the steps
([tools reference](https://code.claude.com/docs/en/tools-reference)). Followups go with
`SendMessage` to the same agent, which keeps its history.

**Claude projects (Claude Code on the web, public beta since September 2026).** "Projects
have threads that do the work and a coordinator that directs them"; the coordinator "sees
what threads report back, not every step they take", and "tells you which" thread got the
work; "each new thread shows up in the conversation, and you click it to open the thread"
([blog](https://claude.com/blog/projects-redesigned),
[docs](https://code.claude.com/docs/en/claude-projects)). A thread starts from the project
instructions ("the brief every new thread starts from"), CLAUDE.md and project memory. The
docs do not say what a thread's first visible message is; the owner's screenshots show a
title and a short first-person summary, and no brief. Whether that summary is written by the
thread's model or by the coordinator is not public; it reads like the thread's own first
reply. Followups typed in a thread go "straight to that thread"; one written in the project
chat reaches it "only when Claude matches the follow-up to that thread".

**OpenAI Codex cloud.** A task is a prompt plus an environment; the task page shows a summary
and a diff with citations of logs and tests, and followups continue the same task
([introducing Codex](https://openai.com/index/introducing-codex/),
[help](https://help.openai.com/en/articles/20001545)). Codex subagents each get their own
thread, and the parent routes followups and returns one consolidated answer
([subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents.md)). Where the
brief sits (system or user message) is not documented.

**Cursor cloud agents.** The API takes `prompt.text` plus an optional `name`; followups are
new runs, and `"delivery": "steer"` puts one into a running turn; the result is the final
assistant reply plus a PR link
([API](https://docs.grok.com/build/agents-window/cloud-agent/api/endpoints.md); cursor.com
docs now redirect there). How the UI titles a run was not verified.

**GitHub Copilot coding agent.** An issue becomes a draft PR; the agent turns the issue into
a checklist in the PR and ticks it as it pushes, and the timeline links to the session log
([GitHub blog](https://github.blog/ai-and-ml/github-copilot/assigning-and-completing-issues-with-coding-agent-in-github-copilot/)).

**The pattern.** Every product shows a short label (row, title, PR title) and then what the
agent itself writes. None shows the delegating agent's full brief as the first thing the
user reads. Only Claude Code documents where the brief goes: to the model, as its task.

## Proposal

### 1. Two parts: a hidden brief and a visible summary

The model still gets the whole brief as its first user message; nothing about the model's
input changes, so routing quality and caching stay as they are. The owner sees:

- **The title** (already there).
- **A summary**: one to three plain sentences, first person from the thread's point of view
  ("I'll find where route blocks are parsed and make them robust to backticks."). It comes
  from the route's new `summary` field when present, else from the first sentences of the
  task (a fallback that works for old orchestrators and other start paths).
- **The brief, folded**: one quiet line, "Brief from the project chat · 420 words", that
  opens the full text, rendered as Markdown.

Then the worker's own first reply follows as usual. The worker already writes one line on
what it is about to do in a long run; with the brief folded, that line does the work the
first-person paragraphs do in Claude's threads.

Why a `summary` field and not a summary written by the worker as its first reply: the field
is there when the thread opens, costs no extra turn, and the orchestrator already knows what
it wants. A worker-written summary only arrives after the first model call, and asking every
worker for one is a new rule in every worker prompt. If summaries in the field turn out stiff,
the worker's first reply can replace it later (step 7).

### 2. Schema change

```json
{"action": "new" | "followup" | "answer", "threadId": string | null, "title": string | null,
 "summary": string | null, "task": string | null}
```

- `summary`: optional, for `new` and `followup`. One to three sentences, written as the
  thread would say it ("I'll …"), shown to the owner. One sentence in `ORCHESTRATOR_ROLE`:
  "`summary` is what the owner sees of the task in the thread, one to three sentences in the
  thread's voice; `task` goes only to the worker."
- `RouteDecision` gets `summary: NullOr(String)`; the `Route` upcall passes it through.
- `agentStart` (the `project` tool's `thread_start`) can take the same optional `summary`.

### 3. A `Brief` entry

A new transcript entry, like `Message`, that `startWorker` and the followup path pass as
`shown` to `Thread.send`:

```ts
Brief: {
  id, at,
  from: Literals(["project", "thread", "issue", "schedule"]),
  fromThreadId: NullOr(ThreadId),
  summary: String,   // shown
  text: String,      // the full brief, folded
  action: Literals(["started", "followed-up"]),
}
```

The model's input is unchanged: `send` queues `text` as now. `carryOf` and the history text
(`Thread.ts:381`) map `Brief` to its text, as `User` today. Old transcripts keep their `User`
entries.

### 4. Followups

A followup becomes a `Brief` with `action: "followed-up"`, shown as a small card "From the
project chat" with its summary, folded the same way. The model gets it with a short prefix,
`Follow-up from the project chat:`, so the worker can tell it from the owner's own words in
the thread, the same way relayed messages are prefixed today.

### 5. Orchestrator side

No change needed: the reply prose plus one thread row per route is already the "Sent to …"
line. Showing the route's `summary` under the row as one muted line is optional.

### Mockup

Before, the worker thread:

```text
Context management in threads                                    [Working]
──────────────────────────────────────────────────────────────────────────
                    ┌───────────────────────────────────────────────────┐
                    │ Goal: find out how Farstep manages the model      │
                    │ context window in long threads, compare it with   │
                    │ Claude Code and Codex, and propose ...            │
                    │                                                   │
                    │ Background: the owner sees threads that ...       │
                    │ Repo: kcc989/farstep. Look in packages/server ... │
                    │ Steps:                                            │
                    │ 1. Read docs/architecture.md ...                  │
                    │ 2. ...                                            │
                    │  … 30 more lines, whole first screen …            │
                    └───────────────────────────────────────────────────┘
```

After:

```text
Context management in threads                                    [Working]
──────────────────────────────────────────────────────────────────────────
From the project chat
  I'll find out how Farstep fits long threads into the model's context
  window and compare it with Claude Code and Codex, then propose changes
  in docs/context.md.
  ▸ Brief · 420 words

I'm reading the compaction code in Thread.ts and the docs first.
  ▸ Read 6 files, searched the code
```

A followup, after:

```text
From the project chat · follow-up
  I'll also cover how forks carry context.
  ▸ Brief · 60 words
```

### Implementation steps

| #   | Step                                                                                                                            | Size |
| --- | ------------------------------------------------------------------------------------------------------------------------------- | ---- |
| 1   | Fold a long first `User` message in the web thread page (the TODO below). Helps old threads too.                                | S    |
| 2   | Optional `summary` in `RouteBlock`/`RouteDecision`, the `Route` upcall and one sentence in `ORCHESTRATOR_ROLE`; route-eval case | S    |
| 3   | `Brief` entry in `packages/contract/src/Thread.ts`; regenerate the Rust contract; `Export.ts`, history and `carryOf` cases      | M    |
| 4   | `startWorker` and the followup path pass a `Brief` as `shown`; fallback summary from the task's first sentences                 | S    |
| 5   | Render `Brief` in web (`ThreadPage.ts`, `ui/Chat.ts`) and Mac (`ui/chat.rs`, `export.rs`), folded, brief as Markdown            | M    |
| 6   | Same for `agentStart`, issue, schedule and review-agent starts (`from` field)                                                   | S    |
| 7   | Optional: let the worker's first reply stand as the summary when the route had none                                             | M    |

## Owner TODO: fold a long first message

A small, well-bounded first step you can build yourself, and it helps before any schema change.

**Where:** `packages/web/src/components/ThreadPage.ts`, the `case "user":` branch of the
transcript body (around line 2856), which renders `h.div.class("bubble").children(block.entry.text)`.

**What it must do:**

- Only for the **first** `User` entry of a **worker** thread (the routed brief), and only when
  its text is longer than about 600 characters. The owner's own short messages stay as now.
- Show the first paragraph (up to the first blank line, at most ~300 characters, cut at a word)
  and a quiet button "Show the whole brief · N words".
- Pressing it shows the full text; pressing "Show less" folds it again. Keep the open/closed
  state in the page's `ui` state keyed by entry id, so a re-render does not fold it again.
- Editing (`ui.editing`) and attachments behave as now.
- Put the logic in a pure helper, say `foldedBrief(text): { head: string; words: number } | null`
  in a new `packages/web/src/ui/Brief.ts`, with `Brief.test.ts` beside it, the way
  `ui/Steps.ts` and `ui/Steps.test.ts` are split. Test: short text → `null`; long text → its
  first paragraph; a first paragraph longer than the limit → cut at a word.

Hint: write and test the helper first; the button is then a few lines in `ThreadPage.ts`,
modelled on how the transcript's "steps" block folds tool calls.

## The route parser bug (fixed in this change)

The orchestrator wrote a route whose `task` quoted a fence: ` ```farstep-route``` `. The
parser used `/```farstep-route\s*([\s\S]*?)```/`, which ends the block at the first three
backticks anywhere, even inside a JSON string. The block ended early, its JSON did not parse,
no thread started, `Draft.shown` removed only the cut-off head, and the JSON's tail was shown
to the owner as chat text with no error. `farstep-message` and `farstep-report` had the same
regex and the same fault (a report summary with a code fence in it was cut).

The fix (`packages/server/src/lib/Fences.ts`):

- One scanner for all three blocks. A block ends only at a run of backticks, at least as long
  as the opening one, **outside a JSON string**. A raw line break ends any string (JSON strings
  cannot hold one), so a closing fence on its own line always closes the block, even after
  broken JSON. A longer opening fence (` ` ````) works too.
- A block that never closes is hidden to the end of the text, as the live draft already does.
- `Routing.routeProblem` names a route block that is not closed, holds no JSON or holds a route
  that does not decode. `finishOrchestratorTurn` then appends a Notice ("Some work in this
  message did not start: …"), sets the chat to waiting on the owner, and puts the same note in
  a `<farstep-notice>` block ahead of the orchestrator's next message, so the model knows its
  route was not taken.
- Tests in `lib/Routing.test.ts` cover the reported case, one-line and longer fences, message
  and report blocks with backticks, and unclosed or invalid blocks.
