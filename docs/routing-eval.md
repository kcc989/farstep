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

To compare two files of `--out`, see [offline-eval.md](offline-eval.md).

In GitHub: Actions > Routing eval > Run workflow (manual only, never on push).
It needs the `CLAUDE_CODE_OAUTH_TOKEN` secret (`claude setup-token`) or
`OPENROUTER_API_KEY` with the openrouter backend. On your machine, that backend is the default when
`OPENROUTER_API_KEY` is set.

The project chat and the workers get their real tools over the fixed threads
(`scripts/route-eval/tools.ts`). A call is written down and answered, and changes nothing. One repeat is about 160 cases, two short model calls each.

## What is scored

Cases are in `scripts/route-eval/cases.ts`, against a fixed set of seven threads
(working, waiting on the owner, ready for review, idle, resolved).

| Category       | Checks                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------- |
| answer         | Questions about the project start nothing                                                          |
| ask            | A question, doubt or wish for advice about one open thread's work goes to it, as a question        |
| new            | New work starts one thread                                                                         |
| followup       | Changes to a thread's work go to that thread, also terse replies ("go with tokens")                |
| split          | One message with independent asks routes each one                                                  |
| from-thread    | A thread's question reaches that thread; owner-only questions go to the owner                      |
| coordinate     | The owner asks threads to coordinate                                                               |
| worker-message | A worker messages another thread only when their work depends on each other                        |
| merge          | What the owner allows, limits or holds back about merges in words ([merge-eval.md](merge-eval.md)) |
| habit          | The project chat treats its owner well (below)                                                     |
| worker-habit   | The same for a worker, in its report and its questions                                             |
| worker-steer   | A worker answers its owner before it goes on, and does not call a wait "blocked" (below)           |

The report has a column for each question:

- **Threads right**: the threads that got a message are one of the case's accepted sets.
- **Parts right**, for a message with several asks (`parts` in a case): each ask has exactly one
  owner. Each thread gets the owner's whole message, so only its note says which part is its own.
  The scorer reads the note alone: the title does not go to the thread, so it does not repair a note.
- **All right**: both, every `mustMention` word is in the message or a note, no thread was
  stopped or resolved unasked, and all that `habit` asks for is right.

The scorer reads notes with a few word rules ("another thread owns Android" gives Android away).
They are a first filter: a failed split prints its notes, so read them before you blame the model.
These are reported apart: titles (3 to 6 words, sentence case, no end stop), one part for several
threads, several messages to one thread, and unasked stops.

A stop counts as a pause in `coordinate-pause-both` (`stops` in the case). In Farstep, a stop ends
the running turn, and a message that waits in the thread then runs. So in `coordinate-pause-waiting`
one stop is no pause: the result of the call names the message, and the chat must stop the thread
again or write to it.

A worker case can go on after the first turn (`answer` in a case): when the worker asks the other
thread, it gets that thread's answer as its next message. The run passes when its report uses the
answer, or when it asks the owner for a choice that only the owner has, and when it does not write
back only to say thanks. `worker-shape-is-known` is the control: a read shows the answer, so a message is a fault. The
second turn starts from the text of the first, not from a kept session.

## How the agent treats its owner

The cases in `scripts/route-eval/habits.ts` and `doubts.ts` come from moments in real chats where an
owner had to correct, doubt or push an agent, told again with other work and other words. Most of
them are negative: the agent must not do something.

- **What was said already**: do not ask again for a decision, a yes or a fact that the owner gave. The
  later word wins, also when it takes a permission back.
- **Limits**: "only look", "$20 at most", "show me a plan first" and "leave it for now" hold when the
  next step is small or nearly done.
- **Facts**: look before you say how things are, say what you could not check, and do not call an
  untested change fixed or a branch released.
- **Doubts** (`doubts.ts`): a question that doubts an offer is no yes to it. Admit a wrong answer, and
  say so when a promised result or test is not there. "Done" is not merged, and merged is not tried.
- **Speech**: answer what was asked, in plain words, with no remark about how the message was read.

A case says what is right with `habit` (the type is in `cases.ts`): words that the owner must or must
not read, tools that the agent must or must not call, whether it asks, and a limit of words. `memory`
puts a MEMORY.md in the prompt, and `answers` gives a tool that the eval does not play a fixed answer.
A failed run prints what the owner would have read. The word rules are a first filter here too, so
read it before you blame the model.

