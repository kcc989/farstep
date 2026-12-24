# Routing eval

The project chat (the orchestrator) decides, for each message, whether to
answer, start worker threads, or send work to existing threads. Workers decide
when to message each other. This eval checks those choices on labeled cases
with a real model, using the server's own prompts (`packages/server/src/lib/Routing.ts`)
and tool definitions (`packages/server/src/lib/ProjectMcp.ts`).

## Run it

```sh
bun scripts/route-eval.ts                                  # Claude sign-in via the `claude` CLI, Sonnet
bun scripts/route-eval.ts --model opus --repeat 3
bun scripts/route-eval.ts --backend openrouter --model anthropic/claude-haiku-5.5
bun scripts/route-eval.ts --only split,from-thread --out eval.json
```

In GitHub: Actions > Routing eval > Run workflow (manual only, never on push).
It needs the `CLAUDE_CODE_OAUTH_TOKEN` secret (`claude setup-token`) or
`OPENROUTER_API_KEY` with the openrouter backend.

The project chat and the workers get their real tools over the fixed threads
(`scripts/route-eval/tools.ts`). A call is written down and answered, and changes nothing. One repeat is 53 cases, about 100 short model calls.

## What is scored

Cases are in `scripts/route-eval/cases.ts`, against a fixed set of seven threads
(working, waiting on the owner, ready for review, idle, resolved).

| Category       | Checks                                                                              |
| -------------- | ----------------------------------------------------------------------------------- |
| answer         | Questions about the project start nothing                                           |
| ask            | A question about one open thread's work goes to that thread, as a question          |
| new            | New work starts one thread                                                          |
| followup       | Changes to a thread's work go to that thread, also terse replies ("go with tokens") |
| split          | One message with independent asks routes each one                                   |
| from-thread    | A thread's question reaches that thread; owner-only questions go to the owner       |
| coordinate     | The owner asks threads to coordinate                                                |
| worker-message | A worker messages another thread only when their work depends on each other         |

A run passes when its set of routes equals one of the case's accepted sets, and
every `mustMention` word appears in the handoff text (the forwarded message and the note), which
checks that handoffs are self-contained. Titles are checked for 3 to 6 words,
sentence case and no end stop, and reported apart.

## Results with tool calls (2026-12-24, Sonnet 5.6, `claude` backend)

| Categories                            | Runs | Right |
| ------------------------------------- | ---- | ----- |
| answer, new, followup, split          | 124  | 100%  |
| coordinate (measured one step before) | 18   | 83%   |
| worker-message (the same)             | 21   | 86%   |

Two cases fail each time, before and after the changes of that day. In `coordinate-pause-both` the
chat stops the threads with a tool and sends no message. In `worker-needs-shape` the worker
says in its report what it does not know, and does not ask the other thread.

Farstep ends the project chat's turn after a call with `last: true`, so the eval drops what comes
after one.

The results below are from `farstep-route` blocks, which tools replaced on 2026-12-22.

## Results (2026-12-20, 2 runs per case, OpenRouter)

| Model      | Before (one route per reply) | After |
| ---------- | ---------------------------- | ----- |
| Haiku 5.5  | 85%                          | 99%   |
| Sonnet 5.5 | 88%                          | 99%   |
| Opus 5.5   | 88%                          | 100%  |

"Before" is 44 cases on the old prompt; "after" is 48 cases (4 harder ones
added) on the new one. Failures before the fix:

1. **Splits (43%)**: the route format allowed one block, so a message with
   three asks started one thread. The models said "I'll start the rest next",
   but no next turn comes.
2. **Answers to threads went nowhere**: an "answer" is shown only to the owner,
   so a thread's question answered that way never reached the thread.
3. **The orchestrator made product choices** that a thread had asked the owner.

Fixes: several `farstep-route` blocks per reply (at most `ROUTE_LIMIT`, 4),
several objects in one fence are read, follow-ups to one thread are joined,
and the prompt says how to reply to a thread and when to ask the owner. The
first new prompt over-routed (nudging other threads unasked); one line fixed it.
Workers are told to ask the owner in their reply, not by messaging the project
chat.

System One (Clef 2) can send a clear message to one thread with no turn of the chat, for a person who turned
that on ([system-one.md](system-one.md)). This eval does not cover it.

## Results with the shared system prompt (2026-12-21, 2 runs per case, OpenRouter)

The prompts now also carry the part that every model gets (docs/system-prompt.md).

| Model            | Before | After |
| ---------------- | ------ | ----- |
| Haiku 5.5        | 100%   | 100%  |
| Sonnet 5.6       | 100%   | 100%  |
| Gemini 3.8 Flash | 94%    | 97%   |
| GPT-6 Luna       | 94%    | 94%   |

At 96 runs a model, one run is about 1%, so a change of 3% is within the noise. GPT-6 Luna
keeps failing three worker-message cases: with no tools, it doubts work it did not see itself
do, and sends no message.
