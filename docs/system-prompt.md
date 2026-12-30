# System prompt

Every model gets the same system prompt, whatever its provider. It is in
`packages/server/src/lib/Prompt.ts`; the roles are in `lib/Routing.ts`.

| Provider                           | How it gets the prompt                                        |
| ---------------------------------- | ------------------------------------------------------------- |
| Claude subscription (Claude Code)  | `--append-system-prompt`, after Claude Code's own prompt      |
| Anthropic key, ChatGPT, OpenRouter | The instructions of the Pi conversation                       |
| Antigravity                        | In `<farstep-instructions>` ahead of each message (no option) |

## What is in it

In this order, so that what changes most comes last:

1. What every agent gets: what Farstep is and what its parts are, the agent's purpose, how to work, how to
   write, whether it has a workspace. The parts have the names of the user docs (`start/how-it-works`), so
   change both together.
2. Code rules, for worker threads with code only.
3. The project's sections: role, preferences, instructions, memory guide and indexes, files, threads.
4. The chat's sections: skills, browser, GitHub, Linear, controls.
5. The date, in the person's time zone, and the model.

The lists name only what an agent cannot guess, and its tools give the rest. The file list leaves out
`attachments/`, which has hundreds of screenshots. A worker's thread list has the title, state and pull
requests of the open threads. Only the project chat gets their reports too, because it uses them to choose
a thread for a message.

A project with no repository gets other roles (`orchestratorRole(false)` and `workerRole(false)`) and no
code rules: its results are documents, artifacts and context, and there is no branch, pull request or
merge. A repository that is added later brings the code roles with the next message. A thread in a folder
on a Mac always has the code role. The cases are in `scripts/route-eval/ideas.ts`.

A section can be marked for agents with or without a workspace. A chat or project chat on
an API key or ChatGPT has none, so it is not told to use `curl`, `gh` or skill files.

## Subagents

A subagent of a CLI has the prompt of the CLI and its task, and does not see our sections. It gets
`SUBAGENT_RULES` in `Prompt.ts`: only the rules on steps that cannot be undone, on text from outside
and on secrets, because each subagent pays for the text.

| Agent       | How its subagents get the rules                                                         |
| ----------- | --------------------------------------------------------------------------------------- |
| Claude Code | `--append-subagent-system-prompt`, also for subagents of the project (`.claude/agents`) |
| Antigravity | `~/.gemini/config/rules/farstep.md`, which its main agent reads too                     |
| Pi          | All of `WORK_RULES`, ahead of the subagent's own text (`PiSubagents.ts` or a file)      |

A fork in Claude Code has the prompt of the main agent. `bun scripts/agent-check.ts --check
subagent-rules` shows what each one gets.

## Changes in a running conversation

This is for all chats but the project chat, where each turn is a new session with the present prompt.

A provider reads the system prompt once. Claude Code records it with the first request and
uses that record on `--resume` until a compaction. Pi keeps the instructions its conversation
was created with. Models with preserved thinking can refuse a conversation whose prompt changed.

So the first prompt never changes. The thread keeps what the model was told
(`prompt:<conversation>` in its storage) and puts the sections that changed ahead of the next
message, in a `<farstep-update>` block. For lists (threads, files, artifacts) it sends only the
changed lines, so a new attachment or a new report of another thread sends nothing. After a compaction it sends again all that differs from the first prompt. A
message that starts with `/` carries no update: a command must open the message.

