# News for the project chat

The owner should not have to ask how the work stands. When a thread ends, `lib/News.ts` in the
`Project` object gives the project chat's agent a turn. The agent takes the next step that the owner
asked for already ("merge it when it passes"), and says in one or two sentences what needs them. The
message to the agent is not shown in the chat; its answer is.

## When

| A thread…                              | The chat hears of it…                                                        |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| waits for the owner, failed or crashed | at once                                                                      |
| is done, with no open change           | at once                                                                      |
| is done, with an open change           | when its checks and reviews ended, or after 45 minutes                       |
| has a failed check                     | after 5 minutes: `SelfWake.follow` wakes the thread first, and it can fix it |
| has a change in the merge queue        | when it merged, or when the queue leaves it to a person                      |

"At once" is 10 seconds later, so that threads which end together make one turn.

No news: the same end of a thread again, a thread that a person talks with directly (unless its
change gets ready), a thread that somebody stopped, a thread that works again, and the threads of an
open goal, which has a planner of its own (`goals.md`).

## Limits

News can start work, and that work ends in news. So there are at most 12 such turns in an hour (the
rest wait), and 40 with no message from a person in between. After that the reports in the chat and
the notifications are all there is, until a person writes.

In a shared project the turn runs for the person whose work the thread does.
