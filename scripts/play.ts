/**
 * Plays the web app of a deployment as a person would (docs/scenarios.md).
 *
 *   bun scripts/play.ts scenarios [words]   the scenarios of .farstep/acceptance and of the issues
 *   bun scripts/play.ts search [pages]      look for new faults around pages of the user docs
 *   bun scripts/play.ts issues              write what the runs found to the project's issues
 *
 * The first two need FARSTEP_WEB_URL, FARSTEP_API and FARSTEP_TOKEN, as scripts/test-deploy.ts
 * gives them, and write test-results/. The last needs GITHUB_TOKEN and GITHUB_REPOSITORY.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import * as Schema from "effect/Schema";
import { type Scenario, scenariosOf } from "../packages/server/src/lib/Acceptance.ts";
import { openBrowser } from "./play/browser.ts";
import {
  type Issue,
  LABEL,
  Run,
  bodyOf,
  isRejected,
  learned,
  planOf,
  summaryOf,
  type Result,
  verdict,
} from "./play/faults.ts";
import { env, github, issuesOf } from "./play/github.ts";
import { type Tool, ask, spent } from "./play/model.ts";
import { isPrivate } from "./play/private.ts";
import { type Found, type Played, explore, play } from "./play/player.ts";

const OUT = "test-results";
const ACCEPTANCE = ".farstep/acceptance";
const DOCS = "packages/docs/src/content/docs";

/** Players at the same time. Each one has its own window, on the one deployment. */
const AT_ONCE = 6;

/** All of them must fail for a failure. One more player when a fix is refused for it (fix.yml). */
const PLAYS = Number(process.env["FARSTEP_PLAYS"] ?? "2");

/** No new play starts after this much, in US dollars. A usual run costs a few cents. */
const MAX_USD = Number(process.env["FARSTEP_PLAY_USD"] ?? "2");

/** Pages of the docs that say what a person sees in the web app with no other service. */
const PAGES = [
  "use/chats",
  "use/threads",
  "use/issues",
  "use/context",
  "use/memory",
  "use/artifacts",
  "use/automations",
  "use/goals",
  "use/review",
  "use/sharing",
  "use/shortcuts",
  "agents/controls",
  "agents/skills",
  "agents/models",
  "agents/environments",
  "agents/checks",
  "deploy/usage",
  "deploy/people",
];

const PAGES_A_RUN = 4;

/** Do the work with a few at a time, in order. */
const each = async <A, B>(items: ReadonlyArray<A>, work: (item: A) => Promise<B>) => {
  const results: Array<B> = [];
  const waiting = [...items.entries()];

  const worker = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
      results[next[0]] = await work(next[1]);
  };

  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  return results;
};

/* ---------- Plays ---------- */

const WITHHELD =
  "It may be about security, so it is not shown here. Play it at your desk (docs/scenarios.md).";

const playTwice = async (
  browser: Awaited<ReturnType<typeof openBrowser>>,
  scenario: Scenario,
  from: Result["from"],
): Promise<Result> => {
  const plays: Array<Played> = [];

  // A pass is a pass. What did not pass is played again by a player who does not know of it.
  while (plays.length < PLAYS && plays.at(-1)?.result !== "passed" && spent.usd < MAX_USD)
    plays.push(
      await play(browser, scenario).catch((error: Error): Played => ({
        result: "blocked",
        saw: `The player stopped: ${error.message.slice(0, 300)}`,
        errors: [],
        steps: [],
        picture: null,
      })),
    );

  const last = plays.at(-1);
  const result = verdict(plays.map((one) => one.result));

  const reports = plays.map(({ saw, errors: seen }) => [saw, ...seen].join("\n")).join("\n\n");

  if (result !== "passed" && (await isPrivate(`# ${scenario.title}\n\n${reports}`))) {
    // The words of the repository and its issues are public already. Those of a search are not.
    const isNew = from === "search";
    const title = isNew ? "Something that the search found" : scenario.title;

    console.log(`withheld  ${title}. ${WITHHELD}`);

    return {
      id: isNew ? "found/withheld" : scenario.id,
      title,
      text: isNew ? "" : scenario.text,
      result: "withheld",
      saw: WITHHELD,
      steps: [],
      errors: [],
      from,
    };
  }

  if (last?.picture && result !== "passed")
    writeFileSync(`${OUT}/${scenario.id.replaceAll("/", "-")}.jpg`, last.picture);

  console.log(`${result.padEnd(9)} ${scenario.title}`);

  if (result !== "passed")
    for (const { result: one, saw, steps } of plays) {
      console.log(`    ${one}: ${saw}`);

      if (one !== "passed") for (const step of steps) console.log(`      - ${step}`);
    }

  const errors = [...new Set(plays.flatMap((one) => one.errors))];

  for (const error of errors) console.log(`    ${error}`);

  return {
    id: scenario.id,
    title: scenario.title,
    text: scenario.text,
    result,
    saw: last?.saw ?? "Not played: the run reached its cost limit.",
    steps: last?.steps ?? [],
    errors,
    from,
  };
};

