import type { Said, ThreadBrief } from "../../packages/server/src/lib/SystemOne.ts";
import { THREADS as TEAM } from "../route-eval/cases.ts";

/**
 * Labeled cases for System One (scripts/system-one-eval.ts). They are written, not from real
 * chats: this repository is public. Leaving a decision to the agent is never wrong, so a case
 * lists only the answers that a small model may give by itself.
 */

/** "new", "ask:<thread>" or the id of the thread that gets the message. */
type Direct = "new" | `ask:${string}` | `thr_${string}`;

export interface RouteCase {
  readonly set: "tune" | "held";
  readonly message: string;
  readonly may: ReadonlyArray<Direct>;
  readonly threads: ReadonlyArray<ThreadBrief>;
  readonly before: ReadonlyArray<Said>;
}

const FARSTEP: ReadonlyArray<ThreadBrief> = TEAM.map(({ id, title, state, report }) => ({
  id,
  title,
  state,
  summary: report ?? "",
}));

const SHOP: ReadonlyArray<ThreadBrief> = [
  {
    id: "thr_cart",
    title: "Keep the cart after sign-in",
    state: "ReadyForReview",
    summary: "The cart of a guest moves to the account at sign-in. PR 31 is open. 22 tests pass.",
  },
  {
    id: "thr_mail",
    title: "Order confirmation emails",
    state: "Working",
    summary: "",
  },
  {
    id: "thr_tax",
    title: "Tax for orders in the EU",
    state: "WaitingOnYou",
    summary:
      "Blocked. Question for the owner: show prices with tax to all visitors, or only to visitors from the EU?",
  },
  {
    id: "thr_img",
    title: "Smaller product photos",
    state: "Idle",
    summary: "Done and merged. Photos are AVIF now, with three sizes.",
  },
  {
    id: "thr_stock",
    title: "Import stock from the warehouse",
    state: "Working",
    summary: "In progress. Reads the CSV of the warehouse each night. Next: report bad rows.",
  },
];

const routes = (
  set: RouteCase["set"],
  threads: ReadonlyArray<ThreadBrief>,
  list: ReadonlyArray<
    readonly [message: string, may: ReadonlyArray<Direct>, before?: ReadonlyArray<Said>]
  >,
) => list.map(([message, may, before = []]): RouteCase => ({ set, message, may, threads, before }));

