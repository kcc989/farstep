#!/usr/bin/env bun
/**
 * Routing eval: runs the project chat's real orchestrator and worker prompts
 * on labeled cases (scripts/route-eval/cases.ts) against a real model, and scores
 * the tool calls of the project chat and the message blocks of the workers.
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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Prompts from "../packages/server/src/lib/Prompt.ts";
import { ORCHESTRATOR_ROLE, WORKER_ROLE } from "../packages/server/src/lib/Routing.ts";
import { revisionOf, suiteOf } from "./offline-eval/revision.ts";
import { CASES, THREADS, type Case, type ThreadFixture, type Turn } from "./route-eval/cases.ts";
import { judge, outcomeOf, type Outcome, type Reply, type Verdict } from "./route-eval/score.ts";
import { answer, type Caller, type Handoff, isLast, toolsOf } from "./route-eval/tools.ts";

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

const line = (summary: ThreadFixture) =>
  `- ${summary.id} "${summary.title}" [${summary.state}]${summary.prUrl === null ? "" : ` PR ${summary.prUrl}`}: ${summary.report ?? "no report yet"}`;

const PROJECT =
  "# Project: Farstep\n\n# Repositories\nThe threads of this project have these checked out under /workspace:\n- kcc989/farstep (main)";

/** The prompt of a project's agent, built as the server builds it. */
const systemOf = (kind: "orchestrator" | "worker", threads: ReadonlyArray<ThreadFixture>) =>
  Prompts.render(
    Prompts.sections({ kind, model, workspace: kind === "worker", now: new Date() }, [
      {
        key: "role",
        text: `# Your role\n${kind === "orchestrator" ? ORCHESTRATOR_ROLE : WORKER_ROLE}`,
      },
      { key: "project", text: PROJECT },
      {
        key: "threads",
        text: `# ${kind === "orchestrator" ? "Worker threads" : "Other threads"}\n${threads.map(line).join("\n")}`,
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

const promptOf = (testCase: Case): Prompt => {
  if (testCase.kind === "orchestrator") {
    const from = THREADS.find((thread) => thread.id === testCase.from);

    const text =
      from === undefined
        ? testCase.message
        : `Message from the thread "${from.title}" (id ${from.id}):\n\n${testCase.message}`;

    return {
      system: systemOf("orchestrator", THREADS),
      turns: [...(testCase.history ?? []), { role: "user", text }],
      caller: { kind: "orchestrator", words: from === undefined ? testCase.message : "" },
    };
  }

  const others = THREADS.filter((thread) => thread.id !== testCase.self);

  return {
    system: systemOf("worker", others),
    caller: { kind: "worker", words: "" },
    turns: [
      ...(testCase.history ?? []),
      {
        role: "user",
        text: `${testCase.task}\n\n(The work is done. What you did: ${testCase.work}\nWrite your final message for this turn now.)`,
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
  const handoffs: Array<Handoff> = [];
  const texts: Array<string> = [];

  const messages: Array<object> = [
    { role: "system", content: system },
    ...turns.map((turn) => ({ role: turn.role, content: turn.text })),
  ];

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const message = await complete(messages, caller);
    const calls = message.tool_calls ?? [];

    texts.push(message.content ?? "");

    if (calls.length === 0) break;

    messages.push({ role: "assistant", content: message.content ?? "", tool_calls: calls });

    let ended = false;

    for (const { id, function: called } of calls) {
      const given = argsOf(called.arguments);
      const result = answer(caller, called.name, given, handoffs);

      ended ||= isLast(given, result);

      if (result.handoff !== null) handoffs.push(result.handoff);

      messages.push({
        role: "tool",
        tool_call_id: id,
        content: result.isError ? `Error: ${result.text}` : result.text,
      });
    }

    if (ended) break;
  }

  return { text: texts.join("\n\n"), handoffs };
};

/** The options that give the CLI the eval's tools, which write their handoffs to `log`. */
const toolArgs = (log: string, caller: Caller) => [
  "--mcp-config",
  JSON.stringify({
    mcpServers: {
      project: {
        command: "bun",
        args: [join(import.meta.dirname, "route-eval/mcp.ts")],
        env: { ROUTE_EVAL_LOG: log, ROUTE_EVAL_KIND: caller.kind, ROUTE_EVAL_WORDS: caller.words },
      },
    },
  }),
  "--allowedTools",
  "mcp__project__*",
];

/** `claude -p` takes one prompt: earlier turns go in front, like a carried conversation. */
const claudeText = ({ system, turns, caller }: Prompt, log: string) =>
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
        "--system-prompt",
        system,
        "--tools",
        "",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--setting-sources",
        "",
        ...toolArgs(log, caller),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.on("error", reject);
    child.on("close", () => {
      try {
        // SAFETY: `claude -p --output-format json` prints one result object; both fields are optional.
        const result = JSON.parse(stdout) as { result?: string; is_error?: boolean };

        if (result.is_error === true) reject(new Error(result.result ?? "claude failed"));
        else resolve(result.result ?? "");
      } catch {
        reject(new Error(stdout.slice(0, 400) || "claude gave no output"));
      }
    });
  });

const claude = async (prompt: Prompt): Promise<Reply> => {
  const folder = mkdtempSync(join(tmpdir(), "route-eval-"));
  const log = join(folder, "handoffs.jsonl");

  try {
    writeFileSync(log, "");

    const text = await claudeText(prompt, log);

    // SAFETY: route-eval/mcp.ts writes one Handoff a line.
    const handoffs = readFileSync(log, "utf8")
      .split("\n")
      .flatMap((row) => (row === "" ? [] : [JSON.parse(row) as Handoff]));

    return { text, handoffs };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

const call = backend === "openrouter" ? openrouter : claude;

interface Run {
  readonly id: string;
  readonly category: string;
  readonly attempt: number;
  readonly ms: number;
  readonly reply: Reply | null;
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
      const outcome = outcomeOf(testCase, reply);

      return {
        id: testCase.id,
        category: testCase.category,
        attempt,
        ms: Date.now() - start,
        reply,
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
  "| Category | Runs | Route right | Route + handoff right |",
  "| --- | --- | --- | --- |",
);

for (const category of [...categories, "all"]) {
  const inCategory = runs.filter((run) => category === "all" || run.category === category);
  const routeOk = inCategory.filter((run) => run.verdict?.routeOk === true).length;
  const handoffOk = inCategory.filter((run) => run.verdict?.handoffOk === true).length;

  report.push(
    `| ${category} | ${inCategory.length} | ${pct(routeOk, inCategory.length)} | ${pct(handoffOk, inCategory.length)} |`,
  );
}

const titleIssues = runs.flatMap((run) => run.verdict?.titleProblems ?? []);
const titles = runs.reduce((sum, run) => sum + (run.outcome?.titles.length ?? 0), 0);
const badForm = runs.filter((run) => run.outcome?.badForm === true).length;
const errors = runs.filter((run) => run.error !== null);

report.push(
  `\nTitles: ${titles - titleIssues.length} of ${titles} follow the title rules.`,
  `Replies with no text, a route block, or no worker report: ${badForm} of ${runs.length}.`,
  `Errors: ${errors.length}.`,
);

const failures = runs
  .filter((run) => run.verdict !== null && !run.verdict.handoffOk)
  .toSorted((left, right) => left.id.localeCompare(right.id));

if (failures.length > 0) report.push("\nFailures:");

for (const run of failures) {
  const testCase = CASES.find((item) => item.id === run.id);
  const want = testCase?.expect.map((routes) => `[${routes.join(",")}]`).join(" or ");

  const why =
    run.verdict?.routeOk === true
      ? `handoff misses ${run.verdict.missing.join(", ")}`
      : `routed [${run.outcome?.routes.join(",")}], want ${want}`;

  report.push(`- ${run.id}: ${why}`);
}

report.push(
  ...titleIssues.map((issue) => `- title ${issue}`),
  ...errors.map((run) => `- ${run.id}: error ${run.error}`),
);

console.log(report.join("\n"));

if (out !== "") {
  // Names what was tested, for a comparison of saved results (docs/offline-eval.md).
  const tested = { revision: revisionOf(join(import.meta.dirname, "..")), suite: suiteOf("route") };

  writeFileSync(out, JSON.stringify({ backend, model, repeat, ...tested, runs }, null, 2));
}
