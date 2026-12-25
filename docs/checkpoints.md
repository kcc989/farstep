# Checkpoints

A worker's thread gets a new provider session after a change to another kind of account, a fork, or a
restart from a clean disk, and after a rewind that cannot go on in a copy of the session
([below](#a-rewind)). The conversation goes with it as text (`lib/Recent.ts`). A thread whose context is
full gets one too, with its goal and last report in place of the conversation
([architecture.md](architecture.md), "A full thread"). The
checkpoint goes ahead of that text and says what the words do not: which checks ran and whether they
still count, what the workspace is now, what is left on the task list, which files the agent edited,
and what people answered on question and approval cards. When the conversation is too long and is cut,
it also has the requests of people that the cut took out.

It is internal. No client shows it, nobody edits it, and no model writes it. A session that its provider
can go on with gets none, and neither do the project chat and reviewers.

## The record

`lib/Checkpoint.ts` makes it from the transcript, one entry after the other. `lib/Checkpoints.ts` keeps
it in the `Thread` DO under the key `checkpoint`.

- The transcript is the authority. The record names the thread, the generation of the session and the
  last entry that it has (`through`). When it is behind, it takes in the entries after `through`. When it is
  missing, damaged, of another version, thread or generation, or ahead of the conversation, it is made
  again. An entry that comes twice changes nothing.
- It is written at the end of each worker turn that nobody stopped, also a failed one, and when a
  session is replaced. A crash between the transcript and the record costs nothing: see above.
- A person's message, an update and a message from a thread stay apart, as `lib/Speaker.ts` says. A
  report and a task list are the agent's claims, and the text calls them that.
- An unknown thing stays empty. A command counts as a check only when `SafeCalls.isCheck` knows it, and
  a check with no error code is not called a success: its output is there to read.
- It has limits for each kind (`KEEP`, `LIMIT`), and values that look like secrets are hidden. It never
  has file contents, and of an output only the start and the end, 800 characters at most.

## Whether a check still counts

At the end of the turn, Farstep reads the git tree of each repository, with what is not committed and with
new files (`WorkTree.files`), and keeps it with the turn's checks. This happens before the push, which can
merge a newer base into the branch. A new session compares it with the workspace that it really has:

| Says      | When                                                                                                                                                                              |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `current` | Each tree is the same.                                                                                                                                                            |
| `stale`   | A tree is not the same, a checkout is missing, or the agent edited a file after the check.                                                                                        |
| `unknown` | Another command that can change files ran after it, also `git commit`, which can run a hook. The turn was delivered again. The thread is a fork, or the workspace did not answer. |

Farstep runs no command from the record. Files that git ignores do not count, so a change of `.env` or of
`node_modules` is not seen. A process that edits files by itself during a turn is not seen either.

## The text

At most 8,000 characters, which come out of the 60,000 of the conversation. In this order: the task,
later requests, what is not finished, checks, workspace, files, answers, what is done, updates. Each kind
has a share, its newest goes first, and a line says how many are not there. A message that the
conversation has in full is not repeated, and the message that the session has to answer is in neither.

The text says that it is no request and gives no permission. An approval in it is history: the gate for
tool calls does not read the record.

The text is made when the turn starts, and it is saved with the turn, so a second delivery sends the same
words. A CLI has its workspace up by then. For a Mode A agent the workspace can be stopped, and the
checkpoint does not start it: its checks are then `unknown`.

It never holds a turn. The files get 15 seconds and all of it 30. When the files do not come, the checks are
`unknown`. When anything else fails or is slow, the session gets the conversation alone, as before.

## A rewind

A rewind goes on in a copy of the agent's own session, up to the message that the person picked. The
agent keeps what it read, what its tools gave and what it thought, and it does not see what was taken
back. A short note says what happened to the files. No text and no checkpoint is needed then.

- **Where it can go on.** At the start of each turn, `lib/SessionPoints.ts` keeps the place where the
  session stands: the uuid of the last message in Claude Code, or the entry in Pi. A message that
  joined a turn has no place of its own, and neither has a turn from before this record.
- **Claude Code** makes the copy itself: `--resume <id> --fork-session --resume-session-at <uuid>`. The
  first file stays as it is, so a second rewind can go further back.
- **Pi** makes it with `Conversation.fork` (`adapter/PiCopy.ts`).
- **The prompt.** The copy keeps the prompt of its first message, so the provider's cache still counts.
  If the prompt changed since, the copy hears all of it again.
- **The cost.** Claude Code gives a copy the running total of the first session. `Cli.ts` starts to count
  from there.

The text with its checkpoint takes the place of the copy when the place is not known, the session is gone
(no saved workspace, or one from another image), the thread runs on another kind of account now, or the
agent is Antigravity.

Claude Code stays open between turns. A new conversation ends that process first, or it would go on with
what was taken back.

A fork always gets the text. Its session is in the workspace or the storage of the first thread, and to
bring it over takes more code of our own than it is worth.
