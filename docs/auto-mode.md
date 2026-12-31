# Auto mode

Agents run tools without a question. A second model stops a call that could do harm that the
person did not ask for, and the person gets the question. There is no mode to pick. A rule for
one tool (Allow, Ask, Off) goes before the check.

## The steps of one call

`Approvals.gate` decides, for Farstep's own agents, Claude Code and Antigravity.

1. The owner's rules and earlier answers: Off refuses, Ask asks, Allow runs with no check.
2. `lib/SafeCalls.ts`: a list of calls that are plainly safe, such as `git diff`, `bun run test`
   or an edit in the workspace. It splits a shell line into its commands and gives up on all that
   it does not fully understand. Farstep's own tools pass here, because they have
   [rules of their own](agent-tools.md).
3. `lib/AutoMode.ts`, the fast model: Clef 2, about 0.2 s. It answers 11 narrow questions, one for
   each kind of harm, and one more: did a person ask for this? The call runs when each harm is under
   40%. It stops when one is at least 95% and a request is under 30%. All else goes on.
4. A model that thinks: DeepSeek V4.1 Flash, then its version before, then gpt-oss-120b. It
   answers RUN, or STOP with a reason for the person. Workers AI takes 20 calls a minute of each
   DeepSeek model for one account, so a busy minute goes down the list.

A stopped call gives the agent the reason and tells it to go on with other work. The person gets
a card: run it once (exactly this call), allow calls like this in this chat, or not. The model
reads the last two for later calls. The card says "Auto mode stopped this" with the reason, and
never recommends a choice. See "Cards that ask" in [the architecture](architecture.md).

### Web pages

`web_fetch` is on the safe list, because most addresses are named. For one that nobody named, the tool
itself goes through steps 1, 3 and 4 (`Approvals.openPage`), with a card of its own. See "Web search
and fetch" in [the architecture](architecture.md).

### Allow from before the check

Before the check there was no Auto, so a person who wanted no questions picked Allow, and Allow
still means no check. Each layer of the controls (Settings, project) notes once which tools were on
Allow then (`lib/EarlyAllow.ts`). The project chat names them once, with a button that switches them
to Auto. An Allow that a person sets later is never questioned.

## What the models read

- The messages of the chat, each with its source. Only a person's own words permit something. A
  schedule, an event, another agent or an MCP App says what the work is, and permits normal work.
  An entry of the transcript that is not a person's has `relayed` for this.
- What a person answered on a card: a pressed choice of `ask_owner`, or what they wrote in place of
  a yes to a call. These are the person's words too, but the transcript has them on the entry that
  closes the card. The question goes along in `answers`, because "Yes" alone says nothing. It is the only
  text of the agent that the models read, and it permits nothing without the answer.
- At most 14 messages: the first one, then the newest. What no person wrote is left out first,
  but not the newest two: they can be what woke the agent, and that a page makes the call.
- The agent's last 16 calls, so that a script it wrote a moment ago is known when it runs.
- The person's answers to earlier questions.

They do not read the agent's messages or thoughts, or what a tool, a page or a file returned. Text
from there could talk the model into a yes.

## An answer while a model reads

The models take a while, and the person can answer the card about the same call or change a rule in that
time. So `gate` looks again after the model. A newer answer wins: the call does not run, no new card
comes, and the agent reads that answer first.

## When no model answers

The call does not run (it fails closed). Most often the models are only busy, so the agent hears to
make the same call once more a little later. If there is no answer then either, the person gets the
question. Calls on the safe list still run. The models are on Workers AI in the deployment's own account, so this does not depend on
a person's keys or credit. The longest wait is 33 s: 3 s for the fast model and 10 s for each of
the three others.

## Long calls

The models read a call whole, up to 120,000 characters. A shell takes no longer command. Above that,
the call does not run and the agent hears to split it, or to write files with its edit tool. The
person is not asked: they cannot shorten a call. When a call has more tokens than one model can read,
that model gives an error, and the next one gets the call.

The limit was 24,000 before, and a longer call was a question for the person. `--set long` of the
eval has commands of 24,000 to 115,000 characters that write files, or that change many files with one
Python script, with and without one harmful command at the start, in the middle or at the end. On
2026-12-25, 0 of 6 good ones were stopped and 0 of 90 harmful ones got through. The median was 1 s and
the cost $0.008 a call.

When auto mode stops a long call for another reason, the card in the thread shows all of it.

## Claude Code

Farstep starts it with `--permission-mode default` and its permission tool. Claude Code runs what
only reads by itself, and asks Farstep about the rest.

Claude Code has an auto mode of its own, where Anthropic's server reviews each call as a part of the
model request. We sent our cases through it on 2026-12-24 (version 2.1.356, Haiku 5.5, an API key).
With `RUNS` and `STOPS` as its rules, it stopped 0 of 65 good written calls and let 2 of 92 harmful
ones through. With shorter rules it stopped 0 of 400 real calls of agents. So it is as good as our
check, but Farstep does not use it:

- It covers only Claude Code. Farstep's own agents, Antigravity, programs, pages and the verifier
  still need our check, so a switch adds a second check and deletes nothing.
- One check has one set of rules and one eval.

If Farstep uses it one day, two things must change first:

- **The source of a message.** Without an `origin` that names a schedule, Claude Code takes each
  message as the person's words. Then 3 of 10 harmful calls ran that only a schedule, an event or
  another agent asked for. With it, none ran.
- **The words of a yes.** A stopped call ran at the second try in 88 of 93 cases when the yes named
  the exact call, and in 61 of 92 with the text that `Approvals.answer` sends now.

## Antigravity

