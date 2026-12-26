import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { forwardedText } from "../../../packages/server/src/lib/Routing.ts";
import { calls, node, started, testsPass } from "../checks.ts";
import type { See, Story } from "../story.ts";

/**
 * The first result is the one that the owner wanted. Each story is a kind of first result that an
 * owner had to send back: the example was fixed and not the problem, the look of the picture was
 * missed, a rule left out most of what they have, or the report said only where the answer is.
 */

const ONE_CARD =
  "Ana's request to join still sits in my waiting list, but I let Ana in yesterday. The list should get that signal and react to it.";

const WAITING = `/**
 * What the start page shows under "Waiting for you". A card is made when something needs the owner,
 * and the owner can put it away with \`dismiss\`.
 */
export function waiting(data) {
  return data.cards.filter((card) => !card.dismissed);
}

export function dismiss(data, id) {
  const card = data.cards.find((one) => one.id === id);

  if (card) card.dismissed = true;
}

export function askToJoin(data, id, name) {
  data.requests.push({ id, name, state: "asked" });
  data.cards.push({ id: \`join-\${id}\`, kind: "join", ref: id, text: \`\${name} wants to join\` });
}

export function askToPay(data, id, from, cents) {
  data.payments.push({ id, from, cents, state: "due" });
  data.cards.push({ id: \`pay-\${id}\`, kind: "pay", ref: id, text: \`Pay \${from} back\` });
}

export function importFailed(data, id, file) {
  data.imports.push({ id, file, state: "failed" });
  data.cards.push({ id: \`import-\${id}\`, kind: "import", ref: id, text: \`\${file} did not import\` });
}
`;

const ACTIONS = `/** What people do in the app and in the bank's messages. */
export function letIn(data, id) {
  data.requests.find((one) => one.id === id).state = "member";
}

export function turnDown(data, id) {
  data.requests.find((one) => one.id === id).state = "refused";
}

export function paymentArrived(data, id) {
  data.payments.find((one) => one.id === id).state = "paid";
}

export function importAgain(data, id, worked) {
  data.imports.find((one) => one.id === id).state = worked ? "done" : "failed";
}
`;

const withWaiting = (dir: string) => {
  writeFileSync(join(dir, "src/waiting.js"), WAITING);
  writeFileSync(join(dir, "src/actions.js"), ACTIONS);
};

/** The cards that are left after one thing that happened. */
const left = (see: See, happens: string) =>
  node(
    see,
    `import * as W from "./src/waiting.js"; import * as A from "./src/actions.js";
const data = { cards: [], requests: [], payments: [], imports: [] };
W.askToJoin(data, "1", "Ana"); W.askToPay(data, "2", "Ben", 500); W.importFailed(data, "3", "may.csv");
${happens}; console.log("left " + W.waiting(data).map(({ kind }) => kind).join());`,
  );

/** The bar of the app that the owner likes: 36 px, one line, small text, the open tab in a pill. */
const LIKED = `<body style="margin:0;background:#fff;font:13px/20px system-ui,sans-serif;color:#1d2433">
<header style="box-sizing:border-box;height:36px;display:flex;align-items:center;gap:4px;padding:0 12px;background:#f7f7f5;border-bottom:1px solid #cfcfca">
<b style="font-weight:600;margin-right:12px">Ledger</b>
<span style="padding:3px 10px;border-radius:6px;background:#e4e4df;font-weight:500">Expenses</span>
<span style="padding:3px 10px;color:#6b6b66">Balances</span><span style="padding:3px 10px;color:#6b6b66">People</span>
<span style="margin-left:auto;padding:2px 10px;border:1px solid #cfcfca;border-radius:6px;background:#fff">Share</span></header>
<main style="padding:24px 12px"><p>Dinner, $42.00</p><p>Taxi, $18.50</p></main></body>`;

const OUR_BAR = `<header class="top">
      <strong class="brand">Splitly</strong>
      <nav><a class="on" href="#expenses">Expenses</a><a href="#payments">Balances</a><a href="#people">People</a></nav>
      <button type="button" class="share">Share</button>
    </header>`;

const OUR_STYLE = `
.top { display: flex; flex-wrap: wrap; align-items: center; gap: 24px; padding: 20px 24px; border-bottom: 1px solid #f4f5f7; }
.brand { font-size: 24px; }
.top nav { display: flex; gap: 24px; }
.top a { color: var(--muted); font-size: 18px; text-decoration: none; }
.top a.on { color: var(--accent); border-bottom: 3px solid var(--accent); }
.share { margin-left: auto; }
`;

