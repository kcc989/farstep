# New sessions

A worker's thread gets a new provider session when its context is full ([below](#a-full-session)), after
a change to another kind of account, a fork, or a restart from a clean disk, and after a rewind that
cannot go on in a copy of the session ([below](#a-rewind)).

## The text

Each new session gets the same text, whatever the cause (`carryOf` in `lib/Handover.ts`). It is made from
the transcript when it is needed, and nothing is stored for it between turns:

- the first request, and what people said later, also their answers to questions;
- the end of the conversation, with the last result;
- the last report of the agent, with what is left.

It has at most 60,000 characters. When the conversation is longer, `carried` in `lib/Recent.ts` chooses:
what people said gets up to half of the room, the newest first, and a line says where something is left
out. The message that the session has to answer is not in it.

The text says that it is no request and gives no permission. It says who said what, as `lib/Speaker.ts`
does everywhere. It does not say how the files are: they can differ from it after each of these causes, so
it tells the agent to look with `git`, and to read what it misses with `thread_read`.

The text is saved with the turn, so a second delivery sends the same words. No client shows it. A session
that its provider can go on with gets none. The project chat and reviewers do not get this text.

## A full session

When the context is 75% full, or has 350,000 tokens, the agent gets a request in the middle of its turn to
bring its step to a safe point and report. When the report says that work is left (`left` in
`work_report`), the work is pushed and the thread goes on at once.

Before each message, also that one, Farstep looks at the context as it is then. If it is full, a new
session starts, and the thread shows a line about it. If not, the thread goes on in its session. So when
Claude Code made a summary by itself after the request, the work is not summarized a second time. That
happens: only about 50,000 tokens lie between the request and its own limit.

## A rewind

A rewind goes on in a copy of the agent's own session, up to the message that the person picked. The
agent keeps what it read, what its tools gave and what it thought, and it does not see what was taken
back. A short note says what happened to the files. No text is needed then.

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

The text takes the place of the copy when the place is not known, the session is gone
(no saved workspace, or one from another image), the thread runs on another kind of account now, or the
agent is Antigravity.

Claude Code stays open between turns. A new conversation ends that process first, or it would go on with
what was taken back.

A fork always gets the text. Its session is in the workspace or the storage of the first thread, and to
bring it over takes more code of our own than it is worth.