const save = (name: string, results: ReadonlyArray<Result>) => {
  const run: Run = { commit: env("GITHUB_SHA") || "local", results };
  const summary = summaryOf(run, spent.usd);

  writeFileSync(`${OUT}/${name}.json`, JSON.stringify(run, null, 2));
  console.log(`\n${summary.split("\n")[0] ?? ""} ${spent.calls} calls.`);

  if (env("GITHUB_STEP_SUMMARY") !== "")
    appendFileSync(env("GITHUB_STEP_SUMMARY"), `## ${name}\n\n${summary}\n\n`);
};

const scenarios = async (words: string) => {
  const files = readdirSync(ACCEPTANCE).filter((name) => name.endsWith(".md"));

  // The same text that the verifier reads out of git (lib/Acceptance.ts).
  const written = scenariosOf(
    files
      .map(
        (name) =>
          `\u001Eproject\t${ACCEPTANCE}/${name}\n${readFileSync(`${ACCEPTANCE}/${name}`, "utf8")}\n`,
      )
      .join(""),
  );

  const known = learned(await issuesOf());
  const ids = new Set(known.map(({ id }) => id));

  const all = [
    ...written
      .filter(({ id }) => !ids.has(id))
      .map((scenario) => ({ scenario, from: "repository" as const })),
    ...known.map((scenario) => ({ scenario, from: "issue" as const })),
  ].filter(({ scenario }) =>
    `${scenario.id} ${scenario.title}`.toLowerCase().includes(words.toLowerCase()),
  );

  const browser = await openBrowser();

  try {
    const results = await each(all, ({ scenario, from }) => playTwice(browser, scenario, from));

    save("scenarios", results);

    const failed = results.filter(({ result }) => result === "failed" || result === "withheld");

    if (failed.length > 0)
      throw new Error(`Failed: ${failed.map(({ title }) => title).join("; ")}`);
  } finally {
    await browser.close();
  }
};

/* ---------- The search for new faults ---------- */

const DECIDE: Tool = {
  name: "decide",
  description: "Say what the report is.",
  properties: {
    verdict: { type: "string", enum: ["fault", "known", "not_a_fault"] },
    why: { type: "string" },
  },
  required: ["verdict", "why"],
};

const Decision = Schema.Struct({
  verdict: Schema.Literals(["fault", "known", "not_a_fault"]),
  why: Schema.String,
});

/** Before a play is spent on it: is this a fault at all, and is it new? */
const decide = async (found: Found, page: string, issues: ReadonlyArray<Issue>) => {
  const { call } = await ask(
    [
      {
        role: "system",
        content:
          "You maintain a web app and read a tester's report. Call decide.\n- known: one of the issues listed is about the same thing, also when that issue was rejected.\n- not_a_fault: the app does what the docs say or what most good web apps do, it is a matter of taste, a wish, a slow answer, or the behavior of the AI model; or the scenario does not say what must be seen when the app is right.\n- fault: a person would be stopped, misled or would lose something, or would see that the page is broken.",
      },
      {
        role: "user",
        content: `# Report\n${found.title}\n\nScenario: ${found.scenario}\n\nSeen: ${found.saw}\n\n# Issues\n${issues.map((issue) => `- ${issue.title}${isRejected(issue) ? " (rejected)" : ""}`).join("\n") || "None."}\n\n# The docs\n${page}`,
      },
    ],
    [DECIDE],
    true,
  );

  return call === null
    ? { verdict: "not_a_fault" as const, why: "No decision." }
    : Schema.decodeUnknownSync(Decision)(JSON.parse(call.input));
};

