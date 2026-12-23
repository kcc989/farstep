import {
  type Automation,
  type AutomationDraft,
  DEFAULT_MAX_PER_DAY,
  type Routine,
  Trigger,
} from "@farstep/contract/Automation";
import { AutomationId } from "@farstep/contract/Ids";
import { CI_FILE } from "@farstep/contract/Checks";
import { changesOf, type ThreadSummary } from "@farstep/contract/Thread";

/**
 * Ready-made automations. A project is offered only those that its code can use, and none is on
 * until a person turns it on. From then on it is an automation like any other (Automations.ts).
 *
 * A routine runs with nobody there. So each prompt says what counts as proof, how large the
 * change may be, and that no change is a good result.
 */

/** What the files of a repository show about it. */
export type Trait = "code" | "tests" | "ci" | "web" | "docs" | "dependencies";

/** Folders with other people's files or built ones: they say nothing about the project. */
const NOT_OURS = /(^|\/)(node_modules|vendor|third_party|dist|build|target)\//;

const SIGNS: ReadonlyArray<readonly [Trait, RegExp]> = [
  [
    "code",
    /\.([cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kts?|cs|fs|swift|m|mm|c|cc|cpp|h|hpp|php|exs?|erl|scala|clj|dart|lua|zig|hs|ml|r|jl|sh)$/i,
  ],
  [
    "tests",
    /((^|\/)(tests?|specs?|__tests__|e2e)\/.*\.\w+|[._-](test|spec)\.\w+|(^|\/)test_[^/]+\.py|Tests?\.(java|kt|cs|swift))$/,
  ],
  [
    "ci",
    /^(\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|\.buildkite\/.+|Jenkinsfile|azure-pipelines\.yml|bitbucket-pipelines\.yml)$/,
  ],
  [
    "web",
    /(^|\/)((vite|next|nuxt|webpack|rollup|astro|svelte|remix|react-router|rsbuild|rspack|vue)\.config\.[cm]?[jt]s|angular\.json)$/,
  ],
  ["docs", /^(readme(\.\w+)?|docs?\/.+\.(mdx?|rst|adoc))$|\/docs\/.+\.mdx?$/i],
  [
    "dependencies",
    /(^|\/)(package\.json|cargo\.toml|go\.mod|pyproject\.toml|requirements[^/]*\.txt|pipfile|gemfile|composer\.json|pom\.xml|build\.gradle(\.kts)?|mix\.exs|pubspec\.yaml|package\.swift|[^/]+\.csproj)$/i,
  ],
];

/** What the paths of a repository's files show. */
export const traitsOf = (paths: ReadonlyArray<string>): ReadonlyArray<Trait> => {
  const ours = paths.filter((path) => !NOT_OURS.test(path));

  return SIGNS.flatMap(([trait, sign]) =>
    ours.some((path) => sign.test(path) || (trait === "ci" && path === CI_FILE)) ? [trait] : [],
  );
};

interface Entry extends Routine {
  /** All of these must be there. */
  readonly needs: ReadonlyArray<Trait>;
}

/** Early, so that the change is there in the morning. The client puts in the person's zone. */
const weekly = (weekday: number) =>
  Trigger.cases.Schedule.make({ cron: `0 6 * * ${weekday}`, timeZone: "UTC" });

const on = (event: string) => Trigger.cases.Event.make({ event, where: [] });

const thread = { target: "thread" as const, maxPerDay: DEFAULT_MAX_PER_DAY };

export const ROUTINES: ReadonlyArray<Entry> = [
  {
    id: "dead-code",
    about: "Finds code that nothing uses, proves it, and removes a little each week.",
    needs: ["code"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Remove dead code",
      on: weekly(2),
      prompt: `Find code in this project that nothing uses, and remove it in one small change.

Look for functions, exports, files, styles and dependencies with no use, and for feature flags that always have the same value. A tool for the language (such as knip, vulture or cargo-machete) can give candidates, but its list is not proof.

Prove each candidate before you remove it:
- Search the whole repository for its name, also in strings, configuration, templates, scripts and docs.
- Code that only its own tests use is dead. Remove those tests with it, but first look at what else they check. When a test is the only one for code that stays, change it so that it still checks that code.
- Read its history with git log and git blame. Leave code that is new or part of unfinished work.
- Leave what someone outside can call: a public package's exports, a route, a command, a webhook, a plugin hook, a database migration.

Keep the change easy to review: one area, and about 300 lines at most. The behavior must stay the same. Run the type check, the tests and the build that the project has.

In the change, say for each item how you know that nothing uses it. In your report, list what you were not sure about and left. If nothing is certainly dead, open no change and say so: that is a good result.`,
    },
  },
  {
    id: "flaky-tests",
    about: "Runs the tests many times, and fixes the cause of one that fails only sometimes.",
    needs: ["code", "tests"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Fix flaky tests",
      on: weekly(3),
      prompt: `Find tests that sometimes pass and sometimes fail with the same code, and fix the cause of one.

Find them:
- Run the whole test suite 5 times or more, also in random order and in parallel when the test runner can. Note each test that does not always give the same result.
- Read the tests for the usual causes: real time and dates, time zones, random values, sleeps, the order of tests, shared files or ports, the network, results that come in no fixed order.
- When you can read the last CI runs, look for tests that failed and then passed with no change.

A test that fails each time is not flaky. Do not fix it here: name it in your report.

Fix the cause of the flakiness, in the test or in the code. When the test is right and the code has the fault, fix the code. Never delete, skip or weaken a test, never add a retry, and never make a time limit longer to hide the problem.

Prove it: show how to make the old version fail (such as the seed, the order, the time zone or the clock), and that the new one passes at least 20 times in a row with the same.

Open one change for one cause. Say in it what made the test flaky and what you ran. If all tests are stable, open no change, and say how often you ran them.`,
    },
  },
  {
    id: "ci-speed",
    about: "Measures where CI spends its time, and makes the slowest part faster.",
    needs: ["code", "ci"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Speed up CI",
      on: weekly(4),
      prompt: `Make the CI of this project faster, and keep every check that it does now.

Measure first. Read the CI files, and the times of the last runs when you can get them. If you cannot, run the steps here and time each one. Find the step or the job on which the whole run waits: only that one makes the run shorter.

Then make the one improvement that saves the most, such as:
- a cache for dependencies or build output that is missing or that never hits
- steps that do not need each other and could run at the same time
- the same install or build done twice
- a job that runs for files it does not care about
- slow tests: measure which ones, and find out what they wait for

Do not remove or skip a check, and do not run fewer tests. Do not move to larger or paid machines. Do not weaken what protects the pipeline: permissions, secrets, and actions pinned to a commit.

In the change, give the time before and after, and how you measured each. Say it plainly when a number is an estimate, because CI has not run yet. If the best that you find saves less than about 10% of the run, open no change, and report the times and the reason.`,
    },
  },
  {
    id: "bundle-size",
    about: "Measures what the browser has to load, and makes it smaller.",
    needs: ["code", "web"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Reduce bundle size",
      on: weekly(5),
      prompt: `Make what the browser loads for this project's web app smaller, with no change to what people see or can do.

Build for production, and note the size of each file after gzip. What loads on the first page counts most. Find out what is in the largest files with the bundler's own report or source maps.

Then make the one improvement that saves the most, such as:
- a large library used for one small thing
- the same library in two versions
- code for a page or a dialog that few people open: load it when it is needed
- server code, test data, or all languages and icons of a library in the browser's files
- images and fonts larger than they are shown

Do not drop support for browsers that the project supports, and do not write your own version of something that is hard to get right, such as dates or security.

Build again, run the tests, and open the app to see that the parts you touched still work. In the change, give the sizes before and after for each file that changed. If the best that you find saves less than about 3% of the first page, open no change, and report the sizes.`,
    },
  },
  {
    id: "find-crashes",
    about: "Runs the app with strange input until something breaks, and fixes it.",
    needs: ["code"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Find crashes",
      on: weekly(0),
      prompt: `Try to break this project the way a real user, a bad network or strange data could, and fix what breaks.

Start the app, or call its code directly when it cannot run here. Use only your own workspace and test data: never production, and never a real service.

Pick the part where a crash costs people most, or that changed most in the last weeks (git log). Then try many inputs with a small script: empty, very long, wrong type, emoji and other scripts, zero, negative and huge numbers, dates around midnight and in other time zones, broken files, the same request twice at once, a missing or slow answer from another service.

What counts: a crash, an error page, lost or wrong data, or a request that never ends. A clear message that says the input is wrong is correct behavior.

For the worst fault that you can repeat, write a test that fails, then fix the cause. Do not hide it with a catch that ignores the error. Open one change for it. Put the other faults in your report, each with the exact input.

If someone could use a fault to get at data or stop the service, tell the owner in your report. Keep the details out of the change and its commits. If nothing breaks, open no change, and say what you tried.`,
    },
  },
  {
    id: "docs",
    about: "After each merge, corrects the docs that the change made wrong.",
    needs: ["code", "docs"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Keep the docs current",
      on: on("change.merged"),
      prompt: `A change was merged. Read its diff, and find each place in the documentation that it made wrong or that now misses something a reader needs: the README, the docs folder, examples, and comments that explain how to use something.

Check every sentence that you write against the code as it is now. Run the commands and examples that you touch when they can run here.

Correct only what this change affects, in the style of the text around it. Do not document internals that no reader needs, and do not describe the change itself: the docs say how things are, not what is new.

Most changes need no new docs. Then open no change and say so in one sentence.`,
    },
  },
  {
    id: "dependencies",
    about: "Updates the dependencies once a week, in one tested change.",
    needs: ["code", "dependencies"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Update dependencies",
      on: weekly(1),
      prompt: `Update the dependencies of this project in one change.

- Use the package manager that the project uses, and commit its lockfile.
- Take the newest versions with no breaking change. Leave a version alone that is held back on purpose: look for a comment or a commit that says why.
- Read the release notes of what the project depends on most, for things that work in another way now.
- Run the type check, the tests and the build. If an update breaks something and the repair is not small, leave that update out and say so.

In the change, list the important updates with a line on what matters for this project, and put fixes for known security problems first. In your report, name the major versions that wait, and how much work each one looks like. If everything is up to date, open no change and say so.`,
    },
  },
  {
    id: "bugs",
    about: "For each new issue, writes a test that shows the bug, and fixes it when it is clear.",
    needs: ["code"],
    needsSetup: false,
    draft: {
      ...thread,
      title: "Reproduce new bugs",
      on: on("issue.opened"),
      prompt:
        "If this issue is a bug, write a test that fails because of it and find the cause. Fix it when the fix is clear. If you cannot reproduce it, say what is missing. If it is not a bug, change nothing and say so.",
    },
  },
  {
    id: "production-errors",
    about: "Fixes the errors that your app or error tracker sends to Farstep.",
    needs: ["code"],
    needsSetup: true,
    draft: {
      ...thread,
      title: "Fix errors from production",
      on: on("production.error"),
      prompt:
        "Find the cause of this error in the code and fix it, with a test that fails before the fix. If the cause is not in this project's code, open an issue that says what you found.",
    },
  },
];

const PREFIX = "routine-";

/** The id of the automation that a routine becomes, so that a project has each one once. */
export const automationIdOf = (routine: string) => AutomationId.make(`${PREFIX}${routine}`);

export const isRoutine = (automationId: string) => automationId.startsWith(PREFIX);

export const exists = (routine: string) => ROUTINES.some((item) => item.id === routine);

/** The routines that this code can use and that the project does not have, also not turned off. */
export const offered = (
  traits: ReadonlyArray<Trait>,
  automations: ReadonlyArray<Pick<Automation, "id" | "title">>,
): ReadonlyArray<Routine> =>
  ROUTINES.flatMap(({ needs, ...routine }) =>
    needs.every((trait) => traits.includes(trait)) &&
    // One made from an idea, before routines, has the title only.
    !automations.some(
      ({ id, title }) => id === automationIdOf(routine.id) || title === routine.draft.title,
    )
      ? [routine]
      : [],
  );

/** For apps from before routines: what every project with code can use. */
export const IDEAS: ReadonlyArray<AutomationDraft> = ROUTINES.flatMap(({ needs, draft }) =>
  needs.length === 1 ? [draft] : [],
);

/**
 * Why a routine does not run at its time: the work of its last run still waits. It would find
 * the same things again and open a second change for them.
 */
export const waits = (last: ThreadSummary | null) =>
  last !== null &&
  last.state !== "Resolved" &&
  (last.state === "Working" ||
    last.state === "WaitingOnYou" ||
    changesOf(last).some((change) => change.state === "open"))
    ? "The work of its last run is not finished. Merge or close that change first."
    : null;
