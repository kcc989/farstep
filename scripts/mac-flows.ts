/**
 * Plays the scripted flows of the Mac app with no window, each against sample data of its own.
 *
 *   cargo build                      # in native/mac
 *   bun scripts/mac-flows.ts [name]
 *
 * A flow fails when it wants to press something that is not there or is covered, and when the
 * window at the end does not hold the words that the flow is about, or has text that leaves its box.
 *
 * Keep them few: a merge waits for them, and a new layout breaks them. Add one when a fault would
 * lose what a person wrote, answer or merge the wrong thing, or stop a main task. Not for a way
 * from one screen to another.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { faultsOf, type Tree } from "./text-fit/tree.ts";

const APP = "native/mac/target/debug/farstep-mac";
const OUT = "test-results/mac";
const FIRST_PORT = 9300;

/** Each one takes some 200 MB of memory and little of the processor, because it runs in real time. */
const AT_ONCE = Number(process.env["AT_ONCE"] ?? 8);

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
  // The project chat answers a question and an approval of two threads. Each thread then works.
  "chat-asked": { scene: "chat-asked", shows: "Thinking", size: "1440x1000" },
  // A file dropped on the panel goes to the project, not to the message of the chat around it.
  context: { scene: "chat", shows: "Context", size: "1280x1140" },
  "deployment-update": { scene: "home", shows: "Approve the update on Cloudflare" },
  document: { scene: "thread", shows: "Read this first." },
  // A file dropped on the open menu of the project chat goes to that chat, also after a press on the
  // thread beside.
  drop: { scene: "chat", shows: "dropped.md" },
  // A new secret, a variable and a host that is only typed are saved, and the script goes away.
  environment: { scene: "environment", shows: '"Saved"', size: "1280x1500" },
  inbox: { scene: "home", shows: "Later · 1" },
  // The thread was open before and read farther up: the button goes to the question.
  "inbox-command": { scene: "home", shows: "Allow commands like this", size: "1440x1000" },
  // The thread was open before, and changed two repositories.
  "inbox-several": { scene: "home", shows: "Pull request #18 · kcc989/farstep" },
  issues: { scene: "home", shows: "Add a search box to the notes list" },
  // The app's own menus: of a right click in the message box, then of a project, worked by keys.
  menu: { scene: "chat", shows: "hue-Gray" },
  // A key goes into the prompt of an agent's question, and the prompt closes.
  "key-ask": { scene: "key-ask", shows: "The key is saved. The agent does not see it." },
  "mcp-input": { scene: "mcp-app", shows: "Farstep" },
  // The full value survives scrolling and replacing a selection; faultsOf checks the caret.
  "mcp-url": {
    scene: "plugins",
    shows: "https://example.org/services/abcdefghijklmnopqrstuvwxyz0123456789/writer/mcp",
    size: "860x700",
  },
  // The callback, not another press, brings back this connection's tools.
  "mcp-sign-in": {
    scene: "plugins",
    shows: "1 tool",
    data: { FARSTEP_DEV_MCP_SIGN_IN: "ok" },
  },
  "mcp-app-message": { scene: "mcp-app-message", shows: "Triage Linear inbox" },
  // Settings name merging only while changes merge by themselves. One press ends that.
  merging: {
    scene: "general",
    shows: "You can pick another model",
    data: { FARSTEP_DEV_MERGE: "auto" },
  },
  // The card and the row are one question: an answer to either is an answer to both.
  "merge-card": {
    scene: "home",
    shows: "Waits for its place",
    data: { FARSTEP_DEV_MERGE: "asked" },
  },
  // A change stored in Farstep merges from the thread beside the chat, when its review passes.
  "merge-beside": { scene: "chat", shows: "Waiting to merge", size: "1440x1000" },
  // The menu beside that button has the merge that does not wait for the review.
  "merge-now": { scene: "chat", shows: "Waiting to merge", size: "1440x1000" },
  // A person forces the merge of a change whose checks failed, and is asked once more first.
  "merge-force": { scene: "change", shows: "Merges it now", size: "1440x1000" },
  "model-menu": { scene: "thread", shows: "Extra high" },
  // The chat is there with its message while the server still makes it.
  "new-chat": { scene: "home", shows: "Thinking", data: { FARSTEP_DEV_SLOW_NEW: "60000" } },
  "new-chat-answer": { scene: "home", shows: "Updated the task list" },
  "page-fix": { scene: "page-fault", shows: "The agent corrects this artifact." },
  // A long pasted text goes with the message as a file, and a short one stays in the box.
  paste: { scene: "home", shows: "Pasted text 2.txt" },
  // A project's plugins stay in the window of its settings.
  plugins: { scene: "chat", shows: "settings-close" },
  reply: { scene: "home", shows: "Hello from the Mac app" },
  // In place of the message box: to the author, back by the change's card, and run again.
  "reviewer-again": { scene: "verifier", shows: '"Stop"' },
  "second-changes": { scene: "chat", shows: "Change #5 · field-notes", size: "1440x1000" },
  // From one reviewer to the next, and to the diff: the bar and its tabs stay.
  "thread-tabs": { scene: "reviewer", shows: "Click a line to comment on it.", size: "1440x900" },
  // The diff of the pull request that was merged before this one.
  "changes-earlier": { scene: "verifier", shows: "This one has ended" },
  "review-pane": { scene: "chat", shows: "Small fix only" },
  threads: { scene: "chat", shows: "Write failure-mode table" },
  // One of the four unread answers, one of them in a chat, is marked in the inbox.
  unread: { scene: "home", shows: "Unread messages · 3", size: "1280x1200" },
  // Words from search go under what was typed in the message box. They are not sent.
  "search-ask": { scene: "home", shows: "half a thought\\n\\nwhy is the export slow" },
  // Picks a model at the foot of the page, and saves from the head that stays in view.
  select: { scene: "general", shows: '"Saved"' },
  settings: { scene: "chat", shows: "half a thought" },
  // Another section and Escape leave what is typed in the fields.
  "typed-text": { scene: "chat", shows: "Half a rule. " },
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

    const drawn = readFileSync(`${OUT}/${name}.json`, "utf8");

    if (!drawn.includes(shows)) return `The window does not show "${shows}".`;

    const tree: Tree = JSON.parse(drawn);

    return faultsOf(tree)
      .map(({ what }) => what)
      .join(" ");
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
