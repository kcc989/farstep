# Feature audit: Claude Code and the Claude apps vs Farstep

Date: 2026-12-20. Sources: code.claude.com/docs (llms.txt index, pages on skills, subagents,
hooks, plugins, cloud environments, sharing), support.claude.com, and this repository at
`af879f0`. modelcontextprotocol.io was not reachable from the build container, so the MCP rows
use the protocol revision `lib/McpModern.ts` already targets (2026-07-28).

Key: **Have** = built. **Part** = built for one run mode or without UI. **Gap** = missing.
Mode A = loop in the Thread DO (OpenRouter, ChatGPT). Mode B = vendor CLI in the container
(Claude, Antigravity). In Mode B the Claude CLI already does much of this itself; Farstep only
has to put the right files in the container.

## Summary of gaps, in build order

| #   | Gap                                                                                                                          | Why first                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 1   | **Skills** (project skills as `SKILL.md` folders, for every mode)                                                            | Core of Claude Code and Claude apps; nothing exists       |
| 2   | **Plugins and marketplaces** (add a marketplace, install and turn on plugins)                                                | Casey named it; packs skills, agents, hooks, MCP          |
| 3   | **Subagents, slash commands, hooks** (`.claude/agents`, `.claude/commands`, `settings.json` hooks)                           | Same mechanism as skills; cheap once 1 lands              |
| 4   | **Composer attachments** (files and images in a message, paste and drop)                                                     | Every Claude client has it; Farstep composer is text only |
| 5   | **Cloud environment parity** (env vars, network level None/Limited/Full + package-manager list, setup-script cache)          | Casey named it; Snapshots bucket is declared but unused   |
| 6   | **MCP for Mode A**: prompts, resources (list, templates, attach), completion, logging, roots, sampling, list_changed         | Mode B gets most through the CLI; Mode A has tools only   |
| 7   | **Composer slash menu** (`/model`, `/compact`, `/clear`, skills, commands, MCP prompts) and `@` mentions for files/resources | Main way people reach 1-3 and 6                           |
| 8   | **Share a thread** (read-only link), **fork a thread**, **rewind** to a message                                              | Claude Code web and Claude apps both have them            |
| 9   | **Permission modes** (plan mode, ask before edits) for Mode B                                                                | Done: agent controls (Settings, project, chat)            |
| 10  | Smaller: general instructions (profile preferences), output styles, usage and cost meter, export, deep links, voice input    | Polish                                                    |

## Detail

### Customization (Claude Code)

| Feature              | Claude                                                                                                                                                       | Farstep                                                                                            | Status |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------ |
| Skills               | `SKILL.md` + files; user, project, plugin and claude.ai scopes; frontmatter (description, `allowed-tools`, `context: fork`, `paths`, …); progressive loading | `.claude/skills` from project and general storage; Mode A gets name, description, path (PR 48, 55) | Have   |
| Plugins              | `plugin.json`; skills, commands, agents, hooks, MCP, LSP, monitors; `claude plugin install`                                                                  | `enabledPlugins`, installed by the Claude CLI before the first turn (Mode B) (PR 48)               | Part   |
| Marketplaces         | `marketplace.json` in a git repo; `claude plugin marketplace add owner/repo`                                                                                 | `extraKnownMarketplaces`, `claude plugin marketplace add` (PR 48)                                  | Have   |
| Subagents            | `.claude/agents/*.md` (tools, model, skills, hooks); built-in Explore/Plan                                                                                   | Worker threads are the Farstep version of subagents; custom agent files not passed                 | Part   |
| Slash commands       | `.claude/commands/*.md`, built-ins, MCP prompts as commands                                                                                                  | `/` menu: `.claude/commands`, skills, MCP prompts (PR 50, 48)                                      | Have   |
| Hooks                | `settings.json` hooks (PreToolUse, PostToolUse, Stop, SessionStart, …)                                                                                       | Mode B all events; Mode A PreToolUse and PostToolUse (PR 65)                                       | Part   |
| Memory               | `CLAUDE.md` + auto memory; claude.ai memory                                                                                                                  | git-backed general + project memory, memory MCP tools, Agent Memory recall (PR 30)                 | Have   |
| Output styles        | `/output-style`                                                                                                                                              | response styles in Preferences (PR 58)                                                             | Have   |
| Permission modes     | default, acceptEdits, plan, auto, bypass                                                                                                                     | auto, acceptEdits, ask, plan + per-tool allow/ask/deny; approvals in the thread                    | Have   |
| Checkpoints / rewind | `/rewind`, Esc Esc                                                                                                                                           | Rewind from a message (PR 51)                                                                      | Have   |
| Fork session         | `--fork-session`, forked subagents                                                                                                                           | Fork a thread or from a reply (PR 51)                                                              | Have   |

### MCP

