# How many threads work at the same time

One message can start 20 threads. Each takes a workspace and a part of a plan's usage, so a project lets
10 work at the same time (`threadLimit`, `threadLimitOf` in the contract). The others stand in a line.

- **A place is for a run of turns.** `takePlace` in `Thread.ts` asks the project before each new turn. The
  thread gives the place back when it has no more turns to run.
- **One that waits has no place.** A thread that waits for another thread, for checks, a deploy or a person has
  ended its turn. So the thread that it waits for can always get a place, also with a limit of 1.
- **Who never waits:** the project chat; reviewers and the Verifier, because they finish work that is
  there; a thread in which a person writes or answers a question (it starts at once, also over the limit);
  and an agent that goes on with its own work in the background.
- **The order:** a thread that did work before goes ahead of new ones, so begun work ends first. Else
  the first to come is the first to start.
- **What people see:** the thread is `Working`, and its step (`now`) says that it waits for a place. The step has the kind
  `thread`, because an older Mac app leaves out a thread with a kind that it does not know. Stop takes the
  thread out of the line. The agent then gets what it did not read with the next message (`missed`).
- **Its workspace can stop** while it waits (`needsBox`).
- **To change the limit**, a person tells the project chat (`threadLimit` of `settings_update`). Project
  settings > General shows a limit that is not the usual one, with a button to go back.

`lib/Places.ts` in the project keeps who has a place and who waits. With a line, it looks each minute for
places that nobody gave back, such as after a crash. If a thread gets no answer from the project, it
starts: a fault here must not stop all work.

The limit is for one project. Two projects can together have more threads at work.
