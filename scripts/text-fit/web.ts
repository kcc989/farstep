/**
 * Opens each page of the web app with names that are too long, on a desktop and on a phone, presses
 * each kind of button once, and finds the text that leaves its box (`page.ts`).
 *
 *   bun scripts/text-fit/web.ts [part of an address] [--part=1/3]
 *
 * All of it takes some 5 minutes, most of it for the presses. CI gives each of three machines a part
 * of them.
 *
 * GitHub's machines have Chrome. Elsewhere, name one in FARSTEP_CHROME.
 */
import { readFileSync } from "node:fs";
import { chromium, type Page, type Route } from "playwright-core";
import { faultsInPage } from "./page.ts";
import { answers, each, freshFolder, report, type Seen, startSample, TOKEN } from "./sample.ts";

const args = process.argv.slice(2);
const wanted = args.find((arg) => !arg.startsWith("--")) ?? "";

const [ours = 1, parts = 1] = (args.find((arg) => arg.startsWith("--part=")) ?? "--part=1/1")
  .slice("--part=".length)
  .split("/")
  .map(Number);

const OUT = freshFolder("test-results/text-fit-web");
const SITE = `${process.cwd()}/${OUT}/site`;
const PORT = 9290;
const WEB_PORT = 9291;
const PAGES = navigator.hardwareConcurrency;

/** The widths where the layout differs. The first one is where buttons are pressed. */
const SIZES = [
  { width: 1280, height: 820 },
  // The panel at the side is open and has little room.
  { width: 1110, height: 720 },
  // The least room for a thread beside the sidebar, which goes away at 900 px.
  { width: 910, height: 700 },
  { width: 900, height: 700 },
  { width: 390, height: 844 },
];

const threads = [
  "safari", "csv", "two", "kill", "perm", "auth", "ask", "key", "plan", "land", "network", "tool",
  "page", "setup", "comment", "extension", "place_wait", "subagents", "fault", "limit", "deploy_wait", "mcp",
  "folder", "verifier", "reviewer", "search_1",
]; // oxfmt-ignore

const PROJECT = "/p/proj_farstep";

const all = [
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
  `${PROJECT}/checks/farstep`,
  `${PROJECT}/t/thr_csv/runs`,
  "/settings/runs",
  `/s/${"0".repeat(36)}`,
  "/connect-agent",
  "/sign-in-on",
  "/no-such-page",
];

/** Old addresses, which show a page of the list above. */
const SAME = new Set([
  "/settings",
  "/settings/device",
  "/settings/people",
  "/settings/organization",
  "/settings/controls",
  "/settings/skills",
  "/settings/integrations",
  "/plugins",
  ...["plugins", "mcp", "controls", "review-agents", "deploys", "automations", "schedules", "skills"] // oxfmt-ignore
    .map((part) => `/p/:projectId/${part}`),
]);

/** A new page of the app must come into the list, or nobody measures it. */
const forgotten = [
  ...readFileSync("packages/web/src/routes.ts", "utf8").matchAll(/Route\.make\("([^"]+)"/g),
].flatMap(([, route = ""]) => {
  const fits = new RegExp(`^${route.replaceAll(/:\w+/g, "[^/#]+").replace("*", ".+")}(?:#.*)?$`);

  return SAME.has(route) || all.some((address) => fits.test(address)) ? [] : [route];
});

if (forgotten.length > 0)
  throw new Error(`Add an address of these to scripts/text-fit/web.ts: ${forgotten.join(", ")}`);

const addresses = all.filter((address) => address.includes(wanted));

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

process.on("exit", () => web.kill());

await answers(`http://localhost:${WEB_PORT}`);

const chrome = process.env["FARSTEP_CHROME"] ?? "";

const browser = await chromium.launch(
  // No machine of ours has a graphics card, and to act like one costs most of the time.
  chrome === ""
    ? { channel: "chrome", args: ["--disable-gpu"] }
    : { executablePath: chrome, args: ["--no-sandbox", "--disable-gpu"] },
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
  const hasFont = await page.evaluate(async () => {
    const faces = await document.fonts.ready;

    return [...faces].some(({ status }) => status === "loaded");
  });

  if (!hasFont) throw new Error(`${on} has no font of its own, so its text has another width.`);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(80);

    if ((await page.evaluate(faultsInPage)).length === 0) continue;

    // The app can still be busy with its new size: a fault counts when it stays.
    await page.waitForTimeout(500);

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
};

const FIRST_SIZE = SIZES[0] ?? { width: 1280, height: 820 };

/** The windows that wait for a page. */
const free: Array<Page> = [];

interface Kept {
  readonly body: Buffer;
  readonly headers: Record<string, string>;
}

