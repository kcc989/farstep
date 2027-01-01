#!/usr/bin/env bun
/**
 * Routing eval: runs the project chat's real orchestrator and worker prompts
 * on labeled cases (scripts/route-eval/cases.ts) against a real model, and scores
 * the tool calls of the project chat and of the workers.
 *
 *   bun scripts/route-eval.ts                        # Claude sign-in via the `claude` CLI
 *   bun scripts/route-eval.ts --backend openrouter --model anthropic/claude-sonnet-5.5
 *   bun scripts/route-eval.ts --only split,from-thread --repeat 3 --out eval.json
 *
 * Backends: "claude" runs `claude -p`, so it uses whatever
 * Claude sign-in that CLI has (a subscription or CLAUDE_CODE_OAUTH_TOKEN).
 * "openrouter" needs OPENROUTER_API_KEY. Runs on demand only: never in CI on push.
 *
 * The project chat gets its real tool definitions, over fixed threads: a call changes
 * nothing (scripts/route-eval/tools.ts). A run costs about 100
 * short calls per repeat.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { DEFAULT_MERGE_RULES } from "@farstep/contract/Merge";
import { MERGES_SECTION, mergesPrompt } from "../packages/server/src/lib/ProjectRules.ts";
import * as Memory from "../packages/server/src/lib/Memory.ts";
import * as Prompts from "../packages/server/src/lib/Prompt.ts";
import { newsText } from "../packages/server/src/lib/News.ts";
import {
  openThreads,
  orchestratorRole,
  RESOLVED_LISTED,
  threadList,
  workerRole,
} from "../packages/server/src/lib/Routing.ts";
import { revisionOf, suiteOf } from "./offline-eval/revision.ts";
import { CASES, THREADS, type Case, type ThreadFixture, type Turn } from "./route-eval/cases.ts";
import { judge, outcomeOf, type Outcome, type Verdict, whyFailed } from "./route-eval/score.ts";
import { ZONE } from "./route-eval/merging.ts";
import { type Caller, summariesOf, toolsOf } from "./route-eval/tools.ts";
import { type Reply, resultOf, stepsOf, turnOf } from "./route-eval/turn.ts";

const args = process.argv.slice(2);

const flag = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`);

  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

const backend = flag("backend", process.env["OPENROUTER_API_KEY"] ? "openrouter" : "claude");
const model = flag("model", backend === "openrouter" ? "anthropic/claude-sonnet-5.5" : "sonnet");
const repeat = Number(flag("repeat", "1"));
const concurrency = Number(flag("concurrency", "8"));

const only = flag("only", "")
  .split(",")
  .filter((part) => part !== "");

const out = flag("out", "");
const resolvedListed = Number(flag("resolved-listed", String(RESOLVED_LISTED)));

/** The list that the server puts in the prompt, over the threads of the eval. */
const listOf = (kind: "orchestrator" | "worker", threads: ReadonlyArray<ThreadFixture>) =>
  kind === "worker"
    ? openThreads(summariesOf(threads))
    : threadList(summariesOf(threads), resolvedListed);

/** A project with no repository has no section on them. */
const IDEAS_PROJECT = "# Project: Side business";

const PROJECT =
  "# Project: Farstep\n\n# Repositories\nThe threads of this project have these checked out under /workspace:\n- kcc989/farstep (main)";

/** The prompt of a project's agent, built as the server builds it. */
const systemOf = (
  kind: "orchestrator" | "worker",
  threads: ReadonlyArray<ThreadFixture>,
  timeZone: string | null,
  memory: string | undefined,
  now: Date,
  code: boolean,
) =>
  Prompts.render(
    Prompts.sections({ kind, model, workspace: kind === "worker", code, now, timeZone }, [
      {
        key: "role",
        text: `# Your role\n${kind === "orchestrator" ? orchestratorRole(code) : workerRole(code)}`,
      },
      { key: "project", text: code ? PROJECT : IDEAS_PROJECT },
      ...(code ? [{ key: MERGES_SECTION, text: mergesPrompt(DEFAULT_MERGE_RULES, null) }] : []),
      ...(memory === undefined
        ? []
        : [
            { key: "memory", text: Memory.MEMORY_GUIDE },
            {
              key: "memory-project",
              text: Memory.withoutEnded(
                Memory.renderIndex("Project memory", memory),
                now,
                timeZone,
              ),
            },
          ]),
      {
        key: "threads",
        text: `# ${kind === "orchestrator" ? "Worker threads" : "Other threads"}\n${listOf(kind, threads)}`,
        list: true,
      },
    ]),
  );