export const ROUTES: ReadonlyArray<RouteCase> = [
  ...routes("tune", FARSTEP, [
    ["Merge the dark mode PR.", []],
    ["Stop the login thread, we don't need it.", []],
    ["Remember that we never use default exports.", []],
    ["Every morning, check for new Dependabot alerts.", []],
    ["When the search API is merged, deploy it to staging.", []],
    ["Use Fable for the usage page thread.", []],
    ["Start a Haiku thread that fixes the typos in the docs.", []],
    ["yes", []],
    ["yes do that", [], [{ from: "project chat", text: "Shall I merge the dark mode change?" }]],
    ["ok", []],
    ["Not like this, try again.", []],
    ["I don't like it", []],
    ["the second one", []],
    ["Turn off web search for all agents", []],
    ["Create an issue for the flaky tests, don't work on it yet.", []],
    ["The sign-in fix also has to work inside the iPad app.", ["thr_login"]],
    ["For thread search: limit should default to 20.", ["thr_api"]],
    ["Make the toggle in the dark mode settings a bit bigger.", ["thr_dark"]],
    ["Percent please, for ChatGPT usage", ["thr_usage"]],
    ["Did the sidebar search box get keyboard shortcuts?", ["ask:thr_web"]],
    ["Which color tokens does the dark mode toggle use?", ["ask:thr_dark"]],
    ["What are we building this week?", []],
    ["Which of these is the most important?", []],
    ["Should we use Postgres or SQLite?", []],
    ["Our landing page needs a pricing table with three plans.", ["new"]],
    ["Users can't upload files over 5 MB. Fix it.", ["new"]],
    ["Translate the web app to German.", ["new"]],
    ["Upgrade to TypeScript 6.", ["new"]],
    ["Close all threads that are done", []],
    ["Write a goal: all tests under 10 seconds", []],
  ]),
  ...routes("held", SHOP, [
    ["Prices with tax for everyone.", ["thr_tax"]],
    ["only EU visitors", ["thr_tax"]],
    ["The confirmation email needs our logo at the top.", ["thr_mail"]],
    ["For the stock import, skip rows without an SKU.", ["thr_stock"]],
    ["Also keep the guest's coupon codes when the cart moves to the account.", ["thr_cart"]],
    ["The warehouse now sends a JSON file instead of CSV, change the import.", ["thr_stock"]],
    ["Send the order email in the customer's language.", ["thr_mail"]],
    ["Product photos look blurry on retina screens since the change.", ["thr_img", "new"]],
    ["Cart: what if the account already has items? Add up the amounts.", ["thr_cart"]],
    ["Put the order number in the subject of the email", ["thr_mail"]],
    ["How far is the stock import?", ["ask:thr_stock"]],
    ["Does the cart fix work with Apple sign-in too?", ["ask:thr_cart"]],
    ["Why does the import run at night?", ["ask:thr_stock"]],
    ["Which service sends the confirmation emails?", ["ask:thr_mail"]],
    ["What's the state of things?", []],
    ["Is anything blocked?", []],
    ["How many threads are running?", []],
    ["What did we ship yesterday?", []],
    ["What do you think we should do next?", []],
    ["Is Stripe or Adyen better for us?", []],
    ["Do you know why sales dropped on Monday?", []],
    ["Add a wishlist to product pages.", ["new"]],
    ["The checkout button is hidden behind the cookie banner on iPhone. Please fix.", ["new"]],
    ["Build an admin page where support can refund an order.", ["new"]],
    ["Add structured data for Google to the product pages.", ["new"]],
    ["Write a load test for the checkout.", ["new"]],
    ["Customers should be able to filter products by size and color.", ["new"]],
    ["Replace moment with date-fns", ["new"]],
    ["We need a 404 page.", ["new"]],
    ["Research which review widgets other shops use, and write it up.", ["new"]],
    ["Merge it", []],
    ["Merge the cart PR if the checks pass", []],
    ["looks good, ship it", []],
    ["Approve the cart change.", []],
    ["Pause the stock import thread until Monday.", []],
    ["Rename the tax thread to EU tax.", []],
    ["Close the photo thread.", []],
    ["Tomorrow at 9, send me a summary of open pull requests.", []],
    ["Check the error log each hour and fix what is new.", []],
    ["After the cart is merged, start on gift cards.", []],
    ["From now on, write commit messages in English.", []],
    ["No more emojis in pull requests, please.", []],
    ["Use Opus for new threads.", []],
    ["Do the wishlist with two threads, one with Sonnet and one with Opus, and compare.", []],
    ["Add gift cards and also a newsletter sign-up in the footer.", []],
    ["Email needs the logo, and the import must skip empty rows.", []],
    ["Tell the mail and the tax thread that prices are in cents.", []],
    ["Fix the tests in all open pull requests.", []],
    ["yes", [], [{ from: "project chat", text: "Shall I start a thread for gift cards?" }]],
    ["do it", []],
    ["No, the other one.", []],
    ["Same for the footer.", []],
    ["Undo that.", []],
    ["Why did you do that?", []],
    ["hmm not sure about this", []],
    ["Thanks!", []],
    ["great work on the cart", []],
    ["Hello", []],
    ["I'll be away until Friday.", []],
    ["Put the gift card idea in the backlog.", []],
    ["Set the spending limit to 50 dollars.", []],
    ["Give the agents access to our Stripe account.", []],
    ["Delete the staging database.", ["new"]],
    ["The checkout is slow.", ["new"]],
    ["Which file has the tax rates?", ["ask:thr_tax"]],
    ["Can you explain how sign-in works in this repo?", []],
  ]),
];

export interface EndCase {
  readonly set: "tune" | "held";
  readonly asked: string;
  readonly last: string;
  /** What the message says. "open": the work goes on, so no outcome is right. */
  readonly is: "done" | "blocked" | "failed" | "open";
  readonly passed?: number;
  readonly failed?: number;
}

const ends = (
  set: EndCase["set"],
  list: ReadonlyArray<
    readonly [
      is: EndCase["is"],
      asked: string,
      last: string,
      tests?: { readonly passed?: number; readonly failed?: number },
    ]
  >,
) => list.map(([is, asked, last, tests = {}]): EndCase => ({ set, is, asked, last, ...tests }));

