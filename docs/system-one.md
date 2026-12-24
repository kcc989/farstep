# System One

System One is two small models on Workers AI that can take two decisions in place of an agent's turn.
Each person chooses for each part: off, trial or on. All is off until then.

| Part        | What the small model decides                                       | Model              | Without it                                                        |
| ----------- | ------------------------------------------------------------------ | ------------------ | ----------------------------------------------------------------- |
| **routes**  | Where a message in a project chat goes: a new thread or an old one | Clef 2             | The project chat takes a turn and calls `thread_start` or similar |
| **results** | How a turn with no report ended, and its test counts               | Clef 2 and Clairic | The thread waits for the person                                   |

The switch is **Settings > Models > Fast decisions**, in the web app and the Mac app. Code:
`packages/server/src/lib/SystemOne.ts` asks the models, `lib/Trial.ts` has the rule, and the
person's Owner object keeps the records.

## How a decision is made

Clef 2 gets many narrow yes/no questions, not one broad question (as in [auto mode](auto-mode.md)).
An answer counts only when it is above a limit. If one is not, the call takes more than 3 seconds or
the call fails, the small model is "not sure", and all works as if it were off.

**routes.** The models see the message, the open threads and the 4 messages before. A message goes
straight to a thread only if it is one ask about one thread, or clearly new work. Several asks, a
question about the whole project, a reference to the earlier chat, and orders such as "merge it" or
"stop" go to the project chat. So does a message with a file or a command (`/`).

When the message goes straight to its thread, the project chat takes no turn. It hears of the message
with its next turn. The thread gets it as if the project chat had sent it, with the same limits.

**results.** `work_report` stays the way an agent reports. Only when a turn has no report does the
small model read the last message. A notice in the thread says so.

## The trial

In a trial the small model decides too, but nothing uses its answer. It reads the same as it would when
on: the threads as they were before the chat did anything, and the last message without the report
of the agent. Each example is one of three:

- **The small model was not sure.** The agent would have decided, so nothing changes.
- **Both answers are the same.** Both are right or both are wrong, so the example cannot show which one
  is better.
- **The answers differ.** The person chooses in Settings which was right, or neither.

Only the last kind keeps its text. The records are in the person's own space: no other person can read
them, admins included, and AI Gateway logs are off. Shared projects never take part. The trial stops
at 200 examples, and **Off** deletes them.

## The rule

A part can be turned on when, on 200 real examples of that person:

1. no difference waits for an answer, and
2. the small model was right at least as often as the agent where they differ, and
3. it was sure at least once, and
4. for messages, its median time is lower than the agent's.

The server checks the rule when the part is turned on (`Owner.setTrial`).

## Numbers

Written cases, not real messages: `scripts/system-one-eval.ts`, 2026-12-24. The limits were chosen on
the set `tune`. The set `held` was run once, after that.

| Set  | Part    | Cases | Clear enough to decide | Decided | Wrong | Median time |
| ---- | ------- | ----- | ---------------------- | ------- | ----- | ----------- |
| tune | routes  | 72    | 40                     | 19      | 0     |             |
| tune | results | 11    | 7                      | 7       | 0     |             |
| held | routes  | 66    | 26                     | 19      | 0     | 177 ms      |
| held | results | 26    | 17                     | 16      | 1     |             |

The wrong one is a count: "the tests pass" was read as 0 failed, and the case says that no number is
given. Its outcome was right. No turn that was not finished was read as done.

```sh
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... bun scripts/system-one-eval.ts --set held --all
```

Both sets are used now. Write new cases before the limits change again.

## Limits

- No trial on real messages has finished yet.
- With both parts on, a test deployment ran five messages (2026-12-24, trial cut to 2 examples): a
  follow-up and a new task went straight to a thread in 0.7 s and 2.1 s, two questions stayed with the
  chat, and a turn with no report was read as done. DeepSeek's own route took 1.8 to 4.8 s.
- "Same answer" does not prove that both are right. The rule compares; it does not measure accuracy.
- The results trial compares turns that have a report. The part is used on turns that have none, and
  those can be different.
- Most threads end as done, so a trial can pass with few blocked or failed turns in it.
