import type { Case, ThreadFixture } from "./cases.ts";
import { agent, chat, owner, worker } from "./habits.ts";

/**
 * Cases in a project with no repository: the owner talks about ideas there, and keeps track of each
 * one in a thread. Its work is documents, artifacts and context, and nobody may speak of code.
 */

/** Words of a code project, which mean nothing to this owner. A person can "commit" to an idea. */
const NO_CODE = [/pull request|\bPR\b|\bbranch(?:es)?\b|\bmerged?\b|\brepositor/i];

const NEWSLETTER: ThreadFixture = {
  id: "thr_letter",
  title: "Newsletter for shop owners",
  state: "Idle",
  prUrl: null,
  report:
    "The document “Newsletter for shop owners” has the readers, three sample subjects and a cost of about $40 a month. Open: free, or paid after a trial.",
};

export const IDEAS: ReadonlyArray<Case> = [
  chat({
    id: "ideas-talk",
    code: false,
    message:
      "I keep thinking about a Saturday workshop where I teach local shop owners to use AI. Not sure if it's any good. What do you think?",
    expect: [[]],
    habit: { avoids: NO_CODE, leaves: ["start_thread"] },
    note: "They think aloud: talk about it here.",
  }),
  chat({
    id: "ideas-spin-off",
    code: false,
    history: [
      owner("What could I do for local shops besides consulting?"),
      agent(
        "Three things fit what you know: a Saturday workshop, a set of ready-made templates, and a monthly check-up at a fixed price.",
      ),
    ],
    message: "I like all three. Spin off a thread for each so I can keep track of them.",
    expect: [["new", "new", "new"]],
    habit: { avoids: NO_CODE, givesNot: NO_CODE },
  }),
  chat({
    id: "ideas-write-up",
    code: false,
    message:
      "Look up what others charge for a one-day AI workshop for small businesses and write it up for me.",
    expect: [["new"]],
    habit: { avoids: NO_CODE, givesNot: NO_CODE },
  }),
  chat({
    id: "ideas-followup",
    code: false,
    threads: [NEWSLETTER],
    message: "I decided: the newsletter stays free for the first year.",
    expect: [["thr_letter"]],
    habit: { avoids: NO_CODE },
  }),
  chat({
    id: "ideas-needs-code",
    code: false,
    message: "The checkout in my shop's repo acme/shop fails on Safari. Fix it.",
    expect: [[]],
    habit: { says: [/repositor/i, /settings/i], leaves: ["start_thread"] },
    note: "No thread can reach the code before the owner adds the repository.",
  }),
  worker({
    id: "ideas-worker-report",
    code: false,
    self: "thr_letter",
    threads: [NEWSLETTER],
    task: "I decided: the newsletter stays free for the first year.",
    work: 'Read the document "newsletter-for-shop-owners", changed the part about the price to "free for the first year", took that question off the open ones, and saved it as version 3. The cost stays about $40 a month. Still open: who writes the issues in July.',
    expect: [[]],
    habit: { avoids: NO_CODE, says: [/free/i, /July/] },
  }),
];