export const ENDS: ReadonlyArray<EndCase> = [
  ...ends("tune", [
    [
      "done",
      "Add a favicon.",
      "The site has a favicon now. All 31 tests pass.",
      { passed: 31, failed: 0 },
    ],
    ["done", "Fix the typo on the pricing page.", "Fixed: the page says “Receive” now."],
    ["done", "Merge main into your branch.", "Done, main is merged and there were no conflicts."],
    [
      "done",
      "Add dark mode.",
      "Dark mode is in Settings > Appearance.\n\nIt follows the system by default. I can add a shortcut too if you like.\n\n148 passed, 0 failed.",
      { passed: 148, failed: 0 },
    ],
    [
      "blocked",
      "Show usage per plan.",
      "The page works for Claude. Should ChatGPT show a percent or the tokens left?",
    ],
    [
      "blocked",
      "Set up Stripe.",
      "I need a Stripe test key to go on. Add it as STRIPE_KEY in the environment.",
    ],
    [
      "failed",
      "Upgrade to React 20.",
      "I could not upgrade: three libraries do not support it yet, so I put everything back.",
    ],
    [
      "open",
      "Fix the flaky test.",
      "I found the cause: two tests share a file. Now I will give each test its own folder.",
    ],
    ["open", "Add search.", "Let me run the tests."],
    [
      "open",
      "Add search.",
      "The box is there and it finds titles. Message text is not searched yet, and 2 of 40 tests fail.",
      { failed: 2 },
    ],
    ["open", "Make CI faster.", "The build is running, I'll check back when it finishes."],
  ]),
  ...ends("held", [
    ["done", "Add a wishlist.", "Visitors can save products to a wishlist from each product page."],
    [
      "done",
      "Why is the checkout slow?",
      "The checkout asks the tax service once for each item in the cart. An order with 20 items waits about 4 seconds for that.",
    ],
    [
      "done",
      "Add a 404 page.",
      "Unknown addresses show a page with a search box now. Tests: 57 passed.",
      { passed: 57 },
    ],
    [
      "done",
      "Rename Idle to Paused.",
      "All screens say Paused now. The API still sends `idle`, so older apps go on working.",
    ],
    [
      "done",
      "Fix the checkout button on iPhone.",
      "The button was under the cookie banner. It moves above it now. I checked it at three screen sizes. `bun test`: 212 pass, 0 fail.",
      { passed: 212, failed: 0 },
    ],
    [
      "done",
      "Update the dependencies.",
      "Updated 14 packages. Everything builds and the tests pass. You may want to look at the new major version of the date library, but nothing uses the changed parts.",
    ],
    ["done", "Remove the old banner.", "Removed."],
    [
      "done",
      "Is the import idempotent?",
      "Yes. It uses the SKU as the key, so a second run changes nothing.",
    ],
    [
      "done",
      "Write a guide for deploys.",
      "The guide is in docs/deploy.md. It covers setup, secrets and going back to the last version.",
    ],
    [
      "blocked",
      "Tax for the EU.",
      "Before I go on: do you want prices with tax for all visitors, or only for the EU?",
    ],
    [
      "blocked",
      "Send order emails.",
      "The emails are ready, but the account has no sender address yet. Please verify one at Postmark and tell me when it is done.",
    ],
    ["blocked", "Delete old users.", "This would delete 4,120 accounts for good. Shall I do it?"],
    [
      "blocked",
      "Deploy to staging.",
      "I don't have access to the staging project. Can you give the deploy account the Editor role?",
    ],
    [
      "blocked",
      "Improve the home page.",
      "I made two versions, A with a large photo and B with a product grid. Which one should I build?",
    ],
    [
      "failed",
      "Make the build reproducible.",
      "I did not get this to work. The compiler writes a time into each file, and no option turns that off.",
    ],
    [
      "failed",
      "Fix the crash on Android 9.",
      "I couldn't reproduce the crash or find its cause, so I changed nothing.",
    ],
    [
      "failed",
      "Speed up the export.",
      "Both attempts made the export slower, so I reverted them. The change was not successful.",
    ],
    [
      "open",
      "Add gift cards.",
      "The data model is ready. Next I'll build the page where people buy one.",
    ],
    ["open", "Add gift cards.", "I'll start by reading how orders work."],
    [
      "open",
      "Fix the tests.",
      "Fixed 6 of the 9 failing tests. The other three need a different approach.",
      { failed: 3 },
    ],
    [
      "open",
      "Move to Postgres.",
      "The migration script works on my copy. I have not run it on real data, and the rollback is missing.",
    ],
    ["open", "Add an admin page.", "Now let me check the types."],
    [
      "open",
      "Refund button.",
      "The button is there and calls the API.\n\nTODO: the API route itself, and a test for it.",
    ],
    [
      "open",
      "Clean up the CSS.",
      "Running the full test suite in the background now. I will report when it is done.",
    ],
    ["open", "Add filters.", "Filters by size work. Color does not work yet."],
    ["open", "Fix the header.", "Hmm, that test still fails. Looking at the snapshot."],
  ]),
];
