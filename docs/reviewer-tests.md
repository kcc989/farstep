# Tests of the review agents on past bugs

A project can measure its review agents on its own history: old changes that brought in a bug, and
old changes with no known bug. The result shows what an agent misses, and a thread can try better
rules on the same changes. The idea is from `/eval-builder` of Claude Code. `scripts/review-eval.ts` is
something else: it compares models for Farstep itself.

Code: `lib/ReviewTests.ts` (the set, the runs, the scores), `lib/ReviewTestTools.ts` (the tools and the
cards). `Project.ts` connects them to the threads.

## Who does what

| Who                | What                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------ |
| The thread's agent | Finds the changes in the git history, saves the set, asks for a test, writes rules   |
| The owner          | Says yes to each test with its limit, and to each change of the rules                |
| The server         | Runs the reviews, counts the cost, compares, scores. No agent can change the numbers |

There is no screen of its own. The tools are only for worker threads (`reviewer_test_read` holds the
steps for the agent). The project chat hands such a task to a thread.

## A review of a test

It is a real review: a `reviewer` thread with the agent's rules and model, the same first message
(`pastRequest`) and the same checkout. Two things differ (`Target.merged`):

- The checkout is at the commit that brought the change in, and the diff is against its first parent.
  So the reviewer does not see the correction. One commit on the default branch is one change: a squash or a merge commit.
- `REVIEW.md` and the principles are those of the default branch now, because they are what the owner
  wants to measure.

Its result goes to the test and not to a change: nothing goes back to an author, no comment is
written, no merge waits. Its thread is erased when its costs are in. The runs stay in the history of the project's
usage.

Only agents that read can be tested. One with a shell needs an app that starts, and old code often
does not.

## Money

- A card comes before each test: the number of reviews, the expected cost (the average of the agent's
  earlier reviews), and the limit. Clear words of the owner replace the card only when they name an amount, and only for the first test
  in 24 hours. "For at most $10" is not a yes to each later test.
- Three reviews run at once. Each that runs counts as an average one, and none starts that would go over the
  limit. At the limit, the reviews that run are stopped. Claude Code tells its cost only at the end of a
  turn, so a test can go over by the reviews that run then.
- A test also stops after 3 reviews in a row with no result, and when a person stops, closes or
  deletes its thread. One test runs in a project at a time.
- The thread's step shows the reviews and the cost all the time (`showAwaited` in `Thread.ts`).
- Not counted: the small model that compares findings with the bugs, and the thread's own turns.

## Scores

- **Found**: a small model says which finding is about the known bug. A bug is found when more than half of the
  reviews of its change report it as high, because only high findings go back to an author.
- **Noise**: findings for each review of a change with no known bug. These can be right, so the number says
  how much an agent talks, not how often it is wrong.
- A review that the small model cannot compare does not count.
- **Before and after**: only changes that both tests reviewed. A sign test says if the difference can be chance.
  It counts bugs that were found more often against those found less often.
- **Held back**: with 20 or more bugs, about a third is chosen by the commit's own letters. The agent that writes the
  rules sees only their total, so it cannot fit a rule to them.

`reviewer_rule_suggest` refuses rules that did not find more, rules of a test that stopped early, and rules
whose agent changed after the test. The numbers on the card come from the server. For an agent that is a file, the thread changes the file and the owner merges it.

## Limits

- 80 changes in the set, 3 reviews of each, $100 for a test, the newest 20 tests.
- The set is as good as the agent that made it. A person can ask the thread to show or correct it.
- The model may know the history of a well-known public repository.
