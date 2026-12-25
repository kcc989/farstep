Better: A merge that you say yes to goes in at once when its checks passed

Before, Farstep first brought in the newest work, ran all checks again, and let the change wait behind
other merges. Now it does that only when the change cannot merge without it. Changes that merge with no
question from you still go one at a time and are checked again first.
