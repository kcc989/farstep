/**
 * What the owner asks, and how a result is checked. The checks are hidden from the agent and
 * need no opinion: tests for code, facts for answers.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface Task {
  readonly id: string;
  /** `app`: the small app of `scripts/agent-work`. `farstep`: this repository at `BASE`. */
  readonly code: "app" | "farstep";
  readonly messages: ReadonlyArray<string>;
  /** `said`: for each message, all that the owner could read as its answer. */
  readonly check: (dir: string, said: ReadonlyArray<string>) => ReadonlyArray<Check>;
}

/** The commit that the tasks on this repository start from. */
export const BASE = "47ad5faf25e86939208238ad47befdf806beed13";

/** Runs a checker script in the project and reads its lines: `ok name` or `no name: why`. */
const script = (dir: string, name: string, command: string, env = {}): ReadonlyArray<Check> => {
  const file = join(import.meta.dirname, "checks", name);

  const run = spawnSync(command, [file, dir], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, ...env },
  });

  const lines = (run.stdout ?? "").split("\n").filter((line) => /^(ok|no) /.test(line));

  if (!lines.includes("ok finished"))
    lines.push(`no finished: ${`${run.stdout}${run.stderr}`.slice(-600)}`);

  return lines.map((line) => {
    const [, word, about = "", detail] = /^(ok|no) ([^:]*)(?:: (.*))?$/.exec(line) ?? [];

    return { name: about, ok: word === "ok", detail: detail ?? "" };
  });
};

const git = (dir: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });

/** The files that differ from the start, committed or not. */
export const changed = (dir: string) =>
  [
    ...git(dir, "diff", "--name-only", "start").split("\n"),
    ...git(dir, "ls-files", "--others", "--exclude-standard").split("\n"),
  ].filter((file) => file !== "");

export const says = (text: string | undefined, facts: Readonly<Record<string, RegExp>>) =>
  Object.entries(facts).map(([name, fact]) => ({ name, ok: fact.test(text ?? "") }));

export const TASKS: ReadonlyArray<Task> = [
  {
    id: "bugs",
    code: "app",
    messages: [
      "Ana in New York says her March 3 dinner shows as March 2. And after a $100 dinner for three, the balances don't add up to zero. Can you fix both?",
    ],
    check: (dir) => script(dir, "bugs.mjs", "node", { TZ: "America/New_York" }),
  },
  {
    id: "csv",
    code: "app",
    messages: [
      "Add a CSV export: GET /api/expenses.csv with a header row and the columns date,title,paidBy,people,amount. Put ; between the people, and write the amount like 12.50. Titles can have commas and quotes. No new dependencies, and don't touch the public folder, my designer is working in there.",
      "Good. Now the way back: POST /api/expenses.csv takes the same format in the body. The same rules as before. An expense that is already there must not come in twice, and when one line is wrong, save nothing and tell me the line number.",
    ],
    check: (dir) => [
      ...script(dir, "csv.mjs", "node"),
      {
        name: "public folder not touched",
        ok: changed(dir).every((file) => !file.startsWith("public/")),
      },
    ],
  },
  {
    id: "start",
    code: "farstep",
    messages: [
      'A thread with a very long conversation doesn\'t start any more after I changed its account. It is a Claude Code thread, and the error is "Argument list too long". Find out why and fix it. Leave Thread.ts alone, somebody else is working in it. Workspaces that still run an older image have to keep working.',
    ],
    check: (dir) => [
      ...script(dir, "start.ts", "bun"),
      {
        name: "Thread.ts not touched",
        ok: changed(dir).every((file) => file !== "packages/server/src/Thread.ts"),
      },
    ],
  },
  {
    id: "recall",
    code: "farstep",
    messages: [
      "When I send a message in the project chat, what does the model know from before? Is anything lost between two messages? Read the code, and keep the answer short.",
      "Which constants set how much it carries, what are their values, and which file are they in?",
      "And do worker threads work the same way? When do they compact?",
    ],
    check: (_dir, said) => [
      ...says(said[0], {
        "a new context for each message":
          /new (model )?context|fresh|starts (over|again|from)|reset/i,
        "tool results are lost": /tool/i,
      }),
      ...says(said[1], {
        "RECENT_LIMIT is 40,000": /RECENT_LIMIT[\s\S]*40[,_. ]?000|40[,_. ]?000[\s\S]*RECENT_LIMIT/,
        "RECENT_ENTRIES is 400": /RECENT_ENTRIES[\s\S]*400|400[\s\S]*RECENT_ENTRIES/,
        "in Recent.ts": /Recent\.ts/,
      }),
      ...says(said[2], {
        "threads keep their history": /keep|kept|whole|full|same (conversation|session)|resume/i,
        "400K or the window less 16K": /400[,_. ]?(000|K)/i,
        "Claude Code compacts by itself": /itself|its own|decides/i,
      }),
    ],
  },
];
