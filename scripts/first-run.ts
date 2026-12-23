/**
 * The first minutes of a new owner, in a browser, on a deployment that nobody has claimed:
 * open the claim link, connect a model, add a passkey, get an answer, sign out, sign in again.
 * Runs as the check "first-run" of a test deployment (docs/test-deployments.md).
 * Pictures of each screen go to test-results/first-run/.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const need = (name: string) => {
  const value = process.env[name] ?? "";

  if (value === "") throw new Error(`Set ${name}.`);

  return value;
};

const web = need("FARSTEP_WEB_URL").replace(/\/$/, "");
const code = need("FARSTEP_CLAIM_CODE");
const key = need("OPENROUTER_API_KEY");
const chrome = process.env["FARSTEP_CHROME"] ?? "";
const PICTURES = "test-results/first-run";
const SCREEN_MS = 30_000;
const ANSWER_MS = 240_000;

mkdirSync(PICTURES, { recursive: true });

// GitHub's machines have Chrome. Elsewhere, name one in FARSTEP_CHROME.
const browser = await chromium.launch(
  chrome === "" ? { channel: "chrome" } : { executablePath: chrome },
);

const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });

page.setDefaultTimeout(SCREEN_MS);

const errors: Array<string> = [];

page.on("pageerror", (error) => errors.push(error.message));

page.on("response", (response) => {
  if (response.status() >= 500)
    errors.push(`${new URL(response.url()).pathname} answered ${response.status()}`);
});

const startedAt = Date.now();
let pictures = 0;

/** One thing a person does, and what they must see after it. */
const step = async (name: string, act: () => Promise<void>) => {
  try {
    await act();
  } finally {
    pictures += 1;

    const file = `${String(pictures).padStart(2, "0")}-${name.replaceAll(" ", "-")}.png`;

    await page.screenshot({ path: `${PICTURES}/${file}` });
  }

  console.log(`first-run: ${name} (${Math.round((Date.now() - startedAt) / 1000)} s)`);
};

const button = (name: string | RegExp) => page.getByRole("button", { name });

try {
  // A fingerprint reader that always says yes.
  const devtools = await page.context().newCDPSession(page);

  await devtools.send("WebAuthn.enable");
  await devtools.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await step("open the claim link", async () => {
    await page.goto(`${web}/#claim=${code}`);
    await page.getByRole("heading", { name: "Connect a model" }).waitFor();
  });

  await step("connect a model", async () => {
    await button("Paste a key instead").click();
    await page.locator(".cred-key-row input").fill(key);
    await button("Continue").waitFor();
  });

  // Only the cheap model of the tests. A person has their own list.
  const token = await page.evaluate(() => globalThis.localStorage.getItem("farstep.token") ?? "");

  if (process.env["GITHUB_ACTIONS"] !== undefined) console.log(`::add-mask::${token}`);

  const limited = Bun.spawnSync(["bun", "scripts/acceptance.ts", "models"], {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, FARSTEP_TOKEN: token },
  });

  if (limited.exitCode !== 0) throw new Error("The model list was not set.");

  await step("add a passkey", async () => {
    await page.reload();
    await button("Continue").click();
    await page.getByLabel("Your name").fill("Sam");
    await button("Add a passkey").click();
    await page.getByText("You can sign in again as Sam.").waitFor();
  });

  await step("write the first message", async () => {
    await button("Continue").click();
    await page.getByLabel("First message").fill("What is 7 times 6? Answer with only the number.");
    await button("Start chat").click();
    await page.waitForURL(/\/c\//);
  });

  await step("get an answer", () =>
    page.getByText("42", { exact: true }).first().waitFor({ timeout: ANSWER_MS }),
  );

  await step("see what is next on Home", async () => {
    await page.goto(web);
    await page.getByText("Get more from Farstep").waitFor();
  });

  await step("sign out", async () => {
    await page.goto(`${web}/settings/account`);
    await button(/^Sign out /)
      .first()
      .click();
    await button("Sign in with a passkey").waitFor();
  });

  await step("sign in again", async () => {
    await button("Sign in with a passkey").click();
    await page.getByText("Sam").first().waitFor();
  });

  if (errors.length > 0) throw new Error(`Errors on the way:\n${errors.join("\n")}`);

  console.log("first-run: passed");
} catch (error) {
  console.error(String(error));

  if (errors.length > 0) console.error(errors.join("\n"));

  console.error(`The page said:\n${await page.locator("body").innerText()}`);

  process.exitCode = 1;
} finally {
  await browser.close();
}
