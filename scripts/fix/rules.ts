/** What a fix by an agent may be, and which issue is next. Pure. */
import * as Schema from "effect/Schema";
import { BOT, Run, type Issue, idOf, isOurs, isRejected, learned, quiet } from "../play/faults.ts";

/** After this many tries, a person has to look at the issue. */
export const MAX_TRIES = 3;

/** A fix of one fault is small. A larger one is another thing than a fix. */
const MAX_LINES = 600;

/** What the runs hand to each other, in test-results/. */
export const Task = Schema.Struct({
  issue: Schema.Number,
  /** What proves the fix: its scenario, or a check of scripts/acceptance.ts. */
  scenario: Schema.String,
  check: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** The text that the agent gets. */
  text: Schema.String,
});

export type Task = typeof Task.Type;

/** The end of one try. `problem`: why it is no fix; null when its scenario passes. */
export const Verdict = Schema.Struct({ problem: Schema.NullOr(Schema.String) });

export const Comment = Schema.Struct({
  body: Schema.NullOr(Schema.String),
  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
});

const MARK = "<!-- farstep-fix: no -->";

export const branchOf = (issue: number) => `fix/issue-${issue}`;

/** What earlier tries came to, oldest first. Only the words of this workflow count. */
export const triesOf = (comments: ReadonlyArray<typeof Comment.Type>) =>
  comments.flatMap(({ body, user }) =>
    user?.login === BOT && body?.startsWith(MARK) === true ? [body.slice(MARK.length).trim()] : [],
  );

/** The checks of scripts/acceptance.ts that an issue may name: they need no browser. */
const CHECKS = new Set(["smoke", "pipeline", "copies", "flow", "artifacts"]);

/** The check under the heading "Check" of an issue, for a fault that no player can see. */
const checkIn = (issue: Issue) => {
  const name = /(?:^|\n)## Check\s*\n`?([a-z-]+)`?/.exec(
    (issue.body ?? "").replaceAll("\r\n", "\n"),
  )?.[1];

  return name !== undefined && CHECKS.has(name) ? name : null;
};

const canBeProved = (issue: Issue) => learned([issue]).length === 1 || checkIn(issue) !== null;

/** The open faults that an agent may try, oldest first. */
export const openFaults = (issues: ReadonlyArray<Issue>) =>
  issues
    .filter((issue) => issue.state === "open" && isOurs(issue) && canBeProved(issue))
    .toSorted((a, b) => a.number - b.number);

