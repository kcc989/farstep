# System One

System One is two small models on Workers AI that can take two decisions in place of an agent's turn.
Both parts are on. Each person can turn each part off.

| Part        | What the small model decides                                       | Model              | Without it                                                        |
| ----------- | ------------------------------------------------------------------ | ------------------ | ----------------------------------------------------------------- |
| **routes**  | Where a message in a project chat goes: a new thread or an old one | Clef 2             | The project chat takes a turn and calls `start_thread` or similar |
| **results** | How a turn with no report ended, and its test counts               | Clef 2 and Clairic | The thread waits for the person                                   |

The switch is **Settings > Models > Fast decisions**, in the web app and the Mac app. Code:
`packages/server/src/lib/SystemOne.ts` asks the models, and the person's Owner object keeps the
switches. Shared projects do not use System One: they belong to no one person whose switch could
count. AI Gateway logs are off.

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

**The verifier's check plan.** While the plan is on trial, Clef 2 also says for each claim if its check
would show it false (`shows`). It is asked when one of the two parts is on. The answer is only kept for
the comparison and decides nothing ([review-agents.md](review-agents.md#the-check-plan)).

## Numbers

**Real sessions.** The dataset [SWE-chat](https://huggingface.co/datasets/cfahlgren1/SWE-chat)
(Baumann and others, [2026](https://arxiv.org/abs/2604.20779), licence ODC-BY) has sessions of people
with coding agents. `scripts/system-one-eval/sessions.py` makes cases from it and says how to run them.
The texts are of other people, so only ids and labels are in this repository. No limit was changed
after these runs (2026-12-24).

| Part              | Cases | Decided | Result                                                                            |
| ----------------- | ----- | ------- | --------------------------------------------------------------------------------- |
| routes            | 1,150 | 99      | 76 went where the person wrote. Of the other 23, 1 looks wrong and 4 are doubtful |
| routes, rewritten | 700   | 68      | 66 went where the person wrote. The other 2 are right                             |
| results, not done | 32    | 23      | None was read as done                                                             |
| results, done     | 118   | 80      | 2 were read as "waits for the person", and that was too careful                   |

- A route is compared with the session where the person really wrote the message. People often start a
  new session for the same work, so we read each difference. The other 18 fit the thread that the
  model chose.
- "Rewritten" is an earlier sample, where a model wrote each message as a person would write it to a
  project chat. The script does not make this set.
- The other sample of 1,150 messages, which has 484 of the same, gave 76 decisions, 1 wrong and
  2 doubtful.

**Written cases.** `scripts/system-one-eval/cases.ts`. The limits were chosen on the set `tune`. The
set `held` was run once, after that.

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

All sets are used now. Take new cases before the limits change. Lower limits were tried on the real
sessions: they decide about half as many again, but two written cases then go wrong.

**A test deployment** ran five messages (2026-12-24): a follow-up and a new task went straight to a
thread in 0.7 s and 2.1 s, two questions stayed with the chat, and a turn with no report was read as
done. DeepSeek's own route took 1.8 to 4.8 s.

## Limits

- It decides only 7 to 10% of the messages. The project chat takes all others, about 0.3 s later than
  with the part off.
- The agent that wrote this part also labelled the ends of turns and read the differences. No person
  checked its labels.
- The titles of the threads were made by a small model from the first message of each session.
- A number of tests can be wrong, for example when a benchmark counts its trials. Farstep only shows
  the numbers. No decision depends on them.
