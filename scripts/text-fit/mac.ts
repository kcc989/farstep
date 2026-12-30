/**
 * Draws each screen of the Mac app with names that are too long, presses each kind of button once,
 * and finds the text that leaves its box (`tree.ts`).
 *
 *   cargo build                              # in native/mac
 *   bun scripts/text-fit/mac.ts [scene]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { each, freshFolder, report, type Seen, startSample, TOKEN } from "./sample.ts";
import { faultsOf, type Tree } from "./tree.ts";

const APP = "native/mac/target/debug/farstep-mac";
const OUT = freshFolder("test-results/text-fit-mac");
const PORT = 9280;

const WIDE = "1280x820";

/** The panel at the side is open and has little room. */
const MIDDLE = "1040x720";

/** Half of a small screen, where the panels go over the chat. */
const NARROW = "860x700";

/** A drawing takes a processor for half a second. */
const DRAWS = navigator.hardwareConcurrency;

/** A press mostly waits: the app runs in real time, so that answers of the server can come. */
const PRESSES = DRAWS * 4;

/** The app did not start or draw. A press can also miss: what it needs is gone, or is below the fold. */
const LIMIT_MS = 30_000;

interface Shot {
  readonly scene: string;
  readonly size: string;
  /** The key of what is pressed. */
  readonly press?: string;
}

const nameOf = ({ press, scene, size }: Shot) =>
  `${scene} ${size}${press === undefined ? "" : `, after a press on ${press}`}`;

const sample = await startSample(PORT);
const seen: Array<Seen> = [];

const pressing = (key: string) => [
  { t: 0.2, type: "tap", key, wait_s: 3 },
  { t: 0.7, type: "mark", name: "end" },
];

/** Writes the tree of a screen, and with `picture` how it looks too. Says if the app could do it. */
const run = async (shot: Shot, file: string, picture: boolean) => {
  const path = `${OUT}/${file}`;
  const { press } = shot;

  if (press !== undefined) writeFileSync(`${path}.script.json`, JSON.stringify(pressing(press)));

  const app = Bun.spawn(
    // One option and its value on each line.
    // oxfmt-ignore
    [
      APP,
      "--scene", shot.scene,
      "--size", shot.size,
      "--scale", "1",
      ...(picture ? ["--snap", `${path}.png`] : []),
      "--tree", `${path}.json`,
      ...(press === undefined ? [] : ["--script", `${path}.script.json`, "--realtime", "--at", "mark:end"]),
    ],
    {
      env: {
        ...process.env,
        // A home of its own: the app keeps its settings and lists there.
        HOME: `${process.cwd()}/${OUT}/home-${file}`,
        FARSTEP_API_URL: sample.address,
        FARSTEP_TOKEN: TOKEN,
      },
      stdio: ["ignore", "ignore", "ignore"],
      timeout: LIMIT_MS,
    },
  );

  return (await app.exited) === 0;
};

/** The screen as a tree, or null when the app could not draw it. */
const draw = async (shot: Shot, file: string): Promise<Tree | null> => {
  if (!(await run(shot, file, false))) return null;

  const tree: Tree = JSON.parse(readFileSync(`${OUT}/${file}.json`, "utf8"));
  const faults = faultsOf(tree);

  // A picture takes a quarter of the time of a drawing, so only a fault gets one.
  if (faults.length > 0) await run(shot, file, true);

  for (const fault of faults)
    seen.push({ on: `${nameOf(shot)} (${file}.png)`, same: kindOf(fault.path), what: fault.what });

  return tree;
};

/** A path or a key with no names and numbers of the sample data: what is the same for each row. */
const kindOf = (path: string) =>
  path
    .replaceAll(/(?:thr|proj|chat|appr|cred|mcp|iss|edt|wfr|bak)_\w+/g, "*")
    .replaceAll(/-with-a-long-name[^/]*| and keep each word[^/]*/g, "*")
    .replaceAll(/\b(?:msg|row|step)-[^/]*/g, "row")
    .replaceAll(/[\da-f]{7,}|\d+/g, "*");

/** The buttons that a person can press on a screen, each kind once in all the run. */
const pressed = new Set<string>();

const buttonsOf = ({ elements, viewport: [, height] }: Tree) =>
  elements.flatMap(({ key, opacity, rect: [, top, , tall], role }) => {
    if (key === undefined || role !== "button" || opacity < 0.05 || top < 0 || top + tall > height)
      return [];

    const kind = kindOf(key);

    if (pressed.has(kind)) return [];

    pressed.add(kind);

    return [key];
  });

const list = Bun.spawn([APP, "--list-scenes"], { stderr: "ignore" });

const scenes = (await new Response(list.stdout).text())
  .split("\n")
  .filter((scene) => scene !== "" && scene.includes(process.argv[2] ?? ""));

const trees = new Map<string, Tree>();
const broken: Array<string> = [];

const screens = scenes.flatMap((scene): ReadonlyArray<Shot> => [
  { scene, size: WIDE },
  { scene, size: MIDDLE },
  { scene, size: NARROW },
]);

await each(screens, DRAWS, async (shot) => {
  const tree = await draw(shot, `${shot.scene}-${shot.size}`);

  if (tree === null) broken.push(nameOf(shot));

  if (tree !== null && shot.size === WIDE) trees.set(shot.scene, tree);
});

const presses = scenes.flatMap((scene) => {
  const tree = trees.get(scene);

  return tree === undefined
    ? []
    : buttonsOf(tree).map((press): Shot => ({ scene, size: WIDE, press }));
});

let missed = 0;

await each(presses, PRESSES, async (shot, index) => {
  if ((await draw(shot, `press-${index}`)) === null) missed += 1;
});

sample.stop();

console.log(`${screens.length} drawings and ${presses.length} presses, of which ${missed} missed.`);

if (broken.length > 0) throw new Error(`The app did not draw: ${broken.join(", ")}`);

// A few presses miss, because an answer of the sample data came first. All of them is a fault here.
if (missed > presses.length / 5) throw new Error("Too many presses missed.");

report(seen, screens.length + presses.length - missed, OUT);
