/**
 * Plays the scripted flows of the Mac app with no window, each against sample data of its own.
 *
 *   cargo build                      # in native/mac
 *   bun scripts/mac-flows.ts [name]
 *
 * A flow fails when it wants to press something that is not there or is covered, and when the
 * window at the end does not hold the words that the flow is about.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const APP = "native/mac/target/debug/farstep-mac";
const OUT = "test-results/mac";
const FIRST_PORT = 9300;
const AT_ONCE = 8;

interface Flow {
  /** Where the app starts: a name from `--list-scenes`. */
  readonly scene: string;
  /** Words in the window at the end. */
  readonly shows: string;
  /** The window, when its 1280x1000 does not hold what the flow presses. */
  readonly size?: string;
  /** Settings of the sample data (scripts/dev-api.ts). */
  readonly data?: Readonly<Record<string, string>>;
}

const FLOWS = {
  ask: { scene: "home", shows: "Only the folders" },
  attach: { scene: "home", shows: "Here is a screenshot" },
  // An element of the running app gets a comment, which goes to the agent.
  "browser-comment": {
    scene: "browser",
    shows: "The agent has your comments.",
    data: { FARSTEP_DEV_BROWSER: "sample" },
  },
  // The verifier's line opens, then one of its scenarios.
  "change-card": { scene: "change", shows: "The drive needs a sign-in" },
  cost: { scene: "home", shows: "Whole account" },
  context: { scene: "chat", shows: "Context", size: "1280x1100" },
  "deployment-update": { scene: "home", shows: "Approve the update on Cloudflare" },
  document: { scene: "thread", shows: "Read this first." },
  // The card opens beside the project chat too, and the text goes there with the pointer elsewhere.
  "document-beside": { scene: "chat", shows: "Third way", size: "1440x1500" },
  // A chat with no project has no side panel, but opens a document. Only the open one has this.
  "document-chat": { scene: "conversation", shows: "Comment on the whole document" },
  // A file dropped on the open menu of the project chat goes to that chat, also after a press on the
  // thread beside.
  drop: { scene: "chat", shows: "dropped.md" },
  "drop-files": { scene: "home", shows: "notes.md" },
  // Only the open file shows its size.
  "file-preview": { scene: "thread", shows: "48.2 KB" },
  // The note of the project chat shows after a press on the line under the message.
  "forwarded-note": { scene: "thread", shows: "not the usage export", size: "1280x1500" },
  // A part of the setup goes back to the default on Save.
  environment: { scene: "environment", shows: '"Saved"' },
  goal: { scene: "chat", shows: "Resume", data: { FARSTEP_DEV_GOAL: "proposed" } },
  inbox: { scene: "home", shows: "Later · 1" },
  // One item answered and one dismissed: both are in the history.
  "inbox-history": { scene: "home", shows: "Dismissed, still open · 1" },
  // The button of a finished change opens its diff.
  "inbox-changes": { scene: "home", shows: "Review changes" },
  // The thread is open beside the list already, farther up: the button goes to the question.
  "inbox-command": { scene: "home", shows: "Allow commands like this", size: "1440x1000" },
  // The thread is open beside the list already, and changed two repositories.
  "inbox-several": { scene: "home", shows: "Pull request #18 · kcc989/farstep" },
  // Each part has one button to end it. The automation that is off has no next run.
  "in-force": {
    scene: "general",
    shows: "Weekdays at 09:00 · America/New York · Last run",
    data: { FARSTEP_DEV_HOLDS: "1" },
  },
  issues: { scene: "home", shows: "Add a search box to the notes list" },
  // The app's own menus: of a right click in the message box, then of a project, worked by keys.
  menu: { scene: "chat", shows: "hue-Gray" },
  "mcp-input": { scene: "mcp-app", shows: "Farstep" },
  "mcp-app-message": { scene: "mcp-app-message", shows: "Triage Linear inbox" },
  // Settings name merging only while changes merge by themselves. One press ends that.
  merging: {
    scene: "general",
    shows: "You can pick another one",
    data: { FARSTEP_DEV_MERGE: "auto" },
  },
  // The card and the row are one question: an answer to either is an answer to both.
  "merge-card": {
    scene: "home",
    shows: "Waits for its place",
    data: { FARSTEP_DEV_MERGE: "asked" },
  },
  "merge-row": {
    scene: "home",
    shows: "said-appr_merge",
    data: { FARSTEP_DEV_MERGE: "asked" },
  },
  // A change stored in Farstep merges from the thread beside the chat, when its review passes.
  "merge-beside": { scene: "chat", shows: "Merges when its review passes", size: "1440x1000" },
  // The menu beside that button has the merge that does not wait for the review.
  "merge-now": { scene: "chat", shows: "Waits for its place", size: "1440x1000" },
  "model-menu": { scene: "thread", shows: "Extra high" },
  // The chat is there with its message while the server still makes it.
  "new-chat": { scene: "home", shows: "Thinking", data: { FARSTEP_DEV_SLOW_NEW: "60000" } },
  "new-chat-answer": { scene: "home", shows: "Updated the task list" },
  "page-fix": { scene: "page-fault", shows: "The agent corrects this page." },
  "page-list": { scene: "chat", shows: "All pages" },
  "page-tab": { scene: "home", shows: "Farstep" },
  // A project's plugins stay in the window of its settings.
  plugins: { scene: "chat", shows: "settings-close" },
  reply: { scene: "home", shows: "Hello from the Mac app" },
  // The sent message has a line that leads to the message that it answers.
  "reply-to": { scene: "home", shows: "answered-e9" },
  // The task of a reviewer is a card, which opens to the whole text.
  "reviewer-task": { scene: "reviewer", shows: "What the author was asked to do" },
  // In place of the message box: to the author, back by the change's card, and run again.
  "reviewer-again": { scene: "verifier", shows: '"Stop"' },
  "reviewer-author": { scene: "reviewer", shows: "Reply to this thread" },
  // Beside the project chat, the author's thread takes the reviewer's place, and the chat stays.
  "reviewer-author-beside": {
    scene: "chat",
    shows: "Import a title with a comma",
    size: "1440x1000",
  },
  // The thread's name in the bar of a reviewer leads up to the thread.
  "reviewer-up": { scene: "verifier", shows: "Reply to this thread" },
  "reviewer-up-beside": {
    scene: "chat",
    shows: "Import a title with a comma",
    size: "1440x1000",
  },
  // A thread with two changes, on the tab of the second one's reviewer: its card on the
  // tab Pull requests and the tab Changes open the change that this reviewer read.
  "second-card": { scene: "chat", shows: "Change #5 · field-notes", size: "1440x1000" },
  "second-changes": { scene: "chat", shows: "Change #5 · field-notes", size: "1440x1000" },
  reviews: { scene: "finding-open", shows: "Farstep" },
  // The chip of a review that runs opens the reviewer's thread.
  "running-review": {
    scene: "chat",
    shows: "I read the change now.",
    size: "1440x1000",
  },
  // The tab Chat leads back to the thread, whose chip with the result shows again beside the chat.
  // From one reviewer to the next, and to the diff: the bar and its tabs stay.
  "thread-tabs": { scene: "reviewer", shows: "Click a line to comment on it.", size: "1440x900" },
  // The bar of the side panel stays over a thread: a press on a tab gives the panel its place back.
  "panel-over": { scene: "chat", shows: "New issue", size: "1440x1000" },
  "reviewer-back": { scene: "chat", shows: "Import a title with a comma", size: "1440x1000" },
  // The tab with the pull requests: the open one with its runs, and the one that was merged before.
  "pull-requests": { scene: "thread", shows: "Earlier pull request", size: "1440x1400" },
  // The diff of the pull request that was merged before this one.
  "changes-earlier": { scene: "verifier", shows: "This one has ended" },
  // From a line of an earlier run to that run in the chat of the verifier, and on to another one.
  "verifier-runs": { scene: "verifier", shows: "The first version exports each list." },
  // On a reviewer's page the same tab shows them, and the reviewer's own tab goes back to its chat.
  "pull-requests-chat": { scene: "verifier", shows: "This thread is read only.", size: "1440x900" },
  // The chip with the result opens the tab with the change's card.
  "review-result": { scene: "chat", shows: "Import a title with a comma", size: "1440x1000" },
  "review-pane": { scene: "chat", shows: "Small fix only" },
  // From Home, with no project open.
  search: { scene: "home", shows: "Farstep · Waiting on you" },
  threads: { scene: "chat", shows: "Merged lately" },
  // One of the two unread answers is marked in the inbox, or read beside the chat.
  unread: { scene: "home", shows: "Unread messages · 1" },
  "unread-open": { scene: "chat", shows: "Unread messages · 1", size: "1440x1000" },
  // Picks a model at the foot of the page, and saves from the head that stays in view.
  select: { scene: "general", shows: '"Saved"' },
  "thread-menu": { scene: "chat", shows: "Remove the reminder" },
  fast: { scene: "models", shows: "Fast decisions" },
  settings: { scene: "chat", shows: "half a thought" },
  shortcuts: { scene: "chat", shows: "half a thought" },
} satisfies Readonly<Record<string, Flow>>;

