/** What the plays of a run mean, and what the project's issues say about them. Pure. */
import * as Schema from "effect/Schema";
import type { Scenario } from "../../packages/server/src/lib/Acceptance.ts";

/** The label of the issues that a run opens, and of those whose scenario it plays. */
export const LABEL = "scenario";

/** New issues of one run. More than this and a person stops reading them. */
export const MAX_NEW = 5;

export const Result = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
  /**
   * `unsteady`: it failed once and then passed, or was blocked once. `withheld`: it did not pass,
   * and may show a security weakness, so nothing more is said in public.
   */
  result: Schema.Literals(["passed", "failed", "blocked", "unsteady", "withheld"]),
  saw: Schema.String,
  steps: Schema.Array(Schema.String),
  errors: Schema.Array(Schema.String),
  /** Where it came from: the repository, an issue, or this run's search. */
  from: Schema.Literals(["repository", "issue", "search"]),
});

export type Result = typeof Result.Type;

export const Run = Schema.Struct({
  commit: Schema.String,
  results: Schema.Array(Result),
});

export type Run = typeof Run.Type;

export const Issue = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "closed"]),
  state_reason: Schema.optional(Schema.NullOr(Schema.String)),
  author_association: Schema.String,
  user: Schema.NullOr(Schema.Struct({ login: Schema.String })),
});

export type Issue = typeof Issue.Type;

export const BOT = "github-actions[bot]";
const TEAM = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

/** Anyone can open an issue here, so only those of the team and of this run count. */
export const isOurs = (issue: Issue) =>
  issue.user?.login === BOT || TEAM.has(issue.author_association);

/** A person said that this is no fault. It is not played and not reported again. */
export const isRejected = (issue: Issue) =>
  issue.state === "closed" && issue.state_reason === "not_planned";

export const idOf = (issue: Issue) =>
  /<!-- scenario: ([\w/.-]+) -->/.exec(issue.body ?? "")?.[1] ?? `issue/${issue.number}`;

/** The text under the heading "Scenario", to the next heading of the same kind. */
const scenarioIn = (body: string) =>
  /(?:^|\n)## Scenario\s*\n([\s\S]*?)(?=\n## |\n<!-- |$)/
    .exec(body.replaceAll("\r\n", "\n"))?.[1]
    ?.trim() ?? "";

/** The scenarios that issues hold: each fault that was found once is tried in every run. */
export const learned = (issues: ReadonlyArray<Issue>): ReadonlyArray<Scenario> =>
  issues.flatMap((issue) => {
    const text = scenarioIn(issue.body ?? "");

    return isOurs(issue) && !isRejected(issue) && text !== ""
      ? [{ id: idOf(issue), title: issue.title, text, source: "project" as const }]
      : [];
  });

/** Two plays give the result. A failure counts only when a second player, who was not told, sees it. */
export const verdict = (
  results: ReadonlyArray<"passed" | "failed" | "blocked">,
): Result["result"] => {
  const [first = "blocked"] = results;

  return results.every((result) => result === first) ? first : "unsteady";
};

export type Step =
  | { readonly do: "open"; readonly result: Result }
  | { readonly do: "reopen"; readonly issue: number; readonly result: Result }
  | { readonly do: "close"; readonly issue: number; readonly result: Result };

/** What to change in the project's issues after a run. */
export const planOf = (run: Run, issues: ReadonlyArray<Issue>): ReadonlyArray<Step> => {
  const byId = new Map(
    issues
      .values()
      .filter(isOurs)
      .map((issue) => [idOf(issue), issue]),
  );

  let opened = 0;

  return run.results.flatMap((result): ReadonlyArray<Step> => {
    const issue = byId.get(result.id);

    if (issue === undefined) {
      if (result.result !== "failed" || opened === MAX_NEW) return [];

      opened += 1;

      return [{ do: "open", result }];
    }

    if (isRejected(issue)) return [];

    if (issue.state === "closed" && result.result === "failed")
      return [{ do: "reopen", issue: issue.number, result }];

    // Only an issue that this run's kind opened is closed by it: a person closes their own.
    return issue.state === "open" && result.result === "passed" && issue.user?.login === BOT
      ? [{ do: "close", issue: issue.number, result }]
      : [];
  });
};

/** No names in a public text wake a person up. */
export const quiet = (text: string) =>
  text.replaceAll("@", "@\u200B").replaceAll("<!--", "&lt;!--");

export const bodyOf = (result: Result, commit: string, runUrl: string) =>
  [
    `<!-- scenario: ${result.id} -->`,
    "A test run found this in the web app. Two plays, each in a new window, ended the same way.",
    `## Scenario\n${quiet(result.text)}`,
    `## What happened\n${quiet(result.saw)}`,
    ...(result.errors.length === 0
      ? []
      : [
          `## Errors\n${[...new Set(result.errors)].map((error) => `- \`${quiet(error).replaceAll("`", "'")}\``).join("\n")}`,
        ]),
    `## What was done\n<details><summary>${result.steps.length} actions</summary>\n\n\`\`\`text\n${quiet(result.steps.join("\n")).replaceAll("```", "'''")}\n\`\`\`\n</details>`,
    `## About\nCommit ${commit}. [The run](${runUrl}) has a picture of the end.\n\nThe scenario is played in every run from now on, and the run closes this issue when it passes. Not a fault? Close it as not planned, and it is not reported again.`,
  ].join("\n\n");

export const summaryOf = (run: Run, usd: number) => {
  const count = (kind: Result["result"]) =>
    run.results.filter(({ result }) => result === kind).length;

  return [
    `${count("passed")} passed, ${count("failed")} failed, ${count("unsteady")} unsteady, ${count("blocked")} blocked${count("withheld") === 0 ? "" : `, ${count("withheld")} withheld`}. Model cost: $${usd.toFixed(3)}.`,
    "",
    "| Result | Scenario | What the player saw |",
    "| ------ | -------- | ------------------- |",
    ...run.results.map(
      ({ result, title, saw }) =>
        `| ${result} | ${quiet(title)} | ${result === "passed" ? "" : quiet(saw).replaceAll("|", "\\|").replaceAll("\n", " ")} |`,
    ),
  ].join("\n");
};
