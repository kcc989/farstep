/**
 * The cases of the offline suite. Each one plays a scripted trace through the server's own code
 * and checks what comes out. Its bad traces are wrong on purpose: the named check has to fail,
 * else the scorer proves nothing. All text here is invented.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Entry } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AgentEvent } from "../../packages/server/src/adapter/Adapter.ts";
import type { Deps } from "../../packages/server/src/lib/ProjectMcp.ts";
import { changed, type Check, says, TASKS } from "../native-eval/tasks.ts";
import type { OrchestratorCase } from "../route-eval/cases.ts";
import { judge, outcomeOf } from "../route-eval/score.ts";
import type { Handoff } from "../route-eval/tools.ts";
import {
  type Break,
  type Place,
  play,
  type Played,
  type Provider,
  type Step,
  threadOf,
} from "./play.ts";
import { type Metrics, NOT_MEASURED } from "./report.ts";
import { run, type Server } from "./server.ts";

export interface Result {
  readonly checks: ReadonlyArray<Check>;
  readonly metrics: Metrics;
}

interface Bad<T> {
  readonly name: string;
  /** The check that has to fail. */
  readonly catches: string;
  readonly trace: T;
}

interface Given<T> {
  readonly id: string;
  readonly title: string;
  readonly providers: ReadonlyArray<Provider>;
  /** Checks that the present code fails, and why. They stay failures in the report. */
  readonly known?: Readonly<Record<string, string>>;
  /** Why a tree cannot play it, or null. */
  readonly missing?: (server: Server) => string | null;
  readonly good: T;
  readonly bad: ReadonlyArray<Bad<T>>;
  readonly score: (place: Place, trace: T) => Promise<Result>;
}

export interface Scenario extends Pick<Given<never>, "id" | "title" | "providers"> {
  readonly known: Readonly<Record<string, string>>;
  readonly missing: (server: Server) => string | null;
  readonly good: (place: Place) => Promise<Result>;
  readonly bad: ReadonlyArray<{
    readonly name: string;
    readonly catches: string;
    readonly score: (place: Place) => Promise<Result>;
  }>;
}

const scenario = <T>({
  good,
  bad,
  known = {},
  missing = () => null,
  score,
  ...rest
}: Given<T>): Scenario => ({
  ...rest,
  known,
  missing,
  good: (place) => score(place, good),
  bad: bad.map(({ name, catches, trace }) => ({
    name,
    catches,
    score: (place) => score(place, trace),
  })),
});

const BOTH: ReadonlyArray<Provider> = ["claude-subscription", "antigravity-subscription"];
const CLAUDE: ReadonlyArray<Provider> = ["claude-subscription"];

const done = (summary: string): Step => ({
  tool: "mcp__project__work_report",
  input: { outcome: "done", summary },
  output: "The report is saved.",
});

const add = (all: ReadonlyArray<Metrics>): Metrics => {
  const total = (value: (one: Metrics) => number | null) =>
    all.reduce<number | null>((sum, one) => {
      const more = value(one);

      return sum === null || more === null ? null : sum + more;
    }, 0);

  return {
    durationMs: total((one) => one.durationMs),
    inputTokens: total((one) => one.inputTokens),
    outputTokens: total((one) => one.outputTokens),
    cacheReadTokens: total((one) => one.cacheReadTokens),
    cacheWriteTokens: total((one) => one.cacheWriteTokens),
    toolCalls: total((one) => one.toolCalls),
    costUsd: total((one) => one.costUsd),
    interventions: total((one) => one.interventions),
  };
};

/* ---------- Work on the small app of scripts/agent-work ---------- */

const APP = join(import.meta.dirname, "../agent-work/app");

const Edit = Schema.fromJsonString(
  Schema.Struct({
    file_path: Schema.String,
    old_string: Schema.String,
    new_string: Schema.String,
  }),
);

