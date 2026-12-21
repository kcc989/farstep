#!/usr/bin/env bun
/**
 * Routing eval: runs the project chat's real orchestrator and worker prompts
 * on labeled cases (scripts/route-eval/cases.ts) against a real model, parses
 * the replies with the server's own parsers, and scores them.
 *
 *   bun scripts/route-eval.ts                        # Claude sign-in via the `claude` CLI
 *   bun scripts/route-eval.ts --backend openrouter --model anthropic/claude-sonnet-5.5
 *   bun scripts/route-eval.ts --only split,from-thread --repeat 3 --out eval.json
 *
 * Backends: "claude" runs `claude -p` with no tools, so it uses whatever
 * Claude sign-in that CLI has (a subscription or CLAUDE_CODE_OAUTH_TOKEN).
 * "openrouter" needs OPENROUTER_API_KEY. Runs on demand only: never in CI on push.
 *
 * The model answers with no tools, from the prompt alone, which is what the
 * routing decision depends on. A run costs about 50 short calls per repeat.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import * as Prompts from "../packages/server/src/lib/Prompt.ts";
import { ORCHESTRATOR_ROLE, WORKER_ROLE } from "../packages/server/src/lib/Routing.ts";
import { CASES, THREADS, type Case, type ThreadFixture, type Turn } from "./route-eval/cases.ts";
import { judge, outcomeOf, type Outcome, type Verdict } from "./route-eval/score.ts";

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
    };
  }

  const others = THREADS.filter((thread) => thread.id !== testCase.self);

  return {
    system: systemOf("worker", others),
    turns: [
      ...(testCase.history ?? []),
      {
        role: "user",
        text: `${testCase.task}\n\n(The work is done. What you did: ${testCase.work}\nWrite your final message for this turn now.)`,
      },
    ],
  };
};

const openrouter = async (system: string, turns: ReadonlyArray<Turn>) => {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env["OPENROUTER_API_KEY"] ?? ""}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 2000,
      messages: [
        { role: "system", content: system },
        ...turns.map((turn) => ({ role: turn.role, content: turn.text })),
      ],
    }),
  });

  // SAFETY: an OpenRouter chat completion; every field read below is optional.
  const body = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    error?: { message?: string };
  };

  if (!response.ok) throw new Error(body.error?.message ?? `HTTP ${response.status}`);

  return body.choices?.[0]?.message?.content ?? "";
};

/** `claude -p` takes one prompt: earlier turns go in front, like a carried conversation. */
const claude = (system: string, turns: ReadonlyArray<Turn>) =>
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

const call = backend === "openrouter" ? openrouter : claude;

interface Run {
  readonly id: string;
  readonly category: string;
  readonly attempt: number;
  readonly ms: number;
  readonly text: string;
  readonly error: string | null;
  readonly outcome: Outcome | null;
  readonly verdict: Verdict | null;
}

const threadIds = new Set(THREADS.map((thread) => thread.id));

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
  const { system, turns } = promptOf(testCase);
  const start = Date.now();

  for (let tries = 0; ; tries += 1) {
    try {
      const text = await call(system, turns);
      const outcome = outcomeOf(testCase, text, threadIds);

      return {
        id: testCase.id,
        category: testCase.category,
        attempt,
        ms: Date.now() - start,
        text,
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
        text: "",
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
const noBlock = runs.filter((run) => run.outcome?.noBlock === true).length;
const errors = runs.filter((run) => run.error !== null);

report.push(
  `\nTitles: ${titles - titleIssues.length} of ${titles} follow the title rules.`,
  `Replies with no routing or report block: ${noBlock} of ${runs.length}.`,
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

if (out !== "") writeFileSync(out, JSON.stringify({ backend, model, repeat, runs }, null, 2));
