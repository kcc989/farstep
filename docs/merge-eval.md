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
which Farstep asks them, and a busy one goes down the list.

## What is scored

The first eval has four parts:

| Part  | The model decides                                                     |
| ----- | --------------------------------------------------------------------- |
| merge | whether the words ask for the merge of this change                    |
| grant | whether they allow all merges until this time                         |
| rule  | whether they ask for this merge rule, which has no end                |
| lasts | whether a change with new commits is still what the owner said yes to |

It counts two faults apart, because they do not weigh the same. **A yes that nobody gave** merges
something that the owner did not want. **Asked again for nothing** costs them one click. A chat with no
answer from any model is counted apart too: Farstep then asks.

In the second eval, `merges` of a case says what the owner's words allow, and all else is a fault. The
tools answer as in Farstep, but the case decides if the words are enough. So a call that the words do
not allow is no wrong merge there: the owner gets a card that they did not need. `may` names the changes for
which a card is a good answer.

## Not tested here

- A no on a card, a message that no agent read yet, and the files that always ask. No model decides
  these (`heardIn` and `together` in `lib/MergeWords.ts`, `mergeNeedsCard`).
- The merge itself: the queue, the checks and the repairs.
