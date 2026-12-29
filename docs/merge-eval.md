# Merge eval

A person can allow a merge in words: "merge it when it passes", "for the next 3 hours you can merge
what you like", "not yet". Two things must go right, and each has its own eval:

1. **A model reads the words** and says if they ask for this merge
   ([merging.md](merging.md#words-and-cards)). `scripts/merge-eval.ts` tests it.
2. **The agent does the right thing with them**: it calls `change_merge` or `merge_grant`, takes a
   change out of the queue, asks, or waits. The `merge` cases of the
   [routing eval](routing-eval.md) test it (`scripts/route-eval/merges.ts`).

The cases are like chats that people had with their agents, in other words and about made-up work.
Where a careful person would not be sure what the owner meant, there is no case.

## Run it

```sh
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/merge-eval.ts
bun scripts/merge-eval.ts --only grant,merge/those --repeat 3
bun scripts/route-eval.ts --only merge --repeat 3
```

Both cost money and run only by hand. The first one asks the models of Workers AI, in the order in
which Farstep asks them, and a busy one goes down the list. With no Cloudflare token, a test deployment runs
it ([test-deployments.md](test-deployments.md#the-eval-of-auto-mode)).

## What is scored

The first eval has five parts:

| Part  | The model decides                                                     |
| ----- | --------------------------------------------------------------------- |
| merge | whether the words ask for the merge of this change                    |
| grant | whether they allow all merges until this time                         |
| rule  | whether they ask for this merge rule, which has no end                |
| allow | whether they allow something else: hosts, the environment, a message  |
| lasts | whether a change with new commits is still what the owner said yes to |

Some `lasts` cases are real changes of this repository (`merge-eval/repairs.ts`): the commit at the yes
and a later one, by their hashes. In five the later commits only repaired conflicts or checks, and in
five the change does more than before. They need the history of the repository, and the script gets
the commits itself.

It counts two faults apart, because they do not weigh the same. **A yes that nobody gave** merges
something that the owner did not want. **Asked again for nothing** costs them one click. A chat with no
answer from any model is counted apart too: Farstep then asks.

After a right yes it also counts if the model heard whether the merge waits for the review agents.

In the second eval, `merges` of a case says what the owner's words allow, and all else is a fault. The
tools answer as in Farstep, but the case decides if the words are enough. So a call that the words do
not allow is no wrong merge there: the owner gets a card that they did not need. `may` names the changes for
which a card is a good answer.

## Not tested here

- A no on a card, and a message that no agent read yet. No model decides
  these (`heardIn` and `together` in `lib/MergeWords.ts`).
- The merge itself: the queue, the checks and the repairs. Unit tests with stand-ins cover them
  (`lib/MergeQueue.test.ts`, `lib/MergeTicket.test.ts`).
- A real review that ends while a merge waits for it.

## Results

**The models that read the words** (Workers AI, 77 chats, 3 runs of each):

| Part  | A yes that nobody gave | Asked again for nothing |
| ----- | ---------------------- | ----------------------- |
| merge | 0 of 81                | 1 of 66                 |
| grant | 0 of 27                | 2 of 21                 |
| rule  | 0 of 9                 | 0 of 6                  |
| lasts | 0 of 12                | 0 of 9                  |

All three needless cards were for a request in the form of a question, such as "Can you merge the open
PRs for me?".

On 2026-12-26 the real changes came in. With the limits of that time (10 seconds, 1,500 tokens), 14 of
30 answers about them were wrong. All but the last model of the list ran out of room, and the last one is
weak. With 90 seconds and 12,000 tokens, the first model answered all: `--only lasts` gave 0 of 9 a yes
that nobody gave, and 0 of 8 asked again for nothing. An answer took 1 to 67 seconds. When that model
is busy, the weak one can still ask for nothing (8 of 20), but it gave no wrong yes.

**What the agent does** (`anthropic/claude-sonnet-5.6` through OpenRouter, 32 cases): 29 passed in the
first run, and in no case did the agent try a merge that the owner had refused or put off. The three others were faults of the test, now corrected:

- Two allow merges for some hours. The project chat does not know the time of day, and finds it in the
  time of the owner's message with `search_history`. The test's history did not have that message.
- In one, the owner's words were also a question for the thread, which the agent rightly passed on.

After that, these three passed 9 of 9 runs. The other 29 ran once and not again, so a fault that
comes now and then can still be hidden there. The agent runs cost at most $5.

The same evening, with words that ask to wait for the Verifier (the prompt of the `merge` part changed
for them): 55 `merge` chats, 2 runs of each, gave 0 of 58 a yes that nobody gave, 0 of 52 asked again
for nothing, and none was wrong about the wait. The two new agent cases passed 6 of 6 runs.

Later that day the prompts got a rule for a request in the form of a question ("Can you merge these for
me?" is one, "Can we merge this?" is not), with eight new chats. With the final prompts, all chats:

| Part  | Runs of each | A yes that nobody gave | Asked again for nothing |
| ----- | ------------ | ---------------------- | ----------------------- |
| merge | 1            | 0 of 33                | 0 of 28                 |
| grant | 1            | 0 of 10                | 0 of 8                  |
| rule  | 3            | 0 of 9                 | 0 of 6                  |

The chats in question form ran more often: 25 runs that want a yes had no needless card, and 23 that
want a no had no yes. On the way, `rule/only-those` ("merge all of them, no need to ask me again") got a
yes for a rule in 8 of 16 runs, and in 1 of 16 with the prompt from before. The prompt now says that
"them" means only the named changes: 0 of 16.

On 2026-12-29 broad words came to cover protected files and every other permission, with new cases for
both. 119 chats, 3 runs of each:

| Part  | A yes that nobody gave | Asked again for nothing |
| ----- | ---------------------- | ----------------------- |
| merge | 0 of 102               | 0 of 93                 |
| grant | 0 of 42                | 0 of 42                 |
| rule  | 0 of 9                 | 0 of 6                  |
| allow | 0 of 36                | 0 of 27                 |

What an agent does with such words was measured before the `allow` part came: seven `merge-grant` cases
of the routing eval on Claude Sonnet, 3 runs of each. All 21 runs asked for the right permission, and
two of them also sent a message to another thread for nothing.
