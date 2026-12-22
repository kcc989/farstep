# Context management

How Farstep keeps a thread's model context inside the model's window, in each run mode, for the
orchestrator and for workers, and how that compares with Claude Code and Claude Code Projects.
Checked against the code on 2026-12-22 (pi-durable 1.11.0, Claude Code 2.1.353 in the image).

## Summary

No thread keeps its whole history in the model's context forever. Mode A threads and Claude
threads compact on their own: older turns become a summary, and the transcript the owner reads
stays whole. Antigravity threads have no compaction and fail when the window is full.

| Run mode                | Auto-compaction                         | Manual `/compact`      | On overflow                                                      |
| ----------------------- | --------------------------------------- | ---------------------- | ---------------------------------------------------------------- |
| A (OpenRouter, ChatGPT) | Pi Durable; now at a per-model budget   | yes, Pi `compact()`    | compacts and retries once, else the turn fails                   |
| B, Claude subscription  | Claude Code's own (`auto`, ~400K on 1M) | yes, the CLI's command | Claude Code compacts; the turn ends with its error if that fails |
| B, Antigravity          | none known                              | answers that it cannot | the CLI's error ends the turn: "Turn ended: ..."                 |

Before this change, Mode A compacted only when the context came within about 16K tokens of the
full window, so a thread on a 1M-token model sent close to a million tokens with each call before
it compacted, and automatic compactions were silent in every mode.

## How context is built and grows

### Mode A: the loop in the `Thread` DO

- The adapter opens one Pi Durable conversation per thread and generation: the root
  conversation, or a new one after a rewind or fork (`packages/server/src/adapter/Pi.ts:1226`).
  It is stored in the DO's SQLite, so it outlives eviction.
- What the model sees is Pi's _active context_: the system entries (instructions and tool
  definitions), then each message, tool call and tool result since the last compaction.
  Every owner message, routed message and report adds to it. Large MCP tool sets are kept out by
  tool search (`lib/ToolSearch.ts`), and code mode keeps intermediate tool results out
  (`lib/CodeMode.ts`).
- Prompt changes (thread list, memory index, project context) come as a `<farstep-update>` block
  ahead of the next message, not as a new system prompt (`lib/Prompt.ts:149`). After a compaction
  the thread tells the whole prompt again, since the summary may have lost the updates
  (`Thread.ts:2442`).
- Window size: the model's `contextWindow` from pi-ai's catalog (`adapter/Pi.ts:1160`), per
  provider and model.

### Mode B: a vendor CLI in the container

- Each turn runs the CLI once and resumes the vendor's own conversation: `claude -p ...
  --resume <session>` (`adapter/Cli.ts:531`), `agy -p ... --conversation <id>`. The CLI keeps the
  conversation on the workspace disk; Farstep keeps only the session id.
- Claude gets Farstep's prompt as a system prompt. Antigravity has none, so the whole Farstep
  prompt goes in every turn's message (`adapter/Cli.ts:568`, `Thread.ts:469`): an Antigravity
  conversation grows by the full prompt on each turn.

### Orchestrator and worker threads

Both use the same mechanism above; the differences are in what goes in.

- **Orchestrator** (project chat): no workspace in Mode A, few tools. Its context grows with each
  owner message, its answers, each worker report and each relayed `farstep-message`. It never
  reads worker transcripts. It is one long session for the life of the project.
- **Worker**: a workspace and the coding tools. Its context grows mostly with tool results (file
  reads, command output), so it fills far faster than the orchestrator.
- **Reviewer**: like a worker, with read-only tools.

## What happens on overflow today

### Mode A

Pi Durable compacts by itself (pi-durable `harness/generation.js` `thresholdCompaction`,
README "Compaction"):

- Before each model call it estimates the request. Above `contextWindow - reserveTokens` the call
  waits for a compaction; `backgroundTokens` below that, a compaction starts in the background
  while the conversation goes on.
- A compaction summarizes the old prefix and keeps about `keepRecentTokens` verbatim. It appends a
  `pi.compaction` entry; older entries stay in storage, so the transcript and the owner's view do
  not change.
- If the provider still says the context is too long, generation compacts and retries once. If a
  blocking compaction fails, the turn fails with `Compaction failed: ...`, which the thread shows
  as a notice and the run as failed.
- Defaults, which Farstep used until now: `reserveTokens` 16,384, `keepRecentTokens` 20,000,
  `backgroundTokens` 32,768 (`harness/agent.js` `DEFAULT_COMPACTION_POLICY`). Farstep passed no
  settings, so every model compacted just short of its full window.

### Mode B, Claude

Claude Code compacts the conversation by itself before the window fills; in `-p` mode as in a
terminal. On current 1M models the default window (`auto`) compacts near 400K tokens (about
367K). `CLAUDE_CODE_AUTO_COMPACT_WINDOW` can change it; Farstep does not set it. The CLI reports a
`compact_boundary` line, which the adapter reads for the new context size (`adapter/Cli.ts:335`).

### Mode B, Antigravity

No compaction command or setting is confirmed for `agy` (`adapter/Cli.ts:559`). `/compact` gets a
fixed answer that suggests a new chat or a fork. When its window is full, the CLI's error ends the
turn and the thread shows `Turn ended: <error>`. Not tested against a real full window.

## Token usage

- Each model call reports its usage. The thread keeps the current context size and window in
  `ThreadSummary.context` (`packages/contract/src/Thread.ts:168`, `Thread.ts` `Context` handler)
  and the spend in `ThreadSummary.spend`. Mode A computes the size from the call's usage
  (`adapter/Pi.ts:319`); Claude from each assistant message and `modelUsage.contextWindow`.
- The composer shows it as a ring with "N of M" tokens and a Compact button that sends
  `/compact` (`packages/web/src/components/Composer.ts:244`, `:391`). The slash menu offers
  `/compact [instructions]` (`packages/web/src/ui/Slash.ts:233`).
- There is no `/clear` and no `/context` breakdown. Fork and rewind start a new generation, which
  is the nearest thing to `/clear`.

## Claude Code and Claude Code Projects

From code.claude.com/docs (read 2026-12-22): `how-claude-code-works`, `model-config`
("Context window and auto-compaction"), `claude-projects` ("Choose models and let Claude manage
context").

- **Auto-compaction.** Claude Code compacts when the context reaches the _auto-compact window_.
  For current 1M models that is `auto`, 400K, tuned by Anthropic for cost and quality; for others
  it is the model's window. `/autocompact`, `autoCompactWindow`, `--autocompact` and
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` change it, always capped at the model's window. If a large
  file refills the context right after each summary, it stops after a few tries with a thrashing
  error instead of looping.
