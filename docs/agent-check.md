# The same checks on each agent

Farstep runs four sign-ins in three ways: Claude Code, the Antigravity CLI, and its own agent for
ChatGPT and OpenRouter. This plays streaming, Stop, approvals and cost on each one, and compares the
result with what Farstep tells people. No sign-in, no key, no cost.

```sh
bun scripts/agent-check.ts                                              # about 40 seconds
bun scripts/agent-check.ts --agents claude,antigravity --check stop-command
```

It needs root on Linux. The first run installs the two CLIs in `/var/tmp/farstep-clis`: Claude Code in
the version of the workspace image, Antigravity in the newest version, because the image does not pin
it. Exit code 1 means that something differs. CI does not run it: start it by hand after a change of an
adapter, a script in `workspace/bin`, the approvals, or the version of a CLI.

## What is real

| Real                                                               | Stand-in                                           |
| ------------------------------------------------------------------ | -------------------------------------------------- |
| The adapters (`Cli.ts`, `Pi.ts`), `workspace/bin` and the CLIs     | The model: `agent-check/model.ts`, on this machine |
| The rules, questions and answers of `Approvals.ts`, and both gates | What auto mode thinks of a call                    |
| The shell and its processes                                        | The container, and the storage of the thread       |

Each agent has its own mounts and a network with nothing but the stand-in, so no request can leave.

## What Farstep says

`not` in `agent-check/checks.ts` names the agents for which the user docs say that a feature does not
work. A check with no `not` has to pass on all four. When a check differs, correct Farstep, or
correct the docs and `not` together.

## Result (2026-12-25, Claude Code 2.1.356, Antigravity 1.6.4)

| Check                                                                | Claude | ChatGPT    | Antigravity    | OpenRouter |
| -------------------------------------------------------------------- | ------ | ---------- | -------------- | ---------- |
| The answer shows while the model writes it                           | yes    | yes        | **no** (1)     | yes        |
| The whole answer stays in the chat, once                             | yes    | yes        | yes            | yes        |
| A command shows while it runs, and then its output                   | yes    | yes        | **no** (1)     | yes        |
| Stop ends an answer, and the model stops too                         | yes    | yes        | yes            | yes        |
| Stop ends the command that runs                                      | yes    | **no** (2) | yes            | **no** (2) |
| The message after a stopped first answer goes on in the conversation | yes    | yes        | **no** (3)     | yes        |
| A message sent just after Stop, while a command runs, gets an answer | yes    | **no** (2) | yes            | **no** (2) |
| Ask, Off and Auto for a command                                      | yes    | yes        | yes            | yes        |
| The tokens of a turn are those of its model calls                    | yes    | yes        | yes            | yes        |
| Each turn has its own cost in dollars                                | yes    | yes        | no, as it says | yes        |

1. The CLI writes its text and its tool calls as `step_update` lines. `Cli.ts` reads only its `result`
   line, so the thread shows the answer at the end, and no steps.
2. Nothing ends the command in the workspace, so it runs to its end or its time limit. Pi's `abort`
   waits for it, and a message that comes meanwhile stays in Pi's queue also after that.
3. The id of the conversation is in the CLI's first line, but `Cli.ts` reads it from the last one,
   which a stopped turn does not have. After a turn that ended, the id is known.

## Limits

- ChatGPT answers here over HTTP. Its WebSocket is not played.
- OpenRouter is played with its chat format. Its Claude models use Anthropic's format.
- The stand-in sends what each service documents, not all that a real one sends. The turn driver in
  `Thread.ts` and the container are not in it: see [acceptance.md](acceptance.md) for checks on a
  deployment.