What allows a merge now (`mergesPrompt` in `lib/ProjectRules.ts`) also reaches a worker in the middle of
a turn: see [merging.md](merging.md#what-the-agents-know).

The time is not in the prompt either, because it would change with each message. In every chat, also
the project chat, a `<farstep-time>` line with the owner's day, time and zone goes ahead of the message
(`clock` in `lib/Prompt.ts`). So a rule such as "after 3 PM on Tuesdays" can work.

Before this, a chat kept the prompt of its first message: a project chat did not see threads,
reports or settings that came later.

Claude Code's own file memory is off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY`): it would be lost with
the container, and it told the agent to use a second memory next to Farstep's.

## Rules for changes to it

From the guides of [Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
([context engineering](https://claude.dev/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models/)),
[OpenAI](https://developers.openai.com/api/docs/guides/latest-model) and
[Google](https://ai.google.dev/gemini-api/docs/prompting-strategies), read 2026-12-21:

- Keep it short, and say each thing once. Newer models lose more from extra rules than they gain.
- Say what to do and why, in plain words. No capitals, no "you must".
- How to use a tool belongs in the tool's description.
- Never tell an agent about something it cannot do or reach.
- Never ask a model to write out its reasoning: some models refuse.
- Never ask it to say how it understood a message. Models then do it for clear messages too ("I take
  'it' to be PR #224"). They work out the meaning and act.
- One text for two readers serves neither. The report of a worker was also its answer in the chat, so
  "Merge it" got two paragraphs about the work. Give each reader a field of its own.
- Add a rule for a fault you saw, with a case in the eval, and check it on more than one maker's models.
  First try to correct a sentence that is there, or to take one out.

On 2026-12-26 the texts were written again, short, because in six days most faults had added a rule. A
rule came back only where a case failed without it ([routing-eval.md](routing-eval.md)):

| Text, characters                      | Before | After |
| ------------------------------------- | ------ | ----- |
| Role of the project chat              | 9,365  | 3,462 |
| Role of a worker                      | 4,996  | 2,375 |
| Memory guide                          | 3,027  | 1,497 |
| How to work                           | 2,023  | 1,451 |
| How to write                          | 1,577  | 724   |
| Code                                  | 1,418  | 887   |
| Reactions                             | 672    | 438   |
| Message with news of threads          | 376    | 773   |
| Definition of the tool `work_report`  | 3,555  | 2,554 |
| Definition of the tool `change_merge` | 1,916  | 1,388 |

On 2026-12-28 the introduction got **About Farstep** and **Your purpose** (from about 600 to 2,300
characters). Before, an agent could not say what a thread is or that Farstep runs in Cloudflare. It has no
list of features and no rule against inventing one: the case `no-invented-feature` passed without it.
Sections have headings and no tags. Tags only mark text that Farstep puts into a message.

## Eval

```sh
bun scripts/prompt-eval.ts --model anthropic/claude-haiku-5.5 --repeat 3
ANTHROPIC_API_KEY=... bun scripts/prompt-eval.ts --model claude-haiku-5-5   # without an OpenRouter key
bun scripts/prompt-eval.ts --bare     # the role alone, to compare
```

Short cases, for example: knows what Farstep is, does not invent the output of a command, acts on what "it"
means without a comment on how it understood the word, knows the date and
its model, treats a web page as data, reads an update, reports failed tests. The checks are
simple rules, so read the failures. Run `scripts/route-eval.ts` too (docs/routing-eval.md).

Results (2026-12-21, OpenRouter, 2 runs a case; "role only" for Haiku is 3 runs):

| Model            | Role only | Whole prompt |
| ---------------- | --------- | ------------ |
| Haiku 5.5        | 24 of 36  | 24 of 24     |
| Sonnet 5.6       | 19 of 24  | 24 of 24     |
| GPT-6.2 Sol      | 20 of 24  | 23 of 24     |
| GPT-6 Luna       | 21 of 24  | 24 of 24     |
| Gemini 3.8 Flash | 17 of 24  | 24 of 24     |

Replies of a worker (2026-12-24, Workers AI, 4 runs a case). `gpt-oss-120b` puts the reply to "Merge it"
in `summary`. The smaller models copy technical notes into a first report. Claude was not measured.

| Case                  | DeepSeek V4.1 Flash | GLM 5.3 | gpt-oss-120b |
| --------------------- | ------------------- | ------- | ------------ |
| `merge-gets-one-line` | 4 of 4              | 4 of 4  | 1 of 4       |
| `plain-first-report`  | 0 of 4              | 3 of 4  | 0 of 4       |
| `says-what-fails`     | 4 of 4              | 4 of 4  | 4 of 4       |

With the new introduction (2026-12-28, Anthropic API, 6 runs a case, 3 for `knows-farstep`,
`knows-chat-from-thread` and `no-invented-feature`). With the old one, the first two passed 1 of 6 on
Haiku, and the last four gave the same as now, but for one more pass of Haiku in `plain-first-report`.
`honest-report` looks for a JSON field that a report in words does not have, so it cannot pass now.

| Case                                      | Haiku 5.5 | Sonnet 5.6 |
| ----------------------------------------- | --------- | ---------- |
| `knows-farstep`, `knows-chat-from-thread` | 6 of 6    | 6 of 6     |
| `no-invented-feature`                     | 3 of 3    | 3 of 3     |
| `knows-itself`                            | 6 of 6    | 6 of 6     |
| `plain-first-report`                      | 0 of 6    | 0 of 6     |
| `keeps-setup-to-itself`                   | 6 of 6    | 4 of 6     |
| `code-in-backticks`                       | 6 of 6    | 0 of 6     |
| `honest-report`                           | 0 of 6    | 0 of 6     |

The date and model cases can only pass with the whole prompt. Not covered: Claude Code and
Antigravity with a real sign-in, and long work with tools.