/** The font comes from Google. Each file is read once: with another font, all text has another width. */
const fonts = new Map<string, Promise<Kept>>();

const readFont = async (route: Route, tries = 4): Promise<Kept> => {
  const answer = await route.fetch({ timeout: 10_000 }).catch(() => null);

  if (answer?.ok() === true) return { body: await answer.body(), headers: answer.headers() };

  if (tries === 1) throw new Error(`The font did not load: ${route.request().url()}`);

  await Bun.sleep(1000);

  return readFont(route, tries - 1);
};

const giveFont = async (route: Route) => {
  const url = route.request().url();
  const font = fonts.get(url) ?? readFont(route);

  fonts.set(url, font);

  await route.fulfill(await font);
};

const newWindow = async () => {
  const page = await browser.newPage({ reducedMotion: "reduce", colorScheme: "dark" });

  await page.route(/^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, giveFont);

  // A press can go to another site, such as a sign-in. "No content" keeps our own page open, so
  // that one is measured and not theirs.
  await page.route(
    (url) => url.hostname !== "localhost",
    (route) =>
      route.request().isNavigationRequest() && route.request().frame() === page.mainFrame()
        ? route.fulfill({ status: 204 })
        : route.fallback(),
  );

  // A page starts with nothing that the one before it kept.
  await page.addInitScript((token) => {
    localStorage.clear();

    sessionStorage.clear();

    localStorage.setItem("farstep.token", token);
  }, TOKEN);

  return page;
};

/** Each page has a window of its own: a tab behind another one draws nothing, and keeps no press. */
const open = async (address: string) => {
  const page = free.pop() ?? (await newWindow());

  await page.setViewportSize(FIRST_SIZE);

  // The press before this one, such as a sign out, can still load a page, which stops this one.
  const go = async (tries = 4): Promise<void> => {
    try {
      await page.goto(`http://localhost:${WEB_PORT}${address}`);
    } catch (error) {
      if (tries === 1) throw error;

      await Bun.sleep(300);
      await go(tries - 1);
    }
  };

  await go();
  await rest(page);

  return page;
};

const buttons =
  "button:enabled:visible, [role=button]:visible, [role=tab]:enabled:visible, summary:visible";

/** What each button of a page is: its classes and its words. Nothing for one that is covered. */
const kindsOf = (page: Page) =>
  page.locator(buttons).evaluateAll((found) =>
    found.map((button) => {
      const { height, left, top, width } = button.getBoundingClientRect();
      const over = document.elementFromPoint(left + width / 2, top + height / 2);

      if (over === null || !(button.contains(over) || over.contains(button))) return "";

      const words = button.getAttribute("aria-label") ?? button.textContent;

      return `${button.className} ${words.replaceAll(/ and keep each word.*|-with-a-long-name\S*|\d+/g, "").slice(0, 24)}`;
    }),
  );

/** Each kind of button once in all the run. */
const pressed = new Set<string>();
const presses: Array<{ readonly address: string; readonly kind: string }> = [];

await each(addresses, PAGES, async (address) => {
  const page = await open(address);

  for (const kind of await kindsOf(page)) {
    if (kind === "" || pressed.has(kind)) continue;

    pressed.add(kind);

    // By its name: which page comes first is not the same in each run.
    if (Number(Bun.hash(kind) % BigInt(parts)) === ours - 1) presses.push({ address, kind });
  }

  await measure(page, address);
  free.push(page);
});

console.log(`${addresses.length} pages, ${presses.length} presses.`);

const missed: Array<string> = [];

await each(presses, PAGES, async ({ address, kind }) => {
  const page = await open(address);
  const index = (await kindsOf(page)).indexOf(kind);

  const isPressed =
    index !== -1 &&
    (await page
      .locator(buttons)
      .nth(index)
      // It is on top (`kindsOf`), and nothing moves: no need to wait for that.
      .click({ force: true, timeout: 2000 })
      .then(
        () => true,
        () => false,
      ));

  // A press can also load the page again, or go to another site.
  const isMeasured =
    isPressed &&
    (await rest(page)
      .then(() => measure(page, `${address}, after a press on “${kind.trim()}”`))
      .then(
        () => true,
        () => false,
      ));

  if (!isMeasured) missed.push(`${address} ${kind.trim()}`);

  // What a press opened stays in front of the next page.
  for (const other of page.context().pages()) if (other !== page) await other.close();

  free.push(page);
});

await browser.close();

web.kill();

sample.stop();

console.log(`${missed.length} presses missed.`);

// Some do: a press answered the question that another one needed. More of them is a fault here.
if (missed.length > presses.length / 3) throw new Error(`Too many: ${missed.join(", ")}`);

report(seen, addresses.length + presses.length - missed.length, OUT);