| Feature                                          | Farstep                                                                              | Status |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ | ------ |
| Streamable HTTP, OAuth (PRM, DCR, PKCE)          | `lib/McpAuth.ts`, tokens in the Project DO, gateway adds them (PR 24)                | Have   |
| Tools                                            | Mode A via `farstep.mcp` Pi extension; Mode B via `--mcp-config`                     | Have   |
| Elicitation (form)                               | `lib/McpThread.ts` input forms (Mode A)                                              | Part   |
| Tasks extension                                  | `tasks/get/update/cancel`, polling (Mode A)                                          | Part   |
| Events extension                                 | project subscriptions, webhook or polling (PR 34)                                    | Have   |
| MCP Apps (ui resources)                          | sandboxed App pages (Mode A)                                                         | Part   |
| Resources: list, templates, read, subscribe      | `resources/read` for Apps only; no list, no attach, no subscribe                     | Gap    |
| Prompts                                          | none (Mode B CLI shows them as `/mcp__server__prompt` but Farstep has no slash menu) | Gap    |
| Completion, logging                              | none                                                                                 | Gap    |
| Roots                                            | none; should expose `/workspace/<repo>` per thread                                   | Gap    |
| Sampling                                         | none; should run on the thread's own credential, owner approves                      | Gap    |
| `notifications/*/list_changed`, progress, cancel | none (tool list read once per turn)                                                  | Gap    |
| Elicitation (URL mode)                           | not checked                                                                          | Gap    |

### Cloud environments

| Feature                 | Claude Code on the web                                       | Farstep                                         | Status |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------------- | ------ |
| Setup script            | runs once, then the filesystem is snapshotted (about 2 days) | runs once; later containers restore the cache   | Have   |
| Setup cache / snapshots | automatic                                                    | `Snapshots` bucket, `lib/SetupCache.ts` (PR 49) | Have   |
| Environment variables   | `.env` style list                                            | `.env` text, exported in agent commands (PR 49) | Have   |
| Network secrets         | header injection by host                                     | `Egress` header templates                       | Have   |
| Network access level    | None / Limited (+ default package-manager list) / Full       | None / Limited (+ list) / Full (PR 49)          | Have   |
| SessionStart hooks      | yes                                                          | every thread (Mode A since PR 71)               | Have   |
| Several repositories    | yes                                                          | project repositories cloned for every thread    | Have   |
| Auto-fix PRs            | subscribe to PR activity                                     | Auto-fix switch on the PR card (see below)      | Have   |

### Claude apps (web, desktop, mobile)

| Feature                       | Farstep                                                               | Status  |
| ----------------------------- | --------------------------------------------------------------------- | ------- |
| Projects, instructions, files | Context panel, pinned files, 10 GB storage (PR 26)                    | Have    |
| Standalone chats              | yes                                                                   | Have    |
| Artifacts                     | HTML pages, versions, sandboxed panel                                 | Have    |
| Cards in answers              | weather, scores and map cards from live sources (`cards` MCP server)  | Have    |
| Connectors                    | MCP connections per project                                           | Have    |
| Scheduled tasks               | cron per project (PR 23)                                              | Have    |
| Search                        | ⌘K over projects and threads                                          | Have    |
| File uploads in a message     | none (Context panel only)                                             | Gap     |
| Images in the composer        | none                                                                  | Gap     |
| Web search for the agent      | every mode; sources shown in the thread (see architecture, Web)       | Have    |
| Share a chat                  | none                                                                  | Gap     |
| Profile preferences / styles  | none                                                                  | Gap     |
| Usage and limits              | none                                                                  | Gap     |
| Voice input                   | web: clip heard by a model on the OpenRouter key; Mac app: none       | Partial |
| Settings                      | general, credentials, environment, MCP, notifications, device, memory | Have    |
| Desktop / mobile              | Tauri shell; native Rune Mac app in progress                          | Have    |

## How gaps 1-3 are built (PR 48)

One mechanism covers skills, subagents, slash commands and hooks: the project's `.claude/`
folder in project storage. The owner uploads or edits files there (Context panel or the new
Skills page) and agents can save skills there too, the same as any project file.

- On container start each thread copies the project's `.claude/` folder into `/root/.claude/`
  (user scope, so it applies to every repository and never dirties a checkout).
- Mode B: the Claude CLI finds skills, agents, commands and hooks there itself. Plugins are
  installed with `claude plugin marketplace add` and `claude plugin install` before the first turn.
- Mode A: the prompt lists each skill's name, description and `SKILL.md` path; the agent reads
  the file with its `read` tool when the task fits (progressive loading, as in Claude Code).
- General skills (PR 55): the owner's own `.claude/` folder (storage scope `general`, Settings >
  Account > Skills and plugins) applies to every project and standalone chat. Threads copy it
  first, then the project's; the two `settings.json` files merge as Claude Code merges scopes.