const waitFor = async (address: string) => {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const up = await fetch(address).then(
      () => true,
      () => false,
    );

    if (up) return;

    await Bun.sleep(200);
  }

  throw new Error(`${address} does not answer.`);
};

/** What `patient` reads of a step. The rest of it is for the app. */
interface Step {
  /** The element that it presses. */
  readonly key?: string;
  readonly wait_s?: number;
}

/**
 * The script of a flow, where each step waits until its element is there. The window has a clock
 * of its own, which runs faster than the one of the sample server: without the wait, a step can
 * come before the answer that it needs.
 */
const patient = (name: string) => {
  const steps: ReadonlyArray<Step> = JSON.parse(
    readFileSync(`native/mac/parity/flows/${name}.json`, "utf8"),
  );

  const path = `${OUT}/${name}.script.json`;

  writeFileSync(
    path,
    JSON.stringify(steps.map((step) => ("key" in step ? { wait_s: 5, ...step } : step))),
  );

  return path;
};

const play = async (
  name: string,
  { scene, shows, size = "1280x1000", data }: Flow,
  port: number,
) => {
  const api = `http://localhost:${port}`;

  const server = Bun.spawn(["bun", "scripts/dev-api.ts"], {
    env: { ...process.env, ...data, PORT: String(port), FARSTEP_DEV_TOKEN: "devtoken" },
    stdio: ["ignore", "ignore", "ignore"],
  });

  try {
    await waitFor(api);

    const app = Bun.spawn(
      // One option and its value on each line.
      // oxfmt-ignore
      [
        APP,
        "--scene", scene,
        "--script", patient(name),
        "--size", size,
        "--scale", "1",
        "--realtime",
        "--at", "mark:end",
        "--snap", `${OUT}/${name}.png`,
        "--tree", `${OUT}/${name}.json`,
      ],
      {
        env: {
          ...process.env,
          // A home of its own: the app keeps its settings and lists there.
          HOME: `${process.cwd()}/${OUT}/home-${name}`,
          FARSTEP_API_URL: api,
          FARSTEP_TOKEN: "devtoken",
        },
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 90_000,
      },
    );

    const said = await new Response(app.stderr).text();
    const code = await app.exited;
    const why = said.split("\n").filter((line) => line !== "" && !line.startsWith("rune:"));

    if (code !== 0) return why.join(" ") || `The app ended with ${code}.`;

    return readFileSync(`${OUT}/${name}.json`, "utf8").includes(shows)
      ? ""
      : `The window does not show "${shows}".`;
  } catch (error) {
    return String(error);
  } finally {
    server.kill();
  }
};

const wanted = Object.entries(FLOWS).filter(([name]) => name.includes(process.argv[2] ?? ""));

mkdirSync(OUT, { recursive: true });

mkdirSync("/tmp/site", { recursive: true });

// What the flows attach and upload.
writeFileSync("/tmp/notes.md", "# Notes\n");

writeFileSync("/tmp/dropped.md", "# Dropped\n");

writeFileSync("/tmp/site/index.html", "<p>Hello</p>\n");

copyFileSync("native/mac/assets/dmg/background.png", "/tmp/shot.png");

const waiting = [...wanted.entries()];
let failed = 0;

const worker = async () => {
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    const [index, [name, flow]] = next;
    const problem = await play(name, flow, FIRST_PORT + index);

    console.log(problem === "" ? `passed  ${name}` : `FAILED  ${name}: ${problem}`);

    if (problem !== "") failed += 1;
  }
};

await Promise.all(Array.from({ length: AT_ONCE }, worker));

process.exit(failed === 0 ? 0 : 1);
