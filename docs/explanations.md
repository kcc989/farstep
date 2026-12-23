# Pages that explain a change

A large change is hard to follow from its diff. So Farstep makes an interactive page about it: a
picture of the parts, a walk through what happens, what is different, the choices with their
costs, and what to look at before the merge. The page is an artifact, and the line **Open the
explanation** on the change's card and in the review pane leads to it.

## When there is one

- A change gets a page by itself when it is **large**: 500 changed lines or more, in at least 4
  files. Lock files, generated code, snapshots and tests do not count (`isLarge` in
  `contract/src/Explain.ts`).
- It starts when the thread is done with the change for now and no review runs, so that a fix
  does not make the page old at once.
- That happens once for a change. A later commit makes the page **old**: the card, the review
  pane and the page say so. A new page is the owner's choice (**Update**), because each one costs
  tokens.
- **Explain this change** on the card makes a page for a change of any size.
- In a chat, a person can ask for a page about any part of the code or a merged change. The agent
  then calls `explain_page` itself.

Project settings > Review agents has the switch, on at first, and the model.

## Who writes it

A thread of kind `reviewer`, the _guide_, one for each (thread, repository). Like a review agent,
it has read tools only and the exact commit on its disk, and its one Farstep tool is
`explain_page` ([review-agents.md](review-agents.md)). The person asks questions about the change
in this thread, with the page open beside the chat.

With no model chosen, a small one of the threads' account writes the page (`EXPLAIN_MODELS` in
`lib/Explanations.ts`). The work is reading and copying, which a small model does well when the
answer is checked.

## Why the page fits the code

The agent does not write HTML. It gives the content: parts, links, steps, choices. Each statement
names a file and copies the lines that show it. `Explain.check` then reads git in the workspace
and refuses the page, with a list of what to correct, when:

- the lines are not in the file at that commit, are there more than once, or are more than 24;
- a name in backticks stands nowhere in the change or in the files that the page shows;
- a reason for a choice is not, word for word, in the task, a commit message or the report;
- the picture is not whole: a step or link names no part, or a part has no link.

The page shows the lines from git, not the copy. **New**, **Changed** and **Not changed** come
from the diff. Farstep draws the page from a fixed template (`lib/ExplainPage.ts`).

What this cannot check is whether a sentence says the right thing about its lines. So each
sentence stands beside its code, and the foot of the page says that an agent wrote the words.

## The pieces

- `contract/src/Explain.ts`: the record, the setting, and what is large.
- `lib/Explanations.ts`: the records in the `Project` object. `advance` starts the first page,
  `startNow` one that a person asked for, `guideChanged` ends the work.
- `lib/Explain.ts`: the tool, the check, and the script that reads git.
- `lib/ExplainRole.ts`: what the guide is told. `lib/ExplainPage.ts`: the page.