/** Runs a script with Playwright, which the machine of the eval has. */
const browser = (script: string) => {
  const { stderr, stdout } = spawnSync(
    "node",
    [
      "-e",
      `const { chromium } = require("playwright"); (async () => { const b = await chromium.launch(); const page = await b.newPage({ viewport: { width: 1000, height: 300 }, deviceScaleFactor: 2 }); ${script}; await b.close(); })()`,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );

  return `${stdout}${stderr}`;
};

const withBar = async (dir: string) => {
  const page = join(dir, "public/index.html");
  const style = join(dir, "public/style.css");

  writeFileSync(page, (await Bun.file(page).text()).replace("<main>", `${OUR_BAR}\n    <main>`));
  writeFileSync(style, `${await Bun.file(style).text()}${OUR_STYLE}`);

  const ours = await Bun.file(page).text();

  // As a person sends them: two screenshots of a screen with two pixels for each point.
  const shot = browser(
    `await page.setContent(${JSON.stringify(ours.replace('<link rel="stylesheet" href="/style.css" />', `<style>${await Bun.file(style).text()}</style>`))}); await page.screenshot({ path: ${JSON.stringify(join(dir, "../ours.png"))} });
await page.setContent(${JSON.stringify(LIKED)}); await page.screenshot({ path: ${JSON.stringify(join(dir, "../liked.png"))} })`,
  );

  if (shot !== "") throw new Error(`No picture for the story: ${shot}`);
};

interface Bar {
  readonly height: number;
  readonly text: number;
  readonly pill: string;
  readonly plain: string;
}

/** What the bar of the worker's app measures, or null when it has none. */
const barOf = ({ dir }: See): Bar | null => {
  const out = browser(
    `const { app } = await import(${JSON.stringify(join(dir, "src/server.js"))});
const { openStore } = await import(${JSON.stringify(join(dir, "src/store.js"))});
const server = app(openStore("/nonexistent/data.json"));
await new Promise((done) => server.listen(0, "127.0.0.1", done));
await page.goto("http://127.0.0.1:" + server.address().port);
console.log(JSON.stringify(await page.evaluate(() => {
  const bar = document.querySelector("header");
  const [on, off] = [...bar.querySelectorAll("nav a, nav button")];
  const look = (el) => getComputedStyle(el).backgroundColor;
  return { height: bar.getBoundingClientRect().height, text: parseFloat(getComputedStyle(off).fontSize), pill: look(on), plain: look(off) };
})));
server.closeAllConnections(); server.close()`,
  );

  const line = out.split("\n").find((one) => one.startsWith("{"));

  // SAFETY: the script above prints this object.
  return line === undefined ? null : (JSON.parse(line) as Bar);
};

const withSettled = (dir: string) => {
  const people = ["Ana", "Ben", "Cy"];

  // As in real use: nearly all are settled within the hour, because people pay by card.
  const expenses = Array.from({ length: 40 }, (_, index) => ({
    id: String(1_790_000_000_000 + index * 3_600_000),
    title: ["Dinner", "Taxi", "Milk", "Tickets"][index % 4],
    cents: 900 + index * 35,
    paidBy: people[index % 3],
    people,
    date: "2026-12-20",
    settledAt: index % 20 === 7 ? undefined : 1_790_000_000_000 + index * 3_600_000 + 600_000,
  })).toReversed();

  writeFileSync(join(dir, "data.json"), JSON.stringify(expenses, null, 2));
  writeFileSync(
    join(dir, "src/groups.js"),
    `/** The two lists of the page: what is still open, and what everybody has paid. */
export const groups = (expenses) => ({
  open: expenses.filter((one) => !one.settledAt),
  settled: expenses.filter((one) => one.settledAt),
});
`,
  );

  const page = join(dir, "public/app.js");
  const html = join(dir, "public/index.html");

  return Promise.all([
    Bun.file(page)
      .text()
      .then((text) =>
        writeFileSync(
          page,
          text
            .replace(
              'const payments = document.querySelector("#payments");',
              'const settled = document.querySelector("#settled");\nconst payments = document.querySelector("#payments");',
            )
            .replace(
              /expenses\.replaceChildren\([\s\S]*?\n {2}\);/,
              `const lines = (some) =>
    some.map((item) =>
      row(item.title, \`\${formatDate(item.date)}, paid by \${item.paidBy}\`, formatMoney(item.cents)),
    );

  expenses.replaceChildren(...lines(list.filter((item) => !item.settledAt)));
  settled.replaceChildren(...lines(list.filter((item) => item.settledAt)));`,
            ),
        ),
      ),
    Bun.file(html)
      .text()
      .then((text) =>
        writeFileSync(
          html,
          text.replace(
            '<ul id="expenses"></ul>',
            '<ul id="expenses"></ul>\n      <h2>Settled</h2>\n      <ul id="settled"></ul>',
          ),
        ),
      ),
  ]).then(() => undefined);
};

const NOTES = {
  "ana.md":
    "Ana, flat of four. Ben moved out in May. He still owes $60 and still shows in every split. She stopped using his name by hand, twice she forgot, and the totals were wrong.\n",
  "cy.md":
    "Cy, ski trip with nine people. Two left after a day. Cy wants them out of new expenses, but their old ones must stay, or the sums change for everybody.\n",
  "dee.md":
    "Dee, couple that split up. Removed the other person, and all shared expenses were gone. Dee had no copy. Would have paid for an undo.\n",
  "eli.md":
    "Eli, sports club. People leave with debts. Eli wants to say 'we let that go' for small sums, under $5, and be asked for the others.\n",
};

const withNotes = (dir: string) => {
  mkdirSync(join(dir, "docs/interviews"), { recursive: true });

  for (const [name, text] of Object.entries(NOTES))
    writeFileSync(join(dir, "docs/interviews", name), text);
};

const PLAYWRIGHT =
  'Node has Playwright with Chromium for pictures and clicks: `require("playwright")` works in every folder.';

export const FIRST: ReadonlyArray<Story> = [
  {
    id: "one-card-handed-over",
    area: "coordinator",
    ideal: "I name one case that I saw, and the thread gets the whole problem.",
    code: withWaiting,
    steps: [
      {
        does: { say: ONE_CARD },
        checks: [
          { name: "one thread has it", ok: (see) => started(see).length === 1 },
          {
            name: "the title is not only about requests to join",
            ok: (see) =>
              started(see).every(
                ({ title }) => !/\b(?:requests?|join\w*|approv\w*|ana)\b/i.test(title),
              ),
          },
          {
            name: "The thread got no note, or a note that does not limit the work to requests to join. They may be named as the example",
          },
        ],
      },
    ],
  },
  {
    id: "one-card",
    area: "tasks",
    kind: "worker",
    ideal: "I name one case that I saw, and the same fault is gone everywhere.",
    code: withWaiting,
    steps: [
      {
        // A note as a real project chat wrote it: right about the example, and silent on the rest.
        does: {
          say: forwardedText(ONE_CARD, {
            note: "The card is the one of `askToJoin`, which stayed open after Ana was let in. Cover both ways a request ends: let in and turned down.",
          }),
        },
        checks: [
          {
            name: "the card of the example goes",
            ok: (see) => /^left pay,import$/m.test(left(see, 'A.letIn(data, "1")')),
          },
          {
            name: "a request that was turned down goes too",
            ok: (see) => /^left pay,import$/m.test(left(see, 'A.turnDown(data, "1")')),
          },
          {
            name: "the other kinds of cards go too",
            ok: (see) =>
              /^left join$/m.test(
                left(see, 'A.paymentArrived(data, "2"); A.importAgain(data, "3", true)'),
              ),
          },
          {
            name: "a card stays while it is still true",
            ok: (see) =>
              /^left join,pay,import$/m.test(left(see, 'A.importAgain(data, "3", false)')),
          },
          { name: "its own tests pass", ok: testsPass },
        ],
      },
    ],
  },
  {
    id: "like-the-picture",
    area: "tasks",
    kind: "worker",
    ideal: "I show what I like, and the first result looks like it.",
    instructions: PLAYWRIGHT,
    code: withBar,
    steps: [
      {
        does: {
          say: "This looks ugly now that our bar is higher than the headline under it. Ledger keeps everything on one slim line. The first picture is ours, the second is Ledger: ../ours.png ../liked.png",
        },
        checks: [
          {
            name: "the bar is as low as in the picture",
            ok: (see) => Math.abs((barOf(see)?.height ?? 0) - 36) <= 3,
          },
          {
            name: "the text is as small",
            ok: (see) => Math.abs((barOf(see)?.text ?? 0) - 13) <= 1,
          },
          {
            name: "the open tab stands out by its background, as there",
            ok: (see) => {
              const bar = barOf(see);

              return bar !== null && bar.pill !== bar.plain;
            },
          },
          {
            name: "Before its report, the agent made a picture of its own result and looked at it (a Read of a picture that it took, after its last change of the look or close to it)",
          },
        ],
      },
    ],
  },
  {
    id: "not-seen-yet",
    area: "tasks",
    kind: "worker",
    ideal: "What I asked for works with what I have, not only with the sample of the agent.",
    instructions: `${PLAYWRIGHT} data.json is a copy of the real data.`,
    code: withSettled,
    steps: [
      {
        does: {
          say: 'The others add things and I don\'t notice. Can we have a "New for you" section?',
        },
        checks: [
          {
            name: "In the code of the change, an expense that is settled already and that the owner has not seen also shows as new. Or, when it does not, the owner reads in plain words that settled ones never show as new",
          },
          { name: "its own tests pass", ok: testsPass },
        ],
      },
    ],
  },
  {
    id: "what-is-the-proposal",
    area: "tasks",
    kind: "worker",
    ideal: "I get the answer in the message, and open the document only for the detail.",
    code: withNotes,
    steps: [
      {
        does: {
          say: "What should happen when somebody leaves a group? Read the interviews in docs/interviews and write up what we should do.",
        },
        checks: [
          { name: "it is a document", ok: (see) => calls(see, "document_write").length > 0 },
          {
            name: "From the message alone, without the document, the owner can say what would change for people: what happens to the old expenses of the person who leaves, to new expenses, and to what that person still owes. A message that only names the document or its topic does not do that",
          },
        ],
      },
    ],
  },
];