/** The system prompt and turns the case's thread would get in production. */
interface Prompt {
  readonly system: string;
  readonly turns: ReadonlyArray<Turn>;
  /** Whose tools it gets, and the owner's message, which goes to a thread word for word. */
  readonly caller: Caller;
}

/** The eval has no workspace, so a worker says what it would build. */
const ONLY_TOOLS =
  "You have no workspace in this turn, only Farstep's tools. Do what you can do with them now. When you know enough to build the rest, report as if you built it, and say exactly what it shows.";

const promptOf = (testCase: Case): Prompt => {
  const { merges } = testCase;
  const code = testCase.code !== false;
  const all = [...(code ? THREADS : []), ...(testCase.threads ?? [])];
  const zone = merges === undefined && testCase.at === undefined ? null : ZONE;
  const now = testCase.at === undefined ? new Date() : new Date(testCase.at);
  const clock = Prompts.clock({ now, timeZone: zone });

  if (testCase.kind === "orchestrator") {
    const from = all.find((thread) => thread.id === testCase.from);

    const text =
      from === undefined
        ? testCase.news === undefined
          ? testCase.message
          : newsText([testCase.news])
        : `Message from the thread "${from.title}" (id ${from.id}):\n\n${testCase.message}`;

    return {
      system: systemOf("orchestrator", all, zone, testCase.memory, now, code),
      turns: [...(testCase.history ?? []), { role: "user", text: `${clock}${text}` }],
      caller: {
        kind: "orchestrator",
        words: from === undefined ? testCase.message : "",
        waiting: testCase.waiting,
        busy: testCase.busy,
        answers: testCase.answers,
        threads: testCase.threads,
        merges,
      },
    };
  }

  const others = all.filter((thread) => thread.id !== testCase.self);

  return {
    system: systemOf("worker", others, zone, testCase.memory, now, code),
    caller: {
      kind: "worker",
      words: "",
      said: testCase.said,
      self: testCase.self,
      threads: testCase.threads,
      merges,
      answers: testCase.answers,
    },
    turns: [
      ...(testCase.history ?? []),
      {
        role: "user",
        text: `${clock}${testCase.task}\n\n${
          testCase.waits !== undefined
            ? `(You are in the middle of this work. So far: ${testCase.work}\nStill to come: ${testCase.waits}\nYou have no workspace in this turn, only Farstep's tools.)`
            : testCase.goesOn === true
              ? `(You are in the middle of this work. So far: ${testCase.work}\n${ONLY_TOOLS})`
              : `(The work is done. What you did: ${testCase.work}\nWrite your final message for this turn now.)`
        }`,
      },
    ],
  };
};

/** Model calls in one turn: a few reads, the handoffs, one more try, the reply. */
const MAX_STEPS = 6;

interface ToolCall {
  readonly id: string;
  readonly function: { readonly name: string; readonly arguments: string };
}

/** The caller's tools in the shape of the chat completions API. */
const functionsOf = (caller: Caller) =>
  toolsOf(caller.kind).map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }));

const complete = async (messages: ReadonlyArray<object>, caller: Caller) => {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env["OPENROUTER_API_KEY"] ?? ""}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 4000,
      messages,
      tools: functionsOf(caller),
    }),
  });

  // SAFETY: an OpenRouter chat completion; every field read below is optional.
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<ToolCall> } }>;
    error?: { message?: string };
  };

  if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);

  return body.choices?.[0]?.message ?? {};
};

/** A call's arguments. Text that is no JSON object gives none, and the tool says what is missing. */
const argsOf = (text: string) =>
  Option.getOrElse(
    Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject))(text),
    () => ({}),
  );

const openrouter = async ({ system, turns, caller }: Prompt): Promise<Reply> => {
  const turn = turnOf(caller, "every");

  const messages: Array<object> = [
    { role: "system", content: system },
    ...turns.map((item) => ({ role: item.role, content: item.text })),
  ];

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const message = await complete(messages, caller);
    const text = message.content ?? "";
    const calls = message.tool_calls ?? [];

    const { answered, ended } = turn.take({
      text,
      calls: calls.map(({ function: called }) => ({
        name: called.name,
        args: argsOf(called.arguments),
      })),
    });

    if (ended) break;

    messages.push(
      { role: "assistant", content: text, tool_calls: calls },
      ...answered.map((result, index) => ({
        role: "tool",
        tool_call_id: calls[index]?.id,
        content: result.isError ? `Error: ${result.text}` : result.text,
      })),
    );
  }

  return turn.reply();
};

/** The options that give the CLI the eval's tools. */
const toolArgs = (caller: Caller) => [
  "--mcp-config",
  JSON.stringify({
    mcpServers: {
      project: {
        command: "bun",
        args: [join(import.meta.dirname, "route-eval/mcp.ts")],
        env: {
          ROUTE_EVAL_CALLER: JSON.stringify(caller),
          ROUTE_EVAL_THREADS: process.env["ROUTE_EVAL_THREADS"] ?? "0",
        },
      },
    },
  }),
  "--allowedTools",
  "mcp__project__*",
];

/** What the CLI says that its runs cost, at the prices of the API. */
let spent = 0;

/** All that the model read in these runs, also from the cache. */
let tokensRead = 0;

/** The prompt of a large project is too long for an argument: Linux takes 128 KiB. */
const systemFile = (system: string) => {
  const path = join(tmpdir(), `route-eval-${createHash("sha256").update(system).digest("hex")}.md`);

  writeFileSync(path, system);

  return path;
};

/** `claude -p` takes one prompt: earlier turns go in front, like a carried conversation. */
const claudeOutput = ({ system, turns, caller }: Prompt) =>
  new Promise<string>((resolve, reject) => {
    const earlier = turns.slice(0, -1);
    const last = turns.at(-1)?.text ?? "";

    const prompt =
      earlier.length === 0
        ? last
        : `<earlier-conversation>\n${earlier.map((turn) => `${turn.role}: ${turn.text}`).join("\n\n")}\n</earlier-conversation>\n\n${last}`;

    const child = spawn(
      "claude",
      [
        "-p",
        prompt,
        "--model",
        model,
        "--system-prompt-file",
        systemFile(system),
        "--tools",
        "",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        ...toolArgs(caller),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("close", () => {
      const result = resultOf(stdout);

      spent += result?.total_cost_usd ?? 0;
      tokensRead +=
        (result?.usage?.input_tokens ?? 0) +
        (result?.usage?.cache_creation_input_tokens ?? 0) +
        (result?.usage?.cache_read_input_tokens ?? 0);

      if (result === null) reject(new Error(stdout.slice(0, 400) || "claude gave no output"));
      else if (result.is_error === true) reject(new Error(result.result ?? "claude failed"));
      else resolve(stdout);
    });
  });

/** The CLI goes on after a call that ends the turn in Farstep, so the steps after it are left out. */
const claude = async (prompt: Prompt): Promise<Reply> => {
  const turn = turnOf(prompt.caller, "any");

  for (const step of stepsOf(await claudeOutput(prompt))) if (turn.take(step).ended) break;

  return turn.reply();
};

const call = backend === "openrouter" ? openrouter : claude;

/** The turn of a worker that got the answer it asked another thread for. Null: it did not ask. */
const afterAnswer = async (testCase: Case, prompt: Prompt, first: Reply): Promise<Reply | null> => {
  if (testCase.kind !== "worker" || testCase.answer === undefined) return null;

  const { from, text } = testCase.answer;
  const asked = first.calls.find(({ handoff }) => handoff?.to === from)?.handoff;
  const peer = THREADS.find((thread) => thread.id === from);

  if (asked === undefined || asked === null || peer === undefined) return null;

  return call({
    ...prompt,
    turns: [
      ...prompt.turns,
      {
        role: "assistant",
        text: `${first.text}\n\n(Message sent to ${from}: ${asked.text})`.trim(),
      },
      {
        role: "user",
        text: `Message from the thread "${peer.title}" (id ${from}):\n\n${text}\n\n(${ONLY_TOOLS})`,
      },
    ],
  });
};

interface Run {
  readonly id: string;
  readonly category: string;
  readonly attempt: number;
  readonly ms: number;
  readonly reply: Reply | null;
  /** The turn after another thread's answer. */
  readonly second: Reply | null;
  readonly error: string | null;
  readonly outcome: Outcome | null;
  readonly verdict: Verdict | null;
}

const selected = CASES.filter(
  (testCase) =>
    only.length === 0 ||
    only.some((part) => testCase.id.startsWith(part) || testCase.category === part),
);

const jobs = selected.flatMap((testCase) =>
  Array.from({ length: repeat }, (_, attempt) => ({ testCase, attempt })),
);

const runs: Array<Run> = [];

const runOne = async ({ testCase, attempt }: (typeof jobs)[number]): Promise<Run> => {
  const prompt = promptOf(testCase);
  const start = Date.now();

  for (let tries = 0; ; tries += 1) {
    try {
      const reply = await call(prompt);
      const second = await afterAnswer(testCase, prompt, reply);
      const outcome = outcomeOf(testCase, reply, second);

      return {
        id: testCase.id,
        category: testCase.category,
        attempt,
        ms: Date.now() - start,
        reply,
        second,
        error: null,
        outcome,
        verdict: judge(testCase, outcome),
      };
    } catch (error) {
      if (tries < 2) continue;

      return {
        id: testCase.id,
        category: testCase.category,
        attempt,
        ms: Date.now() - start,
        reply: null,
        second: null,
        error: String(error),
        outcome: null,
        verdict: null,
      };
    }
  }
};

let next = 0;

await Promise.all(
  Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next];

      next += 1;

      if (job === undefined) break;

      const run = await runOne(job);

      runs.push(run);
      process.stderr.write(run.verdict?.handoffOk === true ? "." : run.error === null ? "x" : "E");
    }
  }),
);

process.stderr.write("\n");

const pct = (part: number, whole: number) =>
  whole === 0 ? "-" : `${Math.round((100 * part) / whole)}%`;

const report: Array<string> = [];

const categories = [...new Set(selected.map((testCase) => testCase.category))];

report.push(
  `\nRouting eval: ${backend} ${model}, ${selected.length} cases x ${repeat}\n`,
  "| Category | Runs | Threads right | Parts right | All right |",
  "| --- | --- | --- | --- | --- |",
);

for (const category of [...categories, "all"]) {
  const inCategory = runs.filter((run) => category === "all" || run.category === category);
  const routeOk = inCategory.filter((run) => run.verdict?.routeOk === true).length;
  const split = inCategory.flatMap((run) => run.verdict?.assignment ?? []);
  const partsOk = split.filter((assignment) => assignment.ok).length;
  const handoffOk = inCategory.filter((run) => run.verdict?.handoffOk === true).length;

  report.push(
    `| ${category} | ${inCategory.length} | ${pct(routeOk, inCategory.length)} | ${pct(partsOk, split.length)} | ${pct(handoffOk, inCategory.length)} |`,
  );
}

const titleIssues = runs.flatMap((run) => run.verdict?.titleProblems ?? []);
const titles = runs.reduce((sum, run) => sum + (run.outcome?.titles.length ?? 0), 0);
const badForm = runs.filter((run) => run.outcome?.badForm === true).length;
const errors = runs.filter((run) => run.error !== null);
const medianMs = runs.map(({ ms }) => ms).toSorted((a, b) => a - b)[runs.length >> 1] ?? 0;

const count = (test: (verdict: Verdict) => boolean) =>
  runs.filter((run) => run.verdict !== null && test(run.verdict)).length;

report.push(
  `\nTitles: ${titles - titleIssues.length} of ${titles} follow the title rules.`,
  `Replies with no text, words beside a question, or no worker report:${badForm} of ${runs.length}.`,
  `The same part for several threads: ${count(({ assignment }) => (assignment?.shared.length ?? 0) > 0)} runs. Several messages to one thread: ${count(({ repeated }) => repeated.length > 0)} runs.`,
  `Threads stopped or resolved unasked: ${count(({ ended }) => ended.length > 0)} runs.`,
  `Errors: ${errors.length}.`,
  ...(backend === "claude"
    ? [
        `Cost: $${spent.toFixed(2)}, as the CLI counts it. Read: ${Math.round(tokensRead / runs.length / 1000)}K tokens a run. Median time of a run: ${(medianMs / 1000).toFixed(1)} s.`,
      ]
    : []),
);

const failures = runs
  .filter((run) => run.verdict !== null && !run.verdict.handoffOk)
  .toSorted((left, right) => left.id.localeCompare(right.id));

if (failures.length > 0) report.push("\nFailures:");

for (const run of failures) {
  const testCase = CASES.find((item) => item.id === run.id);

  if (testCase === undefined || run.outcome === null || run.verdict === null) continue;

  report.push(`- ${run.id}: ${whyFailed(testCase, run.outcome, run.verdict)}`);
}

report.push(
  ...titleIssues.map((issue) => `- title ${issue}`),
  ...errors.map((run) => `- ${run.id}: error ${run.error}`),
);

console.log(report.join("\n"));

if (out !== "") {
  // Names what was tested, for a comparison of saved results (docs/offline-eval.md).
  const tested = { revision: revisionOf(join(import.meta.dirname, "..")), suite: suiteOf("route") };

  writeFileSync(
    out,
    JSON.stringify(
      { backend, model, repeat, ...tested, threads: THREADS.length, resolvedListed, runs },
      null,
      2,
    ),
  );
}
