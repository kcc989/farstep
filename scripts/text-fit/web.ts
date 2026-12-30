/**
 * Opens each page of the web app with names that are too long, on a desktop and on a phone, presses
 * each kind of button once, and finds the text that leaves its box (`page.ts`).
 *
 *   bun scripts/text-fit/web.ts [part of an address]
 *
 * GitHub's machines have Chrome. Elsewhere, name one in FARSTEP_CHROME.
 */
import { chromium, type Page } from "playwright-core";
import { faultsInPage } from "./page.ts";
import { each, freshFolder, report, type Seen, startSample, TOKEN } from "./sample.ts";

const OUT = freshFolder("test-results/text-fit-web");
const SITE = `${process.cwd()}/${OUT}/site`;
const PORT = 9290;
const WEB_PORT = 9291;
const PAGES = navigator.hardwareConcurrency * 2;

/** The widths where the layout differs. The first one is where buttons are pressed. */
const SIZES = [
  { width: 1280, height: 820 },
  { width: 900, height: 700 },
  { width: 390, height: 844 },
];

const threads = [
  "safari", "csv", "two", "kill", "perm", "auth", "ask", "key", "plan", "land", "network", "tool",
  "setup", "comment", "extension", "place_wait", "subagents", "fault", "limit", "deploy_wait", "mcp",
  "folder", "verifier", "reviewer", "search_1",
]; // oxfmt-ignore

const PROJECT = "/p/proj_farstep";

const addresses = [
  "/",
  "/inbox",
  "/projects",
  "/new",
  "/welcome",
  "/c/chat_safari",
  "/c/chat_weather",
  "/c/chat_scores",
  "/c/chat_map",
  ...[
    "general",
    "preferences",
    "memory",
    "models",
    "tools",
    "shortcuts",
    "account",
    "usage",
    "team",
  ].map((part) => `/settings/${part}`),
  ...["connections", "skills", "plugins"].flatMap((tab) => [
    `/plugins/${tab}`,
    `${PROJECT}/plugins/${tab}`,
  ]),
  PROJECT,
  "/p/proj_server",
  "/p/proj_notes",
  ...[
    "settings",
    "people",
    "memory",
    "environment",
    "plugins/changes",
    "a/release",
    "a/sync-plan",
  ].map((part) => `${PROJECT}/${part}`),
  ...threads.map((thread) => `${PROJECT}/t/thr_${thread}`),
  ...["csv", "two", "safari"].map((thread) => `${PROJECT}/t/thr_${thread}#changes`),
  `${PROJECT}/t/thr_search_1#attempts`,
].filter((address) => address.includes(process.argv[2] ?? ""));

const sample = await startSample(PORT);

const build = Bun.spawnSync(["bunx", "vite", "build", "--outDir", SITE, "--logLevel", "error"], {
  cwd: "packages/web",
  env: { ...process.env, VITE_API_URL: sample.address },
  stdio: ["ignore", "inherit", "inherit"],
});

if (build.exitCode !== 0) throw new Error("The web app does not build.");

const web = Bun.spawn(["bunx", "vite", "preview", "--outDir", SITE, "--port", String(WEB_PORT)], {
  cwd: "packages/web",
  stdio: ["ignore", "ignore", "inherit"],
});

const chrome = process.env["FARSTEP_CHROME"] ?? "";

const browser = await chromium.launch(
  chrome === "" ? { channel: "chrome" } : { executablePath: chrome, args: ["--no-sandbox"] },
);

const seen: Array<Seen> = [];
let pictures = 0;

/** The page is at rest: its text was the same for a while. */
const rest = async (page: Page) => {
  let before = "";

  for (let same = 0, turn = 0; same < 2 && turn < 40; turn += 1) {
    await page.waitForTimeout(100);

    const now = await page.evaluate(() => document.body.innerText);

    same = now === before && now !== "" ? same + 1 : 0;
    before = now;
  }
};

const measure = async (page: Page, on: string) => {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(80);

    const faults = await page.evaluate(faultsInPage);

    if (faults.length === 0) continue;

    pictures += 1;

    await page.screenshot({ path: `${OUT}/${pictures}.png` });

    seen.push(
      ...faults.map(({ path, what }) => ({
        on: `${on} ${size.width} px (${pictures}.png)`,
        same: path,
        what,
      })),
    );
  }

  await page.setViewportSize(SIZES[0] ?? { width: 1280, height: 820 });
};

const context = await browser.newContext({ reducedMotion: "reduce", colorScheme: "dark" });

await context.addInitScript((token) => localStorage.setItem("farstep.token", token), TOKEN);

const open = async (address: string) => {
  const page = await context.newPage();

  await page.setViewportSize(SIZES[0] ?? { width: 1280, height: 820 });
  await page.goto(`http://localhost:${WEB_PORT}${address}`);
  await rest(page);

  return page;
};

/** The buttons in view, each kind once in all the run: the classes and the words of the app. */
const pressed = new Set<string>();
const presses: Array<{ readonly address: string; readonly index: number; readonly kind: string }> =
  [];

const buttons = "button:visible, [role=button]:visible, [role=tab]:visible, summary:visible";

await each(addresses, PAGES, async (address) => {
  const page = await open(address);

  const kinds = await page.locator(buttons).evaluateAll((found) =>
    found.map((button) => {
      const words = button.getAttribute("aria-label") ?? button.textContent;

      return `${button.className} ${words.replaceAll(/ and keep each word.*|-with-a-long-name\S*|\d+/g, "").slice(0, 24)}`;
    }),
  );

  for (const [index, kind] of kinds.entries()) {
    if (pressed.has(kind)) continue;

    pressed.add(kind);
    presses.push({ address, index, kind });
  }

  await measure(page, address);
  await page.close();
});

console.log(`${addresses.length} pages, ${presses.length} presses.`);

let missed = 0;

await each(presses, PAGES, async ({ address, index, kind }) => {
  const page = await open(address);

  const isPressed = await page
    .locator(buttons)
    .nth(index)
    .click({ timeout: 2000 })
    .then(
      () => true,
      () => false,
    );

  if (isPressed) {
    await rest(page);
    await measure(page, `${address}, after a press on “${kind.trim()}”`);
  } else missed += 1;

  await page.close();
});

await browser.close();

web.kill();
sample.stop();

console.log(`${missed} presses missed.`);

report(seen, addresses.length + presses.length - missed, OUT);
