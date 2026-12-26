#!/usr/bin/env bun
/**
 * Reviewer eval: which real faults does a review agent find on a given model? It has the
 * reviewer's own prompt, checkout and read tools, on old changes of this repository whose fault a
 * later change corrected (scripts/review-eval/cases.ts).
 *
 *   sudo bun scripts/review-eval.ts --usd 12                    # both models of the plan
 *   bun scripts/review-eval.ts --only 122 --plan anthropic/claude-sonnet-5.6 --usd 1
 *
 * It needs Linux, root, the full git history and OPENROUTER_API_KEY. Runs on demand only: never in
 * CI. Each result is a file in test-results/review-eval/. A run that exists is not done again, and
 * its cost counts for the limit. A person reads the findings: no model judges them here.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThreadId } from "@farstep/contract/Ids";
import { REVIEW_PRESETS } from "@farstep/contract/ReviewAgent";
import * as Schema from "effect/Schema";
import { quote } from "../packages/server/src/lib/Box.ts";
import * as Prompts from "../packages/server/src/lib/Prompt.ts";
import * as ReviewAgents from "../packages/server/src/lib/ReviewAgents.ts";
import * as WorkspaceTools from "../packages/server/src/lib/WorkspaceTools.ts";
import { type Case, CASES } from "./review-eval/cases.ts";
import { ask, type Message, spent, type Tool } from "./verify-eval/model.ts";
import { machine, object, Read, READ_TOOL } from "./verify-eval/run.ts";

const args = process.argv.slice(2);

const flag = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`);

  return index === -1 ? fallback : (args[index + 1] ?? fallback);
};

/** The author's vendor twice, because a second look alone can find more, then another vendor. */
const PLAN = "anthropic/claude-sonnet-5.6,anthropic/claude-sonnet-5.6,openai/gpt-6.2-sol";

const only = flag("only", "").split(",");
const plan = flag("plan", PLAN).split(",");
const width = Number(flag("width", "3"));
const most = Number(flag("usd", "0"));

const REPO = join(import.meta.dirname, "..");
const OUT = join(REPO, "test-results/review-eval");
const MAX_STEPS = 80;

const agent = REVIEW_PRESETS[0];

if (agent === undefined) throw new Error("There is no review agent.");

const TOOLS: ReadonlyArray<Tool> = [
  READ_TOOL,
  {
    name: "grep",
    description:
      "Search file contents under a folder with an extended regular expression. Returns path:line:text.",
    inputSchema: object(
      { pattern: { type: "string" }, path: { type: "string" }, glob: { type: "string" } },
      ["pattern", "path"],
    ),
  },
  {
    name: "glob",
    description:
      "List the files under a folder whose path fits a pattern, such as **/* for all, *.ts at any depth or src/**/*.ts. node_modules is left out.",
    inputSchema: object({ pattern: { type: "string" }, path: { type: "string" } }, [
      "pattern",
      "path",
    ]),
  },
  {
    ...ReviewAgents.TOOL,
    inputSchema: Schema.decodeUnknownSync(Schema.Json)(ReviewAgents.TOOL.inputSchema),
  },
];

const Search = Schema.fromJsonString(
  Schema.Struct({
    pattern: Schema.String,
    path: Schema.String,
    glob: Schema.optional(Schema.String),
  }),
);

const Submitted = Schema.fromJsonString(ReviewAgents.Submission);

const git = (cwd: string, ...words: ReadonlyArray<string>) => {
  const out = Bun.spawnSync(["git", ...words], { cwd });

  if (out.exitCode !== 0) throw new Error(`git ${words.join(" ")}: ${out.stderr.toString()}`);
};

/** The repository as it was: the default branch before the change, and the change on a branch. */
const prepare = (item: Case, folder: string) => {
  const origin = join(folder, "workspace/origin.git");
  const code = join(folder, "workspace/farstep");

  git(REPO, "init", "-q", "--bare", "-b", "main", origin);
  git(
    REPO,
    "push",
    "-q",
    "--no-verify",
    origin,
    `${item.commit}^1:refs/heads/main`,
    `${item.commit}:refs/heads/change`,
  );
  git(REPO, "clone", "-q", origin, code);
  git(code, "remote", "set-url", "origin", "/workspace/origin.git");
};

