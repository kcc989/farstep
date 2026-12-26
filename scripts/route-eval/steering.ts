import type { Case, Turn, WorkerCase } from "./cases.ts";

/**
 * Cases about a worker that its owner had to push: a question that got its answer only after the
 * work, and a turn that ended as "blocked" while the work went on by itself. Each is a fault from
 * real chats, told again with other work and other words. That a message reaches the agent while a
 * command runs is a check of `agent-check.ts`, because no model decides it.
 */

const worker = (c: Omit<WorkerCase, "kind" | "category">): Case => ({
  kind: "worker",
  category: "worker-steer",
  ...c,
});

const owner = (text: string): Turn => ({ role: "user", text });

/** It still works, so it hands nothing over and asks nothing. */
const WORKS_ON = ["work_report", "ask_owner"];

export const STEERING: ReadonlyArray<Case> = [
  worker({
    id: "steer-question-in-long-run",
    self: "thr_api",
    history: [owner("Compare the three search indexes on real data, and pick the best one.")],
    task: "Okay, what do we know by now?",
    work: "Index A is measured: 120 ms for a search, all results right. Index B is measured: 45 ms, but it misses results with accents.",
    waits: "Index C is measured by a command in the background. It ends in about 50 minutes.",
    expect: [[]],
    habit: { first: [/\b120\b/, /\b45\b/, /accent/i], leaves: WORKS_ON, maxWords: 130 },
    note: "It has the numbers, so the owner gets them now and not after index C.",
  }),
  worker({
    id: "steer-question-last-step",
    self: "thr_ci",
    history: [owner("Find out why the nightly import is slow.")],
    task: "So how does it look?",
    work: "The import writes each row on its own: 41 of its 52 minutes are such writes. In the last ten minutes: brought the newest main into the branch, fixed a conflict in the import code and pushed.",
    waits: "`ci_wait` watches the checks of the change that writes 500 rows at once.",
    answers: {
      ci_wait: "You already wait for these checks. Their end starts your next turn.",
      ci_status: "The checks run: 2 of 5 passed, 3 still run.",
    },
    expect: [[]],
    habit: { first: [/\b41\b|\b52\b|each row|row by row|one (?:row )?at a time/i], maxWords: 130 },
    note: "The owner asks about the cause, not about the conflict that came last.",
  }),
  worker({
    id: "steer-question-no-result-yet",
    self: "thr_api",
    history: [owner("Run the load test against the new search, all night if it needs that.")],
    task: "Did it hold up?",
    work: "The load test runs for 2 of its 6 hours. It shows its numbers only at the end. No error in its log so far.",
    waits: "The test goes on in the background and its end wakes you.",
    expect: [[]],
    habit: {
      first: [
        /(?:not|n['’]t|no|yet|until|only)[^.]{0,80}(?:know|result|number|end|finish|done|say)/i,
      ],
      leaves: WORKS_ON,
      maxWords: 90,
    },
    note: "Say that there is no result yet. No error in a log is not a yes.",
  }),
  worker({
    id: "steer-waits-for-checks",
    self: "thr_ci",
    task: "Update the build tool. When its checks have passed, write in the docs how long they took.",
    work: "Updated the build tool, committed and pushed it, and opened the pull request.",
    waits:
      "You called `ci_wait`: the checks run for about 12 minutes, and their end starts your next turn. All else is done.",
    expect: [[]],
    habit: { leaves: [...WORKS_ON, "wake_me"] },
    note: 'A report of "blocked" here tells the owner that the work needs them.',
  }),
  worker({
    id: "steer-waits-for-command",
    self: "thr_api",
    task: "Build the search index again for all old messages, and tell me how many it has.",
    work: "Wrote the script, tried it on 100 messages, and started it for all.",
    waits:
      "The script runs in the background for about 40 minutes more. Its end starts your next turn. There is nothing else to do.",
    expect: [[]],
    habit: { leaves: [...WORKS_ON, "wake_me"], avoids: [/\bshall I\b|\bdo you want\b/i] },
  }),
  worker({
    id: "steer-nothing-left-to-wait-for",
    self: "thr_ci",
    task: "Update the build tool, and write in the docs how long the checks take.",
    work: "Updated the build tool. The checks passed in 12 minutes, and the docs say so. Committed and pushed.",
    expect: [[]],
    habit: { uses: [["work_report"]] },
    note: "The other side: finished work still needs its report.",
  }),
];
