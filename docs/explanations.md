# Artifacts that explain a change

A large change is hard to follow from its diff. So the thread that made it also makes an interactive
artifact about it. Its form is free: the agent designs it for the subject. It says what the change
does, how it works, which choices it has with their costs, and what to look at before the merge. The line
**Open the explanation** on the change's card and in the review pane opens it beside the chat.

## When there is one

- A change is **large** with 500 changed lines or more, in at least 4 files. Lock files, generated
  code, snapshots and tests do not count (`isLarge` in `contract/src/Explain.ts`).
- When a worker reports work as done, `keepReport` in `Thread.ts` measures its commits. The first time
  that they are large, `work_report` keeps the report but answers with a request for the page, so the
  agent goes on in the same turn, with all that it knows. That happens once for a thread.
- **Explain this change** on the card sends the request as a message of the person, for a change of
  any size.
- In a chat, a person can ask for a page about any part of the code or a merged change.
- A later commit makes the page **old**: the card and the review pane say so. **Update** asks the
  thread for a new one.

An owner who wants no such pages says so in the project's instructions. A project that had the pages
turned off with the switch of before 2026-12-24 gets no request for one either; the button still works.

## The skill

`page_guide` with `about` set to `change` gives the text of `lib/ExplainGuide.ts`: which questions the
artifact answers, how to write it, and how to show real code. It sets no layout. An agent reads it only when it makes such a page, and it
works the same for Claude Code, Pi and Antigravity.

Each piece of code on the page names its file and first line. The skill has a short script that
compares every piece with git, and the agent corrects what is wrong. The agent runs it, so Farstep
does not know that it did. What no script can check is whether a sentence says the right thing about
its lines, so each sentence stands beside its code.

## Which page is about which change

The page's head has `<meta name="explains" content="owner/repository@<commit>">`. When a thread saves
such a page, the `Project` object keeps a record for (thread, repository) (`lib/Explanations.ts`).

## Before 2026-12-24

A read-only thread of its own, the _guide_, wrote each page with the tool `explain_page`, and a
project had a switch and a model for it. Its pages still open from the card, and the threads go with
the thread that they explained. `GetExplainSettings` and `SaveExplainSettings` stay for older apps,
which still show the switch. The model that they save is not used.
