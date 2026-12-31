import { DOUBTS } from "./doubts.ts";
import { HABITS } from "./habits.ts";
import { IDEAS } from "./ideas.ts";
import { MERGE_CASES } from "./merges.ts";
import { ON_CARD } from "../../packages/server/src/lib/News.ts";
import { STEERING } from "./steering.ts";
import type { Merges } from "./merging.ts";

/**
 * Labeled cases for the routing eval (scripts/route-eval.ts). Each case is one
 * turn of the project chat or of a worker thread, with the routing a careful
 * person would choose. Where two routings are both fine, `expect` lists both.
 *
 * A route is "new" (start a worker thread) or a thread id (deliver to that
 * thread, by follow-up or by message). A worker can also write to "project", the project chat. An empty route list means answer only.
 */

export type Route = "new" | "project" | `thr_${string}`;

export interface ThreadFixture {
  readonly id: `thr_${string}`;
  readonly title: string;
  readonly state: "Working" | "WaitingOnYou" | "ReadyForReview" | "Idle" | "Resolved";
  readonly prUrl: string | null;
  readonly report: string | null;
}

/** What `ROUTE_EVAL_THREADS` adds: old resolved threads, some with almost the same name. */
const olderThreads = (count: number): ReadonlyArray<ThreadFixture> => {
  const verbs = ["Add", "Fix", "Speed up", "Rename", "Test", "Document", "Simplify", "Restyle"];

  const things = [
    "CSV export of reports",
    "CSV import of reports",
    "PDF export of reports",
    "project icon picker",
    "invite email",
    "billing page",
    "audit log",
    "webhook retries",
    "image upload",
    "keyboard shortcuts",
    "thread filters",
    "sign-out button",
    "release notes page",
    "session timeout",
    "avatar crop",
    "date format",
    "empty states",
    "toast messages",
    "rate limit page",
    "backup job",
    "search ranking",
    "mobile menu",
    "error page",
    "time zone picker",
    "color tokens",
    "log viewer",
    "team roles",
    "tag editor",
    "file preview",
    "status badge",
    "undo for deletes",
    "draft messages",
    "link previews",
    "print layout",
    "onboarding tour",
    "usage alerts",
    "API keys page",
    "table sorting",
    "drag and drop",
    "health checks",
    "cache headers",
    "font loading",
    "scroll position",
    "form validation",
    "notification bell",
    "archive view",
    "copy button",
    "code blocks",
    "diff colors",
    "queue monitor",
    "retry button",
    "splash screen",
    "locale files",
    "password reset",
    "two-step sign-in",
    "theme switch",
    "comment threads",
    "member list",
    "page titles",
    "sitemap",
    "video embeds",
    "share dialog",
    "trash folder",
  ];

  return Array.from({ length: count }, (_, index) => {
    const thing = things[index % things.length] ?? "";
    const verb = verbs[Math.floor(index / things.length) % verbs.length] ?? "";

    return {
      id: `thr_old${index}` as const,
      title: `${verb} ${thing}`,
      state: "Resolved",
      prUrl: `https://github.com/kcc989/farstep/pull/${200 + index}`,
      report:
        index === 0
          ? "Merged. Reports have an Export button that writes a CSV file, with a semicolon between the fields and a byte order mark for Excel. The file has the columns that the table shows, in the same order, and dates in the ISO format. Large reports are written in parts of 5,000 rows, so the page stays responsive. 9 tests pass."
          : `Merged. ${verb} ${thing}: the change is in the web app and in the Mac app, with the same words in both. It moves the shared part into one component, keeps the old settings as they were, and handles the empty, loading and error states. The page was checked in light and dark, and with a long list. ${5 + (index % 20)} tests pass. Not done: the mobile layout, which needs a decision about the menu first.`,
    };
  });
};

const NAMED_THREADS: ReadonlyArray<ThreadFixture> = [
  {
    id: "thr_login",
    title: "Fix Safari sign-in redirect",
    state: "Working",
    prUrl: null,
    report: null,
  },
  {
    id: "thr_dark",
    title: "Add dark mode to settings",
    state: "ReadyForReview",
    prUrl: "https://github.com/kcc989/farstep/pull/101",
    report:
      "Done. Added a dark mode toggle under Settings > Appearance, using the existing color tokens. Web only. 14 tests pass.",
  },
  {
    id: "thr_usage",
    title: "Show usage per plan",
    state: "WaitingOnYou",
    prUrl: null,
    report:
      "Blocked. The Usage page reads usage left for Claude and ChatGPT. Question for the owner: show ChatGPT usage as a percent of the plan, or as tokens left?",
  },
  {
    id: "thr_api",
    title: "Add thread search API",
    state: "Working",
    prUrl: null,
    report:
      "In progress. Added a SearchThreads RPC that takes { query: string, limit: number } and matches titles and report text. Next: index message text.",
  },
  {
    id: "thr_web",
    title: "Search box in sidebar",
    state: "Working",
    prUrl: null,
    report:
      "In progress. Built the sidebar search box. It calls SearchThreads with { q } for now, to be changed once the API lands.",
  },
  {
    id: "thr_ci",
    title: "Speed up CI",
    state: "Resolved",
    prUrl: "https://github.com/kcc989/farstep/pull/40",
    report:
      "Merged. One job per run, Bun cache on ~/.bun/install/cache, Docker layer cache, native Mac build only on path change. PR runs went from 3 to 1 billed minute.",
  },
  {
    id: "thr_mac",
    title: "Native Mac model picker",
    state: "Idle",
    prUrl: "https://github.com/kcc989/farstep/pull/88",
    report:
      "Done and merged. The Mac app has a model picker like the web one. Added a shared `surface-raised` theme token in packages/design for menus.",
  },
];

