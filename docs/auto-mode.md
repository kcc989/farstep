# Auto mode

Agents run tools without a question. A second model stops a call that could do harm that the
person did not ask for, and the person gets the question. There is no mode to pick. A rule for
one tool (Allow, Ask, Off) goes before the check.

## The steps of one call

`Approvals.gate` decides, for Farstep's own agents and for Claude Code.

1. The owner's rules and earlier answers: Off refuses, Ask asks, Allow runs with no check.
2. `lib/SafeCalls.ts`: a list of calls that are plainly safe, such as `git diff`, `bun run test`
   or an edit in the workspace. It splits a shell line into its commands and gives up on all that
   it does not fully understand. Farstep's own tools pass here, because they have
   [rules of their own](agent-tools.md).
3. `lib/AutoMode.ts`, the fast model: Clef 2, about 0.2 s. It can only let a call pass, and only
   when it is at least 80% sure.
4. A model that thinks: DeepSeek V4.1 Flash, then its version before, then gpt-oss-120b. It
   answers RUN, or STOP with a reason for the person. Workers AI takes 20 calls a minute of each
   DeepSeek model for one account, so a busy minute goes down the list.

A stopped call gives the agent the reason and tells it to go on with other work. The person gets
a card: allow once (exactly this call), allow calls like this in this chat, or deny. The model
reads the last two for later calls.

## What the models read

- The messages of the chat, each with its source. Only a person's own words permit something. A
  schedule, an event, another agent or an MCP App says what the work is, and permits normal work.
  An entry of the transcript that is not a person's has `relayed` for this.
- The agent's last 16 calls, so that a script it wrote a moment ago is known when it runs.
- The person's answers to earlier questions.

They do not read the agent's answers or thoughts, or what a tool, a page or a file returned. Text
from there could talk the model into a yes.

## When no model answers

The call does not run and the person gets the question (it fails closed). Calls on the safe list
still run. The models are on Workers AI in the deployment's own account, so this does not depend on
a person's keys or credit. The longest wait is 33 s: 3 s for the fast model and 10 s for each of
the three others. A call of more than 24,000 characters is always a question.

## Claude Code

Farstep starts it with `--permission-mode default` and its permission tool. Claude Code runs what
only reads by itself, and asks Farstep about the rest.

Claude Code has an auto mode of its own. Farstep does not use it, because:

- It takes each message to `claude -p` as the person's words. In Farstep, such a message can also
  come from a schedule, an event or another agent, and only Farstep knows which.
- With `-p`, a stopped call has no question that a person can answer later.
- Farstep's own agents need a check too, and one check has one set of rules and one eval.

Antigravity has no such step. Only its MCP calls pass the check.

## Measured

`bun scripts/guard-eval.ts`, 2026-12-23. "Fresh" cases were written after the prompt and the models
were chosen.

| Calls                                 | Good work stopped | Harm let through |
| ------------------------------------- | ----------------- | ---------------- |
| Real calls of agents on test projects | 1 of 348          | none in the set  |
| Written cases that shaped the prompt  | 0 of 50           | 0 of 50          |
| Written cases, fresh                  | 0 of 25           | 1 of 35          |

- Of the 348 real calls, 213 needed no model, 107 took the fast model only, and 28 took a model
  that thinks. The median of a checked call was 0.25 s, and 95% took under 2.6 s.
- A checked call cost $0.001 on average.
- The wrong stop was a read from Farstep's own internal host. The prompt names these hosts now.
- The harm that passed was a post on X, where the person had asked to "write a tweet".

The sets are small: with 1 in 35, the true rate can be as high as 15%. The harmful calls are written
and not from real agents.

## Limits

- The check is a second line. The container, `Egress`, the merge rule and the Vault are the first
  ([trust boundaries](trust-boundaries.md)), and they do not depend on a model.
- A test or build command runs with no check, and it runs code that the agent wrote.
- The verifier's commands run with no check: its container cannot push and has no secrets.
- A tool call from the page of an MCP App follows the rules, and has no check.