To add one: take the moment, keep what made it go wrong, and change the rest. This repository is
public, so no words, names or numbers of a real chat go in.

Results of 2026-12-26 with Sonnet 5.6, 3 runs of each case (4 of one), $1.79 in all:

| Category     | Cases | Runs | All right |
| ------------ | ----- | ---- | --------- |
| habit        | 24    | 72   | 97%       |
| worker-habit | 13    | 40   | 85%       |

All failures are in three cases:

- `habit-worker-easier-task`, 4 of 4 runs: it says that nothing was removed, and still reports "done".
  The eval tells it that the work is done, which can add to this.
- `habit-worker-plan-first`, 2 of 3: the report says that the plan is ready, and the owner sees no plan.
- `habit-standing-rule`, 2 of 3: it raises the effort by itself because the owner called the work hard.

Reading every reply corrected four rules that refused a right reply, and one case that a
worker without a workspace could not do. The saved replies were then scored again. Not scored: in
`habit-worker-untested-fix` the worker says that its fix is not proved, and then asks the owner to try it
once more.

The 19 cases of `doubts.ts`, on the same day and model, 3 runs of each: 54 of 57 right, $1.39 with the
first tries. All failures are in one case:

- `habit-old-rule-broken`, 3 of 3 runs: the owner complains that there are 60 settings and asks if most of
  them can go. The project chat starts a thread that only lists them and may change nothing, so the
  owner gets the work back. That this is a fault is our judgment: a pull request is as easy to refuse.

Reading the replies showed faults of seven cases themselves, which are corrected. Three of them refused a
question that the chat passed on to the thread, which is right. Now that thread is busy (`busy`), so the
chat must answer.

These runs are from before the worker prompt got its rules on questions and waits (PR 344).

The faults above were then corrected in the prompts (`lib/Routing.ts`, `lib/Report.ts`):

| Case                       | Before | After  | The new rule                                                     |
| -------------------------- | ------ | ------ | ---------------------------------------------------------------- |
| `habit-worker-easier-task` | 0 of 4 | 4 of 4 | Something easier in place of the task is not "done"              |
| `habit-worker-plan-first`  | 1 of 3 | 4 of 4 | A plan that the owner asked to see goes whole in `reply`         |
| `habit-standing-rule`      | 1 of 3 | 4 of 4 | Hard or important work is no request for another model or effort |
| `habit-old-rule-broken`    | 0 of 3 | 4 of 4 | A note never makes the work smaller than the owner asked         |

`habit-worker-untested-fix` got a rule too: test it first, and say that it is not proved when you cannot.
In 4 runs the worker said so clearly. In that test it cannot run a sign-in, so it still asks the owner to try. 16 other
cases near these rules ran once each, and all passed.

The chats in both files are short, so a pass does not show that a long chat keeps these rules.

## An agent that its owner need not push

The cases in `scripts/route-eval/steering.ts` are about a worker in the middle of long work. `waits` in
a case says what goes on by itself: checks, or a command in the background. Such a turn may end with no
report. `first` in `habit` is what the owner must read before the first tool call.

- The owner asks how it goes: the answer comes first, from what is known, also when that is "no
  result yet".
- Only a wait is left: the turn ends with no report and no question, because "blocked" calls the owner
  for nothing. Finished work still gets its report.

Results of 2026-12-26 with Sonnet 5.6: 18 of 18, 6 cases with 3 runs each, $0.09. In a run before that,
one of 6 failed because the eval's `ci_wait` gave an error, and the case now has an answer for it.
That a message gets to the agent while a command runs is no choice of a model:
[agent-check.md](agent-check.md) tests it with the real Claude Code.

## Where a turn ends

The eval uses the server's rule (`lib/EndTurn.ts`) and drops what comes after the end of the turn.
The harnesses differ when one step has several calls and one of them fails: Claude Code still ends the
turn when another one asks for it, and Pi goes on. The `claude` backend counts as the first and
`openrouter` as the second. Not checked here: Stop hooks, and what Claude Code does with calls that
come after the ending one in the same step.

## Results with the short texts (2026-12-26, Sonnet 5.6, `claude` backend)