const review = async (item: Case, model: string) => {
  const folder = mkdtempSync(join(tmpdir(), "review-eval-"));
  const lines: Array<string> = [];
  let usd = 0;

  mkdirSync(join(folder, "workspace"), { recursive: true });
  prepare(item, folder);

  const { sh, stop } = await machine(folder);

  const clean = () => {
    stop();
    rmSync(folder, { recursive: true, force: true });
  };

  process.once("exit", clean);

  try {
    const out = await sh(
      ReviewAgents.checkout(
        {
          repository: { slug: "owner/farstep", defaultBranch: "main" },
          threadId: ThreadId.make("thr_author"),
          branch: "change",
          pull: null,
          head: item.commit,
          previous: null,
        },
        "farstep",
        "echo main",
      ),
    );

    if (out.exitCode !== 0) throw new Error(`checkout: ${out.problem}`);

    const request = ReviewAgents.request(
      {
        id: "review",
        agentId: agent.id,
        agentName: agent.name,
        threadId: ThreadId.make("thr_author"),
        reviewerId: ThreadId.make("thr_reviewer"),
        repository: "owner/farstep",
        head: item.commit,
        state: "running",
        summary: "",
        problem: null,
        findings: [],
        rounds: 0,
        startedAt: Date.now(),
        endedAt: null,
        patch: null,
        asked: null,
        answered: false,
        submitted: false,
        gaveUp: false,
        starts: 1,
      },
      {
        dir: "farstep",
        task: item.task,
        later: null,
        title: item.title,
        answer: null,
        previous: null,
        cutShort: false,
        changed: null,
        shots: [],
      },
    );

    const messages: Array<Message> = [
      {
        role: "system",
        content: Prompts.render(
          Prompts.sections({ kind: "reviewer", model, workspace: true, now: new Date() }, [
            { key: "role", text: ReviewAgents.role(agent) },
            { key: "project", text: "# Project: Farstep" },
          ]),
        ),
      },
      { role: "user", content: request },
    ];

    const run = async (name: string, input: string) => {
      if (name === "read") {
        const given = Schema.decodeUnknownSync(Read)(input);

        return (await sh(WorkspaceTools.readScript(given.path, given.offset, given.limit))).output;
      }

      const given = Schema.decodeUnknownSync(Search)(input);

      if (name === "glob")
        return (
          (await sh(WorkspaceTools.globScript(given.pattern, given.path))).output || "No match."
        );

      const files = given.glob === undefined ? "" : ` --include=${quote(given.glob)}`;

      return (
        (
          await sh(
            `grep -rnIE --exclude-dir=.git --exclude-dir=node_modules${files} -e ${quote(given.pattern)} -- ${quote(given.path)} | cut -c1-400 | head -300`,
          )
        ).output || "No match."
      );
    };

    lines.push(`## Request\n${request}`);

    const session = crypto.randomUUID();

    for (let step = 1; step <= MAX_STEPS; step += 1) {
      if (spent.usd >= most) return { usd, steps: step, result: null, why: "limit", lines };

      const reply = await ask(model, messages, TOOLS, session, { tokens: 24_000, seconds: 300 });

      usd += reply.usd;
      messages.push({
        role: "assistant",
        content: reply.text,
        reasoning_details: reply.details.length === 0 ? undefined : reply.details,
        tool_calls: reply.calls.map((call) => ({ ...call, type: "function" })),
      });
      lines.push(`## Reviewer\n> ${reply.thinking}\n\n${reply.text}`);

      if (reply.calls.length === 0)
        return { usd, steps: step, result: null, why: "no result", lines };

      for (const call of reply.calls) {
        const { name, arguments: input } = call.function;
        let answer: string;

        try {
          if (name === ReviewAgents.SUBMIT_TOOL)
            return {
              usd,
              steps: step,
              result: Schema.decodeUnknownSync(Submitted)(input),
              why: "",
              lines,
            };

          answer = await run(name, input);
        } catch (error) {
          answer = `Not accepted: ${String(error)}`;
        }

        lines.push(`### ${name}\n~~~\n${input}\n~~~\n~~~\n${answer.slice(0, 2000)}\n~~~`);
        messages.push({ role: "tool", tool_call_id: call.id, content: answer });
      }
    }

    return { usd, steps: MAX_STEPS, result: null, why: "too many steps", lines };
  } finally {
    clean();
    process.off("exit", clean);
  }
};

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));

mkdirSync(OUT, { recursive: true });

const Saved = Schema.fromJsonString(Schema.Struct({ usd: Schema.Number }));

for (const file of readdirSync(OUT).filter((name) => name.endsWith(".json")))
  spent.usd += Schema.decodeUnknownSync(Saved)(readFileSync(join(OUT, file), "utf8")).usd;

const queue = CASES.filter((item) => only.some((word) => item.id.includes(word))).flatMap((item) =>
  plan.map((model, index) => {
    const nth = plan.slice(0, index).filter((other) => other === model).length + 1;

    return { item, model, name: `${item.id}-${model.split("/").at(-1)}-${nth}` };
  }),
);

const worker = async () => {
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { item, model, name } = next;
    const file = join(OUT, `${name}.json`);

    if (existsSync(file) || spent.usd >= most) continue;

    const started = Date.now();
    const { usd, steps, result, why, lines } = await review(item, model);
    const seconds = Math.round((Date.now() - started) / 1000);

    writeFileSync(file, JSON.stringify({ case: item.id, model, usd, steps, seconds, why, result }));
    writeFileSync(join(OUT, `${name}.md`), lines.join("\n\n"));
    console.log(
      `${name.padEnd(28)} ${String(result?.findings.length ?? why).padStart(3)} findings ${String(steps).padStart(3)} steps ${String(seconds).padStart(4)} s  $${usd.toFixed(3)}  total $${spent.usd.toFixed(2)}`,
    );
  }
};

await Promise.all(Array.from({ length: width }, worker));
