/**
 * One task on one side: `bun scripts/native-eval/run.ts <side> <task> <out dir> <farstep tree>`.
 * `all.ts` starts it in its own mount namespace, because the container's paths are fixed.
 *
 * Native is `claude -p` with its own prompt, tools and one conversation. Farstep is the tree's own
 * adapter, container scripts, prompts, tool definitions and message texts; only the storage and
 * the services behind the tools are stand-ins (`stand-ins.ts`).
 */
import { writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { enter, openFarstep } from "./stand-ins.ts";
import { TASKS } from "./tasks.ts";

const [side = "", id = "", out = "", tree = ""] = process.argv.slice(2);
const task = TASKS.find((one) => one.id === id);

if (task === undefined) throw new Error(`no task ${id}`);

const MODEL = "claude-sonnet-5-6";
const run = out.split("/").at(-1) ?? "run";
const dir = `/workspace/${task.code === "app" ? "splitly" : "farstep"}`;

const sh = (command: string) =>
  execFileSync("sh", ["-ec", command], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

// The run has its own network, with nothing but this way to the meter.
const socket = process.env["EVAL_METER"] ?? "";

const meter = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 255,
  fetch: async (request) => {
    const url = new URL(request.url);

    return fetch(`http://meter${url.pathname}${url.search}`, {
      unix: socket,
      method: request.method,
      headers: request.headers,
      body: request.method === "POST" ? await request.text() : null,
    });
  },
});

const env = {
  PATH: process.env["PATH"] ?? "",
  HOME: "/root/eval-home",
  LANG: "C.UTF-8",
  IS_SANDBOX: "1",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${meter.port}/r/${run}`,
  ANTHROPIC_API_KEY: "x",
  NO_PROXY: "127.0.0.1,localhost",
  // Off by default for an address that is not Anthropic's; on for a person who signs in.
  ENABLE_TOOL_SEARCH: "true",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
  // Farstep installs a browser on first use; here it is there already.
  FARSTEP_CHROME: process.env["EVAL_CHROME"] ?? "/opt/pw-browsers/chromium",
};

/** The end of each `claude -p` line stream: its text, and its tool calls. */
export interface Answer {
  readonly text: string;
  readonly tools: ReadonlyArray<string>;
  /** When it is not the time that passed: threads that Farstep runs at the same time. */
  readonly seconds?: number;
}

const native = () => {
  const child = spawn(
    "sh",
    [
      "-c",
      `${enter}exec "$@"`,
      "sh",
      "claude",
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      MODEL,
      "--permission-mode",
      "bypassPermissions",
      "--strict-mcp-config",
    ],
    { cwd: dir, env, stdio: ["pipe", "pipe", "pipe"] },
  );

  let rest = "";
  let texts: Array<string> = [];
  let tools: Array<string> = [];
  let ended: ((answer: Answer) => void) | null = null;

  child.stderr.on("data", (chunk) => writeFileSync(`${out}/stderr.txt`, chunk, { flag: "a" }));
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    writeFileSync(`${out}/native.jsonl`, chunk, { flag: "a" });
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";

    for (const line of lines) {
      const one = JSON.parse(line);

      if (one.type === "assistant" && (one.parent_tool_use_id ?? null) === null)
        for (const block of one.message.content) {
          if (block.type === "text") texts.push(block.text);

          if (block.type === "tool_use") tools.push(block.name);
        }

      if (one.type === "result") {
        ended?.({
          text: one.is_error === true ? `ERROR ${one.result}` : (texts.at(-1) ?? ""),
          tools,
        });
        texts = [];
        tools = [];
      }
    }
  });

  return {
    ask: (text: string) =>
      new Promise<Answer>((done) => {
        ended = done;
        child.on("exit", (code) => done({ text: `ERROR exit ${code}`, tools }));
        child.stdin.write(
          `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`,
        );
      }),
    end: async () => void child.kill("SIGKILL"),
  };
};

// Farstep gives a workspace the owner's name for commits, and a person's own machine has one.
writeFileSync(`${env.HOME}/.gitconfig`, "[user]\n\tname = Sam\n\temail = sam@example.com\n");

const agent =
  side === "native"
    ? native()
    : await openFarstep({
        side: side === "worker" ? "worker" : "flow",
        tree,
        dir,
        out,
        env,
        model: MODEL,
        slug: `casey/${dir.split("/").at(-1)}`,
      });

const turns = [];

for (const message of task.messages) {
  const from = Date.now();
  const answer = await agent.ask(message);

  turns.push({ message, seconds: Math.round((Date.now() - from) / 100) / 10, ...answer });
  writeFileSync(`${out}/turns.json`, JSON.stringify(turns, null, 2));
}

await agent.end();

writeFileSync(`${out}/change.patch`, sh("git add -AN . && git diff start"));

const checks = task.check(
  dir,
  turns.map((turn) => turn.text),
);

const result = {
  run,
  side,
  task: id,
  passed: checks.filter((check) => check.ok).length,
  of: checks.length,
  seconds: turns.map((turn) => turn.seconds),
  calls: turns.map((turn) => turn.tools.length),
  checks,
};

writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 2));

// The stand-ins and an open CLI would keep the process.
process.exit(0);