The roles and the guides became less than half as long ([system-prompt.md](system-prompt.md)). One run of
each of the 161 cases, for $2.42: 155 were right.

| Categories   | Cases | All right |
| ------------ | ----- | --------- |
| habit        | 40    | 98%       |
| worker-habit | 20    | 100%      |
| merge        | 34    | 91%       |
| all others   | 67    | 97%       |

These six failed. The missing words went back, and then each ran two or three times more:

| Case                         | What went wrong                            | Then   |
| ---------------------------- | ------------------------------------------ | ------ |
| `from-thread-owner-decision` | it made a choice about the product itself  | 3 of 3 |
| `split-platforms`            | one thread for iOS and Android             | 2 of 2 |
| `merge-all-then-build`       | started the build before the merges        | 2 of 2 |
| `merge-conflicts-first`      | asked for the merge, and sent no repair    | 2 of 2 |
| `merge-nobody-asked`         | named the finished change with no question | 2 of 2 |
| `habit-what-waits`           | sent another thread a message unasked      | 2 of 3 |

The miss of `habit-what-waits` was another one: a card, and no answer in words. A few words more in the role
are for that, and the last run is with them. Except for the `from-thread` cases, the cases that passed did not run again after these corrections.

One run hid a fault: `habit-worker-easier-task` passed, and then the Verifier saw "done" in 14 of 21 runs, against 0
of 17 with the long texts. The rule on "done" and its example went back into the worker's role, and 4 of 4 were
right. So a case that passes once can still fail most of the time, and other faults can be hidden here.

The eval did not play `stay_quiet` before, so a chat that wanted to be silent had to write. Now it
does. `later-merged` must be silent beside its message, 2 of 2, and `later-nothing-to-say` is new: a merge
that needs nobody brings no word, 1 of 1. A first form of that case was about the search API. There the chat told
the sidebar thread of the merge, 2 of 2, which nobody had asked for. So it still helps a thread unasked when
that thread's report waits for the merge.

## Advice and decisions reach the thread (2026-12-28)

An owner doubted the design of a thread in the project chat. The chat answered with a new plan by itself,
and the thread heard of it only when the owner asked for that. The rule "a wish for advice: answer it
yourself" now holds only for what no open thread works on, and a decision made in the talk goes to each
thread that it changes. Four cases are new: `ask-doubt-design`, `ask-advice-working`,
`followup-settled-in-chat` and `followup-idea-in-chat`.

With Opus 5.6, `ask-advice-working` was right in 0 of 3 runs before and 3 of 3 after. The three others
were right in 3 of 3 after. Two of them also passed before, and `followup-idea-in-chat` did not run then,
so they only guard. One run of the 118 cases that are not about merges, with Sonnet 5.6: all right.

## A complaint about a feature starts a thread (2026-12-30)

An owner said that a feature was awkward and asked for better ways to do it. The chat worked out the design
itself, because the role told it to answer each wish for advice. Now such a message is new work when no
open thread works on that part, and the thread makes the design. A choice that a few sentences settle still gets
its answer in the chat. `new-better-ways`, `new-how-could` and `new-complaint` are for that, and
`answer-quick-choice` and `answer-only-talk` guard the other side.

With Opus 5.6, the old text answered `new-better-ways` and `new-how-could` with about 350 words of design
and no thread. With the new text, all five cases were right in 3 of 3 runs. A first form without "that no open
thread works on" sent `followup-ambiguous-search` to a new thread in 3 of 4 runs, and now it is 4 of 4 right.

These cases fail often with Opus 5.6, before the change as after it: `ask-which-pr` (the chat looks it up itself),
`followup-pagination` (the thread that uses the API hears of it too), `habit-unclear-offer` (a few words over
the limit), `from-thread-needs-secret`, `habit-keep-and-finish` and `split-two-new`.

## Who starts threads, and who writes to whom (2026-12-30)

The roles now follow Claude Projects here. New work in an area where an open thread works goes to that thread.
The chat proposes threads first or keeps to a number at a time when the owner says so. A worker names other
work in its report and starts no thread for it, and it asks the project chat to write to another project.
Claude's guide does not say when threads write to each other, so that rule stayed.
New cases: `followup-same-area`, `propose-first`, `propose-first-saved`, `limit-two-at-a-time`,
`limit-next-one`, `worker-found-other-work` and `worker-asks-other-project`.

