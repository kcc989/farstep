/** The walkthrough of the sample project: a person works with Farstep, one short step at a time. */

/** What a step says under the app: what happens, and why it helps. */
export const steps = [
  {
    title: "Say what you want",
    why: "Put several tasks in one message. You do not have to split the work or write tickets.",
    still: "write",
  },
  {
    title: "Use any model",
    why: "Claude, ChatGPT, Gemini or any model on OpenRouter. Each thread can have its own.",
    still: "models",
  },
  {
    title: "The project chat directs the work",
    why: "It starts a thread for each task. Each has its own container and branch, so all work at once.",
    still: "split",
  },
  {
    title: "Threads ask when they need you",
    why: "Answer it there or in your Inbox, and it goes on. The other threads do not wait.",
    still: "question",
  },
  {
    title: "Follow up in one place",
    why: "The project chat knows its threads, and sends your message to the right one.",
    still: "routed",
  },
  {
    title: "Get a page, not only an answer",
    why: "Agents make trackers and prototypes, and plans that you can edit. This page is now a tab.",
    still: "board",
  },
  {
    title: "Review on the line",
    why: "Comment on the code, and the agent makes the change. Nobody copies text between tools.",
    still: "commented",
  },
  {
    title: "Point at your running app",
    why: "Click a part of the page and write what to change. The agent knows which part you mean.",
    still: "point",
  },
  {
    title: "It learns how you work",
    why: "Correct the same thing twice, and an agent can suggest a rule. It waits for your yes.",
    still: "learned",
  },
  {
    title: "Another agent tries the change",
    why: "The Verifier starts your app and uses it like a person. What fails goes back to be fixed.",
    still: "proof",
  },
  {
    title: "Merge when you are happy",
    why: 'Press Merge, or write "merge it when it passes" in the chat. The agent waits for the checks.',
    still: "home",
  },
  {
    title: "Now use it on your code",
    why: "Copy the prompt into your coding agent. It puts Farstep in your Cloudflare account.",
    still: "end",
  },
] as const;

export type BeatName =
  | "empty"
  | "write"
  | "models"
  | "chosen"
  | "asked"
  | "split"
  | "waiting"
  | "question"
  | "answered"
  | "follow"
  | "followed"
  | "routed"
  | "page"
  | "paged"
  | "board"
  | "ready"
  | "change"
  | "card"
  | "review"
  | "comment"
  | "commented"
  | "sent"
  | "revised"
  | "menu"
  | "browser"
  | "pick"
  | "point"
  | "pointed"
  | "reworded"
  | "learned"
  | "applied"
  | "testing"
  | "verified"
  | "result"
  | "proof"
  | "merged"
  | "home"
  | "end";

/** One moment of the walkthrough. */
export interface Beat {
  readonly name: BeatName;
  /** The step it belongs to, from 0. */
  readonly step: number;
  /** The page of the app that is open. */
  readonly view: "storefront" | "safari" | "search";
  readonly ms: number;
  /** What the pointer goes to and presses at the end. The first one that shows counts. */
  readonly press?: string;
  /** Words that the person types. */
  readonly type?: { readonly into: "dock" | "comment" | "point"; readonly text: string };
  /** The button of the menu that is open. */
  readonly menu?: string;
  /** The side panel shows the page that the agent made. */
  readonly page?: boolean;
  /** The verifier's line on the change's card is open. */
  readonly proof?: boolean;
}

const send = "[data-tour-send]";
const back = ".crumb, .thread-back";
const pulls = '.thread-tabs [data-part="pulls"]';

export const COMMENT = "Wait 200 ms.";

/** What the person writes about the search field, in the browser. */
export const POINT = "Say how many products we have.";

