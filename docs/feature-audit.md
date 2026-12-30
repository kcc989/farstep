# Feature audit: Claude Code and the Claude apps vs Farstep

Date: 2026-12-20. Sources: code.claude.com/docs (llms.txt index, pages on skills, subagents,
hooks, plugins, cloud environments, sharing), support.claude.com, and this repository at
`af879f0`. modelcontextprotocol.io was not reachable from the build container, so the MCP rows
use the protocol revision `lib/McpClient.ts` already targets (2026-07-28).

Key: **Have** = built. **Part** = built for one run mode or without UI. **Gap** = missing.
Mode A = loop in the Thread DO (OpenRouter, ChatGPT, Anthropic API key). Mode B = vendor CLI in the container
(Claude, Antigravity). In Mode B the Claude CLI already does much of this itself; Farstep only
has to put the right files in the container.

## Summary of gaps, in build order

This is the plan of 2026-12-20. All of it is built since, but permission modes, which were removed by
choice. The tables under Detail show what there is now.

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
| 9   | **Permission modes** (plan mode, ask before edits) for Mode B                                                                | Removed: agents always run in auto, with rules per tool   |
| 10  | Smaller: general instructions (profile preferences), output styles, usage and cost meter, export, deep links, voice input    | Polish                                                    |

## Detail

### Customization (Claude Code)

| Feature              | Claude                                                                                                                                                       | Farstep                                                                                                | Status |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ------ |
| Skills               | `SKILL.md` + files; user, project, plugin and claude.ai scopes; frontmatter (description, `allowed-tools`, `context: fork`, `paths`, …); progressive loading | `.claude/skills` from project and general storage; Mode A gets name, description, path (PR 48, 55)     | Have   |
| Plugins              | `plugin.json`; skills, commands, agents, hooks, MCP, LSP, monitors; `claude plugin install`                                                                  | `enabledPlugins`, installed by the Claude CLI before the first turn (Mode B) (PR 48)                   | Part   |
| Marketplaces         | `marketplace.json` in a git repo; `claude plugin marketplace add owner/repo`                                                                                 | `extraKnownMarketplaces`, `claude plugin marketplace add` (PR 48)                                      | Have   |
| Subagents            | `.claude/agents/*.md` (tools, model, skills, hooks); built-in Explore/Plan                                                                                   | Built-in and custom ones in both modes (`PiSubagents.ts`); worker threads do larger tasks              | Have   |
| Slash commands       | `.claude/commands/*.md`, built-ins, MCP prompts as commands                                                                                                  | `/` menu: `.claude/commands`, skills, MCP prompts (PR 50, 48)                                          | Have   |
| Hooks                | `settings.json` hooks (PreToolUse, PostToolUse, Stop, SessionStart, …)                                                                                       | Mode B all events; Mode A PreToolUse, PostToolUse, UserPromptSubmit, SessionStart and Stop (PR 65, 71) | Part   |
| Memory               | `CLAUDE.md` + auto memory; claude.ai memory                                                                                                                  | git-backed general + project memory, memory MCP tools (PR 30)                                          | Have   |
| Output styles        | `/output-style`                                                                                                                                              | response styles in Preferences (PR 58)                                                                 | Have   |
| Permission modes     | default, acceptEdits, plan, auto, bypass                                                                                                                     | auto only, by choice; per-tool allow/ask/deny; approvals in the thread                                 | Part   |
| Checkpoints / rewind | `/rewind`, Esc Esc                                                                                                                                           | Rewind from a message (PR 51)                                                                          | Have   |
| Fork session         | `--fork-session`, forked subagents                                                                                                                           | Fork a thread or from a reply (PR 51)                                                                  | Have   |

### MCP

| Feature                          | Farstep                                                                                   | Status |
| -------------------------------- | ----------------------------------------------------------------------------------------- | ------ |
| Protocol revisions               | 2026-07-28 and 2024-11-05 to 2025-11-25 over Streamable HTTP; no HTTP+SSE transport       | Have   |
| OAuth                            | PRM, PKCE, client metadata document, own client, dynamic registration, client credentials | Have   |
| Enterprise-managed authorization | needs a company identity provider                                                         | Gap    |
| Tools                            | every run mode; CLIs through `lib/McpBridge.ts`                                           | Have   |
| Elicitation (form, URL)          | `lib/McpThread.ts`, every run mode                                                        | Have   |
| Tasks extension                  | `tasks/get/update/cancel`, polling, every run mode; not the 2025-11-25 experiment         | Have   |
| Events extension                 | a trigger of automations, webhook or polling; no push                                     | Have   |
| MCP Apps (ui resources)          | sandboxed App pages, every run mode                                                       | Have   |
| Skills extension                 | `load_skill`, owner approval per chat, files checked by digest                            | Have   |
| Resources, prompts, completion   | every run mode; a prompt or resource that asks for input gives an error                   | Have   |
| Logging, roots                   | warnings and errors as notices; `/workspace/<repo>` as roots                              | Have   |
| Sampling                         | after owner approval, on an API key or Codex credential only                              | Part   |
| `list_changed`, progress, cancel | tools read again on the next turn; no stream held open for changes                        | Part   |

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