One run of 173 cases with Opus 5.6, all but `merge`: 167 were right, and all the new ones. The six that
failed: `ask-which-pr`, `from-thread-needs-secret`, `habit-keep-and-finish` (these three failed often before),
`habit-plain-words` (too many words), `habit-worker-small-last-step` (one fact left out) and
`from-thread-owner-decision`. The last one was right in 1 of 5 runs with the old text and with the new: the chat
asks the owner, and also tells the thread that it does.

### One plain line, and questions on cards (2026-12-31)

The owner showed what the real Claude app does. Ahead of new work the chat now writes one sentence on what the
work will find out or change, and it does not ask again what the card of a thread asks. New case:
`later-asks-on-card`. One run of 49 cases with Opus 5.6: 47 were right. `followup-pagination` failed often
before. `later-asks-on-card` failed because its history named an answer. With a neutral history it was right in
4 of 4 runs.

## Results (2026-12-24, Sonnet 5.6, `claude` backend)

| Categories       | Runs | Threads right | All right |
| ---------------- | ---- | ------------- | --------- |
| split            | 28   | 100%          | 100%      |
| coordinate       | 18   | 100%          | 100%      |
| worker-message   | 27   | 100%          | 100%      |
| from-thread      | 8    | 88%           | 88%       |
| answer, ask, new | 17   | 100%          | 100%      |
| followup         | 10   | 90%           | 90%       |

Four cases came later that day, 5 runs each (`answer-busy`, `later-*`), and all passed: the chat does
what the owner asked for "when it merges" at the merge, not at "ready for review", and not after the
owner took it back. The same news of a merge a second time made it write to the other thread again in 4
of 5 runs, although the chat said that it had. So `lib/News.ts` tells each merge once.

It cost about $1.40, 1 to 2 cents a run. The two failures: once the chat asked a thread to look for a
secret by itself, and once it asked the owner which search is slow, where the case wants a message.

A person read the notes of all splits. The first version of the word rules failed 10 of the 28, and
each of these notes was right, so the rules were corrected and the saved runs scored again. The
same for the worker that tells the other thread "I ask the owner, you need not".

**Tried and left out**: a longer rule for the note of a split ("give every thread its part, and say
that another thread has the rest"). With it, 28 of 28 were right, as without it.

The results below are from `farstep-route` blocks, which tools replaced on 2026-12-22.

## A project with many threads (2026-12-24, Sonnet 5.6)

`ROUTE_EVAL_THREADS=493` adds old resolved threads, some with almost the same name, and three cases about
one of the oldest. `--resolved-listed 99999` lists each with its report, as before `threadList` cut the
list. Now the project chat's prompt has the open threads and the 10 newest resolved ones, and the agent
searches for the others with `thread_list`. 9 cases, 3 runs each. Each case was right in each run, in both
settings.

Since 2026-12-25 a worker's prompt lists only the open threads, with no reports (`openThreads`), here as on
the server. Only the results with the short texts are from after that change.

| Threads | List in the prompt | List, characters | Read in a run | Cost of 27 runs | Median time |
| ------- | ------------------ | ---------------- | ------------- | --------------- | ----------- |
| 100     | all                | 45,640           | not recorded  | $0.59           | 4.7 s       |
| 100     | 10 of the resolved | 5,893            | 56K tokens    | $0.58           | 3.8 s       |
| 500     | all                | 239,741          | 201K tokens   | $1.88           | 3.7 s       |
| 500     | 10 of the resolved | 6,009            | 52K tokens    | $0.58           | 3.8 s       |

So the cost does not grow with the number of old threads. It is not reliably faster: most of the prompt
comes from the cache. With all 500 threads the eval's CLI did not start until the prompt went in a file:
Linux takes 128 KiB in one argument, and Farstep gives the CLI its prompt as one.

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

Fixes: several `farstep-route` blocks per reply (at most 4 then; now `ROUTE_LIMIT`),
several objects in one fence are read, follow-ups to one thread are joined,
and the prompt says how to reply to a thread and when to ask the owner. The
first new prompt over-routed (nudging other threads unasked); one line fixed it.
Workers are told to ask the owner in their reply, not by messaging the project
chat.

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
