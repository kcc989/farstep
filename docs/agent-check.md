# The same checks on each agent

Farstep runs four sign-ins in three ways: Claude Code, the Antigravity CLI, and its own agent for
ChatGPT and OpenRouter. This plays streaming, messages during a command, Stop, approvals, subagents and cost on each one, and compares the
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

## Result (2026-12-26, Claude Code 2.1.356, Antigravity 1.6.4)

| Check                                                                | Claude | ChatGPT | Antigravity    | OpenRouter |
| -------------------------------------------------------------------- | ------ | ------- | -------------- | ---------- |
| The answer shows while the model writes it                           | yes    | yes     | yes            | yes        |
| The whole answer stays in the chat, once                             | yes    | yes     | yes            | yes        |
| A command shows while it runs, and then its output                   | yes    | yes     | yes            | yes        |
| A message reaches the agent while a long command runs                | yes    | yes     | yes            | yes        |
| A killed agent gives back only the messages that it did not read     | yes    | -       | not played     | -          |
| Stop also ends a command that went on in the background for it       | yes    | yes     | yes            | yes        |
| Stop ends an answer, and the model stops too                         | yes    | yes     | yes            | yes        |
| Stop ends the command that runs                                      | yes    | yes     | yes            | yes        |
| The message after a stopped first answer goes on in the conversation | yes    | yes     | yes            | yes        |
| A message sent just after Stop, while a command runs, gets an answer | yes    | yes     | yes            | yes        |
| Ask, Off and Auto for a command                                      | yes    | yes     | yes            | yes        |
| A subagent gets Farstep's rules                                      | yes    | yes     | yes            | yes        |
| What a subagent does shows under its call, and its tokens count      | -      | yes     | -              | yes        |
| The subagent that explores can search and changes nothing            | -      | yes     | -              | yes        |
| The tokens of a turn are those of its model calls                    | yes    | yes     | yes            | yes        |
| The session inspector has each model call                            | yes    | yes     | yes            | yes        |
| The agent says what fills its context                                | yes    | yes     | no, as it says | yes        |
| Each turn has its own cost in dollars                                | yes    | yes     | no, as it says | yes        |

## Limits

- `-`: the check is not for this agent (`only` in `checks.ts`): the subagents are Farstep's own, and only a CLI has a process that can be killed.
- The turn of Claude Code ends with its answer while the command goes on, so "Stop also ends a command
  that went on" has nothing to stop there. The check then ends early and says yes.
- ChatGPT answers here over HTTP. Its WebSocket is not played.
- OpenRouter is played with its chat format. Its Claude models use Anthropic's format.
- The stand-in sends what each service documents, not all that a real one sends. The turn driver in
  `Thread.ts` and the container are not in it: see [acceptance.md](acceptance.md) for checks on a
  deployment.