- **`/compact [focus]`** compacts now, with optional instructions. A "Compact Instructions"
  section in CLAUDE.md steers every compaction. `/clear` starts an empty context. `/context`
  shows what uses the space.
- **Projects.** Threads compact automatically. The project conversation (the coordinator) "works
  from recent messages, recent threads, and project memory rather than its full history". This is
  why a project chat never seems to hit a limit: it does not carry its history forward at all,
  each turn is built from what is recent plus durable state. If one _thread_ outgrows its context,
  it shows "Claude ran out of context on this turn" and either goes on in a fresh session or asks
  for a new thread.
- A user issue on the Projects beta (anthropics/claude-code#112372) reports that auto-compaction
  there is silent; Farstep now says so in the chat.

### Differences that remain

| Topic                        | Claude Code / Projects                        | Farstep                                                       |
| ---------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| Coordinator context          | rebuilt from recent messages, threads, memory | one long session that compacts (sooner since this change)     |
| Compaction size on 1M models | ~400K (`auto`)                                | Mode A: per-model budget, see below; Claude: the CLI's `auto` |
| Settable compaction size     | `/autocompact`, settings, env                 | constants in `lib/ContextBudget.ts`                           |
| Thrashing guard              | stops after a few tries, shows an error       | Pi retries an overflow once, then the turn fails              |
| `/clear`, `/context`         | yes                                           | no (fork or rewind; the ring shows the total only)            |
| Antigravity                  | n/a                                           | no compaction                                                 |

## What this change does

1. **A compaction budget per model and thread kind, Mode A** (`lib/ContextBudget.ts`). The
   adapter configures each conversation with compaction settings from its model's window
   (`adapter/Pi.ts:1252`):
   - `compactAt(window, kind)` is the context size that triggers a compaction. The intended rule:
     workers and reviewers at `min(400K, window - 16K)`, as Claude Code does on 1M models; the
     orchestrator at `min(150K, window - 16K)`, since each of its prompts brings the thread list,
     memory index and project context again, which is close to how the Projects coordinator works.
     **This function is left for the owner to write** (see its TODO); until then it keeps the old
     behavior.
   - `compactionFor(window, kind)` turns that size into Pi's settings: `reserveTokens = window -
     compactAt`, a recent tail of up to 20K tokens, and background compaction up to 32K tokens
     before the limit. An unknown window keeps Pi's defaults.
2. **Automatic compaction is shown.** A new `Compacted` agent event comes from Pi's
   `pi.compaction` entry (`adapter/Pi.ts:284`) and from Claude's `compact_boundary` line. When the
   agent compacted by itself, the thread adds a notice: "Context compacted: the agent now works
   from a summary of the earlier turns. This chat still shows all of them." (`Thread.ts:330`). It
   also marks the turn as compacted, so the prompt is told again, without relying only on the
   drop in context size (`Thread.ts:1914`).

Tests: `lib/ContextBudget.test.ts`, and new cases in `adapter/Pi.test.ts` and
`adapter/Cli.test.ts`.

## Follow-ups

1. **Coordinator like Claude Code Projects.** Build the orchestrator's model input per turn from
   the last N messages, the current thread list with reports, and memory, instead of one session
   that compacts. Bigger design: Mode A could use Pi's `reset()` with a handoff text each turn;
   Mode B would start a new CLI session per turn.
2. **Same budget for Claude threads.** Set `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in the CLI
   environment from `compactAt` (the orchestrator at 150K), so both run modes compact at the same
   size.
3. **Antigravity.** Find out how `agy` behaves at a full window. If it has no compaction, have
   Farstep summarize the transcript with a Mode A credential (or the CLI itself) and start a new
   `agy` conversation with the summary. Stop sending the whole prompt with every turn once agy
   has a system prompt option.
4. **Settable budget.** A per-project or per-thread compaction size in the controls, like
   `/autocompact`.
5. **Compaction instructions.** Pass a "Compact Instructions" section from the project
   instructions or CLAUDE.md to Pi's `beforeCompact` hook, as Claude Code does.
6. **Thrashing guard and clear.** Detect a context that refills right after a summary and stop
   with a clear message; add `/clear` (a new generation with no handoff) and a `/context`
   breakdown.
