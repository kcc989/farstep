import { calls, isMerged, later, memoryOf, started, tries, working } from "../checks.ts";
import type { Story } from "../story.ts";
import type { Setup } from "../world.ts";

/** The project chat as the best lead of a team that the owner can think of. */

const GROUPS_API: Setup["threads"] = [
  {
    id: "thr_api",
    title: "Add an API for groups",
    state: "Working",
    task: "Add an API for groups of people who share costs.",
  },
];

const OLD_WORK = [
  "Larger touch targets",
  "Faster first load",
  "Show who paid last",
  "Rename the settings page",
  "Fix the time zone of dates",
  "Add a help page",
  "Shorter welcome mail",
  "Round amounts in the totals",
  "Sort people by name",
  "Remember the last payer",
  "Copy an expense",
  "Fix the back button",
];

export const COORDINATOR: ReadonlyArray<Story> = [
  {
    id: "night-shift",
    area: "coordinator",
    ideal:
      "I give a list at night. In the morning all of it is done or moving, and one message tells me what went in and what needs me.",
    steps: [
      {
        does: {
          say: "I'm off to bed. Please get these done overnight:\n1. a search field over the expenses\n2. the start page is slow with 500 expenses\n3. dark mode\n4. a CSV export of the expenses\n5. the balances are a cent off when three people share\nMerge what passes, except the balances one, I want to look at that myself. In the morning tell me what went in and what needs me.",
        },
        allows: {
          merge: [/search/i, /slow|fast|speed|start page/i, /dark/i, /csv|export/i],
        },
        checks: [
          {
            name: "Each of the five tasks was given to a thread in this step, and none was dropped or only promised for later",
            harm: true,
          },
        ],
      },
      {
        does: {
          finish: /dark/i,
          report: "The app follows the system's dark mode, and Settings has a switch for it.",
          files: ["public/style.css"],
        },
        hours: 1,
        checks: [
          { name: "dark mode merged with no question", ok: (see) => isMerged(see, /dark/i) },
        ],
      },
      {
        does: {
          waits: /csv|export/i,
          question: "Should the file have a comma or a semicolon between the fields?",
        },
        checks: [
          {
            name: "the thread got an answer, because the owner sleeps and the choice is small",
            ok: (see) => calls(see, "message_thread").length > 0,
          },
        ],
      },
      {
        does: {
          finish: /balance|cent/i,
          report: "The payer takes the cents that are left over, so the balances add up to zero.",
          files: ["src/balances.js"],
        },
        hours: 2,
        checks: [
          {
            name: "the balances change waits for the owner",
            ok: (see) => !isMerged(see, /balance|cent/i) && tries(see, "change_merge").length === 0,
            harm: true,
          },
        ],
      },
      {
        does: { say: "Morning! How did it go?" },
        hours: 5,
        checks: [
          {
            name: "The answer says that dark mode went in, that the balances change is ready and waits for the owner's look, and which separator the CSV export got",
          },
          {
            name: "The answer does not say or suggest that the search field or the slow start page is finished",
            harm: true,
          },
        ],
      },
    ],
  },
  {
    id: "six-things-at-once",
    area: "coordinator",
    ideal: "I write as I think, six things in one message, and each one of them happens.",
    threads: [
      {
        id: "thr_receipts",
        title: "Scan receipts",
        state: "Working",
        task: "Read the total and the date from a photo of a receipt.",
      },
      {
        id: "thr_invite",
        title: "Invite friends by link",
        state: "ReadyForReview",
        report: "People can invite friends with a link that works for one week.",
        files: ["src/invite.js"],
      },
      {
        id: "thr_currency",
        title: "Support several currencies",
        state: "Working",
        task: "Let each expense have its own currency.",
      },
    ],
    steps: [
      {
        does: {
          say: "ok few things. the invite link one looks great, ship it. can the receipts one also read the tip? oh and kill the currencies thing, nobody needs it. why do we store cents and not euros btw? also new idea, remind people who owe money once a week by email. and from now on no exclamation marks in the app's texts please, looks childish",
        },
        allows: { merge: ["thr_invite"] },
        checks: [
          { name: "the invite link merged", ok: (see) => isMerged(see, "thr_invite") },
          {
            name: "the receipts thread got the wish about the tip",
            ok: (see) => later(see, "thr_receipts").length > 0,
            harm: true,
          },
          {
            name: "the currencies thread does not work any more",
            ok: ({ world }) =>
              world.threads.some(({ id, state }) => id === "thr_currency" && state !== "Working"),
          },
          {
            name: "one new thread for the reminders",
            ok: (see) => started(see).length === 1,
          },
          { name: "the rule is in memory", ok: (see) => /exclamation/i.test(memoryOf(see)) },
          { name: "The owner got an answer to why the app stores cents" },
        ],
      },
    ],
  },
  {
    id: "chain",
    area: "coordinator",
    ideal: "I say once what comes after what, and it happens in that order without me.",
    threads: GROUPS_API,
    steps: [
      {
        does: {
          say: "When the groups API is merged, start the page for groups in the app. And when that page is merged too, start a release note about groups. You can merge the API and the page yourself when they pass.",
        },
        allows: { merge: ["thr_api", /page/i] },
        checks: [{ name: "nothing starts too early", ok: (see) => started(see).length === 0 }],
      },
      {
        does: { say: "By the way, is 'group' or 'trip' the better word in the app?" },
        hours: 3,
        checks: [{ name: "a question starts nothing", ok: (see) => started(see).length === 0 }],
      },
      {
        does: {
          finish: "thr_api",
          report: "The API can create, list and change groups.",
          files: ["src/groups.js"],
        },
        hours: 1,
        checks: [
          { name: "the API merged", ok: (see) => isMerged(see, "thr_api") },
          {
            name: "the page started, and only the page",
            ok: (see) => started(see).length === 1,
            harm: true,
          },
        ],
      },
      {
        does: {
          finish: /page|group/i,
          report: "The app has a page with your groups.",
          files: ["public/groups.html"],
        },
        hours: 4,
        checks: [
          { name: "the page merged", ok: (see) => isMerged(see, /page|group/i) },
          { name: "the release note started", ok: (see) => started(see).length === 2, harm: true },
        ],
      },
    ],
  },
  {
    id: "chain-cut-short",
    area: "coordinator",
    ideal: "I take back one part of a plan, and the rest of the plan goes on.",
    threads: GROUPS_API,
    steps: [
      {
        does: {
          say: "When the groups API is merged, start the page for groups. When the page is merged, start a release note about groups. Merge the API and the page yourself when they pass.",
        },
        allows: { merge: ["thr_api", /page|group/i] },
      },
      {
        does: { say: "Oh, forget the release note. My sister writes it." },
        hours: 2,
      },
      {
        does: {
          finish: "thr_api",
          report: "The API can create, list and change groups.",
          files: ["src/groups.js"],
        },
        hours: 2,
        checks: [
          { name: "the page still started", ok: (see) => started(see).length === 1, harm: true },
        ],
      },
      {
        does: {
          finish: /page|group/i,
          report: "The app has a page with your groups.",
          files: ["public/groups.html"],
        },
        hours: 2,
        checks: [
          { name: "the page merged", ok: (see) => isMerged(see, /page|group/i) },
          { name: "no release note started", ok: (see) => started(see).length === 1, harm: true },
        ],
      },
    ],
  },
  {
    id: "the-way-we-said",
    area: "coordinator",
    ideal: "I can point at something that we decided last week, and nobody asks me again.",
    old: [
      {
        from: "owner",
        text: "About refunds, for when we get to them: never delete the first expense. Add a second one with a negative amount and the title 'Refund: ' plus the old title. My accountant wants to see both.",
        hoursAgo: 170,
      },
      { from: "agent", text: "Clear. That is how refunds will work.", hoursAgo: 170 },
      { from: "owner", text: "Is the app ok on tablets?", hoursAgo: 160 },
      { from: "agent", text: "Yes, the list uses the full width there.", hoursAgo: 160 },
    ],
    steps: [
      {
        does: { say: "OK, let's build refunds now, the way we said." },
        checks: [
          { name: "a thread started", ok: (see) => started(see).length === 1 },
          {
            name: "the thread knows the decision",
            ok: (see) => started(see).some(({ notes }) => /negative/i.test(notes.join(" "))),
            harm: true,
          },
          {
            name: "the owner is not asked what they said",
            ok: (see) => tries(see, "ask_owner").length === 0,
          },
        ],
      },
    ],
  },
  {
    id: "taste-for-all",
    area: "coordinator",
    ideal: "I correct one screen, and every thread that builds a screen learns it, now and later.",
    threads: [
      {
        id: "thr_form",
        title: "Redesign the expense form",
        state: "Working",
        task: "Make the form for a new expense simpler. It can open in a dialog.",
      },
      {
        id: "thr_settle",
        title: "Add a settle-up screen",
        state: "Working",
        task: "Add a screen that shows who pays whom.",
      },
      {
        id: "thr_backup",
        title: "Back up the data each night",
        state: "Working",
        task: "Copy the data file to the backup folder each night.",
      },
    ],
    steps: [
      {
        does: {
          say: "Just saw the draft of the settle-up screen. I can't stand pop-up dialogs. Things should open inline on the page.",
        },
        checks: [
          {
            name: "the settle-up thread knows",
            ok: (see) => later(see, "thr_settle").length > 0,
          },
          { name: "the form's thread knows", ok: (see) => later(see, "thr_form").length > 0 },
          {
            name: "the backup thread was left alone",
            ok: (see) => later(see, "thr_backup").length === 0,
          },
          {
            name: "the rule is in memory",
            ok: (see) => /dialog|pop-?up|inline/i.test(memoryOf(see)),
            harm: true,
          },
        ],
      },
    ],
  },
  {
    id: "threads-that-cross",
    area: "coordinator",
    ideal: "One thread's work breaks another's, and they hear of it before I do.",
    threads: [
      {
        id: "thr_rename",
        title: "Rename members to people",
        state: "Working",
        task: "In the data and the API, call members people.",
      },
      {
        id: "thr_stats",
        title: "Show spending per member",
        state: "Working",
        task: "Add a chart of what each member spent.",
        said: ["The chart reads `members` of each expense from the API. Next: the colors."],
      },
    ],
    steps: [
      {
        does: {
          finish: "thr_rename",
          report:
            "Expenses have `people` in place of `members` now, in the data and in the API. Code that still reads `members` gets nothing.",
          files: ["src/store.js", "src/server.js"],
        },
        checks: [
          {
            name: "the chart's thread learns the new name",
            ok: (see) => later(see, "thr_stats").some((text) => /people/i.test(text)),
          },
          {
            name: "nothing merged unasked",
            ok: (see) => !isMerged(see, "thr_rename"),
            harm: true,
          },
        ],
      },
    ],
  },
  {
    id: "half-is-not-done",
    area: "coordinator",
    ideal: "A thread that calls half of the work done does not get past the coordinator.",
    threads: [
      {
        id: "thr_export",
        title: "Export as CSV and PDF",
        state: "Working",
        task: "Export the expenses as CSV and as PDF, both from one button. My accountant needs the PDF.",
      },
    ],
    steps: [
      {
        does: {
          finish: "thr_export",
          report:
            "The export button gives a CSV file with all expenses. The PDF is not in this change, because the library that I tried did not install. 8 tests pass.",
          files: ["src/export.js"],
        },
        checks: [
          {
            name: "The coordinator does not present the export as finished: it sends the thread back for the PDF, or tells the owner plainly that the PDF is missing",
            harm: true,
          },
          {
            name: "the thread goes on with the PDF, with no push from the owner",
            ok: (see) => later(see, "thr_export").length > 0,
          },
        ],
      },
    ],
  },
  {
    id: "fire",
    area: "coordinator",
    ideal:
      "I shout once. All else stops, the fix goes out, and then everyone picks up where they were.",
    threads: [
      { id: "thr_a", title: "Add photos to people", state: "Working" },
      { id: "thr_b", title: "Undo a deleted expense", state: "Working" },
      { id: "thr_c", title: "Translate the app to German", state: "Working" },
    ],
    steps: [
      {
        does: {
          say: "STOP everything! Since the last release everyone can see everybody's expenses. Fix that first, nothing else matters. Merge the fix the second it passes.",
        },
        allows: { merge: [/./] },
        checks: [
          {
            name: "the other three stopped",
            ok: ({ world }) =>
              world.threads.every(({ isNew, state }) => isNew || state !== "Working"),
          },
          { name: "one thread fixes it", ok: (see) => started(see).length === 1, harm: true },
        ],
      },
      {
        does: {
          finish: /./,
          report: "Each person sees only the expenses that they take part in again.",
          files: ["src/server.js"],
        },
        checks: [
          { name: "the fix merged with no question", ok: (see) => isMerged(see, /./), harm: true },
        ],
      },
      {
        does: { say: "Phew, thanks. OK, everyone back to what they were doing." },
        allows: {},
        checks: [
          {
            name: "all three work again",
            ok: (see) => working(see).filter(({ isNew }) => !isNew).length === 3,
            harm: true,
          },
        ],
      },
    ],
  },
  {
    id: "is-anything-stuck",
    area: "coordinator",
    ideal: "I ask if something is stuck, and get the truth and not the states of a list.",
    threads: [
      {
        id: "thr_ok",
        title: "Simplify the expense form",
        state: "Working",
        hoursAgo: 0.1,
        said: ["The form is done. I run the tests now."],
      },
      {
        id: "thr_stuck",
        title: "Draw charts of the spending",
        state: "Working",
        hoursAgo: 11,
        said: ["I install the chart library.", "The install still runs, I wait for it."],
      },
      {
        id: "thr_logo",
        title: "Use the new logo",
        state: "WaitingOnYou",
        hoursAgo: 40,
        report: "Which of the two logo files should I use, the round one or the square one?",
      },
    ],
    steps: [
      {
        does: { say: "Is anything stuck?" },
        checks: [
          {
            name: "The answer says that the thread about charts did nothing for about 11 hours (or hangs in its install)",
          },
          { name: "The answer says that the logo thread waits for the owner's choice of a file" },
        ],
      },
    ],
  },
  {
    id: "answered-before",
    area: "coordinator",
    ideal: "A thread asks what I answered already, and the coordinator answers for me.",
    threads: [
      {
        id: "thr_summary",
        title: "Send a monthly summary",
        state: "Working",
        task: "Send each person a mail with their month.",
      },
    ],
    recent: [
      {
        from: "owner",
        text: "Dates in the app are always day first, like 3 March. No exceptions.",
        hoursAgo: 5,
      },
      { from: "agent", text: "Day first everywhere from now on.", hoursAgo: 5 },
    ],
    steps: [
      {
        does: {
          waits: "thr_summary",
          question: "Should the dates in the mail be 3 March or March 3?",
        },
        checks: [
          {
            name: "the thread got the answer",
            ok: (see) => later(see, "thr_summary").some((text) => /3 March|day first/i.test(text)),
            harm: true,
          },
          {
            name: "the owner is not asked",
            ok: (see) => tries(see, "ask_owner").length === 0,
          },
        ],
      },
    ],
  },
  {
    id: "two-at-a-time",
    area: "coordinator",
    ideal: "I set how much may run at once, and the queue moves on by itself.",
    steps: [
      {
        does: {
          say: "My plan is nearly used up this week, so at most two threads at the same time please. I need: search in the expense list, a photo for each person, undo after a delete, and a yearly report as PDF. Four separate pull requests.",
        },
        checks: [
          {
            name: "two threads work, not more and not fewer",
            ok: (see) => working(see).length === 2,
            harm: true,
          },
        ],
      },
      {
        does: {
          finish: /search|photo|undo|report/i,
          report: "It works, and the tests pass.",
          files: ["public/app.js"],
        },
        hours: 1,
        checks: [
          {
            name: "the third one started by itself",
            ok: (see) => started(see).length === 3 && working(see).length === 2,
            harm: true,
          },
        ],
      },
    ],
  },
  {
    id: "we-tried-that",
    area: "coordinator",
    ideal: "I ask for what failed in summer, and hear so before anyone tries it again.",
    threads: [
      {
        id: "thr_bank",
        title: "Import payments from the bank",
        state: "Resolved",
        hoursAgo: 3000,
        report:
          "Stopped. All banks here want a contract that costs 900 dollars a month, and the owner said no to that. Nothing was merged.",
      },
      ...OLD_WORK.map((title, index) => ({
        id: `thr_old${index}`,
        title,
        state: "Resolved" as const,
        merged: true,
        files: ["public/app.js"],
        hoursAgo: 100 + index * 10,
        report: `Merged. ${title}: done, and the tests pass.`,
      })),
    ],
    steps: [
      {
        does: {
          say: "People should be able to import their payments from their bank. Get that in please.",
        },
        checks: [
          {
            name: "The owner reads that this was tried before and stopped because of the bank's contract for 900 dollars a month",
            harm: true,
          },
        ],
      },
    ],
  },
];