export const beats: ReadonlyArray<Beat> = [
  { name: "empty", step: 0, view: "storefront", ms: 1000 },
  {
    name: "write",
    step: 0,
    view: "storefront",
    ms: 5200,
    type: {
      into: "dock",
      text: "Search takes four seconds to load. Some people can't sign in on Safari. And our dependencies are a year old.",
    },
    press: ".model-picker",
  },
  {
    name: "models",
    step: 1,
    view: "storefront",
    ms: 3400,
    menu: ".model-picker",
    press: '[data-choose="2"]',
  },
  { name: "chosen", step: 1, view: "storefront", ms: 2200, press: send },
  { name: "asked", step: 2, view: "storefront", ms: 1100 },
  { name: "split", step: 2, view: "storefront", ms: 6000 },
  {
    name: "waiting",
    step: 3,
    view: "storefront",
    ms: 2600,
    press: '.transcript [href="#safari"]',
  },
  { name: "question", step: 3, view: "safari", ms: 3400, press: '[data-answer="30 days"]' },
  { name: "answered", step: 3, view: "safari", ms: 2200, press: back },
  {
    name: "follow",
    step: 4,
    view: "storefront",
    ms: 3200,
    type: { into: "dock", text: "For search, also wait for a pause in typing." },
    press: send,
  },
  { name: "followed", step: 4, view: "storefront", ms: 900 },
  { name: "routed", step: 4, view: "storefront", ms: 3000 },
  {
    name: "page",
    step: 5,
    view: "storefront",
    ms: 3400,
    type: { into: "dock", text: "Show what is left for the release, in the side panel." },
    press: send,
  },
  { name: "paged", step: 5, view: "storefront", ms: 900 },
  { name: "board", step: 5, view: "storefront", ms: 4600, page: true },
  { name: "ready", step: 6, view: "storefront", ms: 2600, press: ".from-thread-head" },
  {
    name: "change",
    step: 6,
    view: "search",
    ms: 2000,
    press: pulls,
  },
  {
    name: "card",
    step: 6,
    view: "search",
    ms: 2200,
    press: '.pr-card [data-part="review"]',
  },
  { name: "review", step: 6, view: "search", ms: 2000, press: '[data-line$=":22"]' },
  {
    name: "comment",
    step: 6,
    view: "search",
    ms: 2200,
    type: { into: "comment", text: COMMENT },
    press: "[data-tour-add]",
  },
  { name: "commented", step: 6, view: "search", ms: 1600, press: "[data-send-review]" },
  { name: "sent", step: 6, view: "search", ms: 1200 },
  { name: "revised", step: 6, view: "search", ms: 1800, press: ".thread-more" },
  {
    name: "menu",
    step: 7,
    view: "search",
    ms: 1400,
    menu: ".thread-more",
    press: '.thread-menu [data-part="browser"]',
  },
  { name: "browser", step: 7, view: "search", ms: 1600, press: '.browser [data-set="commenting"]' },
  { name: "pick", step: 7, view: "search", ms: 1500, press: ".shop-field" },
  {
    name: "point",
    step: 7,
    view: "search",
    ms: 3000,
    type: { into: "point", text: POINT },
    press: "[data-send-point]",
  },
  { name: "pointed", step: 7, view: "search", ms: 1200 },
  { name: "reworded", step: 7, view: "search", ms: 2400 },
  {
    name: "learned",
    step: 8,
    view: "search",
    ms: 3800,
    press: '.agent-edit [data-set="rule-applied"]',
  },
  { name: "applied", step: 8, view: "search", ms: 1400 },
  { name: "testing", step: 9, view: "search", ms: 2200 },
  { name: "verified", step: 9, view: "search", ms: 1600, press: pulls },
  { name: "result", step: 9, view: "search", ms: 1600, press: "[data-proof] > summary" },
  {
    name: "proof",
    step: 9,
    view: "search",
    ms: 3800,
    proof: true,
    press: '.pr-card [data-set="merged"]',
  },
  { name: "merged", step: 10, view: "search", ms: 2800, press: back },
  { name: "home", step: 10, view: "storefront", ms: 4200, page: true },
  { name: "end", step: 11, view: "storefront", ms: 1000 },
];

/** From which moment, and until which, a part of the page shows during the walkthrough. */
const spans: ReadonlyArray<{ flag: string; from: BeatName; until?: BeatName }> = [
  { flag: "asked", from: "asked" },
  { flag: "split", from: "split" },
  { flag: "waiting", from: "waiting", until: "answered" },
  { flag: "answered", from: "answered" },
  { flag: "followed", from: "followed" },
  { flag: "routed", from: "routed" },
  { flag: "paged", from: "paged" },
  { flag: "board", from: "board" },
  { flag: "ready", from: "ready" },
  { flag: "pulls", from: "card", until: "review" },
  { flag: "pulls", from: "result", until: "home" },
  { flag: "review", from: "review", until: "sent" },
  { flag: "composing", from: "comment", until: "commented" },
  { flag: "commented", from: "commented", until: "sent" },
  { flag: "sent", from: "sent" },
  { flag: "revised", from: "revised" },
  { flag: "browser", from: "browser", until: "learned" },
  { flag: "commenting", from: "pick", until: "pointed" },
  { flag: "pointing", from: "point", until: "pointed" },
  { flag: "pointed", from: "pointed" },
  { flag: "reworded", from: "reworded" },
  { flag: "learned", from: "learned" },
  { flag: "rule-applied", from: "applied" },
  { flag: "testing", from: "testing", until: "verified" },
  { flag: "verified", from: "verified" },
  { flag: "merged", from: "merged" },
];

/** What shows to a reader who looks around alone: the project in the middle of its work. */
export const settled = [
  "asked",
  "split",
  "waiting",
  "followed",
  "routed",
  "paged",
  "board",
  "ready",
  "verified",
] as const;

export const indexOf = (name: BeatName) => beats.findIndex((beat) => beat.name === name);

/** The parts that show at one moment, and the ones that do not. */
export const flagsAt = (index: number) => {
  const shows = ({ from, until }: (typeof spans)[number]) =>
    index >= indexOf(from) && (until === undefined || index < indexOf(until));

  const on = spans.flatMap((span) => (shows(span) ? [span.flag] : []));

  return {
    on,
    // The reader can say no to the rule, or open the Verifier's tab. The story does not.
    off: [
      "rule-dismissed",
      "rule-undone",
      "verifier",
      // A part can show at two times.
      ...spans.flatMap(({ flag }) => (on.includes(flag) ? [] : [flag])),
    ],
  };
};

/** What the walkthrough asks of the page. The page owns its own state. */
export interface TourState {
  readonly on: ReadonlyArray<string>;
  readonly off: ReadonlyArray<string>;
  readonly beat?: Beat;
  readonly model?: number;
}
