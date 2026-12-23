/**
 * An agent of Farstep fixes a fault that a night run found (docs/scenarios.md, "The fix").
 * The workflow .github/workflows/fix.yml runs these in order, in three jobs:
 *
 *   bun scripts/fix.ts pick [issue]   choose the issue, write test-results/fix-task.json
 *   bun scripts/acceptance.ts fix     the agent's work, on a test deployment (test-deploy.ts)
 *   bun scripts/fix.ts apply          take its change into this checkout, if the rules allow it
 *   bun scripts/fix.ts check          format, lint, types and tests of the changed checkout
 *   bun scripts/fix.ts config         the checks for its deployment, for test-deploy.ts
 *   bun scripts/fix.ts judge          read the plays on the changed Farstep
 *   bun scripts/fix.ts propose        a pull request, or a comment that says why there is none
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as Schema from "effect/Schema";
import {
  Comment,
  MAX_TRIES,
  Task,
  Verdict,
  branchOf,
  changedOf,
  failedComment,
  judge,
  openFaults,
  problemsOf,
  pullRequestOf,
  taskOf,
  triesOf,
} from "./fix/rules.ts";
import { Run } from "./play/faults.ts";
import { env, github, issuesOf } from "./play/github.ts";

const OUT = "test-results";
const TASK = `${OUT}/fix-task.json`;
const SAID = `${OUT}/fix-said.md`;
const PATCH = `${OUT}/fix.patch`;
const CHECKS = `${OUT}/checks.json`;
const VERDICT = `${OUT}/fix-verdict.json`;

const run = (command: string, ...args: ReadonlyArray<string>) => {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

  return { ok: status === 0, stdout, all: `${stdout}\n${stderr}`.trim() };
};

const git = (...args: ReadonlyArray<string>) => {
  const { ok, stdout, all } = run("git", ...args);

  if (!ok) throw new Error(`git ${args[0] ?? ""}: ${all.slice(-500)}`);

  return stdout;
};

const taskNow = () => Schema.decodeUnknownSync(Task)(JSON.parse(readFileSync(TASK, "utf8")));
const said = () => (existsSync(SAID) ? readFileSync(SAID, "utf8").trim().slice(0, 3000) : "");

const runUrl = () =>
  `https://github.com/${env("GITHUB_REPOSITORY")}/actions/runs/${env("GITHUB_RUN_ID")}`;

/** This try is over, and the reason is for the issue and the next try. */
const refuse = (problem: string) => {
  writeFileSync(VERDICT, JSON.stringify({ problem }));
  throw new Error(problem);
};

/* ---------- The issue ---------- */

const Pull = Schema.Struct({
  state: Schema.Literals(["open", "closed"]),
  merged_at: Schema.NullOr(Schema.String),
});

const pick = async (named: string) => {
  const all = await issuesOf();
  const [owner = ""] = env("GITHUB_REPOSITORY").split("/");

  const wanted =
    named === "" ? openFaults(all) : all.filter(({ number }) => number === Number(named));

  for (const issue of wanted) {
    const pulls = Schema.decodeUnknownSync(Schema.Array(Pull))(
      await (await github(`/pulls?state=all&head=${owner}:${branchOf(issue.number)}`)).json(),
    );

    const tries = triesOf(
      Schema.decodeUnknownSync(Schema.Array(Comment))(
        await (await github(`/issues/${issue.number}/comments?per_page=100`)).json(),
      ),
    );

    // One that waits for a person, one that a person refused, and one that is too hard.
    if (
      named === "" &&
      (tries.length >= MAX_TRIES ||
        pulls.some((pull) => pull.state === "open" || pull.merged_at === null))
    ) {
      console.log(`#${issue.number} waits for a person.`);
      continue;
    }

    const task = taskOf(issue, tries);

    if (task === null) continue;

    writeFileSync(TASK, JSON.stringify(task, null, 2));
    console.log(`#${task.issue} ${task.title}\n\n${task.text}`);

    if (env("GITHUB_OUTPUT") !== "") appendFileSync(env("GITHUB_OUTPUT"), `issue=${task.issue}\n`);

    return;
  }

  console.log("No fault to fix.");
};

/* ---------- The change ---------- */