| Feature                       | Farstep                                                                                                      | Status |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ | ------ |
| Projects, instructions, files | Context panel, pinned files, 10 GB storage (PR 26)                                                           | Have   |
| Standalone chats              | yes                                                                                                          | Have   |
| Artifacts                     | HTML pages, versions, saved data, MCP tools                                                                  | Have   |
| Cards in answers              | weather, scores, standings and maps from live sources (`cards` MCP server)                                   | Have   |
| Connectors                    | MCP connections of a person; a project uses all of them or the chosen ones                                   | Have   |
| Automations                   | schedules and events per project                                                                             | Have   |
| Search                        | ⌘K over projects and threads                                                                                 | Have   |
| File uploads in a message     | the plus menu, paste, or drop on the chat                                                                    | Have   |
| Images in the composer        | the same, with a small picture in the message                                                                | Have   |
| Web search for the agent      | every mode; sources shown in the thread (see architecture, Web)                                              | Have   |
| Share a chat                  | a read-only link, or an export, from the thread's menu                                                       | Have   |
| Profile preferences / styles  | Settings > Preferences                                                                                       | Have   |
| Usage and limits              | Settings > Usage, and the ring in the message box                                                            | Have   |
| Voice input                   | web and Mac app: clip heard by a model on the OpenRouter key                                                 | Have   |
| Settings                      | General, Preferences, Models, Tools, Keyboard shortcuts, Account, Usage, Team; MCP and skills are in Plugins | Have   |
| Desktop / mobile              | a native Mac app that updates itself; the web app on a phone                                                 | Have   |

## How gaps 1-3 are built (PR 48)

One mechanism covers skills, subagents, slash commands and hooks: the project's `.claude/`
folder in project storage. The owner uploads or edits files there (Context panel, or
Plugins > Skills). Agents propose a change with the `customize` tool, and it waits for the owner's yes.

- On container start each thread copies the project's `.claude/` folder into `/root/.claude/`
  (user scope, so it applies to every repository and never dirties a checkout).
- Mode B: the Claude CLI finds skills, agents, commands and hooks there itself. Plugins are
  installed with `claude plugin marketplace add` and `claude plugin install` before the first turn.
- Mode A: the prompt lists each skill's name, description and `SKILL.md` path; the agent reads
  the file with its `read` tool when the task fits (progressive loading, as in Claude Code).
- General skills (PR 55): the owner's own `.claude/` folder (storage scope `general`, Plugins in
  the sidebar) applies to every project and standalone chat. Threads copy it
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
- **Skill archives.** Plugins > Skills (of the person and of a project) has **Upload .zip**: the browser unpacks
  the archive (stored or deflated entries, 30 MB, 500 files), and each folder with a `SKILL.md`
  becomes `.claude/skills/<name>/`, named by its frontmatter `name`, else its folder.

## Auto-fix for a thread's pull request

Auto-fix is on for every thread. A switch on the PR card turns it off. While it is on, the
thread's `autofix` durable job reads the PR every 2 minutes through the Egress loopback (the
same path as the checks card, so the GitHub token stays in Egress). When CI fails on the
newest commit, or a reviewer leaves a new comment, the thread queues a turn with the failing
checks or the comments; the turn's commits are pushed when it ends, as for any worker turn.

- One CI fix turn per head commit; after 3 in a row without green CI the thread waits on the
  owner. Green CI resets the count.
- New inline comments and reviews from the team of the repository count, and those of apps that are
  installed there; conversation comments only from people (not bots). On a public repository anyone
  can comment, so what a stranger writes starts nothing (`outside` in `GitHost.ts`). Comments the agent posts end with `<!-- farstep -->` and never wake it.
- The job stops when the PR merges or closes, when the thread is resolved, or when the switch
  is turned off. Turning it on again starts fresh: only newer comments and runs count.
- Logic: `packages/server/src/lib/AutoFix.ts`; RPC `SetAutoFix`; `ThreadSummary.autoFix`.

## Built after the audit

Preferences and response styles (PR 58), usage meter (PR 59), voice input (PR 63), Mode A hooks
(PR 65, then the second pass above), custom subagents and skill archives (PR 71). Effort, `/compact` and the context meter: effort is a controls field (Settings,
project, chat) that Mode A sends as the Pi thinking level and Claude threads as `--effort`;
`/compact [instructions]` runs Pi's manual compaction (Mode A) or Claude Code's own `/compact`
(Antigravity answers that it cannot); adapters report context size after each model call. The
ring in the message box shows the plan's weekly limit; its panel has the context size and **Compact**
(not in a project chat). Built in other threads: attachments, environments, MCP for Mode A and the slash
menu, share/fork/rewind, web search, and agent controls.

## Second pass (2026-12-20, evening)

Checked again against Claude Code and the Claude apps after the gaps above were built.

| Gap                                                | Claude                                 | Plan                                                                   |
| -------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| Conversation export                                | export data, copy as Markdown          | Share or export dialog: Markdown, Markdown with tools, JSON (PR 67)    |
| Rename, delete and star threads                    | rename, delete, star chats             | thread menu: Pin, Rename, Delete; a right click in the Threads panel   |
| Thinking / effort control                          | extended thinking toggle, `/effort`    | per-thread effort, passed to both run modes                            |
| `/compact` and context usage                       | `/compact`, `/context`                 | manual compaction (Pi `compact()`, CLI `/compact`) and a context meter |
| Mode A hooks: UserPromptSubmit, Stop, SessionStart | all hook events                        | done (PR 71): see the section above                                    |
| Custom subagents in Mode A                         | `.claude/agents/*.md`                  | done (PR 71): `task` tool, Pi child conversation                       |
| Skill upload as .zip                               | upload a skill in Settings             | done (PR 71): Upload .zip in Plugins > Skills                          |
| Auto-fix PRs                                       | watch a PR, fix CI and review comments | done: see Auto-fix above                                               |