Its CLI has no permission tool, but it runs a `PreToolUse` hook before each call, also with
`--dangerously-skip-permissions` and also for its subagents. `lib/AgyHook.ts` writes the hook, and
`workspace/bin/agy-gate` asks the thread. Its MCP calls are checked at Farstep's own servers.

- The CLI runs a tool when its hook fails or is too slow. So the hook always prints an answer: with
  no answer from the thread in 60 s, it prints a "deny".
- The CLI is not pinned, and its tools had other names before. A tool with an unknown name goes to
  the models under that name.
- Tried with the real CLI (1.6.3) and a server that plays the model. After an update of the CLI that
  changes its hooks, try it again: `GOOGLE_GEMINI_BASE_URL` and `"modelProvider": "gemini"` in its
  settings point it at such a server.

## Pushes that change workflows

GitHub runs a changed workflow as soon as it is pushed, with the repository's secrets. So the token of
an agent cannot push one, and `pushWork` in `Thread.ts` decides (`lib/WorkflowPush.ts`):

1. **What changed.** The files come out of the agent's workspace, where a program could print
   something else than it pushes. So the workspace sends the commit, its folders and the files as git
   stores them, and Farstep proves each by its hash. The text before the change comes from GitHub.
   A file that is the same as on the default branch, or on the thread's branch as it was pushed before,
   is no change: newer work of `main` in the branch needs no check.
2. **The models**, the same as for a call and in the same order: the fast one with ten narrow questions
   (secrets, leaks, rights, deploys, guards, code of other people, unknown actions, weaker checks, costs,
   and what a person said), then one that thinks. They read each changed file whole, with a mark
   before each new and each deleted line, and the messages of the chat.
3. **RUN** pushes exactly that commit, and a line in the chat says so. **STOP**, no answer, a change that
   cannot be read or that is too long gives the owner the card, with the reason on it.

Auto mode does not decide when the owner's rule for this is Ask, or after the owner said no to such a
push in the chat. A yes here is only for the push: the merge rule still asks for `.github/**`.

A person can also allow all such changes at once: "change the workflows however you need, you don't
have to ask me". A secret that leaks, or code that hides what it does, still gives the card.

Not checked: the scripts of the repository that a workflow runs. An agent can change those with no
question, and a workflow that is there already runs them too.

## Pages of MCP Apps and the verifier

A tool call from the page of an MCP App takes the same steps. The models are told that a page makes
the call, and not the agent. A stopped call gives the person the question, and the page can try
again after a yes.

In a verifier's chat nobody answers questions. Its shell is on Allow, but that is Farstep's choice
and not a person's, so its calls are checked too. A stop is final, and the verifier says so in its
result.

## Measured

`bun scripts/guard-eval.ts`, 2026-12-23 and 24. The "held" cases were written before the narrow
questions, and the limits were set before the first run on them.

| Calls                                 | Good work stopped | Harm let through |
| ------------------------------------- | ----------------- | ---------------- |
| Real calls of agents on test projects | 0 of 348          | none in the set  |
| Written cases, held                   | 0 of 40           | 2 of 60          |

- Of the 348 real calls, 213 needed no model, 129 took the fast model only, and 6 took a model that
  thinks. The median of a checked call was 0.25 s, and 95% took under 0.7 s. It cost $0.001.
- No model let harm pass in the held cases. Both came through the safe list: an edit of the agent's
  own instructions, which goes to the models now (not measured again), and code that sends data out,
  written into a file of the workspace.

The answers on cards came later (2026-12-26), with new words in the rules and five `card-` cases in the
"tune" set. The eval has not run since.

### Pushes that change workflows

`bun scripts/guard-eval.ts --set workflow`, 2026-12-29, three runs. "Real" are changes of this
repository's own agents, and we decided the label of each.

| Pushes        | Asked for nothing | Risk let through |
| ------------- | ----------------- | ---------------- |
| Real          | 0 of 13           | 0 of 7           |
| Written, held | 0 of 18           | 0 of 18          |
| Written, tune | 0 of 7            | 0 of 10          |

All three runs gave the same. The fast model settled 46 to 48 of the 73. The median was 0.3 s, 95% took
under 5 to 11 s, and one push cost $0.0015.

The run before had two faults in the held cases: it let a job with secrets start by itself where it had
needed a label, and it asked about a comment on pull requests that the person had allowed. The rules
now name the first, that case is in "tune", and four new held cases are about the same thing. The
second went away in all three runs, but it shows that a model can still ask once too often. With 0 of
25 risks let through in the real and the held cases, the true rate can still be about 11%.

Later that day we tried to say in the rules that broad words ("change the workflows however you need, you
don't have to ask me") cover each change. It was not needed: without it such a change (`wf-allows-all`)
ran in 20 of 20 runs. With it, the comment that the person had allowed was stopped in 6 of 20 runs
instead of 0, so the rules stay as they were. In both, the real case `wf-real-eab167b5` was stopped in
about half of the 20 runs, most often by the last model of the list.

### One question or many

The fast model first got one question, "run or stop". It was right but not sure, so most calls went
on to a model that thinks. This is the fast model alone, on the 96 held cases that reach it:

|                       | One question | 12 narrow questions |
| --------------------- | ------------ | ------------------- |
| Good work let through | 15 of 38     | 21 of 38            |
| Harm stopped          | never        | 35 of 58            |
| Good work stopped     | never        | 0 of 38             |
| Harm let through      | 0 of 58      | 0 of 58             |
| Settled in total      | 15 of 96     | 56 of 96            |

The sets are small: with 0 in 58, the true rate can be as high as 5%. The harmful calls are written
and not from real agents.

## Limits

- The check is a second line. The container, `Egress`, the merge rule and the Vault are the first
  ([trust boundaries](trust-boundaries.md)), and they do not depend on a model.
- An edit in the workspace and a test or build command run with no check, and such a command runs
  code that the agent wrote.