/** Take the change into the index of this checkout. The rules see what git made of it. */
const apply = () => {
  // No words of the agent: its deployment did not come up, and that is no try.
  if (!existsSync(SAID)) throw new Error("The agent did not work.");

  if (!existsSync(PATCH)) return refuse("The agent made no change.");

  const { ok, all } = run("git", "apply", "--index", "--whitespace=nowarn", PATCH);

  if (!ok) return refuse(`The change does not apply: ${all.slice(-500)}`);

  const problems = problemsOf(
    changedOf(
      git("diff", "--cached", "--raw", "--no-renames"),
      git("diff", "--cached", "--numstat", "--no-renames"),
    ),
  );

  if (problems.length > 0) return refuse(problems.join(" "));

  console.log(git("diff", "--cached", "--stat"));
};

const check = () => {
  // The format is no reason to refuse a fix: it is made right here, and is part of the change.
  run("bun", "run", "fmt");
  git("add", "--update");
  writeFileSync(PATCH, git("diff", "--cached", "--binary"));

  for (const name of ["lint", "typecheck", "test"]) {
    const { ok, all } = run("bun", "run", name);

    console.log(`${ok ? "passed" : "FAILED"}  ${name}`);

    if (!ok) {
      console.log(all.slice(-6000));

      return refuse(`\`bun run ${name}\` fails: ${all.slice(-1500)}`);
    }
  }
};

const plays = () =>
  Schema.decodeUnknownSync(Run)(JSON.parse(readFileSync(`${OUT}/scenarios.json`, "utf8")));

const decide = async () => {
  if (!existsSync(`${OUT}/scenarios.json`))
    return refuse("The changed Farstep could not be deployed and played.");

  const checks = existsSync(CHECKS)
    ? Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Boolean))(
        JSON.parse(readFileSync(CHECKS, "utf8")),
      )
    : {};

  const problem = judge(plays(), taskNow(), await issuesOf(), checks);

  if (problem !== null) return refuse(problem);

  writeFileSync(VERDICT, JSON.stringify({ problem }));
  console.log("The fix holds.");
};

/* ---------- The end ---------- */

const propose = async () => {
  const task = taskNow();

  // The run broke, not the fix. Nothing to tell, and the next night tries again.
  if (!existsSync(VERDICT)) throw new Error("The change was not judged.");

  const { problem } = Schema.decodeUnknownSync(Verdict)(JSON.parse(readFileSync(VERDICT, "utf8")));

  if (problem !== null) {
    console.log(`No fix: ${problem}`);
    await github(`/issues/${task.issue}/comments`, "POST", {
      body: failedComment(problem, said(), runUrl()),
    });

    return;
  }

  const { title, body } = pullRequestOf(task, plays(), said(), runUrl());
  const branch = branchOf(task.issue);

  apply();
  git("checkout", "-q", "-B", branch);
  git(
    "-c",
    "user.name=github-actions[bot]",
    "-c",
    "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    "commit",
    "-q",
    "-m",
    title,
  );
  git("push", "-q", "--force", "origin", branch);

  try {
    await github("/pulls", "POST", { title, body, head: branch, base: env("GITHUB_REF_NAME") });
    console.log(`Proposed: ${title}`);
  } catch (error) {
    // A repository can forbid pull requests by workflows. The branch is there then.
    await github(`/issues/${task.issue}/comments`, "POST", {
      body: `An agent fixed this in the branch \`${branch}\`, and the scenario passes there. The pull request could not be opened (${String(error)}): [open it](https://github.com/${env("GITHUB_REPOSITORY")}/compare/${env("GITHUB_REF_NAME")}...${branch}?expand=1). To let the next one open by itself: Settings > Actions > General > "Allow GitHub Actions to create and approve pull requests".\n\n${body}`,
    });
  }
};

const main = async () => {
  const [command = "help", argument = ""] = process.argv.slice(2);

  mkdirSync(OUT, { recursive: true });

  switch (command) {
    case "pick":
      return pick(argument.trim());
    case "apply":
      return apply();
    case "check":
      return check();
    case "config": {
      // What the changed Farstep has to pass, as settings for scripts/test-deploy.ts.
      const { check: name } = taskNow();

      console.log(
        JSON.stringify({ checks: [...(name === null ? [] : [{ name }]), { name: "scenarios" }] }),
      );

      return;
    }

    case "judge":
      return decide();
    case "propose":
      return propose();
    default:
      console.log(
        "commands: pick [issue], apply, check, config, judge, propose (docs/scenarios.md)",
      );
  }
};

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