- Hooks in Mode A: Claude threads run hooks themselves. For other threads the sync also writes
  `/var/farstep/hook.sh`, and the Pi adapter runs `PreToolUse` (exit code 2 blocks the call)
  and `PostToolUse` (exit code 2 sends feedback) command hooks around every tool call, with
  Claude Code's tool names (`Bash`, `Read`, `Edit`, `WebSearch`, `mcp__server__tool`) for matchers.

## Second pass: the rest of hooks, custom subagents, skill archives

- **Hooks in Mode A, all main events.** `hook.sh` prints one line per hook (exit code, stdout and
  stderr in base64) and the server reads it as Claude Code reads hook results: exit code 2 blocks
  with stderr; JSON output may block (`decision: "block"`, a PreToolUse `deny`) or add
  `additionalContext`; other stdout of exit code 0 is context. `UserPromptSubmit` runs before each
  new message (blocked: the turn ends with the reason; context goes under the message),
  `SessionStart` before the first message of each session (`startup` or `resume`, for matchers), and
  `Stop` as a Pi `onYield` hook: a block sends the agent back to work with the reason, at most 3
  times a turn (`stop_hook_active` set after the first). Worker threads only, as they need the
  workspace. Hooks get `session_id` (the thread id) and `CLAUDE_PROJECT_DIR`, with a 60 s limit.
- **Custom subagents in Mode A.** `TurnContext.claude.agents` lists `.claude/agents/*.md`. Worker
  threads get a `task` tool (Claude Code's `Task`) whose call starts a Pi child conversation owned by
  the call, with the agent file as its instructions and only the tools its `tools:` field names
  (Claude Code names; `mcp__server` allows a whole server). The child has no Stop hooks and no
  subagents of its own; its final answer is the tool result. A `model:` with a slash (a provider
  model id) picks that model; Claude aliases inherit.
- **Skill archives.** Skills pages (project and account) have **Upload .zip**: the browser unpacks
  the archive (stored or deflated entries, 30 MB, 500 files), and each folder with a `SKILL.md`
  becomes `.claude/skills/<name>/`, named by its frontmatter `name`, else its folder.

## Auto-fix for a thread's pull request

The PR card has an Auto-fix switch (off by default, as in Claude Code). While it is on, the
thread's `autofix` durable job reads the PR every 2 minutes through the Egress loopback (the
same path as the checks card, so the GitHub token stays in Egress). When CI fails on the
newest commit, or a reviewer leaves a new comment, the thread queues a turn with the failing
checks or the comments; the turn's commits are pushed when it ends, as for any worker turn.

- One CI fix turn per head commit; after 3 in a row without green CI the thread waits on the
  owner. Green CI resets the count.
- New inline comments and reviews from anyone count; conversation comments only from people
  (not bots). Comments the agent posts end with `<!-- farstep -->` and never wake it.
- The job stops when the PR merges or closes, when the thread is resolved, or when the switch
  is turned off. Turning it on again starts fresh: only newer comments and runs count.
- Logic: `packages/server/src/lib/AutoFix.ts`; RPC `SetAutoFix`; `ThreadSummary.autoFix`.

## Built after the audit

Preferences and response styles (PR 58), usage meter (PR 59), voice input (PR 63), Mode A hooks
(PR 65, then the second pass above), custom subagents and skill archives (PR 71). Effort, `/compact` and the context meter: effort is a controls field (Settings,
project, chat) that Mode A sends as the Pi thinking level and Claude threads as `--effort`;
`/compact [instructions]` runs Pi's manual compaction (Mode A) or Claude Code's own `/compact`
(Antigravity answers that it cannot); adapters report context size after each model call and the
composer shows it as a ring that puts `/compact` in the composer when clicked. Built in other threads: attachments, environments, MCP for Mode A and the slash
menu, share/fork/rewind, web search, agent controls and permission modes.

## Second pass (2026-12-20, evening)

Checked again against Claude Code and the Claude apps after the gaps above were built.

| Gap                                                | Claude                                 | Plan                                                                    |
| -------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| Conversation export                                | export data, copy as Markdown          | Share or export dialog: Markdown, Markdown with tools, JSON (PR 67)     |
| Rename, delete and star threads                    | rename, delete, star chats             | thread menu: Star, Rename, Delete; Starred group in the sidebar (PR 68) |
| Thinking / effort control                          | extended thinking toggle, `/effort`    | per-thread effort, passed to both run modes                             |
| `/compact` and context usage                       | `/compact`, `/context`                 | manual compaction (Pi `compact()`, CLI `/compact`) and a context meter  |
| Mode A hooks: UserPromptSubmit, Stop, SessionStart | all hook events                        | done (PR 71): see the section above                                     |
| Custom subagents in Mode A                         | `.claude/agents/*.md`                  | done (PR 71): `task` tool, Pi child conversation                        |
| Skill upload as .zip                               | upload a skill in Settings             | done (PR 71): Upload .zip on the Skills pages                           |
| Auto-fix PRs                                       | watch a PR, fix CI and review comments | PR checks already reach the thread; add a fix loop                      |