export const taskOf = (issue: Issue, tries: ReadonlyArray<string>): Task | null => {
  if (!isOurs(issue) || isRejected(issue) || !canBeProved(issue)) return null;

  return {
    issue: issue.number,
    scenario: idOf(issue),
    check: checkIn(issue),
    title: issue.title,
    text: [
      "Fix this fault in Farstep. A test run found it in the web app.",
      (issue.body ?? "").replace(/\n## About\n[\s\S]*$/, "").replaceAll(/<!--.*?-->/g, ""),
      ...(tries.length === 0
        ? []
        : [
            `## Earlier tries that did not fix it\n${tries.map((text) => `- ${text.replaceAll("\n", "\n  ")}`).join("\n")}`,
          ]),
    ]
      .join("\n\n")
      .trim(),
  };
};

/** One file of a change, as `git diff --raw --numstat` tells it. */
export interface Changed {
  readonly path: string;
  readonly status: string;
  readonly mode: string;
  readonly lines: number;
}

const ALLOWED = /^packages\/(?:contract|docs|server|web)\/src\//;

/** It reads the scenarios, for the players too. */
const JUDGE = new Set(["packages/server/src/lib/Acceptance.ts"]);

/**
 * Why this change may not be tried; empty when it may. An agent must not change what judges it:
 * the scenarios, the players, the tests that are there, and the way a deployment is made.
 */
export const problemsOf = (files: ReadonlyArray<Changed>): ReadonlyArray<string> => {
  const lines = files.reduce((sum, file) => sum + file.lines, 0);

  return [
    ...(files.length === 0 ? ["There is no change."] : []),
    ...files.flatMap(({ path, status, mode }) => {
      if (!ALLOWED.test(path) || JUDGE.has(path))
        return [
          `${path} may not change. A fix stays in packages/{contract,docs,server,web}/src, and leaves the scenarios, scripts, workflows, dependencies and deploy files alone.`,
        ];

      if (/\.test\.tsx?$/.test(path) && status !== "A")
        return [
          `${path} is a test that is there already. Add a new test file, and leave it as it is.`,
        ];

      return status !== "D" && mode !== "100644" ? [`${path} is not a usual file.`] : [];
    }),
    ...(lines > MAX_LINES
      ? [`The change has ${lines} lines. A fix has ${MAX_LINES} at most.`]
      : []),
  ];
};

/** Reads `git diff --raw` and `git diff --numstat`, both with --no-renames. */
export const changedOf = (raw: string, numstat: string): ReadonlyArray<Changed> => {
  const lines = new Map(
    numstat.split("\n").flatMap((line) => {
      const [added = "", removed = "", path] = line.split("\t");

      return path === undefined
        ? []
        : [[path, (Number(added) || 0) + (Number(removed) || 0)] as const];
    }),
  );

  return raw.split("\n").flatMap((line) => {
    const found = /^:\d+ (\d+) \S+ \S+ ([A-Z])\d*\t(.+)$/.exec(line);

    if (found === null) return [];

    const [, mode = "", status = "", path = ""] = found;

    return [{ path, status, mode, lines: lines.get(path) ?? 0 }];
  });
};

/** Whether the plays on the changed Farstep prove the fix; why not, if they do not. */
export const judge = (
  run: Run,
  task: Task,
  issues: ReadonlyArray<Issue>,
  checks: Readonly<Record<string, boolean>> = {},
): string | null => {
  const own = run.results.find(({ id }) => id === task.scenario);

  if (task.check !== null && checks[task.check] !== true)
    return `The check "${task.check}" still fails.`;

  if (task.check === null && own === undefined) return "Its scenario was not played.";

  if (own !== undefined && own.result !== "passed")
    return `The scenario still does not pass (${own.result}). What the player saw: ${own.saw}`;

  const known = new Set(openFaults(issues).map(idOf));

  const broken = run.results.filter(
    ({ id, result }) => (result === "failed" || result === "withheld") && !known.has(id),
  );

  return broken.length === 0
    ? null
    : `The scenario passes, but others do not any more. ${broken.map(({ title, saw }) => `"${title}": ${saw}`).join(" ")}`;
};

export const failedComment = (problem: string, said: string, runUrl: string) =>
  [
    MARK,
    `An agent tried to fix this, and the fix did not hold. ${quiet(problem)}`,
    ...(said === "" ? [] : [`What the agent said: ${quiet(said)}`]),
    `[The run](${runUrl})`,
  ].join("\n\n");

export const pullRequestOf = (task: Task, run: Run, said: string, runUrl: string) => ({
  title: `Fix: ${task.title}`,
  body: [
    `Fixes #${task.issue}`,
    "Farstep's own agent wrote this, on a test deployment. No person has read it yet.",
    `## What the agent says\n${said === "" ? "Nothing." : quiet(said)}`,
    `## Proof\nThis change was deployed as a new Farstep, and ${task.check === null ? "the scenario of the issue" : `the check "${task.check}"`} passes there. All scenarios: ${run.results.filter(({ result }) => result === "passed").length} of ${run.results.length} passed. Format, lint, types and tests passed too. [The run](${runUrl})`,
    "The agent could not change the scenarios, the players, the tests that were there, or how Farstep is deployed. GitHub does not start CI for a pull request that a workflow opens: close and open it to run CI here.",
    "Not right? Close it without a merge, and no agent tries this issue again.",
  ].join("\n\n"),
});