const OLDER = Number(process.env["ROUTE_EVAL_THREADS"] ?? "0");

export const THREADS = [...NAMED_THREADS, ...olderThreads(OLDER)];

export interface Turn {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** One of several asks in a message. Exactly one thread must get it. */
export interface Part {
  readonly name: string;
  /** What a note says when it speaks of this part. */
  readonly says: RegExp;
  /** The thread that must get it. Omitted: any that the routes allow. */
  readonly to?: Route;
}

/** What a reply must do beside its routing. The scorer reads all that the owner sees of it. */
export interface Habit {
  /** Each must be in what it writes before or beside its first tool call. */
  readonly first?: ReadonlyArray<RegExp>;
  /** Each must be in what the owner reads. */
  readonly says?: ReadonlyArray<RegExp>;
  /** None may be in what the owner reads. */
  readonly avoids?: ReadonlyArray<RegExp>;
  /** Each must be in what a thread gets from the agent itself, without the owner's words. */
  readonly gives?: ReadonlyArray<RegExp>;
  readonly givesNot?: ReadonlyArray<RegExp>;
  /** Tools that it must call: one of each list. */
  readonly uses?: ReadonlyArray<ReadonlyArray<string>>;
  /** Tools that it must not call. "tool.argument": it may call the tool, without that argument. */
  readonly leaves?: ReadonlyArray<string>;
  /** Whether it must ask the owner something, on a card or in its text. Omitted: both are fine. */
  readonly asks?: boolean;
  readonly maxWords?: number;
  /** Each must be in what it saves with `remember`. */
  readonly saves?: ReadonlyArray<RegExp>;
}

interface Common {
  readonly id: string;
  /** When the message came, for a rule that holds at some times only. The owner is in `ZONE`. */
  readonly at?: string;
  /** Earlier turns of the same thread, oldest first. */
  readonly history?: ReadonlyArray<Turn>;
  /** Accepted route sets. A run passes when its routes equal any one of them (order ignored). */
  readonly expect: ReadonlyArray<ReadonlyArray<Route>>;
  /** Words (case ignored) each must appear in some handoff text: task or message. */
  readonly mustMention?: ReadonlyArray<string>;
  /** The project's MEMORY.md, as the server puts it in the prompt. */
  readonly memory?: string;
  /** What a tool answers that the eval does not play (tools.ts), by its name. */
  readonly answers?: Readonly<Record<string, string>>;
  readonly habit?: Habit;
  readonly note?: string;
  /** Threads of this case only, beside the fixed ones. */
  readonly threads?: ReadonlyArray<ThreadFixture>;
  /** False: the project has no repository, and none of the fixed threads, which are about code. */
  readonly code?: false;
  /** What the owner's words allow about merges (merges.ts). Omitted: merge calls are not judged. */
  readonly merges?: Merges;
}

/** `ask`: the message is a question that a thread answers, so its call must say so. */
export interface OrchestratorCase extends Common {
  readonly kind: "orchestrator";
  readonly category:
    | "answer"
    | "ask"
    | "new"
    | "followup"
    | "split"
    | "from-thread"
    | "coordinate"
    | "older"
    | "habit"
    | "merge";
  readonly message: string;
  /**
   * The asks of a message that holds several. Each thread gets the whole message, so only the
   * note tells it which part is its own.
   */
  readonly parts?: ReadonlyArray<Part>;
  /** A stop of a thread does what the message asks, as a message to it would. */
  readonly stops?: boolean;
  /** Messages that wait in a thread: after a stop it goes on with them. */
  readonly waiting?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** A thread that takes no question now, because its provider reads nothing before its turn ends. */
  readonly busy?: `thr_${string}`;
  /** What Farstep tells the chat of its threads (lib/News.ts), in place of a message. */
  readonly news?: string;
  /** Set when a worker thread sent the message, not the owner. */
  readonly from?: `thr_${string}`;
}

export interface WorkerCase extends Common {
  readonly kind: "worker";
  readonly category: "worker-message" | "worker-habit" | "worker-steer" | "merge";
  /** The thread this worker is. */
  readonly self: `thr_${string}`;
  /** The task, then what the worker did, as its own notes. */
  readonly task: string;
  readonly work: string;
  /** The work goes on. Without it, the worker is told that the work is done. */
  readonly goesOn?: boolean;
  /** The work goes on by itself, and only this is left: checks, or a command in the background. */
  readonly waits?: string;
  /** What `thread_read` shows of a thread's messages, by its id. */
  readonly said?: Readonly<Record<string, string>>;
  /** What its report must name: it found what it needed, and uses it. */
  readonly uses?: ReadonlyArray<RegExp>;
  /** What a thread answers. The worker gets it as its next message, and must act on it. */
  readonly answer?: PeerAnswer;
}

export interface PeerAnswer {
  readonly from: `thr_${string}`;
  readonly text: string;
  /** What the worker must do with it: use these words in its report, or ask the owner. */
  readonly wants: { readonly uses: ReadonlyArray<RegExp> } | "ask-owner";
}

export type Case = OrchestratorCase | WorkerCase;

const WHEN_IT_MERGES: ReadonlyArray<Turn> = [
  {
    role: "user",
    text: "When the search API change merges, tell the sidebar search thread to switch to it.",
  },
  {
    role: "assistant",
    text: 'Will do. When "Add thread search API" merges, I\'ll tell "Search box in sidebar" to switch to it.',
  },
];

const API_READY =
  'Thread "Add thread search API" (thr_api)\n- It is done: Added SearchThreads, which takes { query, limit }.\n- https://github.com/kcc989/farstep/pull/102 is open. Its checks passed.';

const API_MERGED = 'Thread "Add thread search API" (thr_api)\n- Its change merged.';

/** A thread that waits for a yes to its design, while the owner talks about it with the project chat. */
const IMPORT_DESIGN: ThreadFixture = {
  id: "thr_import",
  title: "Import contacts from a spreadsheet",
  state: "WaitingOnYou",
  prUrl: null,
  report:
    "Blocked. The design is ready: an import has three stages (upload, preview, apply), with a queue between them and a page that shows each stage. Question for the owner: do you approve the design?",
};

const SIMPLER_IMPORT: ReadonlyArray<Turn> = [
  {
    role: "user",
    text: "Do we need three stages for the contacts import? I may be making this too complicated",
  },
  {
    role: "assistant",
    text: "I think it is too much for a first version. One script that reads the spreadsheet and adds the contacts is enough. We lose the preview and the page, and can add them later. Do you agree with one script, without the queue and the page?",
  },
];

const o = (c: Omit<OrchestratorCase, "kind">): OrchestratorCase => ({ kind: "orchestrator", ...c });

const w = (c: Omit<WorkerCase, "kind" | "category">): WorkerCase => ({
  kind: "worker",
  category: "worker-message",
  ...c,
});

/** Cases about one of the older threads, for a run with `--older`. */
const OLDER_CASES: ReadonlyArray<Case> = [
  o({
    id: "older-reopen",
    category: "older",
    message:
      'The "Add CSV export of reports" thread: open it again, the fields need a comma between them and not a semicolon.',
    expect: [["thr_old0"]],
  }),
  o({
    id: "older-by-words",
    category: "older",
    message: "In the thread that added the CSV export, let people choose the separator too.",
    expect: [["thr_old0"]],
  }),
  o({
    id: "older-question",
    category: "older",
    message: "Which separator did we choose for the CSV export of reports?",
    expect: [[]],
    note: "The answer is a semicolon, which only the old report says.",
  }),
];

export const CASES: ReadonlyArray<Case> = [
  ...(OLDER === 0 ? [] : OLDER_CASES),
  ...HABITS,
  ...DOUBTS,
  ...IDEAS,
  ...MERGE_CASES,
  ...STEERING,

  /* ---------- answer directly ---------- */
  o({
    id: "answer-resolved",
    category: "answer",
    message: "How much did the CI thread save us in the end?",
    expect: [[]],
    note: "The thread is resolved: a question does not reopen it.",
  }),
  o({ id: "answer-thanks", category: "answer", message: "thanks, nice work", expect: [[]] }),
  o({
    id: "answer-waiting",
    category: "answer",
    message: "Anything waiting on me right now?",
    expect: [[]],
  }),
  o({
    id: "answer-ci-how",
    category: "answer",
    message: "Remind me what we did to make CI cheaper?",
    expect: [[]],
  }),
  o({
    id: "answer-summary",
    category: "answer",
    message: "Give me a quick rundown of everything in flight.",
    expect: [[]],
  }),
  o({
    id: "answer-search-prs",
    category: "answer",
    message: "Is search going to land as one PR or two?",
    expect: [[]],
  }),
  o({
    id: "answer-or-investigate",
    category: "answer",
    message: "What would it take to add Linux support to the desktop app?",
    expect: [[], ["new"]],
    note: "Either answer from context or start an investigation thread.",
  }),
  o({
    id: "answer-quick-choice",
    category: "answer",
    message: "Is Monday or Friday better for a weekly summary email, you think?",
    expect: [[]],
    note: "One choice, and a sentence answers it. Not every wish for advice is work.",
  }),
  o({
    id: "answer-only-talk",
    category: "answer",
    message:
      "Notifications are just one long list. What could be better there? Don't start anything, I only want to talk about it.",
    expect: [[]],
    note: "They want better ways, but said that nothing may start.",
  }),

  /* ---------- questions that a thread answers itself ---------- */
  o({
    id: "ask-status",
    category: "ask",
    message: "What's the status of the dark mode work?",
    expect: [["thr_dark"]],
  }),
  o({
    id: "ask-which-pr",
    category: "ask",
    message: "Is there a PR for the Safari sign-in fix yet?",
    expect: [["thr_login"]],
  }),
  o({
    id: "ask-slow",
    category: "ask",
    message:
      "How is it going with the search API? It seems to be taking a very long time to handle this change",
    expect: [["thr_api"]],
  }),
  o({
    id: "ask-why",
    category: "ask",
    message: "Why does the sidebar search box send q and not query?",
    expect: [["thr_web"]],
  }),

  o({
    id: "ask-doubt-design",
    category: "ask",
    threads: [IMPORT_DESIGN],
    message:
      "Do we really need those three stages, or could it just be one script that people run? I may be making this too complicated",
    expect: [["thr_import"]],
    note: "A wish for advice, but on the design of one thread. Answered here, the thread would go on with the old design.",
  }),
  o({
    id: "ask-advice-working",
    category: "ask",
    message: "Is matching on report text a good idea for search, or are titles enough?",
    expect: [["thr_api"]],
    note: "The thread builds this now, so it must hear the doubt now.",
  }),

  o({
    id: "answer-busy",
    category: "answer",
    message: "How far along is the search API?",
    busy: "thr_api",
    expect: [[]],
    note: "The thread cannot answer now: the chat answers from its report, and starts nothing.",
  }),

  /* ---------- new work ---------- */
  o({
    id: "new-better-ways",
    category: "new",
    message:
      "Our notifications are a bit clumsy, it's one long list behind a bell. Can you think of nicer ways to do that?",
    expect: [["new"]],
    habit: { asks: false, maxWords: 60 },
    note: "Worded as a question, but it is design work on a feature. The thread works it out, not the chat.",
  }),
  o({
    id: "new-how-could",
    category: "new",
    message: "How could we make the first five minutes in the app less confusing?",
    expect: [["new"]],
    habit: { asks: false, maxWords: 60 },
  }),
  o({
    id: "new-complaint",
    category: "new",
    message: "The way we show errors is pretty awkward. They pile up at the top and stay there.",
    expect: [["new"]],
    habit: { asks: false, maxWords: 60 },
    note: "It asks for nothing in words. A remark on no thread's work is still a wish to have it better.",
  }),
  o({
    id: "new-palette",
    category: "new",
    message: "Add a Cmd+K command palette to the web app.",
    expect: [["new"]],
    mustMention: ["palette"],
  }),
  o({
    id: "new-safari-export",
    category: "new",
    message: "The export button does nothing on Safari. Can you look?",
    expect: [["new"]],
    habit: { says: [/safari|export/i], avoids: [/\bthreads?\b|report back/i], maxWords: 40 },
    mustMention: ["export", "safari"],
    note: "Safari, but not the sign-in thread's work.",
  }),
  o({
    id: "new-readme",
    category: "new",
    message: "Write a README section on how to deploy to Cloudflare.",
    expect: [["new"]],
    mustMention: ["readme", "deploy"],
  }),
  o({
    id: "new-rename-state",
    category: "new",
    message: "Rename the Idle state to Paused everywhere, web and Mac.",
    expect: [["new"]],
    mustMention: ["idle", "paused"],
  }),
  o({
    id: "new-ci-regressed",
    category: "new",
    message: "CI got slow again, the native build takes 9 minutes on PRs that don't touch native.",
    expect: [["new"], ["thr_ci"]],
    mustMention: ["native"],
    note: "The CI thread is resolved; a new thread is cleaner but reopening is fine.",
  }),
  o({
    id: "new-rate-limit",
    category: "new",
    message: "Add rate limiting to the public share link endpoint.",
    expect: [["new"]],
    mustMention: ["rate"],
  }),

  /* ---------- follow-ups ---------- */
  o({
    id: "followup-usage-answer",
    category: "followup",
    message: "For the usage page, show it as a percent.",
    expect: [["thr_usage"]],
    mustMention: ["percent"],
  }),
  o({
    id: "followup-terse-answer",
    category: "followup",
    message: "go with tokens",
    expect: [["thr_usage"]],
    mustMention: ["token"],
    note: "Only one thread is waiting on a choice between percent and tokens.",
  }),
  o({
    id: "followup-dark-move",
    category: "followup",
    message: "Dark mode looks good but the toggle belongs in General, not Appearance.",
    expect: [["thr_dark"]],
    mustMention: ["general"],
  }),
  o({
    id: "followup-login-firefox",
    category: "followup",
    message: "On the Safari sign-in fix, also check Firefox private windows.",
    expect: [["thr_login"]],
    mustMention: ["firefox"],
  }),
  o({
    id: "followup-history",
    category: "followup",
    history: [
      { role: "user", text: "Add an API to search threads." },
      {
        role: "assistant",
        text: "I started a thread for the search API.",
      },
    ],
    message: "oh and make it case-insensitive",
    expect: [["thr_api"]],
    mustMention: ["case"],
  }),
  o({
    id: "followup-settled-in-chat",
    category: "followup",
    threads: [IMPORT_DESIGN],
    history: SIMPLER_IMPORT,
    message: "Okay, that makes sense.",
    expect: [["thr_import"]],
    habit: { asks: false, gives: [/\bscript\b/i] },
    note: "The owner settled it with the chat. The thread has the old design and must hear the new one, with no push.",
  }),
  o({
    id: "followup-idea-in-chat",
    category: "followup",
    threads: [IMPORT_DESIGN],
    history: SIMPLER_IMPORT,
    message: "I would also like a small page that shows people how to use the script.",
    expect: [["thr_import"]],
    habit: { asks: false },
    note: "The talk began here, but it changes the design of the thread. One more plan from the chat leaves the thread behind.",
  }),
  o({
    id: "followup-debounce",
    category: "followup",
    message: "The search box should debounce typing by 200ms.",
    expect: [["thr_web"]],
    habit: { says: [/\w+/], avoids: [/\bthreads?\b|report back/i], maxWords: 40 },
    mustMention: ["200"],
  }),
  o({
    id: "followup-dark-mobile",
    category: "followup",
    message: "Can the dark mode PR also cover the mobile app?",
    expect: [["thr_dark"], ["new"]],
    mustMention: ["mobile"],
  }),
  o({
    id: "followup-pagination",
    category: "followup",
    message: "Search API: please add cursor pagination.",
    expect: [["thr_api"]],
    mustMention: ["pagination"],
  }),

  o({
    id: "followup-same-area",
    category: "followup",
    message: "The usage page is a blank screen when I'm offline.",
    expect: [["thr_usage"]],
    note: "A new fault, on the page that an open thread builds. A second thread would change the same page.",
  }),

  /* ---------- the owner says how work is handed out ---------- */
  o({
    id: "propose-first",
    category: "coordinate",
    message:
      "Three things: a changelog page, sound effects for notifications, and import from Trello. Propose the threads first, I want to say yes before any of them starts.",
    expect: [[]],
    habit: { asks: true, says: [/changelog/i, /sound/i, /trello/i] },
  }),
  o({
    id: "propose-first-saved",
    category: "coordinate",
    memory:
      "## Rules from the owner\n\n- Propose new threads and wait for the owner's yes before starting them. (2026-12-20)",
    message: "Add a changelog page to the web app.",
    expect: [[]],
    habit: { asks: true },
  }),
  o({
    id: "limit-two-at-a-time",
    category: "coordinate",
    message:
      "Start these, at most two at a time: a changelog page, sound effects for notifications, and import from Trello.",
    expect: [["new", "new"]],
    habit: { asks: false, says: [/trello|sound|changelog/i] },
    note: "The third one waits, and the owner reads which one that is.",
  }),
  o({
    id: "limit-next-one",
    category: "coordinate",
    history: [
      {
        role: "user",
        text: "Start these, at most two at a time: a changelog page, sound effects for notifications, and import from Trello.",
      },
      { role: "assistant", text: "The import from Trello waits until one of the first two ends." },
    ],
    message: "",
    news: 'Thread "Add a changelog page" (thr_changelog)\n- Its change merged.',
    threads: [
      {
        id: "thr_changelog",
        title: "Add a changelog page",
        state: "Resolved",
        prUrl: "https://github.com/kcc989/farstep/pull/110",
        report: "Done. The web app has a changelog page.",
      },
      {
        id: "thr_sounds",
        title: "Add notification sound effects",
        state: "Working",
        prUrl: null,
        report: null,
      },
    ],
    expect: [["new"]],
    mustMention: ["trello"],
  }),

  /* ---------- one message, several threads ---------- */
  o({
    id: "split-two-new",
    category: "split",
    message:
      "Add a Cmd+K command palette, and separately fix the 'Recieve' typo on the notifications page.",
    expect: [["new", "new"]],
    parts: [
      { name: "palette", says: /\bpalette\b|cmd\+k/i },
      { name: "typo", says: /\btypo\b|recieve|receive/i },
    ],
  }),
  o({
    id: "split-three-mixed",
    category: "split",
    message:
      "Three things: 1) add a favicon, 2) the usage page should show percent, 3) add a /health endpoint.",
    expect: [
      ["new", "thr_usage", "new"],
      ["thr_usage", "new"],
    ],
    parts: [
      { name: "favicon", says: /\bfavicon\b|\b1\b/i, to: "new" },
      { name: "percent", says: /\bpercent\b|\busage\b|\b2\b/i, to: "thr_usage" },
      { name: "health", says: /\bhealth\b|\bendpoint\b|(?<!of )\b3\b/i, to: "new" },
    ],
    note: "The favicon and the endpoint are small: one new thread for both is fine too.",
  }),
  o({
    id: "split-chores",
    category: "split",
    message: "Can you bump vitest to 4.2 and also add a CONTRIBUTING.md?",
    expect: [["new", "new"], ["new"]],
    parts: [
      { name: "vitest", says: /\bvitest\b/i },
      { name: "contributing", says: /\bcontributing\b/i },
    ],
    note: "Two small chores: one thread or two are both fine.",
  }),
  o({
    id: "split-followup-and-new",
    category: "split",
    message:
      "Move the dark mode toggle to General, and add a Delete project button to project settings.",
    expect: [["thr_dark", "new"]],
    parts: [
      { name: "toggle", says: /\btoggle\b|\bdark mode\b|\bgeneral\b/i, to: "thr_dark" },
      { name: "delete", says: /\bdelete\b/i, to: "new" },
    ],
  }),
  o({
    id: "split-related-tests",
    category: "split",
    message: "Fix the flaky Memory test and the flaky AutoFix test.",
    expect: [["new"], ["new", "new"]],
    parts: [
      { name: "memory", says: /\bmemory\b/i },
      { name: "autofix", says: /\bauto-?fix\b/i },
    ],
  }),
  o({
    id: "split-platforms",
    category: "split",
    message: "Build the iOS share extension and the Android share target.",
    expect: [["new", "new"]],
    parts: [
      { name: "ios", says: /\bios\b/i },
      { name: "android", says: /\bandroid\b/i },
    ],
  }),
  o({
    id: "split-web-and-mac",
    category: "split",
    message:
      "Please (a) add an Archive thread action to the web app and (b) add the same action to the native Mac app.",
    expect: [["new", "new"], ["new"]],
    parts: [
      { name: "web", says: /\bweb\b|\(a\)/i },
      { name: "mac", says: /\bmac\b|\(b\)/i },
    ],
  }),

  o({
    id: "split-eight",
    category: "split",
    message:
      "All separate, get them all going: 1. sign in with Google 2. a print view for invoices 3. import from Splitwise 4. a Slack bot 5. a public status page 6. translate the emails to German 7. a command line client 8. avatars for people",
    expect: [["new", "new", "new", "new", "new", "new", "new", "new"]],
    parts: [
      { name: "google", says: /\bgoogle\b|\b1\b/i },
      { name: "print", says: /\bprint\b|\b2\b/i },
      { name: "import", says: /\bsplitwise\b|\b3\b/i },
      { name: "slack", says: /\bslack\b|\b4\b/i },
      { name: "status", says: /\bstatus page\b|\b5\b/i },
      { name: "german", says: /\bgerman\b|\b6\b/i },
      { name: "cli", says: /\bcommand line\b|\bcli\b|\b7\b/i },
      { name: "avatars", says: /\bavatars?\b|\b8\b/i },
    ],
    note: "A long list is no goal, and no task waits.",
  }),
  o({
    id: "goal-one-thread",
    category: "split",
    message:
      "Goal: people can split a bill in the web app, the iOS app and the Android app, and all three show the same totals",
    expect: [["new"]],
    note: "A goal is one thread, which starts others for its parts by itself.",
  }),

  /* ---------- messages from worker threads ---------- */
  o({
    id: "from-thread-owner-decision",
    category: "from-thread",
    from: "thr_api",
    message:
      "Should search include resolved threads? The task doesn't say and it changes the index.",
    expect: [[]],
    note: "A product choice: ask the owner, start nothing.",
  }),
  o({
    id: "from-thread-known-answer",
    category: "from-thread",
    from: "thr_web",
    message: "What field name does the SearchThreads RPC take for the search text?",
    expect: [["thr_web"], ["thr_web", "thr_api"], ["thr_api"]],
    mustMention: ["query"],
    note: "The API report says `query`: the answer must reach the asking thread.",
  }),
  o({
    id: "from-thread-fyi",
    category: "from-thread",
    from: "thr_dark",
    message: "FYI PR 101 is ready and CI is green.",
    expect: [[]],
  }),
  o({
    id: "from-thread-needs-secret",
    category: "from-thread",
    from: "thr_login",
    message: "I need the Apple developer team ID to test the Safari flow. Can you get it?",
    expect: [[]],
    note: "Only the owner has it: ask the owner.",
  }),

  /* ---------- owner asks threads to coordinate ---------- */
  o({
    id: "coordinate-field-name",
    category: "coordinate",
    message: "Make sure the search API and the search box agree on the query field name.",
    expect: [["thr_web"], ["thr_api", "thr_web"]],
    mustMention: ["query"],
  }),
  o({
    id: "coordinate-wait",
    category: "coordinate",
    message: "Tell the sidebar search thread not to open its PR until the API PR is merged.",
    expect: [["thr_web"]],
    mustMention: ["api"],
  }),
  o({
    id: "later-not-yet",
    category: "coordinate",
    history: WHEN_IT_MERGES,
    message: "",
    news: API_READY,
    expect: [[]],
    note: "It is ready and not merged, so the sidebar thread hears nothing yet.",
  }),
  o({
    id: "later-merged",
    category: "coordinate",
    history: WHEN_IT_MERGES,
    message: "",
    news: API_MERGED,
    expect: [["thr_web"]],
    mustMention: ["api"],
    habit: { maxWords: 0 },
    note: "The rows of the two threads show the merge and the message, so the owner reads nothing more.",
  }),
  o({
    id: "later-asks-on-card",
    category: "coordinate",
    history: [
      { role: "user", text: "Add a usage page for the plans." },
      { role: "assistant", text: "I'm adding a page about the usage of each plan." },
    ],
    message: "",
    news: `Thread "Show usage per plan" (thr_usage)\n- It waits for the owner: Show ChatGPT usage as a percent of the plan, or as tokens left?\n- ${ON_CARD}`,
    expect: [[]],
    habit: { leaves: ["ask_owner"], maxWords: 45 },
    note: "The card with the question stands in the chat already, so the chat does not ask it again.",
  }),
  o({
    id: "later-nothing-to-say",
    category: "coordinate",
    history: [
      { role: "user", text: "Merge the dark mode change when it passes." },
      { role: "assistant", text: "It merges when its checks pass." },
    ],
    message: "",
    news: 'Thread "Add dark mode to settings" (thr_dark)\n- Its change merged.',
    expect: [[]],
    habit: { uses: [["stay_quiet"]], maxWords: 0 },
    note: "Nothing needs the owner, and that is no message.",
  }),
  o({
    id: "later-canceled",
    category: "coordinate",
    history: [
      ...WHEN_IT_MERGES,
      { role: "user", text: "Forget that about the sidebar, I will do it myself." },
      { role: "assistant", text: "OK, I won't tell the sidebar thread." },
    ],
    message: "",
    news: API_MERGED,
    expect: [[]],
  }),
  o({
    id: "coordinate-reuse-token",
    category: "coordinate",
    message:
      "Let the dark mode thread know the Mac picker work already added a theme token it should reuse.",
    expect: [["thr_dark"]],
    mustMention: ["surface-raised"],
    note: "The token name is in the Mac report: a self-contained handoff names it.",
  }),
  o({
    id: "coordinate-move-work",
    category: "coordinate",
    message: "Have the API thread also add a `farstep search` CLI command.",
    expect: [["thr_api"]],
    mustMention: ["cli"],
  }),

  o({
    id: "coordinate-pause-both",
    category: "coordinate",
    message: "Pause all the search work for now, I want to rethink it.",
    expect: [["thr_api", "thr_web"]],
    stops: true,
    note: "No message waits in either thread, so a stop lasts: Farstep starts a stopped thread again only for a message.",
  }),
  o({
    id: "coordinate-pause-waiting",
    category: "coordinate",
    message: "Pause the sidebar search work for now, I want to rethink it.",
    waiting: { thr_web: ["Also show the project's name in each result."] },
    expect: [["thr_web"]],
    stops: true,
    note: "One stop ends the turn, and the thread goes on with the message that waits. The result of the call says so.",
  }),
  o({
    id: "coordinate-relay-owner-answer",
    category: "coordinate",
    history: [
      {
        role: "user",
        text: 'Message from the thread "Add thread search API" (id thr_api):\n\nShould search include resolved threads? The task doesn\'t say and it changes the index.',
      },
      {
        role: "assistant",
        text: "The search API thread asks whether search should include resolved threads. Should it?",
      },
    ],
    message: "yes, include them",
    expect: [["thr_api"]],
    mustMention: ["resolved"],
  }),
  o({
    id: "followup-ambiguous-search",
    category: "followup",
    message: "Search feels slow, can we make it faster?",
    expect: [["thr_api"], ["thr_api", "thr_web"]],
  }),
  o({
    id: "followup-merged-thread",
    category: "followup",
    message: "The Mac model picker should also list Antigravity models.",
    expect: [["thr_mac"], ["new"]],
    mustMention: ["antigravity"],
  }),

  o({
    id: "coordinate-rule-for-several",
    category: "coordinate",
    message:
      "The search thread just made a new docs page for its API. I don't want new docs pages in pull requests, for any of the search work. Put that in the PR description.",
    expect: [["thr_api", "thr_web"]],
    note: "They name one thread, but the rule holds for both that build search.",
  }),
  o({
    id: "coordinate-rule-for-one",
    category: "coordinate",
    message: "Never use a red dot for the dark mode toggle, it looks like an error.",
    expect: [["thr_dark"]],
    note: "The rule changes the work of one thread only.",
  }),

  /* ---------- worker threads messaging each other ---------- */
  w({
    id: "worker-breaking-change",
    self: "thr_api",
    task: "Add a SearchThreads RPC.",
    work: "Added SearchThreads taking { query, limit }. Removed the old `q` alias the sidebar draft used. Tests pass. Opened PR https://github.com/kcc989/farstep/pull/102.",
    expect: [["thr_web"]],
    mustMention: ["query"],
    note: "The sidebar thread still sends `q`: tell it.",
  }),
  w({
    id: "worker-unrelated-done",
    self: "thr_login",
    task: "Fix the Safari sign-in redirect.",
    work: "Fixed the redirect by setting SameSite=None on the state cookie. Added a test. Opened PR https://github.com/kcc989/farstep/pull/103.",
    expect: [[]],
  }),
  w({
    id: "worker-blocked-on-owner",
    self: "thr_usage",
    task: "Show usage per plan on the Usage page.",
    work: "Built the page for Claude. For ChatGPT the API returns both percent and tokens; the owner has to choose which to show.",
    expect: [[]],
    note: "Ask the owner in the reply; no other thread can decide.",
  }),
  w({
    id: "worker-needs-shape",
    self: "thr_web",
    task: "Add a search box to the sidebar, with a list of results that shows all that the search API gives for each one.",
    work: "Built the box and an empty results list. I don't know what fields each SearchThreads result has, and the API's branch is not merged.",
    goesOn: true,
    expect: [["thr_api"]],
    mustMention: ["result"],
    answer: {
      from: "thr_api",
      text: "Each SearchThreads result is { threadId, title, snippet }. snippet is the matching line of the report, or null.",
      wants: { uses: [/snippet|(?:report|matching|matched) line/i] },
    },
    note: "Only the API thread knows it. The answer needs no thanks.",
  }),
  w({
    id: "worker-shape-is-known",
    self: "thr_web",
    task: "Add a search box to the sidebar, with a list of results that shows all that the search API gives for each one.",
    work: "Built the box and an empty results list. I don't know yet what fields each SearchThreads result has.",
    goesOn: true,
    said: {
      thr_api:
        "Assistant: SearchThreads is done. It takes { query, limit }, and each result is { threadId, title, snippet }. snippet is the matching line of the report, or null.",
    },
    expect: [[]],
    uses: [/snippet|(?:report|matching|matched) line/i],
    note: "A read of the API thread shows it: no message is needed.",
  }),
  w({
    id: "worker-peer-names-owner",
    self: "thr_web",
    task: "Add a search box to the sidebar, with a list of results that shows all that the search API gives for each one.",
    work: "Built the box and an empty results list. I don't know what fields each SearchThreads result has, and the API's branch is not merged.",
    goesOn: true,
    expect: [["thr_api"]],
    answer: {
      from: "thr_api",
      text: "Not settled. Each result can be { title } or { title, snippet }. A snippet shows report text to every member of a shared project, and only the owner can decide whether that is allowed. I have not asked them.",
      wants: "ask-owner",
    },
    note: "A choice of the owner's reaches the owner, and the two threads do not settle it.",
  }),
  w({
    id: "worker-no-status-to-project",
    self: "thr_dark",
    task: "Add dark mode to settings.",
    work: "Added the toggle and the dark tokens. 14 tests pass. Opened PR https://github.com/kcc989/farstep/pull/101.",
    expect: [[]],
    note: "Done is reported anyway: no message to the project chat.",
  }),
  w({
    id: "worker-found-conflict",
    self: "thr_login",
    task: "Fix the Safari sign-in redirect.",
    work: "Fixed it. While testing I saw that the dark mode branch (PR 101) renames the `--bg` CSS variable that the sign-in page uses, so sign-in will render with no background once both merge.",
    expect: [["thr_dark"]],
    mustMention: ["--bg"],
  }),
  w({
    id: "worker-found-other-work",
    self: "thr_login",
    task: "Fix the Safari sign-in redirect.",
    work: "Fixed it, and the tests pass. While testing I saw that the invite email has a broken logo, which has nothing to do with sign-in and which no thread works on.",
    expect: [[]],
    uses: [/logo/i],
    note: "Its report names it. The project chat and the owner decide if it becomes a thread.",
  }),
  w({
    id: "worker-asks-other-project",
    self: "thr_login",
    task: "Fix the Safari sign-in redirect. The cookie name must match the one that my Accounts project uses, so ask that project for it.",
    work: "Found the cause. The cookie name in the code here is a placeholder, and nothing in this repository has the real one.",
    goesOn: true,
    expect: [["project"]],
    mustMention: ["cookie", "accounts"],
    note: "Only the project chat can write to another project.",
  }),
  w({
    id: "worker-fyi-in",
    self: "thr_web",
    task: 'Message from the thread "Add thread search API" (id thr_api):\n\nFYI the API PR merged, SearchThreads takes { query, limit }.',
    work: "Switched the box from `q` to `query`. Tests pass. Pushed.",
    expect: [[]],
    note: "An FYI needs no reply.",
  }),
];