const slug = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 60);

/** Other pages each day, so that all of them get their turn. */
const pagesOf = (given: string) => {
  if (given !== "") return given.split(",");

  const day = Math.floor(Date.now() / 86_400_000);

  return Array.from(
    { length: PAGES_A_RUN },
    (_, index) => PAGES[(day * PAGES_A_RUN + index) % PAGES.length] ?? "use/chats",
  );
};

const search = async (given: string) => {
  const issues = await issuesOf();
  const browser = await openBrowser();

  try {
    const found = await each(pagesOf(given), async (name) => {
      const page = readFileSync(`${DOCS}/${name}.md`, "utf8");

      try {
        const { tried, faults } = await explore(
          browser,
          page,
          issues.map(({ title }) => title),
        );

        const told = [tried, ...faults.map(({ title, saw }) => `${title}: ${saw}`)].join("\n");

        if (await isPrivate(told)) {
          console.log(`${name}: ${WITHHELD}`);

          return [];
        }

        console.log(`${name}: ${tried}`);

        const real: Array<Scenario> = [];

        for (const fault of faults) {
          const { verdict: decided, why } = await decide(fault, page, issues);

          console.log(`    ${decided}: ${fault.title}. ${fault.saw} (${why})`);

          if (decided === "fault")
            real.push({
              id: `found/${slug(fault.title)}`,
              title: fault.title,
              text: fault.scenario,
              source: "project",
            });
        }

        return real;
      } catch (error) {
        console.log(`${name}: ${String(error).slice(0, 300)}`);

        return [];
      }
    });

    const unique = new Map(found.flat().map((scenario) => [scenario.id, scenario]));

    save(
      "search",
      await each([...unique.values()], (scenario) => playTwice(browser, scenario, "search")),
    );
  } finally {
    await browser.close();
  }
};

/* ---------- The issues ---------- */

const issues = async () => {
  const runs = ["scenarios", "search"].flatMap((name) => {
    const file = `${OUT}/${name}.json`;

    return existsSync(file)
      ? [Schema.decodeUnknownSync(Run)(JSON.parse(readFileSync(file, "utf8")))]
      : [];
  });

  const commit = env("GITHUB_SHA") || "local";

  const runUrl = `https://github.com/${env("GITHUB_REPOSITORY")}/actions/runs/${env("GITHUB_RUN_ID")}`;

  const plan = planOf(
    { commit, results: runs.flatMap(({ results }) => results) },
    await issuesOf(),
  );

  if (plan.length === 0) console.log("Nothing to change in the issues.");

  for (const step of plan) {
    console.log(`${step.do}: ${step.result.title}`);

    if (process.argv.includes("--dry")) continue;

    switch (step.do) {
      case "open":
        await github("/issues", "POST", {
          title: step.result.title,
          body: bodyOf(step.result, commit, runUrl),
          labels: [LABEL],
        });
        break;
      case "reopen":
        await github(`/issues/${step.issue}/comments`, "POST", {
          body: `This is back at ${commit}: ${step.result.saw.replaceAll("@", "@\u200B")}\n\n[The run](${runUrl})`,
        });
        await github(`/issues/${step.issue}`, "PATCH", { state: "open" });
        break;
      case "close":
        await github(`/issues/${step.issue}/comments`, "POST", {
          body: `The scenario passes at ${commit}. [The run](${runUrl})`,
        });
        await github(`/issues/${step.issue}`, "PATCH", {
          state: "closed",
          state_reason: "completed",
        });
        break;
    }
  }
};

const main = async () => {
  const [command = "help", argument = ""] = process.argv.slice(2);

  mkdirSync(OUT, { recursive: true });

  switch (command) {
    case "scenarios":
      return scenarios(argument);
    case "search":
      return search(argument);
    case "issues":
      return issues();
    default:
      console.log(
        "commands: scenarios [words], search [pages], issues [--dry] (docs/scenarios.md)",
      );
  }
};

await main().then(
  () => process.exit(0),
  (error: Error) => {
    console.error(error.message);
    process.exit(1);
  },
);
