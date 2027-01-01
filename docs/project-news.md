# News for the project chat

The owner should not have to ask how the work stands. When a thread ends, `lib/News.ts` in the
`Project` object gives the project chat's agent a turn. The agent takes the next step that the owner
asked for already ("merge it when it passes"), and says what needs them, if anything does. The
message to the agent is not shown in the chat; its answer is.

The card of a thread's question stands in the chat too, so the agent hears not to ask it again
(`ON_CARD`). It adds only what the card does not say.

When a finished change needs merge approval, project chats and workers use `change_merge`, never
an ordinary question or `ask_owner`. The tool checks existing permissions and waits for checks and
reviews before showing the merge card. This is built into the merge instructions for all projects.

## When

| A thread…                               | The chat hears of it…                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| waits for the owner, failed or crashed  | at once                                                                                |
| is done, with no open change            | at once                                                                                |
| is done, with an open change            | when its checks and reviews ended, or after 45 minutes                                 |
| has a failed check                      | after 5 minutes: auto-fix (`lib/AutoFix.ts`) wakes the thread first, and it can fix it |
| has a change that merged                | at once, also when a person merged it on its Git host, and once for each merge         |
| has a change in the merge queue         | when the queue leaves it to a person                                                   |
| merged, and a review then found a fault | at once: it tells the owner and offers a thread that fixes it                          |
| had a yes to its merge, and it stopped  | at once, with the reason: it calls `change_merge` again, or says what stops it         |

Several attempts at one task are told together, when the last one ended ([attempts.md](attempts.md)).

A merge is told by the event `change.merged` (`automations.md`). The owner can have said "when it merges,
tell the other thread", and then no other turn would come to do it.

"At once" is 10 seconds later, so that threads which end together make one turn.

The end of a pipeline, of an action or of a review makes the chat look 10 seconds later too (`settled`).
Before, it looked only each minute, and the question to merge came up to a minute late. The look each
minute stays, for what an event missed. The checks of a pull request end on its Git host, which does not
tell Farstep: the App does not ask for GitHub's `check_suite` event, and an App that exists gets a new
event only by hand. So there the chat looks when the thread reads that they ended (someone has it open,
auto-fix, `ci_wait`), and else at the next minute.

No news: the same end of a thread again, a thread that a person talks with directly (unless its
change gets ready), a thread that somebody stopped, and a thread that works again.

## Reports in the chat

The chat shows a thread's report when its news comes, just ahead of the agent's turn (`showReport`).
Before, each turn of a thread put its report there word for word with all its pictures, so one piece of
work came two or three times, and then the agent told it again. Now the chat shows a report once:

- not while its checks run, or while the merge queue has it. Repairs on the way then give one report;
- not when a person talks with the thread itself, unless its change gets ready;
- not when it has the same words as the last one that the chat showed;
- but always when the project chat sent the thread that message and its report has new words or a
  file, also with no new commit. When only a `reply` came with the file, the chat shows the reply;
- not when an error or a card holds the thread, because the report is from before that;
- not when another thread or a workflow waited for the result and it needs nobody;
- with a merge, only when the chat did not show a report on that change yet. A change that merges by
  itself is told this way.

Pictures stay in the thread, and the report has a link with their number (`morePictures`). The thread
chooses one with `picture` in `work_report` when the owner must see it to decide, or asked for it. Other
files go along, because the owner asked for them. The chat shows each file once. `Report.filesOf` keeps
the choice when Farstep starts the next turn of the same work, such as a repair.

The message to the agent asks it to add only what the report does not say.

## Silence

When nothing needs the owner and they did not ask to hear of it, the agent ends such a turn with the
tool `stay_quiet`, and the chat shows nothing of the turn. Before, it wrote each time, and on one day 8
messages said only that nothing needs the owner. The rule is in the message itself (`newsText`) and
not in the role, so that it is said once. A tool and not an empty answer: Claude Code asks a
model that wrote nothing for an answer once more, and the owner got a "✓". The tool ends the turn
(`lib/EndTurn.ts`). A project with Stop hooks or plugins of its own keeps the usual end, so there the
model can still add a word. In a turn with a message from a person the tool does not count: with no
words, the chat shows that the model did not reply.

## Limits

News can start work, and that work ends in news. So there are at most 12 such turns in an hour (the
rest wait), and 40 with no message from a person in between. After that the reports in the chat and
the notifications are all there is, until a person writes. One such turn starts or continues 4
threads at most, where a message of a person can start 20 (`routeLimit` in `lib/Routing.ts`).

In a shared project the turn runs for the person whose work the thread does.

## A worker that waits for a thread

A worker that needs the result of a thread it starts says so with `wait` in `start_thread`. Its turn
then ends with no report, and its state stays Working. When the other thread ends,
`Project.handBack` gives the worker a turn with the result (`lib/HandBack.ts`), which its chat shows
as a message from that thread.

- Done or closed: the wait is over. Waits for the owner or stopped: the worker hears it and waits on.
- The project chat gets no news of a result that needs nobody: no open change, nothing to decide.
- Each wait counts as one of the 20 times that a thread may wake itself.
- Stop ends all waits of the stopped worker, so a stopped thread does not start again. The result is
  then news for the project chat.
- Without `wait`, a worker hears nothing: most threads that a worker starts are work it hands off.

The same holds for a worker that ends its turn with no report while `ci_wait` watches checks, or while
a command that it left in the background still runs (`waitsByItself` in `Thread.ts`). Before, it showed
as waiting for the owner, who then wrote "go on" for nothing. An open question or approval comes
first: then it does wait for the owner. When nothing is left that can start its next turn, `endWait`
ends the state, so that no thread looks busy for ever. Stop ends these waits too, with the CLI and the
commands that the last turn left running.