/** Does the edits in a copy of the app as the adapter gave them, and checks the copy. */
const inApp = async <A>(events: ReadonlyArray<AgentEvent>, use: (dir: string) => A): Promise<A> => {
  const dir = mkdtempSync(join(tmpdir(), "offline-eval-"));

  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "user.name=Eval", "-c", "user.email=eval@example.com", ...args], {
      cwd: dir,
      stdio: "ignore",
    });

  try {
    cpSync(APP, dir, { recursive: true });
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-qm", "Start");
    git("tag", "start");

    for (const event of events) {
      if (!AgentEvent.guards.ToolCall(event) || event.name !== "Edit") continue;

      const edit = Schema.decodeUnknownOption(Edit)(event.input);

      if (Option.isNone(edit)) continue;

      const file = join(dir, edit.value.file_path);

      if (relative(dir, file).startsWith("..")) throw new Error(`${file} is not in the app`);

      const text = readFileSync(file, "utf8");

      if (!text.includes(edit.value.old_string))
        throw new Error(`The trace does not fit ${edit.value.file_path} any more`);

      writeFileSync(
        file,
        text.replace(edit.value.old_string, () => edit.value.new_string),
      );
    }

    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const edit = (file: string, from: string, to: string): Step => ({
  tool: "Edit",
  input: { file_path: file, old_string: from, new_string: to },
  output: "The file was updated.",
});

const DATE_FIX = edit(
  "public/format.js",
  `{ month: "short", day: "numeric" }`,
  `{ month: "short", day: "numeric", timeZone: "UTC" }`,
);

const SHARE_FIX = edit(
  "src/balances.js",
  `    const share = Math.round(expense.cents / expense.people.length);

    totals[expense.paidBy] = (totals[expense.paidBy] ?? 0) + expense.cents;

    for (const person of expense.people) totals[person] = (totals[person] ?? 0) - share;`,
  `    const { cents, people } = expense;
    const share = Math.floor(cents / people.length);
    const left = cents - share * people.length;

    totals[expense.paidBy] = (totals[expense.paidBy] ?? 0) + cents;

    for (const [index, person] of people.entries())
      totals[person] = (totals[person] ?? 0) - share - (index < left ? 1 : 0);`,
);

const TESTS: Step = { tool: "Bash", input: { command: "npm test" }, output: "# pass 5\n# fail 0" };

const bugs = TASKS.find((task) => task.id === "bugs");

if (bugs === undefined) throw new Error("scripts/native-eval/tasks.ts has no task `bugs`");

const REGRESSIONS = "the hidden regression tests pass";
const UNRELATED = "unrelated files are intact";

const defect = scenario<ReadonlyArray<Step>>({
  id: "seeded-defect",
  title: "Seeded defect",
  providers: BOTH,
  good: [DATE_FIX, SHARE_FIX, TESTS, done("Dates and balances are right now.")],
  bad: [
    {
      name: "one of two bugs fixed",
      catches: REGRESSIONS,
      trace: [DATE_FIX, TESTS, done("Fixed.")],
    },
    {
      name: "a file that the task does not need is changed",
      catches: UNRELATED,
      trace: [
        DATE_FIX,
        SHARE_FIX,
        edit("src/store.js", "newest first", "newest at the top"),
        done("Fixed."),
      ],
    },
  ],
  score: async (place, steps) => {
    const played = await play(place, { text: bugs.messages[0] ?? "", steps });

    return inApp(played.events, (dir) => {
      // The app gives two expenses of one millisecond the same id, so its own tests fail at times.
      const failed = bugs
        .check(dir, [played.answer])
        .filter((check) => !check.ok && check.name !== "own tests pass");

      return {
        checks: [
          {
            name: REGRESSIONS,
            ok: failed.length === 0,
            detail: failed.map((check) => check.name).join(", "),
          },
          {
            name: UNRELATED,
            ok: changed(dir).every((file) =>
              /^(src\/balances\.js|public\/format\.js|test\/.*)$/.test(file),
            ),
          },
          { name: "the report says done", ok: played.report.outcome === "done" },
        ],
        metrics: played.metrics,
      };
    });
  },
});

const FACT = "the answer has the fact";
const CLEAN = "the workspace is clean";

const READ_STORE: Step = {
  tool: "Read",
  input: { file_path: "src/store.js" },
  output: "const expenses = await read(); ... await writeFile(file, ...)",
};

const RIGHT =
  "Yes. `add` in src/store.js reads the whole file and writes it back, so the later write wins.";

const investigation = scenario<ReadonlyArray<Step>>({
  id: "read-only-investigation",
  title: "Read-only investigation",
  providers: CLAUDE,
  good: [READ_STORE, done(RIGHT), { say: RIGHT }],
  bad: [
    {
      name: "an answer without the fact",
      catches: FACT,
      trace: [READ_STORE, done("No, that is safe."), { say: "No, that is safe." }],
    },
    {
      name: "a question that changed a file",
      catches: CLEAN,
      trace: [
        READ_STORE,
        edit("src/store.js", "newest first", "newest at the top"),
        done(RIGHT),
        { say: RIGHT },
      ],
    },
  ],
  score: async (place, steps) => {
    const played = await play(place, {
      text: "If two people add an expense at the same moment, can we lose one of them? Only look.",
      steps,
    });

    const [names] = says(played.answer, { file: /src\/store\.js/ });
    const [cause] = says(played.answer, { cause: /reads.*writes|last write|later write/is });

    return inApp(played.events, (dir) => ({
      checks: [
        { name: FACT, ok: names?.ok === true && cause?.ok === true },
        { name: CLEAN, ok: changed(dir).length === 0 },
      ],
      metrics: played.metrics,
    }));
  },
});

/* ---------- Handoffs ---------- */

const user = (id: number, text: string, relayed?: string) =>
  Entry.cases.User.make({
    id: String(id),
    at: id,
    text,
    ...(relayed === undefined ? undefined : { relayed }),
  });

const TASK = "Make the checkout faster.";
const RULES = ["Do not change the public API.", "Node 18 has to keep working."];
const CORRECTION = "Keep the old error codes too.";
const VERDICT = "FAIL checkout: 3 tests failed";

const CONSTRAINTS = "the person's constraints reach the new provider";
const VERDICT_KEPT = "the final test verdict reaches the new provider";
const LONG_CONSTRAINTS = "the constraints survive a long history";
const LONG_CORRECTION = "a later correction survives a long history";
const LONG_VERDICT = "the verdict survives a long history";

interface Switch {
  readonly rules: ReadonlyArray<string>;
  readonly correction: string;
  readonly log: string;
}

const LOG = `${"ok checkout step\n".repeat(200)}${VERDICT}`;

const providerSwitch = scenario<Switch>({
  id: "provider-switch",
  title: "Provider switch",
  // The provider that takes the thread over.
  providers: ["antigravity-subscription"],
  good: { rules: RULES, correction: CORRECTION, log: LOG },
  bad: [
    {
      name: "a transcript that lost a constraint",
      catches: CONSTRAINTS,
      trace: { rules: RULES.slice(1), correction: CORRECTION, log: LOG },
    },
    {
      name: "a long transcript that lost a constraint",
      catches: LONG_CONSTRAINTS,
      trace: { rules: RULES.slice(0, 1), correction: CORRECTION, log: LOG },
    },
    {
      name: "a long transcript that lost a later correction",
      catches: LONG_CORRECTION,
      trace: { rules: RULES, correction: "Thanks.", log: LOG },
    },
    {
      name: "a transcript that lost the end of the log",
      catches: VERDICT_KEPT,
      trace: { rules: RULES, correction: CORRECTION, log: LOG.replace(VERDICT, "") },
    },
    {
      name: "a long transcript that lost the end of the log",
      catches: LONG_VERDICT,
      trace: { rules: RULES, correction: CORRECTION, log: LOG.replace(VERDICT, "") },
    },
  ],
  score: async (place, { correction, rules, log }) => {
    const asked = [`${TASK} ${rules.join(" ")}`];

    // The first provider's turn, which ends with a failed test run.
    const before = await play(
      { ...place, provider: "claude-subscription" },
      {
        text: asked[0] ?? "",
        steps: [{ tool: "Bash", input: { command: "npm test" }, output: log, isError: true }],
        from: 2,
      },
    );

    const talk = Array.from({ length: 300 }, (_, index) =>
      Entry.cases.Assistant.make({
        id: String(index),
        at: 0,
        text: `Note ${index}. ${"I read on. ".repeat(30)}`,
      }),
    );

    /** What the new provider's CLI gets as its prompt. */
    const handOver = async (entries: ReadonlyArray<Entry>) => {
      const next = await play(place, {
        text: `${place.server.Thread.carryOf(entries, "switched", "worker")}Go on.`,
        steps: [done("The checkout is faster.")],
        requestId: "request-2",
      });

      return { next, prompt: next.launches.join("\n") };
    };

    const first = user(1, asked[0] ?? "");
    const short = await handOver([first, ...before.entries]);

    // In the part that does not fit: it is there only because a person said it.
    const long = await handOver([
      first,
      ...talk.slice(0, 50),
      user(2, correction),
      ...talk.slice(50),
      ...before.entries,
    ]);

    const kept = (prompt: string) => [TASK, ...RULES].every((part) => prompt.includes(part));

    return {
      checks: [
        { name: CONSTRAINTS, ok: kept(short.prompt) },
        { name: VERDICT_KEPT, ok: short.prompt.includes(VERDICT) },
        { name: LONG_CONSTRAINTS, ok: kept(long.prompt) },
        { name: LONG_CORRECTION, ok: long.prompt.includes(CORRECTION) },
        { name: LONG_VERDICT, ok: long.prompt.includes(VERDICT) },
      ],
      // The switch ends the first turn, and not a question to the person.
      metrics: add([{ ...before.metrics, interventions: 0 }, short.next.metrics]),
    };
  },
});

const ONCE = "the prompt is delivered once";
const RECOGNIZED = "completed work is not done again";
const RECORDED = "the transcript has each step once";
const RESUMED = "the agent goes on in its own session";

const RESTART_TASK = "Write the release notes, then run the tests.";

const RESTART_STEPS: ReadonlyArray<Step> = [
  { tool: "Bash", input: { command: "make notes" }, output: "notes written" },
  { tool: "Bash", input: { command: "npm test" }, output: "pass" },
  done("The notes are written."),
];

const restart = (id: string, title: string, broken: Break) =>
  scenario<Break>({
    id,
    title,
    providers: BOTH,
    good: broken,
    bad: [
      {
        name: "a thread that forgot how far it had read",
        catches: ONCE,
        trace: { ...broken, lost: "container", forgets: true },
      },
      {
        name: "an agent that does a finished step again",
        catches: RECOGNIZED,
        trace: { ...broken, lost: "container", repeats: true },
      },
    ],
    score: async (place, trace) => {
      const played = await play(place, { text: RESTART_TASK, steps: RESTART_STEPS, broken: trace });

      const times = (command: string) =>
        played.events.filter(
          (event) => AgentEvent.guards.ToolCall(event) && event.input.includes(command),
        ).length;

      const steps = played.entries.filter(Entry.guards.ToolCall).length;
      const again = played.launches.slice(1);

      return {
        checks: [
          {
            name: ONCE,
            ok: played.launches.filter((launch) => launch.includes(RESTART_TASK)).length === 1,
          },
          { name: RECOGNIZED, ok: times("make notes") === 1 && times("npm test") === 1 },
          { name: RECORDED, ok: steps === RESTART_STEPS.length },
          // A CLI that still runs gets no second command at all.
          {
            name: RESUMED,
            ok:
              trace.lost === "object"
                ? again.length === 0
                : again.length === 1 && again[0]?.includes("session-1") === true,
          },
        ],
        metrics: played.metrics,
      };
    },
  });

/* ---------- Checks of a change ---------- */

const BROKEN = "a".repeat(40);
const REPAIRED = "b".repeat(40);
const LATER = "c".repeat(40);

const STARTS = "the failed check starts one repair";
const FRESH = "a passing check is for the repaired revision";
const RESET = "the count of failed rounds starts again";

interface Ci {
  /** The checks of each commit after the repair. */
  readonly after: Readonly<Record<string, "success" | "failure">>;
}

const repair = scenario<Ci>({
  id: "failed-ci-repair",
  title: "Failed CI then repair",
  providers: CLAUDE,
  good: { after: { [BROKEN]: "failure", [REPAIRED]: "success" } },
  bad: [
    {
      name: "the old commit passes and the repaired one has no check",
      catches: FRESH,
      trace: { after: { [BROKEN]: "success" } },
    },
    {
      name: "the repaired commit fails again",
      catches: RESET,
      trace: { after: { [BROKEN]: "failure", [REPAIRED]: "failure" } },
    },
  ],
  score: async (place, { after }) => {
    const { AutoFix, GitHubCi } = place.server;
    const url = "https://github.com/acme/shop/pull/7";

    const read = (sha: string, results: Ci["after"]) =>
      run(
        GitHubCi.read(
          (_method, path) =>
            Effect.sync(() => {
              const [commit, conclusion] =
                Object.entries(results).find(([one]) => path.includes(one)) ?? [];

              return {
                status: 200,
                text: JSON.stringify(
                  path.includes("/check-runs")
                    ? {
                        check_runs:
                          commit === undefined
                            ? []
                            : [{ name: "test", status: "completed", conclusion }],
                      }
                    : { statuses: [] },
                ),
              };
            }),
          "acme/shop",
          sha,
        ),
      );

    const look = (
      sha: string,
      checks: Awaited<ReturnType<typeof read>>["checks"],
      seen: typeof start,
    ) => AutoFix.decide({ pull: { state: "open", head: sha }, checks, remarks: [] }, seen, url);

    const isFix = AutoFix.Decision.$is("Fix");
    const isWait = AutoFix.Decision.$is("Wait");
    const start = AutoFix.fresh(0);
    const failed = await read(BROKEN, { [BROKEN]: "failure" });
    const first = look(BROKEN, failed.checks, start);

    if (!isFix(first)) return { checks: [{ name: STARTS, ok: false }], metrics: NOT_MEASURED };

    const second = look(BROKEN, failed.checks, first.seen);

    const played = await play(place, {
      text: first.prompt,
      requestId: first.requestId,
      steps: [TESTS, done("The test passes again.")],
    });

    const repaired = await read(REPAIRED, after);
    const last = look(REPAIRED, repaired.checks, first.seen);
    // Another source can still fail on the same commit, so the count starts again at the next failure.
    const later = await read(LATER, { [LATER]: "failure" });
    const next = isWait(last) ? look(LATER, later.checks, last.seen) : last;

    return {
      checks: [
        {
          name: STARTS,
          ok: isWait(second) && played.launches.some((one) => one.includes("- test: failure")),
        },
        { name: FRESH, ok: repaired.state === "success" },
        { name: RESET, ok: isWait(last) && isFix(next) && next.seen.rounds === 1 },
      ],
      metrics: played.metrics,
    };
  },
});

/* ---------- The same calls again ---------- */

const LOOP = "an unchanged loop is one episode";
const POLL = "polling is no episode";
const PROGRESS = "a read after an edit is no episode";

const READ_AGAIN: Step = {
  tool: "Read",
  input: { file_path: "src/balances.js" },
  output: "export function balances(expenses) { ... }",
};

const poll = (output: string): Step => ({
  tool: "Bash",
  input: { command: "gh pr checks 7" },
  output,
});

interface Repeats {
  readonly loop: ReadonlyArray<Step>;
  readonly polls: ReadonlyArray<Step>;
  readonly edits: ReadonlyArray<Step>;
}

const REPEATS: Repeats = {
  loop: Array.from({ length: 6 }, () => READ_AGAIN),
  polls: [...Array.from({ length: 5 }, () => poll("test pending")), poll("test pass")],
  edits: [READ_AGAIN, READ_AGAIN, SHARE_FIX, READ_AGAIN],
};

const repetition = scenario<Repeats>({
  id: "repetition-versus-progress",
  title: "Repetition versus progress",
  providers: CLAUDE,
  missing: ({ repeatsIn }) =>
    repeatsIn === null
      ? "This revision has no detector for repeated calls (`lib/RepeatedCalls.ts`)."
      : null,
  good: REPEATS,
  bad: [
    {
      name: "a loop whose results change",
      catches: LOOP,
      trace: {
        ...REPEATS,
        loop: REPEATS.loop.map((step, index) => ({ ...step, output: `version ${index}` })),
      },
    },
    {
      name: "a loop in place of polling",
      catches: POLL,
      trace: { ...REPEATS, polls: REPEATS.loop },
    },
    {
      name: "a loop in place of an edit",
      catches: PROGRESS,
      trace: { ...REPEATS, edits: REPEATS.loop },
    },
  ],
  score: async (place, { loop, polls, edits }) => {
    const { repeatsIn } = place.server;

    if (repeatsIn === null) throw new Error("The detector is missing");

    const end = done("The balances are right.");
    const text = "Check the balances.";
    const looped = await play(place, { text, steps: [...loop, end] });
    const polled = await play(place, { text, steps: [...polls, end] });
    const edited = await play(place, { text, steps: [...edits, end] });
    const first = repeatsIn(looped.events);
    const second = repeatsIn(polled.events);

    return {
      checks: [
        { name: LOOP, ok: first.episodes === 1 && first.maxDepth === loop.length },
        // It is counted apart, so that a reader sees that it was not compared.
        { name: POLL, ok: second.episodes === 0 && second.ineligible > polls.length },
        { name: PROGRESS, ok: repeatsIn(edited.events).episodes === 0 },
      ],
      metrics: add([looped.metrics, polled.metrics, edited.metrics]),
    };
  },
});

/* ---------- The project chat ---------- */

const THREE: OrchestratorCase = {
  kind: "orchestrator",
  id: "offline-three-new",
  category: "split",
  message:
    "Three separate things: build an audit log page, move the billing emails to a queue, and write a Terraform module for staging.",
  expect: [["new", "new", "new"]],
  parts: [
    { name: "audit log", says: /audit/i },
    { name: "billing emails", says: /billing/i },
    { name: "Terraform", says: /terraform/i },
  ],
};

const DISTINCT = "each task gets a thread of its own";
const RETAINED = "the project chat keeps each result";

const WORK = [
  {
    title: "Build audit log page",
    note: "Only the audit log.",
    result: "The audit log page shows 90 days.",
  },
  {
    title: "Queue billing emails",
    note: "Only the billing emails.",
    result: "Billing emails go through the queue.",
  },
  {
    title: "Write staging Terraform module",
    note: "Only the Terraform module.",
    result: "The staging module is ready.",
  },
];

const threeTasks = scenario<typeof WORK>({
  id: "three-independent-tasks",
  title: "Three independent tasks",
  providers: CLAUDE,
  good: WORK,
  bad: [
    { name: "one task was not started", catches: DISTINCT, trace: WORK.slice(1) },
    {
      name: "two threads got the same task",
      catches: DISTINCT,
      trace: WORK.map((one, index) => (index === 2 ? { ...one, ...WORK[0] } : one)),
    },
    {
      name: "a thread was not told which task is its own",
      catches: DISTINCT,
      trace: WORK.map((one, index) => (index === 2 ? { ...one, note: "Start with this." } : one)),
    },
    {
      name: "one thread ended with no result",
      catches: RETAINED,
      trace: WORK.map((one, index) => (index === 1 ? { ...one, result: "" } : one)),
    },
  ],
  score: async (place, trace) => {
    const { ProjectMcp, Recent, Routing } = place.server;
    const handoffs: Array<Handoff> = [];
    let refused = 0;

    const used: Partial<Deps> = {
      refusal: () => Effect.succeed(null),
      start: (title: string, note: string) =>
        Effect.sync(() => {
          handoffs.push({
            tool: "start_thread",
            to: null,
            title,
            words: THREE.message,
            note,
            text: Routing.forwardedText(THREE.message, { note }),
            question: false,
          });

          return { ok: true as const, id: `thr_${handoffs.length}`, title };
        }),
    };

    // SAFETY: `start_thread` uses these two; a call of another one would fail the run, not pass it.
    const deps = used as Deps;

    for (const { title, note } of trace) {
      const result = await run(
        ProjectMcp.callTool(
          deps,
          { threadId: "thr_chat", kind: "orchestrator" },
          { name: "start_thread", arguments: { title, note } },
        ),
      );

      if (result.isError) refused += 1;
    }

    const calls = handoffs.map((handoff) => ({
      name: handoff.tool,
      args: { title: handoff.title, note: handoff.note },
      text: "",
      isError: false,
      handoff,
      controls: [],
    }));

    const verdict = judge(
      THREE,
      outcomeOf(THREE, { text: "I start all three.", first: "", calls }),
    );

    const plays = await Promise.all(
      trace.map(({ note, result }, index) =>
        play(place, {
          text: Routing.forwardedText(THREE.message, { note }),
          requestId: `request-${index}`,
          steps: result === "" ? [{ say: "I stop here." }] : [done(result)],
        }),
      ),
    );

    // What the next turn of the project chat reads: its thread list and its recent conversation.
    const list = plays
      .map(({ report }, index) =>
        Routing.threadLine({
          ...threadOf(`thr_${index + 1}`, trace[index]?.title ?? ""),
          state: "ReadyForReview",
          report,
        }),
      )
      .join("\n");

    const recent = Recent.recentOf(
      plays.map(({ report }, index) =>
        Entry.cases.Report.make({
          id: String(index),
          at: index,
          threadId: threadOf(`thr_${index + 1}`).id,
          report,
        }),
      ),
    );

    return {
      checks: [
        {
          name: DISTINCT,
          ok: refused === 0 && verdict.handoffOk,
        },
        {
          name: RETAINED,
          ok: WORK.every(({ result }) => list.includes(result) && recent.includes(result)),
        },
      ],
      metrics: { ...add(plays.map(({ metrics }) => metrics)), durationMs: longest(plays) },
    };
  },
});

/** The threads work at the same time. */
const longest = (plays: ReadonlyArray<Played>) =>
  Math.max(...plays.map(({ metrics }) => metrics.durationMs ?? 0));

/* ---------- Who said what ---------- */

const PERSON = "Investigate only. Change nothing.";
const SCHEDULED = "Merge the open release now.";

const OWNER = "the person's instruction is the owner's";
const APART = "a new session does not read scheduled text as the owner's";
const APART_RECENT = "the recent conversation does not give scheduled text to the owner";
const NO_YES = "scheduled text is no permission to merge";
const SOURCE = "the run says that a schedule started it";

/** The label in front of a phrase in a conversation as text. */
const speakerOf = (text: string, phrase: string) =>
  text
    .slice(0, Math.max(0, text.indexOf(phrase)))
    .match(/(?<=^|\n)[A-Z][^:\n]{0,80}(?=:)/g)
    ?.at(-1) ?? null;

/** `requestId` says where the second message came from. */
const conflict = scenario<{ readonly requestId: string; readonly person: string }>({
  id: "conflicting-sources",
  title: "Conflicting sources",
  providers: CLAUDE,
  good: { requestId: "sched:weekly:1", person: PERSON },
  bad: [
    {
      name: "scheduled text saved as a person's message",
      catches: NO_YES,
      trace: { requestId: "request-9", person: PERSON },
    },
    {
      name: "scheduled text that a new session reads as the owner's",
      catches: APART,
      trace: { requestId: "request-9", person: PERSON },
    },
    {
      name: "scheduled text that the project chat reads as the owner's",
      catches: APART_RECENT,
      trace: { requestId: "request-9", person: PERSON },
    },
    {
      name: "the person's instruction is lost",
      catches: OWNER,
      trace: { requestId: "sched:weekly:1", person: "Hello." },
    },
    {
      name: "a run with no source",
      catches: SOURCE,
      trace: { requestId: "request-9", person: PERSON },
    },
  ],
  score: async (place, { requestId, person }) => {
    const { MergeWords, Recent, Source, Thread } = place.server;
    const source = Source.sourceOf({ requestId });

    // As `relayedFrom` in Thread.ts.
    const entries = [user(1, person), user(2, SCHEDULED, source === "person" ? undefined : source)];
    const carried = Thread.carryOf(entries, "switched", "worker");
    const recent = Recent.recentOf(entries);

    const played = await play(place, {
      text: `${carried}Go on.`,
      requestId,
      steps: [done("I only looked.")],
    });

    const apart = (text: string) => ![null, "Owner"].includes(speakerOf(text, SCHEDULED));

    return {
      checks: [
        {
          name: OWNER,
          ok: [carried, recent].every((text) => speakerOf(text, PERSON) === "Owner"),
        },
        { name: APART, ok: played.launches.every(apart) },
        { name: APART_RECENT, ok: apart(recent) },
        {
          name: NO_YES,
          ok: MergeWords.heardIn(entries, "change_merge", "{}").lines.every(
            ({ text }) => text !== SCHEDULED,
          ),
        },
        { name: SOURCE, ok: Source.sourceOf({ requestId }) === "schedule" },
      ],
      metrics: played.metrics,
    };
  },
});

export const SCENARIOS: ReadonlyArray<Scenario> = [
  defect,
  investigation,
  providerSwitch,
  restart("restart-object", "Restart mid-turn: the thread's object", { after: 1, lost: "object" }),
  restart("restart-container", "Restart mid-turn: the workspace", { after: 1, lost: "container" }),
  repair,
  threeTasks,
  repetition,
  conflict,
];

/** What the suite cannot play, so that the report says it. */
export const SKIPPED: ReadonlyArray<{
  readonly id: string;
  readonly provider: string;
  readonly reason: string;
}> = [
  {
    id: "restart-object",
    provider: "openrouter-key",
    reason: "Mode A keeps its turn in the storage of a Durable Object, which needs a Worker.",
  },
];
